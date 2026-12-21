import { Router, type Request } from 'express';
import { ObjectId } from 'mongodb';
import { z } from 'zod';
import { actorOf, appendAudit, SYSTEM } from '../audit';
import { authenticate, INTERNAL, isSupplier, me, mySupplierId, requireRole } from '../auth';
import { clock } from '../clock';
import { config } from '../config';
import { cols } from '../db';
import { requestApproval } from '../domain/approvals';
import { assertStatus, cancelJobs, enqueueJob, ineligible, moveRfq, oid } from '../domain/common';
import { emitApproval, emitRfqUpdated, emitVersionStatus } from '../domain/events';
import { buildReview } from '../domain/review';
import { ApiError, badRequest, conflict, notFound, unprocessable } from '../errors';
import { notifyUsers, usersOfSuppliers } from '../notify';
import { tx, type Tx } from '../tx';
import { SENT_PLUS, type QuoteDoc, type QuoteVersionDoc, type RfqDoc, type SupplierDoc } from '../types';
import { parse } from '../validate';
import { approvalView, quoteSummaries, rfqView, rfqViews, supplierRfqFilter, supplierRfqViews } from '../views';

export const rfqsRouter = Router();
rfqsRouter.use(authenticate);
const internal = requireRole(...INTERNAL);
const buyer = requireRole('buyer');
const HOUR = 3_600_000;
const pad4 = (n: number) => String(n).padStart(4, '0');
const hex = (id: ObjectId) => id.toHexString();

/** Internal: any RFQ. Supplier: only invited RFQs with status >= sent; anything else is a 404. */
export async function findRfqFor(req: Request, idRaw: unknown): Promise<RfqDoc> {
  const id = oid(idRaw);
  const r = await cols.rfqs.findOne(isSupplier(req) ? { _id: id, ...supplierRfqFilter(mySupplierId(req)) } : { _id: id });
  if (!r) throw notFound('RFQ');
  return r;
}

const getRfq = async (t: Tx, id: ObjectId) => {
  const r = await cols.rfqs.findOne({ _id: id }, { session: t.session });
  if (!r) throw notFound('RFQ');
  return r;
};

const futureDeadline = (d: Date, minMs: number) => {
  if (d.getTime() <= clock.now().getTime() + minMs) throw badRequest(minMs ? 'deadlineAt must be more than 1 hour from now' : 'deadlineAt must be in the future');
};

/** Reminder and close jobs for the current round. */
async function scheduleRound(t: Tx, rfq: Pick<RfqDoc, '_id' | 'round'> & { deadlineAt: Date }) {
  const payload = { rfqId: hex(rfq._id), round: rfq.round };
  const remindAt = new Date(Math.max(clock.now().getTime(), rfq.deadlineAt.getTime() - config.reminderHoursBefore * HOUR));
  await enqueueJob(t, 'rfq.reminder', remindAt, payload, `rfq.reminder:${hex(rfq._id)}:${rfq.round}`);
  await enqueueJob(t, 'rfq.close', rfq.deadlineAt, payload, `rfq.close:${hex(rfq._id)}:${rfq.round}`);
}

rfqsRouter.get('/rfqs', async (req, res) => {
  const q = parse(z.object({ status: z.string().optional(), q: z.string().max(100).optional(), limit: z.coerce.number().int().min(1).max(200).default(100), cursor: z.string().optional() }), req.query);
  const filter: Record<string, unknown> = isSupplier(req) ? supplierRfqFilter(mySupplierId(req)) : {};
  if (q.status) filter.status = isSupplier(req) ? { $in: q.status.split(',').filter((s) => (SENT_PLUS as string[]).includes(s)) } : { $in: q.status.split(',') };
  if (q.q) filter.$or = [{ number: { $regex: q.q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' } }, { title: { $regex: q.q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' } }];
  if (q.cursor) filter._id = { $lt: oid(q.cursor) };
  // ObjectIds are creation-ordered, so _id desc == newest first and is a stable keyset cursor.
  const rows = await cols.rfqs.find(filter).sort({ _id: -1 }).limit(q.limit).toArray();
  if (rows.length === q.limit) res.setHeader('X-Next-Cursor', hex(rows[rows.length - 1]._id));
  res.json(isSupplier(req) ? await supplierRfqViews(rows, mySupplierId(req)) : await rfqViews(rows));
});

rfqsRouter.post('/rfqs', buyer, async (req, res) => {
  const b = parse(z.object({
    partId: z.string(), title: z.string().trim().min(1).max(200).optional(), quantity: z.number().int().positive(),
    currency: z.string().regex(/^[A-Z]{3}$/), deadlineAt: z.coerce.date().optional(),
  }), req.body);
  const deadlineAt = b.deadlineAt ?? new Date(clock.now().getTime() + config.defaultRfqDays * 24 * HOUR);
  futureDeadline(deadlineAt, 0);
  const user = me(req);
  const rfq = await tx(async (t) => {
    const part = await cols.parts.findOne({ _id: oid(b.partId) }, { session: t.session });
    if (!part) throw notFound('Part');
    const c = await cols.counters.findOneAndUpdate({ _id: 'rfqNumber' }, { $inc: { seq: 1 } }, { returnDocument: 'after', upsert: true, session: t.session });
    const now = clock.now();
    const doc: RfqDoc = {
      _id: new ObjectId(), number: `RFQ-${now.getUTCFullYear()}-${pad4(c?.seq ?? 1)}`, title: b.title ?? `RFQ for ${part.name}`, partIds: [part._id],
      partsSnapshot: [{ partId: part._id, partNumber: part.partNumber, name: part.name, revision: part.revision }], quantity: b.quantity, currency: b.currency,
      deadlineAt, round: 1, status: 'draft', bidList: [], buyerId: new ObjectId(user.id), createdAt: now, updatedAt: now,
    };
    await cols.rfqs.insertOne(doc, { session: t.session });
    await appendAudit(t, { actor: actorOf(user), action: 'rfq.created', entity: { type: 'rfq', id: hex(doc._id) }, rfqId: hex(doc._id), to: 'draft', data: { number: doc.number } });
    return doc;
  });
  res.status(201).json(await rfqView(rfq));
});

rfqsRouter.get('/rfqs/:id', async (req, res) => {
  const r = await findRfqFor(req, req.params.id);
  res.json(isSupplier(req) ? (await supplierRfqViews([r], mySupplierId(req)))[0] : await rfqView(r));
});

rfqsRouter.patch('/rfqs/:id', buyer, async (req, res) => {
  const id = oid(req.params.id);
  const b = parse(z.object({ title: z.string().trim().min(1).max(200).optional(), quantity: z.number().int().positive().optional(), currency: z.string().regex(/^[A-Z]{3}$/).optional(), deadlineAt: z.coerce.date().optional() }), req.body);
  if (b.deadlineAt) futureDeadline(b.deadlineAt, 0);
  const rfq = await tx(async (t) => {
    const r = await cols.rfqs.findOneAndUpdate({ _id: id, status: 'draft' }, { $set: { ...b, updatedAt: clock.now() } }, { returnDocument: 'after', session: t.session });
    if (!r) {
      if (!(await getRfq(t, id))) throw notFound('RFQ');
      throw conflict('RFQ fields are editable only in draft');
    }
    await appendAudit(t, { actor: actorOf(me(req)), action: 'rfq.updated', entity: { type: 'rfq', id: hex(id) }, rfqId: hex(id), data: { ...b } });
    return r;
  });
  res.json(await rfqView(rfq));
});

const bidListError = (bad: { supplierId: string; state: string }[]) => unprocessable('SUPPLIER_NOT_ELIGIBLE', 'Only approved or active suppliers may be on a bid list', { ineligible: bad });

rfqsRouter.put('/rfqs/:id/bid-list', buyer, async (req, res) => {
  const id = oid(req.params.id);
  const { supplierIds } = parse(z.object({ supplierIds: z.array(z.string()).max(50) }), req.body);
  const ids = [...new Set(supplierIds)].map((s) => oid(s));
  const rfq = await tx(async (t) => {
    const cur = await getRfq(t, id);
    if (cur.status !== 'draft') throw conflict('Bid list is editable only in draft');
    const bad = await ineligible(t, ids);
    if (bad.length) throw bidListError(bad);
    const now = clock.now();
    const r = await cols.rfqs.findOneAndUpdate(
      { _id: id, status: 'draft' }, { $set: { bidList: ids.map((supplierId) => ({ supplierId, addedAt: now, addedBy: new ObjectId(me(req).id) })), updatedAt: now } },
      { returnDocument: 'after', session: t.session },
    );
    if (!r) throw conflict('Bid list is editable only in draft');
    await appendAudit(t, { actor: actorOf(me(req)), action: 'rfq.bidlist_set', entity: { type: 'rfq', id: hex(id) }, rfqId: hex(id), data: { supplierIds: ids.map(hex) } });
    return r;
  });
  res.json(await rfqView(rfq));
});

rfqsRouter.post('/rfqs/:id/submit-bid-list', buyer, async (req, res) => {
  const id = oid(req.params.id);
  const user = me(req);
  const { rfq, approval } = await tx(async (t) => {
    const cur = await getRfq(t, id);
    assertStatus(cur, 'draft', 'pending_bidlist_approval');
    if (cur.bidList.length === 0) throw unprocessable('SUPPLIER_NOT_ELIGIBLE', 'The bid list is empty', { ineligible: [] });
    const bad = await ineligible(t, cur.bidList.map((b) => b.supplierId));
    if (bad.length) throw bidListError(bad);
    const a = await requestApprovalAfterMove(t, user, cur);
    const r = await getRfq(t, id);
    t.after(() => emitRfqUpdated(r));
    return { rfq: r, approval: a };
  });
  res.json({ rfq: await rfqView(rfq), approval: approvalView(approval) });
});

async function requestApprovalAfterMove(t: Tx, user: ReturnType<typeof me>, cur: RfqDoc) {
  await moveRfq(t, cur._id, cur.status, 'pending_bidlist_approval', 'buyer');
  const a = await requestApproval(t, user, cur, 'bidlist', cur._id);
  await cols.rfqs.updateOne({ _id: cur._id }, { $set: { bidListApprovalId: a._id } }, { session: t.session });
  await appendAudit(t, { actor: actorOf(user), action: 'rfq.bidlist_submitted', entity: { type: 'rfq', id: hex(cur._id) }, rfqId: hex(cur._id), from: cur.status, to: 'pending_bidlist_approval', data: { approvalId: hex(a._id) } });
  return a;
}

rfqsRouter.post('/rfqs/:id/send', buyer, async (req, res) => {
  const id = oid(req.params.id);
  const rfq = await tx(async (t) => {
    const cur = await getRfq(t, id);
    assertStatus(cur, 'approved', 'sent');
    futureDeadline(cur.deadlineAt, HOUR);
    const bad = await ineligible(t, cur.bidList.map((b) => b.supplierId));
    if (bad.length) throw new ApiError(409, 'BIDLIST_INELIGIBLE', 'A bid-list supplier is no longer eligible', { ineligible: bad });
    const sentAt = clock.now();
    await moveRfq(t, id, 'approved', 'sent', 'buyer', { sentAt });
    const supplierIds = cur.bidList.map((b) => b.supplierId);
    await cols.quotes.insertMany(
      supplierIds.map((supplierId): QuoteDoc => ({ _id: new ObjectId(), rfqId: id, supplierId, status: 'invited', latestVersionNo: 0, documents: [], createdAt: sentAt, updatedAt: sentAt })),
      { session: t.session },
    );
    await scheduleRound(t, cur);
    await notifyUsers(t, await usersOfSuppliers(t, supplierIds), { type: 'rfq.invited', title: `You are invited to ${cur.number}`, body: `Submit your quote before ${cur.deadlineAt.toISOString()}.`, data: { rfqId: hex(id) } });
    await appendAudit(t, { actor: actorOf(me(req)), action: 'rfq.sent', entity: { type: 'rfq', id: hex(id) }, rfqId: hex(id), from: 'approved', to: 'sent', data: { suppliers: supplierIds.map(hex) } });
    const r = await getRfq(t, id);
    t.after(() => emitRfqUpdated(r));
    return r;
  });
  res.json(await rfqView(rfq));
});

rfqsRouter.post('/rfqs/:id/rounds', buyer, async (req, res) => {
  const id = oid(req.params.id);
  const { deadlineAt } = parse(z.object({ deadlineAt: z.coerce.date() }), req.body);
  futureDeadline(deadlineAt, HOUR);
  const rfq = await tx(async (t) => {
    const cur = await getRfq(t, id);
    assertStatus(cur, 'closed', 'sent');
    const round = cur.round + 1;
    await moveRfq(t, id, 'closed', 'sent', 'buyer', { round, deadlineAt }, ['closedAt', 'reminderSentAt']);
    await cols.quotes.updateMany({ rfqId: id }, { $set: { status: 'invited', updatedAt: clock.now() } }, { session: t.session });
    await scheduleRound(t, { _id: id, round, deadlineAt });
    const sids = cur.bidList.map((b) => b.supplierId);
    await notifyUsers(t, await usersOfSuppliers(t, sids), { type: 'rfq.invited', title: `${cur.number}: new round ${round}`, body: `Revise your quote before ${deadlineAt.toISOString()}.`, data: { rfqId: hex(id) } });
    await appendAudit(t, { actor: actorOf(me(req)), action: 'rfq.round_opened', entity: { type: 'rfq', id: hex(id) }, rfqId: hex(id), from: 'closed', to: 'sent', data: { round, deadlineAt } });
    const r = await getRfq(t, id);
    t.after(() => emitRfqUpdated(r));
    return r;
  });
  res.json(await rfqView(rfq));
});

rfqsRouter.post('/rfqs/:id/cancel', buyer, async (req, res) => {
  const id = oid(req.params.id);
  const { reason } = parse(z.object({ reason: z.string().trim().min(1).max(500) }), req.body);
  const rfq = await tx(async (t) => {
    const cur = await getRfq(t, id);
    await moveRfq(t, id, cur.status, 'cancelled', 'buyer', { cancelReason: reason });
    await cols.approvals.updateMany({ rfqId: id, status: 'pending' }, { $set: { status: 'rejected', decidedAt: clock.now(), comment: 'RFQ cancelled' } }, { session: t.session });
    // Extractions that will now never run must not stay queued forever.
    const idle = await cols.jobs.find({ type: 'quote.extract', status: 'pending', 'payload.rfqId': hex(id) }, { session: t.session, projection: { payload: 1 } }).toArray();
    await cancelJobs(t, { 'payload.rfqId': hex(id) });
    await failQueuedVersions(t, idle.map((j) => new ObjectId(j.payload.versionId)), 'RFQ cancelled');
    await appendAudit(t, { actor: actorOf(me(req)), action: 'rfq.cancelled', entity: { type: 'rfq', id: hex(id) }, rfqId: hex(id), from: cur.status, to: 'cancelled', data: { reason } });
    const r = await getRfq(t, id);
    t.after(() => emitRfqUpdated(r));
    return r;
  });
  res.json(await rfqView(rfq));
});

async function failQueuedVersions(t: Tx, versionIds: ObjectId[], reason: string) {
  const versions = await cols.quoteVersions.find({ _id: { $in: versionIds }, 'extraction.status': 'queued' }, { session: t.session, projection: { result: 0 } }).toArray();
  for (const v of versions) {
    const extraction = { ...v.extraction, status: 'failed' as const, lastError: reason, finishedAt: clock.now() };
    const r = await cols.quoteVersions.findOneAndUpdate({ _id: v._id, 'extraction.status': 'queued' }, { $set: { extraction } }, { returnDocument: 'after', session: t.session });
    if (!r) continue;
    await appendAudit(t, { actor: SYSTEM, action: 'extraction.failed', entity: { type: 'quoteVersion', id: hex(v._id) }, rfqId: hex(v.rfqId), supplierId: hex(v.supplierId), from: 'queued', to: 'failed', data: { error: reason } });
    t.after(() => emitVersionStatus(r));
  }
}

const CMP_FIELDS = ['material', 'process', 'overhead', 'tooling', 'logistics', 'margin', 'totalUnitPrice'];

rfqsRouter.get('/rfqs/:id/comparison', internal, async (req, res) => {
  const rfq = await findRfqFor(req, req.params.id);
  // One aggregation: quote + supplier name + latest version in a single round trip.
  const rows = await cols.quotes.aggregate<QuoteDoc & { supplier: Pick<SupplierDoc, 'name'>[]; version: QuoteVersionDoc[] }>([
    { $match: { rfqId: rfq._id } },
    { $lookup: { from: 'suppliers', localField: 'supplierId', foreignField: '_id', as: 'supplier', pipeline: [{ $project: { name: 1 } }] } },
    { $lookup: { from: 'quoteVersions', localField: 'latestVersionId', foreignField: '_id', as: 'version', pipeline: [{ $project: { 'result.columnMap': 0 } }] } },
  ]).toArray();
  const partNumber = rfq.partsSnapshot[0]?.partNumber;
  const out = rows.map((q) => {
    const v = q.version[0];
    const base = { supplierId: hex(q.supplierId), supplierName: q.supplier[0]?.name ?? '', quoteId: hex(q._id), quoteStatus: q.status };
    if (!v) return { ...base, currency: null, fields: {} };
    const rv = buildReview(v);
    const line = partNumber ? rv.lines.find((l) => l.partNumber === partNumber) : rv.lines[0];
    return {
      ...base, versionId: hex(v._id), versionNo: v.versionNo, extractionStatus: v.extraction.status, reviewStatus: v.review.status,
      ...(v.needsReview !== undefined ? { needsReview: v.needsReview } : {}), currency: rv.currency,
      fields: Object.fromEntries((line?.fields ?? []).filter((f) => CMP_FIELDS.includes(f.field)).map((f) => [f.field, f])),
    };
  }).sort((a, b) => a.supplierName.localeCompare(b.supplierName));
  res.json({ rfq: await rfqView(rfq), fields: CMP_FIELDS, rows: out });
});

rfqsRouter.post('/rfqs/:id/award', buyer, async (req, res) => {
  const id = oid(req.params.id);
  const user = me(req);
  const b = parse(z.object({
    splits: z.array(z.object({ supplierId: z.string(), sharePct: z.number() })).min(1).max(5), rationale: z.string().trim().min(1).max(2000),
  }), req.body);
  const out = await tx(async (t) => {
    const cur = await getRfq(t, id);
    assertStatus(cur, 'closed', 'award_pending');
    const splits = b.splits.map((s) => ({ supplierId: oid(s.supplierId), sharePct: s.sharePct }));
    const offenders: { supplierId: string; reason: string }[] = [];
    if (new Set(splits.map((s) => hex(s.supplierId))).size !== splits.length) offenders.push({ supplierId: '', reason: 'duplicate supplier' });
    if (splits.some((s) => !(s.sharePct > 0))) offenders.push({ supplierId: '', reason: 'every share must be > 0' });
    if (Math.abs(splits.reduce((n, s) => n + s.sharePct, 0) - 100) > 1e-9) offenders.push({ supplierId: '', reason: 'shares must sum to 100' });
    const quotes = await cols.quotes.find({ rfqId: id, supplierId: { $in: splits.map((s) => s.supplierId) } }, { session: t.session }).toArray();
    const versions = await cols.quoteVersions.find({ _id: { $in: quotes.flatMap((q) => (q.latestVersionId ? [q.latestVersionId] : [])) } }, { session: t.session }).toArray();
    const withVersion = splits.map((s) => {
      const q = quotes.find((x) => x.supplierId.equals(s.supplierId));
      const v = versions.find((x) => x._id.equals(q?.latestVersionId ?? id));
      if (!q || !cur.bidList.some((bl) => bl.supplierId.equals(s.supplierId))) offenders.push({ supplierId: hex(s.supplierId), reason: 'not on the bid list' });
      else if (!v || v.round !== cur.round) offenders.push({ supplierId: hex(s.supplierId), reason: 'no quote in the current round' });
      else if (v.review.status !== 'confirmed') offenders.push({ supplierId: hex(s.supplierId), reason: 'latest version is not confirmed' });
      return { ...s, quoteVersionId: v?._id ?? id };
    });
    if (offenders.length) throw unprocessable('AWARD_INVALID', 'The award split is not valid', { offenders });
    const awardId = new ObjectId();
    await moveRfq(t, id, 'closed', 'award_pending', 'buyer', { awardId });
    const rfq = { ...cur, status: 'award_pending' as const };
    const approval = await requestApproval(t, user, rfq, 'award', awardId);
    await cols.awards.insertOne({ _id: awardId, rfqId: id, round: cur.round, splits: withVersion, rationale: b.rationale, status: 'pending', approvalId: approval._id, createdBy: new ObjectId(user.id), createdAt: clock.now() }, { session: t.session });
    await appendAudit(t, { actor: actorOf(user), action: 'award.created', entity: { type: 'award', id: hex(awardId) }, rfqId: hex(id), from: 'closed', to: 'award_pending', data: { splits: splits.map((s) => ({ supplierId: hex(s.supplierId), sharePct: s.sharePct })) } });
    t.after(() => { emitRfqUpdated(rfq); emitApproval(approval); });
    return { approval };
  });
  const rfq = await cols.rfqs.findOne({ _id: id });
  const v = rfq ? await rfqView(rfq) : null;
  res.status(201).json({ award: v?.award, approval: approvalView(out.approval) });
});

rfqsRouter.get('/rfqs/:id/audit', internal, async (req, res) => {
  const rfq = await findRfqFor(req, req.params.id);
  const rows = await cols.auditLog.find({ rfqId: hex(rfq._id) }, { projection: { _id: 0 } }).sort({ seq: 1 }).limit(1000).toArray();
  res.json(rows);
});

rfqsRouter.get('/rfqs/:id/quotes', async (req, res) => {
  const rfq = await findRfqFor(req, req.params.id);
  const quotes = await cols.quotes.find({ rfqId: rfq._id, ...(isSupplier(req) ? { supplierId: mySupplierId(req) } : {}) }).toArray();
  res.json(await quoteSummaries(quotes, isSupplier(req)));
});
