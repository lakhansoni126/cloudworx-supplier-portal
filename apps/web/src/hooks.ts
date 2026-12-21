import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './api/client';
import { connectSocket } from './api/socket';

export type Clock = { now: string; offsetMs: number };

export const useClock = () =>
  useQuery({ queryKey: ['clock'], queryFn: () => api<Clock>('/clock'), refetchInterval: 30_000 });

/** Live updates: socket events invalidate the matching query keys (CONTRACTS §3.5). Polling is the fallback. */
export function useLiveInvalidation(enabled: boolean) {
  const qc = useQueryClient();
  useEffect(() => {
    if (!enabled) return;
    const s = connectSocket();
    type P = { rfqId?: string; versionId?: string; quoteId?: string };
    // only the keys of the affected RFQ/version are invalidated (keys carry the id as 2nd element)
    const inv = (...keys: [string, keyof P | null][]) => (p?: P) =>
      keys.forEach(([k, idKey]) => {
        const id = idKey && p ? p[idKey] : undefined;
        void qc.invalidateQueries({ queryKey: id ? [k, id] : [k] });
      });
    const handlers: Record<string, (p?: P) => void> = {
      'quoteVersion.status': inv(['quotes', 'rfqId'], ['versions', 'quoteId'], ['comparison', 'rfqId'], ['rfq', 'rfqId'], ['rfqs', null]),
      'quoteVersion.reviewed': inv(['comparison', 'rfqId'], ['quotes', 'rfqId']),
      'comment.created': inv(['comments', 'rfqId']),
      'rfq.updated': inv(['rfq', 'rfqId'], ['rfqs', null], ['quotes', 'rfqId'], ['comparison', 'rfqId'], ['audit-rfq', 'rfqId']),
      'approval.updated': inv(['approvals', null], ['rfq', 'rfqId'], ['rfqs', null]),
      notification: inv(['notifications', null]),
      'clock.changed': inv(['clock', null], ['rfqs', null]),
    };
    for (const [ev, h] of Object.entries(handlers)) s.on(ev, h);
    return () => { for (const [ev, h] of Object.entries(handlers)) s.off(ev, h); };
  }, [enabled, qc]);
}

/** Join the per-RFQ room; re-join after reconnect. */
export function useRfqRoom(rfqId: string | undefined) {
  useEffect(() => {
    if (!rfqId) return;
    const s = connectSocket();
    const join = () => s.emit('rfq:join', { rfqId }, () => undefined);
    join();
    s.on('connect', join);
    return () => { s.off('connect', join); s.emit('rfq:leave', { rfqId }); };
  }, [rfqId]);
}
