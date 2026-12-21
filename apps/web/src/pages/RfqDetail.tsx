import { Fragment, lazy, Suspense, useState } from 'react';
import { Link, NavLink, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useTranslation } from 'react-i18next';
import { api, download } from '../api/client';
import type { Approval, AuditEntry, QuoteSummary, Rfq, Supplier, VersionSummary } from '../api/types';
import { useAuth } from '../auth';
import { Badge, Countdown, ErrorBox, Modal, useToast, errorText } from '../components/ui';
import { Status } from '../components/Status';
import { fmtDate, toLocalInput } from '../format';
import { useClock, useRfqRoom } from '../hooks';
import Compare from './Compare';
import { AwardDialog } from './AwardDialog';
import type { Comparison } from '../api/types';

const Viewer = lazy(() => import('../viewer/ViewerWithComments'));

const editSchema = z.object({
  title: z.string().min(1).max(200),
  quantity: z.coerce.number().int().positive(),
  currency: z.string().regex(/^[A-Z]{3}$/),
  deadline: z.string().min(1),
});
type EditValues = z.infer<typeof editSchema>;

function EditDialog({ rfq, onClose }: { rfq: Rfq; onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { register, handleSubmit, formState: { errors } } = useForm<EditValues>({
    resolver: zodResolver(editSchema),
    defaultValues: { title: rfq.title, quantity: rfq.quantity, currency: rfq.currency, deadline: toLocalInput(rfq.deadlineAt) },
  });
  const save = useMutation({
    mutationFn: (v: EditValues) => api<Rfq>(`/rfqs/${rfq.id}`, { method: 'PATCH', body: { title: v.title, quantity: v.quantity, currency: v.currency, deadlineAt: new Date(v.deadline).toISOString() } }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['rfq', rfq.id] }); onClose(); },
  });
  return (
    <Modal title={t('rfq.edit')} onClose={onClose}>
      <form className="form-grid" onSubmit={handleSubmit((v) => save.mutate(v))}>
        <label>{t('common.title')}<input {...register('title')} aria-invalid={!!errors.title} /></label>
        <label>{t('common.quantity')}<input type="number" {...register('quantity')} aria-invalid={!!errors.quantity} /></label>
        <label>{t('common.currency')}<input maxLength={3} {...register('currency', { setValueAs: (v: string) => v.toUpperCase() })} aria-invalid={!!errors.currency} /></label>
        <label>{t('common.deadline')}<input type="datetime-local" {...register('deadline')} /></label>
        <ErrorBox error={save.error} />
        <div className="actions"><button type="button" className="btn" onClick={onClose}>{t('common.cancel')}</button><button className="btn btn-primary" disabled={save.isPending}>{t('common.save')}</button></div>
      </form>
    </Modal>
  );
}

function RoundDialog({ rfq, onClose }: { rfq: Rfq; onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const clock = useClock();
  const base = clock.data ? new Date(clock.data.now).getTime() : Date.now();
  const { register, handleSubmit } = useForm<{ deadline: string }>({ defaultValues: { deadline: toLocalInput(new Date(base + 7 * 86_400_000).toISOString()) } });
  const go = useMutation({
    mutationFn: (v: { deadline: string }) => api(`/rfqs/${rfq.id}/rounds`, { method: 'POST', body: { deadlineAt: new Date(v.deadline).toISOString() } }),
    onSuccess: () => { void qc.invalidateQueries(); onClose(); },
  });
  return (
    <Modal title={t('rfq.newRound')} onClose={onClose}>
      <form className="form-grid" onSubmit={handleSubmit((v) => go.mutate(v))}>
        <label>{t('common.deadline')}<input type="datetime-local" {...register('deadline', { required: true })} /></label>
        <ErrorBox error={go.error} />
        <div className="actions"><button type="button" className="btn" onClick={onClose}>{t('common.cancel')}</button><button className="btn btn-primary" disabled={go.isPending}>{t('rfq.newRound')}</button></div>
      </form>
    </Modal>
  );
}

function BidList({ rfq, editable }: { rfq: Rfq; editable: boolean }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const toast = useToast();
  const suppliers = useQuery({ queryKey: ['suppliers', 'all'], queryFn: () => api<Supplier[]>('/suppliers'), enabled: editable });
  const [picked, setPicked] = useState<Set<string>>(() => new Set(rfq.bidList.map((b) => b.supplierId)));
  const save = useMutation({
    mutationFn: () => api<Rfq>(`/rfqs/${rfq.id}/bid-list`, { method: 'PUT', body: { supplierIds: [...picked] } }),
    onSuccess: () => { toast(t('rfq.bidListSaved')); void qc.invalidateQueries({ queryKey: ['rfq', rfq.id] }); },
  });
  const toggle = (id: string) => setPicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  return (
    <div className="card">
      <h2>{t('rfq.bidList')}</h2>
      {!editable ? (
        <ul className="plain">{rfq.bidList.map((b) => <li key={b.supplierId}>{b.supplierName} <Status group="supplier" value={b.supplierState} /></li>)}</ul>
      ) : (
        <>
          <ul className="plain">
            {(suppliers.data ?? []).map((s) => {
              const ok = s.state === 'approved' || s.state === 'active';
              return (
                <li key={s.id} title={ok ? undefined : t('rfq.ineligible')}>
                  <label className="check"><input type="checkbox" disabled={!ok} checked={picked.has(s.id)} onChange={() => toggle(s.id)} /> {s.name} <Status group="supplier" value={s.state} /></label>
                </li>
              );
            })}
          </ul>
          <ErrorBox error={save.error} />
          <button className="btn btn-sm" onClick={() => save.mutate()} disabled={save.isPending}>{t('rfq.saveBidList')}</button>
        </>
      )}
    </div>
  );
}

function ApprovalCard({ a, kind }: { a?: Approval; kind: string }) {
  const { t, i18n } = useTranslation();
  if (!a) return null;
  return (
    <div className="card">
      <h2>{t(`approvals.kind.${kind}`)}</h2>
      <p><Status group="approval" value={a.status} /> {a.escalated && <Badge kind="danger">{t('approvals.escalated')}</Badge>}</p>
      <p className="muted">{t('approvals.due')}: {fmtDate(a.dueAt, i18n.language)}</p>
      {a.comment && <p>{a.comment}</p>}
    </div>
  );
}

function VersionsList({ quote }: { quote: QuoteSummary }) {
  const { t, i18n } = useTranslation();
  const q = useQuery({ queryKey: ['versions', quote.id], queryFn: () => api<VersionSummary[]>(`/quotes/${quote.id}/versions`) });
  return (
    <table className="table sub">
      <thead><tr><th>#</th><th>{t('common.round')}</th><th>{t('common.date')}</th><th>{t('common.file')}</th><th>{t('common.status')}</th></tr></thead>
      <tbody>
        {(q.data ?? []).map((v) => (
          <tr key={v.id}>
            <td>v{v.versionNo}</td><td>{v.round}</td><td>{fmtDate(v.submittedAt, i18n.language)}</td>
            <td><button className="link" onClick={() => void download(`/files/${v.fileId}`, v.fileName)}>{v.fileName}</button></td>
            <td><Status group="extraction" value={v.extraction.status} /> <Status group="review" value={v.review.status} /></td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function QuotesTab({ rfqId }: { rfqId: string }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState<string | null>(null);
  const q = useQuery({ queryKey: ['quotes', rfqId], queryFn: () => api<QuoteSummary[]>(`/rfqs/${rfqId}/quotes`), refetchInterval: 10_000 });
  return (
    <table className="table">
      <thead><tr><th>{t('common.supplier')}</th><th>{t('common.status')}</th><th>{t('common.version')}</th><th>{t('compare.review')}</th><th /></tr></thead>
      <tbody>
        {(q.data ?? []).map((s) => (
          <Fragment key={s.id}>
            <tr>
              <td>{s.supplierName}</td>
              <td><Status group="quote" value={s.status} /></td>
              <td>{s.latestVersionNo ? <>v{s.latestVersionNo} {s.latestVersion && <Status group="extraction" value={s.latestVersion.extraction.status} />}</> : '—'}</td>
              <td>{s.latestVersion && <Status group="review" value={s.latestVersion.review.status} />}</td>
              <td>{s.latestVersionNo > 0 && <button className="link" aria-expanded={open === s.id} onClick={() => setOpen(open === s.id ? null : s.id)}>{t('rfq.versions')}</button>}</td>
            </tr>
            {open === s.id && <tr><td colSpan={5}><VersionsList quote={s} /></td></tr>}
          </Fragment>
        ))}
      </tbody>
    </table>
  );
}

function ActivityTab({ rfqId }: { rfqId: string }) {
  const { t, i18n } = useTranslation();
  const q = useQuery({ queryKey: ['audit-rfq', rfqId], queryFn: () => api<AuditEntry[]>(`/rfqs/${rfqId}/audit`) });
  return (
    <table className="table">
      <thead><tr><th>#</th><th>{t('common.date')}</th><th>{t('audit.actor')}</th><th>{t('audit.action')}</th><th>{t('audit.change')}</th></tr></thead>
      <tbody>
        {(q.data ?? []).map((e) => (
          <tr key={e.seq}><td>{e.seq}</td><td>{fmtDate(e.at, i18n.language)}</td><td>{e.actor.type === 'system' ? t('audit.system') : e.actor.role}</td><td>{e.action}</td><td>{e.from && e.to ? `${e.from} → ${e.to}` : ''}</td></tr>
        ))}
      </tbody>
    </table>
  );
}

function ViewerTab({ rfq, role }: { rfq: Rfq; role: 'buyer' | 'manager' }) {
  const { t } = useTranslation();
  const [sid, setSid] = useState(rfq.bidList[0]?.supplierId);
  const live = ['sent', 'closed', 'award_pending', 'awarded'].includes(rfq.status);
  if (!rfq.parts[0]) return null;
  return (
    <div>
      {!live && <p className="muted">{t('viewer.notLive')}</p>}
      <div role="tablist" aria-label={t('viewer.threads')} className="tabs sub">
        {rfq.bidList.map((b) => (
          <button key={b.supplierId} role="tab" aria-selected={sid === b.supplierId} className={sid === b.supplierId ? 'active' : ''} onClick={() => setSid(b.supplierId)}>{b.supplierName}</button>
        ))}
      </div>
      {sid && (
        <Suspense fallback={<p role="status" className="muted">{t('viewer.loading')}</p>}>
          <Viewer key={sid} rfqId={rfq.id} partId={rfq.parts[0].partId} supplierId={sid} role={role} readOnly={!live} />
        </Suspense>
      )}
    </div>
  );
}

export default function RfqDetail({ tab }: { tab: 'quotes' | 'compare' | 'viewer' | 'activity' }) {
  const { id = '' } = useParams();
  const { t } = useTranslation();
  const { user } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  useRfqRoom(id);
  const [dlg, setDlg] = useState<null | 'edit' | 'send' | 'round' | 'cancel' | 'award'>(null);
  const [reason, setReason] = useState('');
  const q = useQuery({ queryKey: ['rfq', id], queryFn: () => api<Rfq>(`/rfqs/${id}`), refetchInterval: 10_000 });
  const cmp = useQuery({ queryKey: ['comparison', id], queryFn: () => api<Comparison>(`/rfqs/${id}/comparison`), enabled: dlg === 'award' });
  const act = useMutation({
    mutationFn: (a: { path: string; body?: unknown }) => api(`/rfqs/${id}/${a.path}`, { method: 'POST', body: a.body ?? {} }),
    onSuccess: () => { setDlg(null); void qc.invalidateQueries(); },
    onError: (e) => { setDlg(null); toast(errorText(t, e), true); },
  });
  const rfq = q.data;
  if (q.error) return <ErrorBox error={q.error} />;
  if (!rfq) return <p role="status" className="muted">{t('common.loading')}</p>;
  const buyer = user?.role === 'buyer';
  const tabs = [['', t('rfq.tabs.quotes')], ['compare', t('rfq.tabs.compare')], ['viewer', t('rfq.tabs.viewer')], ['activity', t('rfq.tabs.activity')]] as const;
  return (
    <section>
      <div className="page-head">
        <Link to="/rfqs" className="link">← {t('nav.rfqs')}</Link>
      </div>
      <div className="rfq-head">
        <div>
          <h1>{rfq.number} — {rfq.title}</h1>
          <p className="muted">
            <Status group="rfq" value={rfq.status} /> · {t('common.round')} {rfq.round} · {rfq.parts.map((p) => `${p.partNumber} rev ${p.revision}`).join(', ')} · {t('common.quantity')} {rfq.quantity.toLocaleString()} · {rfq.currency} ·{' '}
            {t('common.deadline')}: {['sent', 'closed'].includes(rfq.status) ? <Countdown deadlineAt={rfq.deadlineAt} /> : fmtDate(rfq.deadlineAt, 'en')}
          </p>
        </div>
        {buyer && (
          <div className="actions">
            {rfq.status === 'draft' && <button className="btn" onClick={() => setDlg('edit')}>{t('rfq.edit')}</button>}
            {rfq.status === 'draft' && <button className="btn btn-primary" disabled={act.isPending || rfq.bidList.length === 0} onClick={() => act.mutate({ path: 'submit-bid-list' })}>{t('rfq.submitBidList')}</button>}
            {rfq.status === 'approved' && <button className="btn btn-primary" onClick={() => setDlg('send')}>{t('rfq.send')}</button>}
            {rfq.status === 'closed' && <button className="btn" onClick={() => setDlg('round')}>{t('rfq.newRound')}</button>}
            {rfq.status === 'closed' && <button className="btn btn-primary" onClick={() => setDlg('award')}>{t('rfq.recommendAward')}</button>}
            {['draft', 'pending_bidlist_approval', 'approved', 'sent'].includes(rfq.status) && <button className="btn btn-danger" onClick={() => setDlg('cancel')}>{t('rfq.cancel')}</button>}
          </div>
        )}
      </div>
      <div className="grid-2">
        <BidList key={rfq.bidList.map((b) => b.supplierId).join()} rfq={rfq} editable={buyer && rfq.status === 'draft'} />
        <ApprovalCard a={rfq.bidListApproval} kind="bidlist" />
        {rfq.award && (
          <div className="card">
            <h2>{t('approvals.kind.award')}</h2>
            <p><Status group="approval" value={rfq.award.status} /></p>
            <ul className="plain">{rfq.award.splits.map((s) => <li key={s.supplierId}>{s.supplierName}: {s.sharePct}%</li>)}</ul>
          </div>
        )}
      </div>
      <nav className="tabs" aria-label={t('rfq.tabs.label')}>
        {tabs.map(([to, label]) => <NavLink key={to} to={to ? `/rfqs/${id}/${to}` : `/rfqs/${id}`} end onMouseEnter={to === 'viewer' ? () => void import('../viewer/ViewerWithComments') : undefined}>{label}</NavLink>)}
      </nav>
      <div className="tab-body">
        {tab === 'quotes' && <QuotesTab rfqId={id} />}
        {tab === 'compare' && <Compare rfqId={id} status={rfq.status} />}
        {tab === 'viewer' && user && user.role !== 'supplier' && <ViewerTab rfq={rfq} role={user.role} />}
        {tab === 'activity' && <ActivityTab rfqId={id} />}
      </div>

      {dlg === 'edit' && <EditDialog rfq={rfq} onClose={() => setDlg(null)} />}
      {dlg === 'round' && <RoundDialog rfq={rfq} onClose={() => setDlg(null)} />}
      {dlg === 'award' && cmp.data && <AwardDialog rfqId={id} rows={cmp.data.rows} onClose={() => setDlg(null)} />}
      {dlg === 'send' && (
        <Modal title={t('rfq.sendTitle')} onClose={() => setDlg(null)}>
          <p>{t('rfq.sendBody', { count: rfq.bidList.length })}</p>
          <div className="actions"><button className="btn" onClick={() => setDlg(null)}>{t('common.cancel')}</button><button className="btn btn-primary" disabled={act.isPending} onClick={() => act.mutate({ path: 'send' })}>{t('common.confirm')}</button></div>
        </Modal>
      )}
      {dlg === 'cancel' && (
        <Modal title={t('rfq.cancel')} onClose={() => setDlg(null)}>
          <label>{t('rfq.cancelReason')}<input value={reason} onChange={(e) => setReason(e.target.value)} /></label>
          <div className="actions"><button className="btn" onClick={() => setDlg(null)}>{t('common.cancel')}</button><button className="btn btn-danger" disabled={act.isPending || !reason.trim()} onClick={() => act.mutate({ path: 'cancel', body: { reason } })}>{t('rfq.cancel')}</button></div>
        </Modal>
      )}
    </section>
  );
}
