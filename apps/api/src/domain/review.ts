import { config } from '../config';
import type { Correction, ExtractionResult, Field, Flag, QuoteVersionDoc } from '../types';

export type ReviewField = Field & {
  flags: string[]; needsReview: boolean;
  corrected?: { value: Field['value']; action: 'correct' | 'accept'; by: string; at: Date; note?: string };
};
export interface PendingItem { partNumber: string | null; field: string | null }

const key = (partNumber: string | null, field: string) => `${partNumber ?? ''}|${field}`;

/** Part-less lines are addressed by their sheet row ("#7"), so they can be corrected like any other line. */
const lineKey = (partNumber: string | null, row: number) => partNumber ?? `#${row}`;
export const lineKeyOf = (l: { partNumber: string | null; row: number }) => lineKey(l.partNumber, l.row);

/** The line a flag belongs to: its part number, or for part-less flags the row of its cell. */
function flagLine(f: Flag): string | null {
  if (f.partNumber !== null) return f.partNumber;
  const row = /(\d+)$/.exec(f.cell ?? '')?.[1];
  return row ? `#${row}` : null;
}

/** Last correction for a (partNumber, field) wins; all stay stored. */
function lastCorrections(corrections: Correction[]) {
  const m = new Map<string, Correction>();
  for (const c of corrections) m.set(key(c.partNumber, c.field), c);
  return m;
}

/** `line` null = the currency field (document level). */
function flagsFor(flags: Flag[], line: string | null, field: string): Flag[] {
  return flags.filter((f) => f.field === field && (line === null ? true : flagLine(f) === line));
}

export function reviewField(f: Field, line: string | null, result: ExtractionResult, corrections: Map<string, Correction>): ReviewField {
  const fl = flagsFor(result.flags, line, f.field);
  const c = corrections.get(key(line, f.field));
  const needsReview = f.confidence < config.reviewThreshold || fl.some((x) => x.severity !== 'info');
  return {
    ...f, flags: fl.map((x) => x.code), needsReview,
    ...(c ? { corrected: { value: c.value, action: c.action, by: c.by.toHexString(), at: c.at, ...(c.note ? { note: c.note } : {}) } } : {}),
  };
}

export interface ReviewView {
  currency: ReviewField | null;
  lines: { partNumber: string; row: number; fields: ReviewField[] }[];
  pending: PendingItem[];
}

export function buildReview(v: QuoteVersionDoc): ReviewView {
  const r = v.result;
  if (!r) return { currency: null, lines: [], pending: [] };
  const corr = lastCorrections(v.corrections);
  const currency = reviewField(r.currency, null, r, corr);
  const lines = r.lines.map((l) => ({ partNumber: lineKey(l.partNumber, l.row), row: l.row, fields: l.fields.map((f) => reviewField(f, lineKey(l.partNumber, l.row), r, corr)) }));
  const pending: PendingItem[] = [];
  if (currency.needsReview && !currency.corrected) pending.push({ partNumber: null, field: 'currency' });
  for (const l of lines) for (const f of l.fields) if (f.needsReview && !f.corrected) pending.push({ partNumber: l.partNumber, field: f.field });
  // An error that lands on no line field (HEADER_NOT_FOUND, PART_NOT_FOUND, COLUMN_NOT_FOUND ...) cannot be fixed in place: only a new upload helps.
  for (const f of r.flags) {
    if (f.severity !== 'error' || f.field === 'currency') continue;
    if (!lines.some((l) => l.partNumber === flagLine(f) && l.fields.some((x) => x.field === f.field))) pending.push({ partNumber: f.partNumber, field: null });
  }
  return { currency, lines, pending };
}

export const effective = (f: ReviewField | undefined) => (f ? f.corrected?.value ?? f.value : null);

/** Effective total/currency of the line for `partNumber` (the first line only when the RFQ part is unknown). */
export function computeTotals(v: QuoteVersionDoc, partNumber?: string): { totalUnitPrice: number | null; currency: string | null } | undefined {
  if (!v.result) return undefined;
  const rv = buildReview(v);
  const line = partNumber ? rv.lines.find((l) => l.partNumber === partNumber) : rv.lines[0];
  const total = effective(line?.fields.find((f) => f.field === 'totalUnitPrice'));
  const cur = effective(rv.currency ?? undefined);
  return { totalUnitPrice: typeof total === 'number' ? total : null, currency: typeof cur === 'string' ? cur : null };
}

/** Fields stored on the version so list endpoints never load `result`. */
export const reviewSummary = (v: QuoteVersionDoc) => {
  const pendingCount = buildReview(v).pending.length;
  return { pendingCount, needsReview: pendingCount > 0 };
};
