import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AgGridReact } from 'ag-grid-react';
import type { ColDef } from 'ag-grid-community';
import 'ag-grid-community/styles/ag-grid.css';
import 'ag-grid-community/styles/ag-theme-quartz.css';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useTranslation } from 'react-i18next';
import { api } from '../api/client';
import type { Part, QuoteSummary, Rfq, Supplier } from '../api/types';
import { useAuth } from '../auth';
import { Countdown, ErrorBox, Modal } from '../components/ui';
import { Status } from '../components/Status';
import { useClock } from '../hooks';
import { toLocalInput } from '../format';

const schema = z.object({
  partId: z.string().min(1),
  title: z.string().max(200).optional(),
  quantity: z.coerce.number().int().positive(),
  currency: z.string().regex(/^[A-Z]{3}$/),
  deadline: z.string().min(1),
  supplierIds: z.array(z.string()),
});
type Values = z.infer<typeof schema>;

function NewRfqDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const nav = useNavigate();
  const qc = useQueryClient();
  const clock = useClock();
  const parts = useQuery({ queryKey: ['parts'], queryFn: () => api<Part[]>('/parts') });
  const suppliers = useQuery({ queryKey: ['suppliers', 'all'], queryFn: () => api<Supplier[]>('/suppliers') });
  if (!parts.data || !suppliers.data || !clock.data) return <Modal title={t('rfqs.new')} onClose={onClose}><p role="status">{t('common.loading')}</p></Modal>;
  return <Form parts={parts.data} suppliers={suppliers.data} now={clock.data.now} onClose={onClose} onDone={(id) => { void qc.invalidateQueries({ queryKey: ['rfqs'] }); nav(`/rfqs/${id}`); }} />;
}

function Form({ parts, suppliers, now, onClose, onDone }: { parts: Part[]; suppliers: Supplier[]; now: string; onClose: () => void; onDone: (id: string) => void }) {
  const { t } = useTranslation();
  const eligible = (s: Supplier) => s.state === 'approved' || s.state === 'active';
  const part = parts[0];
  const { register, handleSubmit, watch, formState: { errors } } = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: {
      partId: part?.id ?? '', title: '', quantity: part?.annualVolume ?? 1, currency: 'EUR',
      deadline: toLocalInput(new Date(new Date(now).getTime() + 21 * 86_400_000).toISOString()),
      supplierIds: suppliers.filter(eligible).map((s) => s.id),
    },
  });
  const create = useMutation({
    mutationFn: async (v: Values) => {
      const rfq = await api<Rfq>('/rfqs', { method: 'POST', body: { partId: v.partId, title: v.title || undefined, quantity: v.quantity, currency: v.currency, deadlineAt: new Date(v.deadline).toISOString() } });
      await api(`/rfqs/${rfq.id}/bid-list`, { method: 'PUT', body: { supplierIds: v.supplierIds } });
      await api(`/rfqs/${rfq.id}/submit-bid-list`, { method: 'POST', body: {} });
      return rfq;
    },
    onSuccess: (r) => onDone(r.id),
  });
  const chosen = watch('supplierIds');
  return (
    <Modal title={t('rfqs.new')} onClose={onClose}>
      <form onSubmit={handleSubmit((v) => create.mutate(v))} className="form-grid">
        <label>{t('common.part')}
          <select {...register('partId')}>{parts.map((p) => <option key={p.id} value={p.id}>{p.partNumber} — {p.name}</option>)}</select>
        </label>
        <label>{t('common.title')}<input {...register('title')} /></label>
        <label>{t('common.quantity')}<input type="number" min={1} {...register('quantity')} aria-invalid={!!errors.quantity} /></label>
        <label>{t('common.currency')}<input maxLength={3} {...register('currency', { setValueAs: (v: string) => v.toUpperCase() })} aria-invalid={!!errors.currency} /></label>
        <label>{t('common.deadline')}<input type="datetime-local" {...register('deadline')} aria-invalid={!!errors.deadline} /></label>
        <fieldset>
          <legend>{t('rfq.bidList')}</legend>
          {suppliers.map((s) => (
            <label key={s.id} className="check" title={eligible(s) ? undefined : t('rfq.ineligible')}>
              <input type="checkbox" value={s.id} disabled={!eligible(s)} {...register('supplierIds')} />
              {s.name} <Status group="supplier" value={s.state} />
            </label>
          ))}
          {chosen.length === 0 && <p role="alert" className="error-box">{t('rfq.bidListEmpty')}</p>}
        </fieldset>
        <ErrorBox error={create.error} />
        <div className="actions">
          <button type="button" className="btn" onClick={onClose}>{t('common.cancel')}</button>
          <button className="btn btn-primary" disabled={create.isPending || chosen.length === 0}>{t('rfqs.createSubmit')}</button>
        </div>
      </form>
    </Modal>
  );
}

export default function RfqList() {
  const { t, i18n } = useTranslation();
  const { user } = useAuth();
  const nav = useNavigate();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const rfqs = useQuery({ queryKey: ['rfqs', q], queryFn: () => api<Rfq[]>(`/rfqs${q ? `?q=${encodeURIComponent(q)}` : ''}`), refetchInterval: 10_000 });
  const received = useQuery({
    queryKey: ['quotes-counts', (rfqs.data ?? []).map((r) => r.id).join(',')],
    enabled: (rfqs.data ?? []).length > 0,
    queryFn: async () => {
      const out: Record<string, string> = {};
      await Promise.all((rfqs.data ?? []).filter((r) => r.status !== 'draft' && r.status !== 'pending_bidlist_approval' && r.status !== 'approved').map(async (r) => {
        const qs = await api<QuoteSummary[]>(`/rfqs/${r.id}/quotes`);
        out[r.id] = `${qs.filter((x) => x.latestVersionNo > 0).length}/${qs.length}`;
      }));
      return out;
    },
  });
  const cols = useMemo<ColDef<Rfq>[]>(() => [
    { field: 'number', headerName: t('rfqs.number'), width: 150, cellRenderer: (p: { value: string; data?: Rfq }) => (p.data ? <Link to={`/rfqs/${p.data.id}`}>{p.value}</Link> : null) },
    { field: 'title', headerName: t('common.title'), flex: 1, minWidth: 180 },
    { headerName: t('common.part'), valueGetter: (p) => p.data?.parts.map((x) => x.partNumber).join(', '), width: 130 },
    { field: 'status', headerName: t('common.status'), width: 200, cellRenderer: (p: { value: string }) => <Status group="rfq" value={p.value} /> },
    { field: 'deadlineAt', headerName: t('common.deadline'), width: 200, cellRenderer: (p: { value: string; data?: Rfq }) => (p.data && ['sent', 'closed'].includes(p.data.status) ? <Countdown deadlineAt={p.value} /> : new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium' }).format(new Date(p.value))) },
    { headerName: t('rfqs.quotes'), width: 110, valueGetter: (p) => (p.data ? received.data?.[p.data.id] ?? '—' : '') },
  ], [t, i18n.language, received.data]);
  return (
    <section>
      <div className="page-head">
        <h1>{t('nav.rfqs')}</h1>
        <input type="search" placeholder={t('common.search')} aria-label={t('common.search')} value={q} onChange={(e) => setQ(e.target.value)} />
        <span className="spacer" />
        {user?.role === 'buyer' && <button className="btn btn-primary" onClick={() => setOpen(true)}>{t('rfqs.new')}</button>}
      </div>
      <ErrorBox error={rfqs.error} />
      <div className="ag-theme-quartz grid" style={{ height: 480 }}>
        <AgGridReact<Rfq>
          rowData={rfqs.data ?? []} columnDefs={cols} getRowId={(p) => p.data.id} suppressCellFocus={false}
          onRowClicked={(e) => e.data && nav(`/rfqs/${e.data.id}`)} rowClass="clickable" overlayNoRowsTemplate={t('common.noData')}
        />
      </div>
      {open && <NewRfqDialog onClose={() => setOpen(false)} />}
    </section>
  );
}
