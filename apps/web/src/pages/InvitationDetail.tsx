import { lazy, Suspense, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api, download, upload } from '../api/client';
import type { QuoteVersion, SupplierRfq, VersionSummary } from '../api/types';
import { Countdown, ErrorBox, useToast, errorText } from '../components/ui';
import { Status } from '../components/Status';
import { fmtDate } from '../format';
import { useRfqRoom } from '../hooks';
import { severityOf } from '../flags';

const Viewer = lazy(() => import('../viewer/ViewerWithComments'));
const MAX_MB = 30;

/** Client-side pre-check mirroring the API limits (R37); the server stays authoritative. */
export function checkFile(file: { name: string; size: number }, allowPdf: boolean): 'FILE_TOO_LARGE' | 'FILE_EMPTY' | 'UNSUPPORTED_MEDIA_TYPE' | null {
  if (file.size > MAX_MB * 1024 * 1024) return 'FILE_TOO_LARGE';
  if (file.size < 1) return 'FILE_EMPTY';
  if (!/\.(xlsx|xlsm)$/i.test(file.name) && !(allowPdf && /\.pdf$/i.test(file.name))) return 'UNSUPPORTED_MEDIA_TYPE';
  return null;
}

function Dropzone({ rfqId, disabledReason }: { rfqId: string; disabledReason: string | null }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [pct, setPct] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const send = async (file: File) => {
    setErr(null);
    const bad = checkFile(file, true);
    if (bad) return setErr(t(`errors.${bad}`));
    const form = new FormData();
    form.append('file', file);
    setPct(0);
    try {
      await upload(`/rfqs/${rfqId}/quote/versions`, form, setPct);
      void qc.invalidateQueries();
    } catch (e) { setErr(errorText(t, e)); } finally { setPct(null); }
  };
  return (
    <div>
      <div
        className={`dropzone ${over ? 'over' : ''} ${disabledReason ? 'disabled' : ''}`}
        onDragOver={(e) => { e.preventDefault(); if (!disabledReason) setOver(true); }} onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); const f = e.dataTransfer.files[0]; if (f && !disabledReason) void send(f); }}
      >
        <p>{disabledReason ?? t('upload.drop')}</p>
        <input ref={input} type="file" hidden accept=".xlsx,.xlsm,.pdf" onChange={(e) => { const f = e.target.files?.[0]; if (f) void send(f); e.target.value = ''; }} aria-label={t('upload.choose')} />
        <button className="btn btn-primary" disabled={!!disabledReason || pct !== null} onClick={() => input.current?.click()}>{t('upload.choose')}</button>
        <p className="muted">{t('upload.limits', { max: MAX_MB })}</p>
      </div>
      {pct !== null && <div role="status"><progress max={100} value={pct} aria-label={t('upload.progress')} /> {pct}%</div>}
      {err && <p role="alert" className="error-box">{err}</p>}
    </div>
  );
}

function Docs({ rfqId, disabled }: { rfqId: string; disabled: boolean }) {
  const { t } = useTranslation();
  const toast = useToast();
  const [kind, setKind] = useState('technical_review');
  const m = useMutation({
    mutationFn: (f: File) => { const form = new FormData(); form.append('file', f); form.append('kind', kind); return upload(`/rfqs/${rfqId}/quote/documents`, form, () => undefined); },
    onSuccess: () => toast(t('upload.docUploaded')),
    onError: (e) => toast(errorText(t, e), true),
  });
  return (
    <div className="card">
      <h2>{t('upload.otherDocs')}</h2>
      <div className="actions left">
        <select aria-label={t('upload.docKind')} value={kind} onChange={(e) => setKind(e.target.value)}>
          {['technical_review', 'logistics', 'quality'].map((k) => <option key={k} value={k}>{t(`upload.kinds.${k}`)}</option>)}
        </select>
        <input type="file" aria-label={t('upload.choose')} disabled={disabled || m.isPending} onChange={(e) => { const f = e.target.files?.[0]; if (f) m.mutate(f); e.target.value = ''; }} />
      </div>
    </div>
  );
}

function Latest({ v }: { v: VersionSummary }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const detail = useQuery({ queryKey: ['version', v.id, v.extraction.status], queryFn: () => api<QuoteVersion>(`/quote-versions/${v.id}`), enabled: v.extraction.status === 'done' || v.extraction.status === 'failed' });
  const retry = useMutation({ mutationFn: () => api(`/quote-versions/${v.id}/retry`, { method: 'POST', body: {} }), onSuccess: () => qc.invalidateQueries() });
  const flags = detail.data?.flags ?? [];
  const count = (s: string) => flags.filter((f) => severityOf(f.code) === s).length;
  return (
    <div className="card" aria-live="polite">
      <h2>{t('invitations.latest')}: v{v.versionNo}</h2>
      <p>
        <Status group="extraction" value={v.extraction.status} />{' '}
        {v.extraction.status === 'queued' && v.extraction.attempts > 0 && <span className="muted">{t('upload.waitingDocs')}</span>}
        {v.extraction.status === 'done' && <Status group="review" value={v.review.status} />}
      </p>
      {v.extraction.status === 'failed' && (
        <>
          <p className="text-danger">{v.extraction.lastError ?? t('upload.failed')}</p>
          <button className="btn btn-sm" onClick={() => retry.mutate()} disabled={retry.isPending}>{t('common.retry')}</button>
          <ErrorBox error={retry.error} />
        </>
      )}
      {flags.length > 0 && (
        <>
          <p>{t('upload.flagsSummary', { errors: count('error'), warnings: count('warning') })}</p>
          <ul className="plain">{flags.filter((f) => f.severity !== 'info').slice(0, 8).map((f, i) => <li key={i} className={`text-${f.severity === 'error' ? 'danger' : 'warn'}`}>{t(`flags.${f.code}`, { defaultValue: f.code })}{f.cell ? ` (${f.cell})` : ''}</li>)}</ul>
        </>
      )}
    </div>
  );
}

export default function InvitationDetail() {
  const { rfqId = '' } = useParams();
  const { t, i18n } = useTranslation();
  useRfqRoom(rfqId);
  const rfq = useQuery({ queryKey: ['rfq', rfqId], queryFn: () => api<SupplierRfq>(`/rfqs/${rfqId}`), refetchInterval: 10_000 });
  const quoteId = rfq.data?.quote.id;
  const versions = useQuery({ queryKey: ['versions', quoteId], queryFn: () => api<VersionSummary[]>(`/quotes/${quoteId}/versions`), enabled: !!quoteId, refetchInterval: 10_000 });
  if (rfq.error) return <ErrorBox error={rfq.error} />;
  const r = rfq.data;
  if (!r) return <p role="status" className="muted">{t('common.loading')}</p>;
  const reason = r.canUpload ? null : r.status === 'sent' ? t('upload.blocked') : t('upload.closed');
  const latest = versions.data?.[0] ?? r.quote.latestVersion;
  return (
    <section>
      <div className="page-head"><Link to="/invitations" className="link">← {t('nav.invitations')}</Link></div>
      <h1>{r.number} — {r.title}</h1>
      <p className="muted">
        <Status group="rfq" value={r.status} /> · {r.parts.map((p) => `${p.partNumber} rev ${p.revision}`).join(', ')} · {t('common.quantity')} {r.quantity.toLocaleString()} · {r.currency} · {t('common.deadline')}: {fmtDate(r.deadlineAt, i18n.language)} (<Countdown deadlineAt={r.deadlineAt} />)
      </p>
      <div className="grid-2">
        <div className="card">
          <h2>{t('upload.title')}</h2>
          <p><button className="link" onClick={() => void download('/templates/cost-breakdown', 'cost_breakdown_template.xlsx')}>{t('upload.template')}</button></p>
          <Dropzone rfqId={rfqId} disabledReason={reason} />
        </div>
        {latest && <Latest key={latest.id} v={latest} />}
      </div>
      <h2>{t('upload.versions')}</h2>
      <table className="table">
        <thead><tr><th>#</th><th>{t('common.round')}</th><th>{t('common.date')}</th><th>{t('common.file')}</th><th>{t('common.status')}</th></tr></thead>
        <tbody>
          {(versions.data ?? []).length === 0 && <tr><td colSpan={5} className="muted">{t('upload.noVersions')}</td></tr>}
          {(versions.data ?? []).map((v) => (
            <tr key={v.id}>
              <td>v{v.versionNo}</td><td>{v.round}</td><td>{fmtDate(v.submittedAt, i18n.language)}</td>
              <td><button className="link" onClick={() => void download(`/files/${v.fileId}`, v.fileName)}>{v.fileName}</button></td>
              <td><Status group="extraction" value={v.extraction.status} /></td>
            </tr>
          ))}
        </tbody>
      </table>
      <Docs rfqId={rfqId} disabled={!r.canUpload} />
      {r.parts[0] && r.quote.supplierId && (
        <>
          <h2>{t('rfq.tabs.viewer')}</h2>
          <Suspense fallback={<p role="status" className="muted">{t('viewer.loading')}</p>}>
            <Viewer rfqId={rfqId} partId={r.parts[0].partId} supplierId={r.quote.supplierId} role="supplier" />
          </Suspense>
        </>
      )}
    </section>
  );
}
