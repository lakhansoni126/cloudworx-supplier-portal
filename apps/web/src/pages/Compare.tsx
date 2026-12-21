import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AgGridReact } from 'ag-grid-react';
import type { CellValueChangedEvent, ColDef } from 'ag-grid-community';
import 'ag-grid-community/styles/ag-grid.css';
import 'ag-grid-community/styles/ag-theme-quartz.css';
import { useTranslation } from 'react-i18next';
import { api, ApiError } from '../api/client';
import type { Comparison, ComparisonRow, QuoteVersion, ReviewField } from '../api/types';
import { useAuth } from '../auth';
import { FieldCell } from '../components/FieldCell';
import { Status } from '../components/Status';
import { ErrorBox, useToast, errorText } from '../components/ui';
import { effectiveValue, fieldSeverity } from '../flags';
import { AwardDialog } from './AwardDialog';

const NON_MONEY = new Set(['partNumber', 'partName']);

export default function Compare({ rfqId, status }: { rfqId: string; status: string }) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  const [awardOpen, setAwardOpen] = useState(false);
  const q = useQuery({ queryKey: ['comparison', rfqId], queryFn: () => api<Comparison>(`/rfqs/${rfqId}/comparison`), refetchInterval: 10_000 });
  const partNumber = q.data?.rfq.parts[0]?.partNumber ?? null;
  const isBuyer = user?.role === 'buyer';

  const patch = useMutation({
    mutationFn: (a: { versionId: string; partNumber: string | null; field: string; action: 'correct' | 'accept'; value?: number | string }) =>
      api<QuoteVersion>(`/quote-versions/${a.versionId}/fields`, { method: 'PATCH', body: { partNumber: a.partNumber, field: a.field, action: a.action, value: a.value } }),
    onSettled: () => qc.invalidateQueries({ queryKey: ['comparison', rfqId] }),
    onError: (e) => toast(errorText(t, e), true),
  });
  const confirm = useMutation({
    mutationFn: (versionId: string) => api<QuoteVersion>(`/quote-versions/${versionId}/confirm`, { method: 'POST', body: {} }),
    onSuccess: () => { toast(t('compare.confirmed')); void qc.invalidateQueries({ queryKey: ['comparison', rfqId] }); },
    onError: (e) => {
      const pending = e instanceof ApiError && Array.isArray(e.details?.pending) ? (e.details.pending as { field: string }[]).map((p) => p.field).join(', ') : '';
      toast(`${errorText(t, e)}${pending ? `: ${pending}` : ''}`, true);
    },
  });

  const cols = useMemo<ColDef<ComparisonRow>[]>(() => {
    const canEdit = (r: ComparisonRow | undefined, f: ReviewField | null | undefined) =>
      isBuyer && !!r?.versionId && r.reviewStatus !== 'confirmed' && r.extractionStatus === 'done' && !!f && (f.needsReview || !!f.corrected);
    const fieldCol = (name: string, isCurrency: boolean): ColDef<ComparisonRow> => {
      const get = (r?: ComparisonRow) => (isCurrency ? r?.currency : r?.fields[name]) ?? null;
      return {
        colId: name,
        headerName: t(`fields.${name}`, { defaultValue: name }),
        minWidth: 130,
        editable: (p) => canEdit(p.data, get(p.data)),
        valueGetter: (p) => effectiveValue(get(p.data)),
        valueSetter: () => true, // server is the source of truth; refetch follows the PATCH
        cellClassRules: {
          'cell-error': (p) => fieldSeverity(get(p.data)) === 'error',
          'cell-warning': (p) => fieldSeverity(get(p.data)) === 'warning',
        },
        cellRenderer: (p: { data?: ComparisonRow }) => {
          const f = get(p.data);
          return (
            <FieldCell
              field={f} currency={p.data?.currency ? String(effectiveValue(p.data.currency)) : q.data?.rfq.currency} isMoney={!isCurrency && !NON_MONEY.has(name)}
              onAccept={canEdit(p.data, f) && p.data?.versionId ? () => patch.mutate({ versionId: p.data!.versionId!, partNumber: isCurrency ? null : partNumber, field: name, action: 'accept' }) : undefined}
            />
          );
        },
      };
    };
    return [
      { colId: 'supplier', headerName: t('common.supplier'), field: 'supplierName', pinned: 'left', width: 170 },
      { colId: 'version', headerName: t('common.version'), width: 120, valueGetter: (p) => (p.data?.versionNo ? `v${p.data.versionNo}` : '—'), cellRenderer: (p: { data?: ComparisonRow; value: string }) => (
        <span>{p.value} {p.data?.extractionStatus && <Status group="extraction" value={p.data.extractionStatus} />}</span>
      ) },
      fieldCol('currency', true),
      ...(q.data?.fields ?? []).filter((f) => f !== 'partNumber' && f !== 'currency').map((f) => fieldCol(f, false)),
      {
        colId: 'review', headerName: t('compare.review'), width: 330, pinned: 'right',
        cellRenderer: (p: { data?: ComparisonRow }) => {
          const r = p.data;
          if (!r?.versionId) return <Status group="quote" value={r?.quoteStatus ?? 'invited'} />;
          return (
            <span>
              <Status group="review" value={r.reviewStatus ?? 'pending'} />{' '}
              {isBuyer && r.reviewStatus !== 'confirmed' && r.extractionStatus === 'done' && (
                <button className="btn btn-sm" onClick={() => confirm.mutate(r.versionId!)} disabled={confirm.isPending}>{t('compare.confirmVersion')}</button>
              )}
            </span>
          );
        },
      },
    ];
  }, [t, q.data, isBuyer, partNumber, patch, confirm]);

  const onEdit = (e: CellValueChangedEvent<ComparisonRow>) => {
    const r = e.data;
    if (!r.versionId || e.newValue === null || e.newValue === '' || e.newValue === e.oldValue) return;
    const isCurrency = e.column.getColId() === 'currency';
    const value = isCurrency ? String(e.newValue).toUpperCase() : Number(String(e.newValue).replace(',', '.'));
    if (!isCurrency && Number.isNaN(value)) { toast(t('compare.notNumber'), true); void qc.invalidateQueries({ queryKey: ['comparison', rfqId] }); return; }
    patch.mutate({ versionId: r.versionId, partNumber: isCurrency ? null : partNumber, field: e.column.getColId(), action: 'correct', value });
  };

  const canAward = isBuyer && status === 'closed';
  return (
    <section>
      <div className="page-head">
        <p className="muted legend">
          <span className="swatch cell-error" /> {t('compare.legendError')} <span className="swatch cell-warning" /> {t('compare.legendWarning')} <span className="swatch fcell-corrected" /> {t('compare.legendCorrected')}
        </p>
        <span className="spacer" />
        {canAward && <button className="btn btn-primary" onClick={() => setAwardOpen(true)}>{t('rfq.recommendAward')}</button>}
      </div>
      <ErrorBox error={q.error ?? patch.error} />
      {isBuyer && <p className="muted">{t('compare.editHint')}</p>}
      <div className="ag-theme-quartz grid" style={{ height: 320 }}>
        <AgGridReact<ComparisonRow>
          rowData={q.data?.rows ?? []} columnDefs={cols} getRowId={(p) => p.data.supplierId + (p.data.quoteId ?? '')}
          onCellValueChanged={onEdit} singleClickEdit stopEditingWhenCellsLoseFocus overlayNoRowsTemplate={t('common.noData')} rowHeight={48}
        />
      </div>
      {awardOpen && q.data && <AwardDialog rfqId={rfqId} rows={q.data.rows} onClose={() => setAwardOpen(false)} />}
    </section>
  );
}
