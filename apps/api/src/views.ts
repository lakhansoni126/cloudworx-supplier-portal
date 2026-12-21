import { ObjectId } from 'mongodb';
import { cols } from './db';
import { buildReview } from './domain/review';
import type { ApprovalDoc, AwardDoc, PartDoc, QuoteDoc, QuoteVersionDoc, RfqDoc, SupplierDoc, UserDoc } from './types';
import { clock } from './clock';
import { SENT_PLUS } from './types';

/** Deep copy: ObjectId -> hex string, `_id` -> `id`, passwordHash dropped. */
export function dto(v: unknown): unknown {
  if (v instanceof ObjectId) return v.toHexString();
  if (v instanceof Date || v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map(dto);
  const out: Record<string, unknown> = {};
  for (const [k, val] of Object.entries(v)) {
    if (k === 'passwordHash' || val === undefined) continue;
    out[k === '_id' ? 'id' : k] = dto(val);
  }
  return out;
}

export const userView = (u: UserDoc) => dto({ _id: u._id, email: u.email, name: u.name, role: u.role, supplierId: u.supplierId, locale: u.locale });
export const supplierView = (s: SupplierDoc) =>
  dto({ _id: s._id, name: s.name, country: s.country, state: s.state, stateBeforeBlock: s.stateBeforeBlock, sites: s.sites, commodities: s.commodities, blockedReason: s.blockedReason });
export const partView = (p: PartDoc) => ({ ...(dto(p) as object), modelUrl: `/api/parts/${p._id.toHexString()}/model` });
export const approvalView = (a: ApprovalDoc) => dto(a);

/** Suppliers see totals of the raw extraction only: totals from the buyer's corrections stay internal. */
export function versionSummary(v: QuoteVersionDoc, redact: boolean) {
  const totals = redact ? v.rawTotals : v.totals;
  return {
    id: v._id.toHexString(), versionNo: v.versionNo, round: v.round, fileId: v.fileId.toHexString(), fileName: v.fileName, submittedAt: v.submittedAt,
    extraction: { status: v.extraction.status, attempts: v.extraction.attempts, ...(v.extraction.lastError ? { lastError: v.extraction.lastError } : {}) },
    review: { status: v.review.status },
    ...(v.needsReview !== undefined ? { needsReview: v.needsReview, pendingCount: v.pendingCount } : {}),
    ...(totals ? { totals } : {}),
  };
}

/** Full version; suppliers get it without corrections/`corrected` (the buyer's review is internal). */
export function versionView(v: QuoteVersionDoc, redact: boolean) {
  const rv = buildReview(v);
  const strip = <T extends { corrected?: unknown }>(f: T) => {
    const { corrected, ...rest } = f;
    void corrected;
    return rest;
  };
  return {
    ...versionSummary(v, redact),
    currency: rv.currency && (redact ? strip(rv.currency) : rv.currency),
    lines: rv.lines.map((l) => ({ ...l, fields: redact ? l.fields.map(strip) : l.fields })),
    flags: v.result?.flags ?? [],
    columnMap: v.result?.columnMap ?? [],
    ...(redact ? {} : { corrections: dto(v.corrections) }),
  };
}

const nameOf = (sups: SupplierDoc[], id: ObjectId) => sups.find((s) => s._id.equals(id))?.name ?? '';
const awardOut = (a: AwardDoc, sups: SupplierDoc[]) => ({
  id: a._id.toHexString(), rfqId: a.rfqId.toHexString(), round: a.round, rationale: a.rationale, status: a.status, approvalId: a.approvalId.toHexString(),
  splits: a.splits.map((s) => ({ supplierId: s.supplierId.toHexString(), supplierName: nameOf(sups, s.supplierId), sharePct: s.sharePct, quoteVersionId: s.quoteVersionId.toHexString() })),
});
export async function awardView(a: AwardDoc) {
  return awardOut(a, await cols.suppliers.find({ _id: { $in: a.splits.map((s) => s.supplierId) } }, { projection: { name: 1 } }).toArray());
}

/** hex-keyed lookup: ObjectId.equals in a per-row .find() was O(n^2) on 100-row lists. */
const byHex = <T extends { _id: ObjectId }>(xs: T[]) => new Map(xs.map((x) => [x._id.toHexString(), x]));

/** Batch: one query per related collection, never per row. */
export async function quoteSummaries(qs: QuoteDoc[], redact: boolean) {
  const [sups, vers] = await Promise.all([
    cols.suppliers.find({ _id: { $in: qs.map((q) => q.supplierId) } }, { projection: { name: 1 } }).toArray(),
    cols.quoteVersions.find({ _id: { $in: qs.flatMap((q) => (q.latestVersionId ? [q.latestVersionId] : [])) } }, { projection: { result: 0, corrections: 0 } }).toArray(),
  ]);
  const verById = byHex(vers);
  const supName = new Map(sups.map((s) => [s._id.toHexString(), s.name]));
  return qs.map((q) => {
    const ver = q.latestVersionId ? verById.get(q.latestVersionId.toHexString()) : undefined;
    return {
      id: q._id.toHexString(), rfqId: q.rfqId.toHexString(), supplierId: q.supplierId.toHexString(), supplierName: supName.get(q.supplierId.toHexString()) ?? '', status: q.status,
      latestVersionNo: q.latestVersionNo, ...(ver ? { latestVersion: versionSummary(ver, redact) } : {}),
    };
  });
}

const rfqBase = (r: RfqDoc) => ({
  id: r._id.toHexString(), number: r.number, title: r.title, quantity: r.quantity, currency: r.currency, deadlineAt: r.deadlineAt, round: r.round, status: r.status,
  parts: r.partsSnapshot.map((p) => ({ partId: p.partId.toHexString(), partNumber: p.partNumber, name: p.name, revision: p.revision })),
  createdAt: r.createdAt, ...(r.sentAt ? { sentAt: r.sentAt } : {}), ...(r.closedAt ? { closedAt: r.closedAt } : {}),
});

export async function rfqViews(rs: RfqDoc[]) {
  const ids = rs.map((r) => r._id);
  const [approvals, awards, counts] = await Promise.all([
    cols.approvals.find({ _id: { $in: rs.flatMap((r) => (r.bidListApprovalId ? [r.bidListApprovalId] : [])) } }).toArray(),
    cols.awards.find({ _id: { $in: rs.flatMap((r) => (r.awardId ? [r.awardId] : [])) } }).toArray(),
    cols.quotes.aggregate<{ _id: ObjectId; total: number; received: number }>([
      { $match: { rfqId: { $in: ids } } },
      { $group: { _id: '$rfqId', total: { $sum: 1 }, received: { $sum: { $cond: [{ $gt: ['$latestVersionNo', 0] }, 1, 0] } } } },
    ]).toArray(),
  ]);
  const sups = await cols.suppliers.find(
    { _id: { $in: [...rs.flatMap((r) => r.bidList.map((b) => b.supplierId)), ...awards.flatMap((a) => a.splits.map((s) => s.supplierId))] } }, { projection: { name: 1, state: 1 } },
  ).toArray();
  const approvalById = byHex(approvals);
  const awardById = byHex(awards);
  const countById = byHex(counts);
  const supById = byHex(sups);
  return rs.map((r) => {
    const approval = r.bidListApprovalId ? approvalById.get(r.bidListApprovalId.toHexString()) : undefined;
    const award = r.awardId ? awardById.get(r.awardId.toHexString()) : undefined;
    const c = countById.get(r._id.toHexString());
    return {
      ...rfqBase(r),
      bidList: r.bidList.map((b) => ({ supplierId: b.supplierId.toHexString(), supplierName: supById.get(b.supplierId.toHexString())?.name ?? '', supplierState: supById.get(b.supplierId.toHexString())?.state ?? 'candidate' })),
      ...(approval ? { bidListApproval: approvalView(approval) } : {}),
      ...(award ? { award: awardOut(award, sups) } : {}),
      quotesReceived: c?.received ?? 0, quotesTotal: c?.total ?? r.bidList.length,
    };
  });
}
export const rfqView = async (r: RfqDoc) => (await rfqViews([r]))[0];

/** Supplier's own view of its invitations: no bid list, other quotes, approvals or awards. */
export async function supplierRfqViews(rs: RfqDoc[], supplierId: ObjectId) {
  const [quotes, sup] = await Promise.all([
    cols.quotes.find({ supplierId, rfqId: { $in: rs.map((r) => r._id) } }).toArray(),
    cols.suppliers.findOne({ _id: supplierId }, { projection: { state: 1 } }),
  ]);
  const summaries = await quoteSummaries(quotes, true);
  const byRfq = new Map(summaries.map((q) => [q.rfqId, q]));
  const now = clock.now();
  return rs.flatMap((r) => {
    const quote = byRfq.get(r._id.toHexString());
    return quote ? [{ ...rfqBase(r), quote, canUpload: r.status === 'sent' && now < r.deadlineAt && sup?.state !== 'blocked' }] : [];
  });
}

/** What a supplier may see of an RFQ: invited and status >= sent. */
export const supplierRfqFilter = (supplierId: ObjectId) => ({ 'bidList.supplierId': supplierId, status: { $in: SENT_PLUS } });
