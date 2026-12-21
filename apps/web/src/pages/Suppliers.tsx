import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useTranslation } from 'react-i18next';
import { api } from '../api/client';
import type { Supplier, SupplierState } from '../api/types';
import { useAuth } from '../auth';
import { ErrorBox, Modal, useToast, errorText } from '../components/ui';
import { Status } from '../components/Status';

const blockSchema = z.object({ reason: z.string().trim().min(3).max(500) });

function BlockDialog({ s, onClose }: { s: Supplier; onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { register, handleSubmit, formState: { errors } } = useForm<z.infer<typeof blockSchema>>({ resolver: zodResolver(blockSchema) });
  const m = useMutation({
    mutationFn: (v: { reason: string }) => api(`/suppliers/${s.id}/transitions`, { method: 'POST', body: { to: 'blocked', reason: v.reason } }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['suppliers'] }); onClose(); },
  });
  return (
    <Modal title={t('suppliers.blockTitle', { name: s.name })} onClose={onClose}>
      <form className="form-grid" onSubmit={handleSubmit((v) => m.mutate(v))}>
        <label>{t('suppliers.reason')}<input {...register('reason')} aria-invalid={!!errors.reason} /></label>
        {errors.reason && <p role="alert" className="error-box">{t('validation.required')}</p>}
        <ErrorBox error={m.error} />
        <div className="actions"><button type="button" className="btn" onClick={onClose}>{t('common.cancel')}</button><button className="btn btn-danger" disabled={m.isPending}>{t('suppliers.block')}</button></div>
      </form>
    </Modal>
  );
}

export default function Suppliers() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  const [blocking, setBlocking] = useState<Supplier | null>(null);
  const q = useQuery({ queryKey: ['suppliers', 'all'], queryFn: () => api<Supplier[]>('/suppliers') });
  const move = useMutation({
    mutationFn: (a: { id: string; to: SupplierState }) => api(`/suppliers/${a.id}/transitions`, { method: 'POST', body: { to: a.to } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['suppliers'] }),
    onError: (e) => toast(errorText(t, e), true),
  });
  const manager = user?.role === 'manager';
  return (
    <section>
      <div className="page-head"><h1>{t('nav.suppliers')}</h1></div>
      <ErrorBox error={q.error} />
      <table className="table">
        <thead><tr><th>{t('common.supplier')}</th><th>{t('suppliers.country')}</th><th>{t('common.status')}</th><th>{t('suppliers.sites')}</th><th>{t('suppliers.commodities')}</th>{manager && <th />}</tr></thead>
        <tbody>
          {(q.data ?? []).map((s) => (
            <tr key={s.id}>
              <td>{s.name}</td><td>{s.country}</td><td><Status group="supplier" value={s.state} /></td>
              <td>{s.sites.map((x) => <div key={x.siteId}>{x.name}, {x.city} <code>{x.supplierCode ?? t('suppliers.noCode')}</code></div>)}</td>
              <td>{s.commodities.join(', ')}</td>
              {manager && (
                <td className="actions">
                  {s.state === 'candidate' && <button className="btn btn-sm btn-primary" onClick={() => move.mutate({ id: s.id, to: 'approved' })} disabled={move.isPending}>{t('suppliers.approve')}</button>}
                  {s.state !== 'blocked' && <button className="btn btn-sm btn-danger" onClick={() => setBlocking(s)}>{t('suppliers.block')}</button>}
                  {s.state === 'blocked' && s.stateBeforeBlock && <button className="btn btn-sm" onClick={() => move.mutate({ id: s.id, to: s.stateBeforeBlock! })} disabled={move.isPending}>{t('suppliers.unblock')}</button>}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
      {blocking && <BlockDialog s={blocking} onClose={() => setBlocking(null)} />}
    </section>
  );
}
