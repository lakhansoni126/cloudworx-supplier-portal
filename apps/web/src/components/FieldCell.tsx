import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type { ReviewField } from '../api/types';
import { effectiveValue, fieldSeverity } from '../flags';
import { fmtMoney } from '../format';

type Props = { field?: ReviewField | null; currency?: string | null; isMoney?: boolean; onAccept?: () => void };

/** Cell renderer for the comparison grid: flagged cells amber/red, corrected cells show the original struck through. */
export function FieldCell({ field, currency, isMoney = true, onAccept }: Props) {
  const { t, i18n } = useTranslation();
  const btn = useRef<HTMLButtonElement>(null);
  // Native listener: AG Grid starts its single-click editor from a native click on the cell and would swallow a React onClick.
  useEffect(() => {
    const el = btn.current;
    if (!el || !onAccept) return;
    const h = (e: MouseEvent) => { e.stopPropagation(); onAccept(); };
    el.addEventListener('click', h);
    return () => el.removeEventListener('click', h);
  }, [onAccept, field]);
  if (!field) return <span className="muted">—</span>;
  const sev = fieldSeverity(field);
  const fmt = (v: unknown) => (isMoney ? fmtMoney(v as number | string | null, currency, i18n.language) : String(v ?? ''));
  const eff = effectiveValue(field);
  const tip = [
    field.reason,
    ...field.flags.map((c) => t(`flags.${c}`, { defaultValue: c })),
    field.confidence < 1 ? t('compare.confidence', { pct: Math.round(field.confidence * 100) }) : null,
  ].filter(Boolean).join(' · ');
  return (
    <span className={`fcell ${sev ? `fcell-${sev}` : ''} ${field.corrected ? 'fcell-corrected' : ''}`} title={tip || undefined} data-severity={sev ?? undefined}>
      {field.corrected && <s className="orig" aria-label={t('compare.original')}>{fmt(field.value) || t('compare.empty')}</s>}
      <span className="val">{eff === null || eff === '' ? <em>{t('compare.empty')}</em> : fmt(eff)}</span>
      {sev && onAccept && <button ref={btn} className="link" aria-label={t('compare.accept')}>✓ {t('compare.accept')}</button>}
    </span>
  );
}
