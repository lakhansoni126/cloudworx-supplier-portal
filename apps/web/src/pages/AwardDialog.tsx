import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../api/client';
import type { ComparisonRow } from '../api/types';
import { ErrorBox, Modal, useToast } from '../components/ui';

export const awardSchema = z.object({
  shares: z.record(z.coerce.number().min(0).max(100)),
  rationale: z.string().trim().min(3).max(2000),
}).superRefine((v, ctx) => {
  const picked = Object.values(v.shares).filter((n) => n > 0);
  if (picked.length < 1 || picked.length > 2) ctx.addIssue({ code: 'custom', path: ['shares'], message: 'count' });
  else if (Math.round(picked.reduce((a, b) => a + b, 0) * 100) !== 10000) ctx.addIssue({ code: 'custom', path: ['shares'], message: 'sum' });
});
type Values = z.infer<typeof awardSchema>;

export function AwardDialog({ rfqId, rows, onClose }: { rfqId: string; rows: ComparisonRow[]; onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const toast = useToast();
  const confirmed = rows.filter((r) => r.reviewStatus === 'confirmed');
  const { register, handleSubmit, formState: { errors } } = useForm<Values>({
    resolver: zodResolver(awardSchema),
    defaultValues: { shares: Object.fromEntries(confirmed.map((r) => [r.supplierId, 0])), rationale: '' },
  });
  const award = useMutation({
    mutationFn: (v: Values) =>
      api(`/rfqs/${rfqId}/award`, {
        method: 'POST',
        body: { rationale: v.rationale, splits: Object.entries(v.shares).filter(([, n]) => n > 0).map(([supplierId, sharePct]) => ({ supplierId, sharePct })) },
      }),
    onSuccess: () => { toast(t('award.submitted')); void qc.invalidateQueries(); onClose(); },
  });
  return (
    <Modal title={t('award.title')} onClose={onClose}>
      <form className="form-grid" onSubmit={handleSubmit((v) => award.mutate(v))}>
        {confirmed.length === 0 && <p className="muted">{t('award.noneConfirmed')}</p>}
        {confirmed.map((r) => (
          <label key={r.supplierId}>{r.supplierName} (%)
            <input type="number" min={0} max={100} step="any" {...register(`shares.${r.supplierId}`)} />
          </label>
        ))}
        {errors.shares && <p role="alert" className="error-box">{t('award.sharesInvalid')}</p>}
        <label>{t('award.rationale')}<textarea rows={3} {...register('rationale')} aria-invalid={!!errors.rationale} /></label>
        {errors.rationale && <p role="alert" className="error-box">{t('validation.required')}</p>}
        <ErrorBox error={award.error} />
        <div className="actions">
          <button type="button" className="btn" onClick={onClose}>{t('common.cancel')}</button>
          <button className="btn btn-primary" disabled={award.isPending || confirmed.length === 0}>{t('award.submit')}</button>
        </div>
      </form>
    </Modal>
  );
}
