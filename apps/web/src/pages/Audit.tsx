import { useEffect, useRef, useState } from 'react';
import { useInfiniteQuery, useMutation } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../api/client';
import type { AuditEntry } from '../api/types';
import { ErrorBox } from '../components/ui';
import { fmtDate } from '../format';

type Page = { entries: AuditEntry[]; nextAfterSeq: number | null };

export default function Audit() {
  const { t, i18n } = useTranslation();
  const [filters, setFilters] = useState({ action: '', entityType: '', rfqId: '' });
  const q = useInfiniteQuery({
    queryKey: ['audit', filters],
    initialPageParam: 0,
    queryFn: ({ pageParam }) => {
      const p = new URLSearchParams({ limit: '50', afterSeq: String(pageParam) });
      for (const [k, v] of Object.entries(filters)) if (v) p.set(k, v);
      return api<Page>(`/audit?${p}`);
    },
    getNextPageParam: (last) => (last.entries.length >= 50 ? last.nextAfterSeq : undefined),
  });
  const verify = useMutation({ mutationFn: () => api<{ ok: boolean; count: number; brokenAtSeq: number | null }>('/audit/verify') });
  const sentinel = useRef<HTMLDivElement>(null);
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = q;
  useEffect(() => {
    const el = sentinel.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((e) => { if (e[0].isIntersecting && hasNextPage && !isFetchingNextPage) void fetchNextPage(); });
    io.observe(el);
    return () => io.disconnect();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);
  const rows = q.data?.pages.flatMap((p) => p.entries) ?? [];
  const set = (k: keyof typeof filters) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setFilters({ ...filters, [k]: e.target.value });
  return (
    <section>
      <div className="page-head">
        <h1>{t('nav.audit')}</h1>
        <input placeholder={t('audit.action')} aria-label={t('audit.action')} value={filters.action} onChange={set('action')} />
        <select aria-label={t('audit.entity')} value={filters.entityType} onChange={set('entityType')}>
          <option value="">{t('audit.entity')}</option>
          {['supplier', 'rfq', 'quote', 'quoteVersion', 'approval', 'award', 'comment', 'clock', 'file'].map((e) => <option key={e} value={e}>{e}</option>)}
        </select>
        <input placeholder="RFQ id" aria-label="RFQ id" value={filters.rfqId} onChange={set('rfqId')} />
        <span className="spacer" />
        {verify.data && (
          <span role="status" className={verify.data.ok ? 'text-ok' : 'text-danger'}>
            {verify.data.ok ? t('audit.chainOk', { count: verify.data.count }) : t('audit.chainBroken', { seq: verify.data.brokenAtSeq })}
          </span>
        )}
        <button className="btn" onClick={() => verify.mutate()} disabled={verify.isPending}>{t('audit.verify')}</button>
      </div>
      <ErrorBox error={q.error ?? verify.error} />
      <table className="table">
        <thead><tr><th>#</th><th>{t('common.date')}</th><th>{t('audit.actor')}</th><th>{t('audit.action')}</th><th>{t('audit.entity')}</th><th>{t('audit.change')}</th></tr></thead>
        <tbody>
          {rows.map((e) => (
            <tr key={e.seq}>
              <td>{e.seq}</td><td>{fmtDate(e.at, i18n.language)}</td>
              <td>{e.actor.type === 'system' ? t('audit.system') : e.actor.role}</td>
              <td><code>{e.action}</code></td><td>{e.entity.type} <small className="muted">{e.entity.id.slice(-6)}</small></td>
              <td>{e.from || e.to ? `${e.from ?? ''} → ${e.to ?? ''}` : ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div ref={sentinel} className="muted center">
        {isFetchingNextPage ? t('common.loading') : hasNextPage ? <button className="link" onClick={() => void fetchNextPage()}>{t('audit.more')}</button> : rows.length ? t('audit.end') : q.isLoading ? t('common.loading') : t('common.noData')}
      </div>
    </section>
  );
}
