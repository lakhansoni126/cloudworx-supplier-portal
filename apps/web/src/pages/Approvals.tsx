import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../api/client';
import type { ApprovalRow, ApprovalStatus, Rfq } from '../api/types';
import { useAuth } from '../auth';
import { Badge, ErrorBox } from '../components/ui';
import { Status } from '../components/Status';
import { fmtDate } from '../format';
import { useClock } from '../hooks';

function Drawer({ a, onClose }: { a: ApprovalRow; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const { user } = useAuth();
  const qc = useQueryClient();
  const [comment, setComment] = useState('');
  const rfq = useQuery({ queryKey: ['rfq', a.rfqId], queryFn: () => api<Rfq>(`/rfqs/${a.rfqId}`) });
  const decide = useMutation({
    mutationFn: (decision: 'approve' | 'reject') => api(`/approvals/${a.id}/decision`, { method: 'POST', body: { decision, comment: comment || undefined } }),
    onSuccess: () => { void qc.invalidateQueries(); onClose(); },
  });
  const canDecide = user?.role === 'manager' && a.status === 'pending';
  return (
    <aside className="drawer" aria-label={t('approvals.detail')}>
      <button className="btn btn-sm right" onClick={onClose} aria-label={t('common.close')}>×</button>
      <h2>{a.rfqNumber} · {t(`approvals.kind.${a.kind}`)}</h2>
      <p className="muted">{t('approvals.requestedBy', { name: a.requestedByName })} · {fmtDate(a.requestedAt, i18n.language)}</p>
      {rfq.data && (
        <>
          <p>{rfq.data.title} — {rfq.data.parts.map((p) => p.partNumber).join(', ')} · {rfq.data.quantity.toLocaleString()} {t('common.units')}</p>
          {a.kind === 'bidlist' && (
            <ul className="plain">{rfq.data.bidList.map((b) => <li key={b.supplierId}>{b.supplierName} <Status group="supplier" value={b.supplierState} /></li>)}</ul>
          )}
          {a.kind === 'award' && rfq.data.award && (
            <ul className="plain">
              {rfq.data.award.splits.map((s) => <li key={s.supplierId}>{s.supplierName}: <strong>{s.sharePct}%</strong></li>)}
              <li className="muted">{rfq.data.award.rationale}</li>
            </ul>
          )}
          <Link className="link" to={`/rfqs/${a.rfqId}`}>{t('approvals.openRfq')}</Link>
        </>
      )}
      {canDecide && (
        <>
          <label>{t('approvals.comment')}<textarea rows={2} value={comment} onChange={(e) => setComment(e.target.value)} /></label>
          <ErrorBox error={decide.error} />
          <div className="actions">
            <button className="btn btn-danger" disabled={decide.isPending || !comment.trim()} title={comment.trim() ? undefined : t('approvals.rejectNeedsComment')} onClick={() => decide.mutate('reject')}>{t('approvals.reject')}</button>
            <button className="btn btn-primary" disabled={decide.isPending} onClick={() => decide.mutate('approve')}>{t('approvals.approve')}</button>
          </div>
        </>
      )}
    </aside>
  );
}

export default function Approvals() {
  const { t, i18n } = useTranslation();
  const [status, setStatus] = useState<ApprovalStatus>('pending');
  const [sel, setSel] = useState<ApprovalRow | null>(null);
  const clock = useClock();
  const q = useQuery({ queryKey: ['approvals', status], queryFn: () => api<ApprovalRow[]>(`/approvals?status=${status}`), refetchInterval: 10_000 });
  const now = clock.data ? new Date(clock.data.now).getTime() : Date.now();
  // overdue/escalated first (the API already sorts overdue first; keep escalated on top for the queue)
  const rows = [...(q.data ?? [])].sort((a, b) => Number(b.escalated) - Number(a.escalated));
  return (
    <section className={sel ? 'with-drawer' : ''}>
      <div className="page-head">
        <h1>{t('nav.approvals')}</h1>
        <label className="inline">{t('common.status')}
          <select value={status} onChange={(e) => setStatus(e.target.value as ApprovalStatus)}>
            {(['pending', 'approved', 'rejected'] as const).map((s) => <option key={s} value={s}>{t(`status.approval.${s}`)}</option>)}
          </select>
        </label>
      </div>
      <ErrorBox error={q.error} />
      <table className="table">
        <thead><tr><th>{t('rfqs.number')}</th><th>{t('approvals.kindCol')}</th><th>{t('approvals.requestedByCol')}</th><th>{t('approvals.due')}</th><th>{t('common.status')}</th></tr></thead>
        <tbody>
          {rows.length === 0 && <tr><td colSpan={5} className="muted">{t('common.noData')}</td></tr>}
          {rows.map((a) => (
            <tr key={a.id} className={`clickable ${sel?.id === a.id ? 'selected' : ''}`} onClick={() => setSel(a)}>
              <td><button className="link" onClick={() => setSel(a)}>{a.rfqNumber}</button></td>
              <td>{t(`approvals.kind.${a.kind}`)}</td>
              <td>{a.requestedByName}</td>
              <td className={a.status === 'pending' && new Date(a.dueAt).getTime() < now ? 'text-danger' : ''}>{fmtDate(a.dueAt, i18n.language)}</td>
              <td><Status group="approval" value={a.status} /> {a.escalated && <Badge kind="danger">{t('approvals.escalated')}</Badge>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {sel && <Drawer key={sel.id} a={sel} onClose={() => setSel(null)} />}
    </section>
  );
}
