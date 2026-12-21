import type { ReviewField } from './api/types';

export type Severity = 'error' | 'warning' | 'info';

// Severity of each docs-service flag code (CONTRACTS §4.3)
const SEVERITY: Record<string, Severity> = {
  UNREADABLE_FILE: 'error', UNSUPPORTED_FORMAT: 'error', HEADER_NOT_FOUND: 'error', COLUMN_NOT_FOUND: 'error',
  MISSING_VALUE: 'error', NON_NUMERIC_VALUE: 'error', TOTAL_MISMATCH: 'error', CURRENCY_MISMATCH: 'error',
  CURRENCY_INCONSISTENT: 'error', PART_NOT_FOUND: 'error',
  VALUE_PARSED_FROM_TEXT: 'warning', FORMULA_NOT_EVALUATED: 'warning', NEGATIVE_VALUE: 'warning',
  TOTAL_UNVERIFIABLE: 'warning', CURRENCY_NOT_FOUND: 'warning', UNKNOWN_PART: 'warning', DUPLICATE_PART: 'warning',
  COLUMN_RENAMED: 'info',
};

export const severityOf = (code: string): Severity => SEVERITY[code] ?? 'warning';

/** Worst severity on a field; a low-confidence field without flags is a warning. Resolved (corrected) fields have none. */
export function fieldSeverity(f: ReviewField | null | undefined): Severity | null {
  if (!f || f.corrected) return null;
  const s = f.flags.map(severityOf);
  if (s.includes('error')) return 'error';
  if (s.includes('warning')) return 'warning';
  return f.needsReview ? 'warning' : null;
}

export const effectiveValue = (f: ReviewField | null | undefined) => (f?.corrected ? f.corrected.value : f?.value ?? null);
