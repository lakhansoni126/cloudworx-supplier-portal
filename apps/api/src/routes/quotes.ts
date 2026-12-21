import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { Router, type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { ObjectId } from 'mongodb';
import { z } from 'zod';
import { actorOf, appendAudit } from '../audit';
import { authenticate, isSupplier, me, mySupplierId, requireRole, scoped } from '../auth';
import { clock } from '../clock';
import { config } from '../config';
import { cols } from '../db';
import { enqueueJob, oid, requeueJob } from '../domain/common';
import { emitVersionStatus } from '../domain/events';
import { buildReview, computeTotals, lineKeyOf, reviewSummary } from '../domain/review';
import { ApiError, badRequest, conflict, notFound, unprocessable } from '../errors';
import { windowLimiter } from '../rateLimit';
import { emit, rooms } from '../rt';
import { sendFileStream } from '../sendFile';
import { tx } from '../tx';
import type { FileDoc, QuoteVersionDoc } from '../types';
import { parse } from '../validate';
import { quoteSummaries, supplierRfqFilter, versionSummary, versionView } from '../views';

export const quotesRouter = Router();
quotesRouter.use(authenticate);
const hex = (id: ObjectId) => id.toHexString();

const perSupplier = windowLimiter(60_000);
const perRfq = windowLimiter(3_600_000);

/**
 * Cheap checks first (invited, RFQ open, supplier not blocked, rate limit), so a refused upload never writes a byte.
 * Then streams the upload straight to ${FILES_DIR}/{supplierId}/{fileId}; the size limit is enforced while streaming.
 */
async function receive(req: Request, res: Response, next: NextFunction) {
  const { sid } = await uploadGuards(req);
  if (!perSupplier(hex(sid), config.uploadRatePerMin) || !perRfq(`${hex(sid)}:${req.params.id}`, config.uploadRatePerRfqHour)) {
    throw new ApiError(429, 'RATE_LIMITED', 'Too many uploads, try again later');
  }
  const dir = path.join(config.filesDir, hex(sid));
  await mkdir(dir, { recursive: true });
  multer({
    storage: multer.diskStorage({ destination: dir, filename: (_r, _f, cb) => cb(null, hex(new ObjectId())) }),
    limits: { fileSize: config.maxUploadMb * 1024 * 1024, files: 1, fields: 5 },
  }).single('file')(req, res, next);
}

const DOC_TYPES = /\.(pdf|xlsx|xlsm|docx|png|jpe?g)$/i;
/** Served Content-Type comes from the stored file name's extension, never from the client-supplied mime. */
const CONTENT_TYPES: Record<string, string> = {
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.xlsm': 'application/vnd.ms-excel.sheet.macroEnabled.12', '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
};

const sha256 = (file: string) =>
  new Promise<string>((resolve, reject) => {
    const h = createHash('sha256');
    createReadStream(file).on('data', (c) => h.update(c)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
  });

/** Shared guards: invited (else 404), supplier not blocked, RFQ sent and before the deadline. */
async function uploadGuards(req: Request, t?: { session: import('mongodb').ClientSession }) {
  const sid = mySupplierId(req);
  const rfq = await cols.rfqs.findOne({ _id: oid(req.params.id), ...supplierRfqFilter(sid) }, { session: t?.session });
  if (!rfq) throw notFound('RFQ');
  const sup = await cols.suppliers.findOne({ _id: sid }, { session: t?.session, projection: { state: 1 } });
  if (sup?.state === 'blocked') throw conflict('Blocked suppliers cannot upload', 'SUPPLIER_BLOCKED');
  if (rfq.status !== 'sent' || clock.now() >= rfq.deadlineAt) throw conflict('Submissions for this RFQ are closed', 'RFQ_CLOSED');
  return { sid, rfq };
}

async function withFileCleanup<T>(file: Express.Multer.File | undefined, fn: (f: Express.Multer.File) => Promise<T>): Promise<T> {
  if (!file) throw badRequest('Multipart field "file" is required');
  try {
    if (file.size === 0) throw badRequest('The file is empty');
    return await fn(file);
  } catch (e) {
    await rm(file.path, { force: true });
    throw e;
  }
}

quotesRouter.post('/rfqs/:id/quote/versions', requireRole('supplier'), receive, async (req, res) => {
  const user = me(req);
  const version = await withFileCleanup(req.file, async (file) => {
    if (!/\.(xlsx|xlsm|pdf)$/i.test(file.originalname)) throw new ApiError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Cost breakdown must be .xlsx, .xlsm or .pdf');
    const digest = await sha256(file.path);
    return tx(async (t) => {
      const { sid, rfq } = await uploadGuards(req, t);
      const now = clock.now();
      const quote = await cols.quotes.findOneAndUpdate({ rfqId: rfq._id, supplierId: sid }, { $inc: { latestVersionNo: 1 }, $set: { status: 'submitted', updatedAt: now } }, { returnDocument: 'after', session: t.session });
      if (!quote) throw notFound('Quote');
      const fileId = new ObjectId(file.filename);
      const doc: FileDoc = {
        _id: fileId, supplierId: sid, rfqId: rfq._id, quoteId: quote._id, kind: 'cost_breakdown', originalName: file.originalname, mime: file.mimetype, sizeBytes: file.size,
        sha256: digest, storagePath: `${hex(sid)}/${hex(fileId)}`, uploadedBy: new ObjectId(user.id), createdAt: now,
      };
      const v: QuoteVersionDoc = {
        _id: new ObjectId(), quoteId: quote._id, rfqId: rfq._id, supplierId: sid, versionNo: quote.latestVersionNo, round: rfq.round, fileId, fileName: file.originalname,
        submittedBy: new ObjectId(user.id), submittedAt: now, extraction: { status: 'queued', attempts: 0 }, corrections: [], review: { status: 'pending' },
      };
      await cols.files.insertOne(doc, { session: t.session });
      await cols.quoteVersions.insertOne(v, { session: t.session });
      await cols.quotes.updateOne({ _id: quote._id }, { $set: { latestVersionId: v._id } }, { session: t.session });
      await enqueueJob(t, 'quote.extract', now, { versionId: hex(v._id), rfqId: hex(rfq._id) }, `quote.extract:${hex(v._id)}`);
      await appendAudit(t, {
        actor: actorOf(user), action: 'quote.version_submitted', entity: { type: 'quoteVersion', id: hex(v._id) }, rfqId: hex(rfq._id), supplierId: hex(sid), to: 'queued',
        data: { versionNo: v.versionNo, round: v.round, fileId: hex(fileId), sha256: digest, sizeBytes: file.size },
      });
      t.after(() => emitVersionStatus(v));
      return v;
    });
  });
  res.status(202).json(versionSummary(version, true));
});

quotesRouter.post('/rfqs/:id/quote/documents', requireRole('supplier'), receive, async (req, res) => {
  const user = me(req);
  const quote = await withFileCleanup(req.file, async (file) => {
    const { kind } = parse(z.object({ kind: z.enum(['technical_review', 'logistics', 'quality']) }), req.body);
    if (!DOC_TYPES.test(file.originalname)) throw new ApiError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Documents must be .pdf, .xlsx, .xlsm, .docx, .png or .jpg');
    const digest = await sha256(file.path);
    return tx(async (t) => {
      const { sid, rfq } = await uploadGuards(req, t);
      const now = clock.now();
      const fileId = new ObjectId(file.filename);
      const q = await cols.quotes.findOneAndUpdate({ rfqId: rfq._id, supplierId: sid }, { $push: { documents: { fileId, kind, uploadedAt: now } }, $set: { updatedAt: now } }, { returnDocument: 'after', session: t.session });
      if (!q) throw notFound('Quote');
      await cols.files.insertOne({
        _id: fileId, supplierId: sid, rfqId: rfq._id, quoteId: q._id, kind, originalName: file.originalname, mime: file.mimetype, sizeBytes: file.size, sha256: digest,
        storagePath: `${hex(sid)}/${hex(fileId)}`, uploadedBy: new ObjectId(user.id), createdAt: now,
      }, { session: t.session });
      await appendAudit(t, { actor: actorOf(user), action: 'quote.document_uploaded', entity: { type: 'quote', id: hex(q._id) }, rfqId: hex(rfq._id), supplierId: hex(sid), data: { kind, fileId: hex(fileId) } });
      return q;
    });
  });
  res.status(201).json((await quoteSummaries([quote], true))[0]);
});

quotesRouter.get('/quotes/:id/versions', async (req, res) => {
  const q = await cols.quotes.findOne({ _id: oid(req.params.id), ...scoped(req) }, { projection: { _id: 1 } });
  if (!q) throw notFound('Quote');
  const vs = await cols.quoteVersions.find({ quoteId: q._id }, { projection: { result: 0, corrections: 0 } }).sort({ versionNo: -1 }).toArray();
  res.json(vs.map((v) => versionSummary(v, isSupplier(req))));
});

const findVersion = async (req: Request, session?: import('mongodb').ClientSession) => {
  const v = await cols.quoteVersions.findOne({ _id: oid(req.params.id), ...scoped(req) }, { session });
  if (!v) throw notFound('Quote version');
  return v;
};

quotesRouter.get('/quote-versions/:id', async (req, res) => res.json(versionView(await findVersion(req), isSupplier(req))));

quotesRouter.post('/quote-versions/:id/retry', async (req, res) => {
  const user = me(req);
  const v = await tx(async (t) => {
    const cur = await findVersion(req, t.session);
    const now = clock.now();
    const r = await cols.quoteVersions.findOneAndUpdate(
      { _id: cur._id, 'extraction.status': 'failed' }, { $set: { extraction: { status: 'queued', attempts: 0 } } }, { returnDocument: 'after', session: t.session },
    );
    if (!r) throw conflict('Only failed extractions can be retried');
    await requeueJob(t, 'quote.extract', now, { versionId: hex(cur._id), rfqId: hex(cur.rfqId) }, `quote.extract:${hex(cur._id)}`);
    await appendAudit(t, { actor: actorOf(user), action: 'extraction.started', entity: { type: 'quoteVersion', id: hex(cur._id) }, rfqId: hex(cur.rfqId), supplierId: hex(cur.supplierId), from: 'failed', to: 'queued', data: { retry: true } });
    t.after(() => emitVersionStatus(r));
    return r;
  });
  res.json(versionSummary(v, isSupplier(req)));
});

quotesRouter.patch('/quote-versions/:id/fields', requireRole('buyer'), async (req, res) => {
  const user = me(req);
  const b = parse(z.object({
    partNumber: z.string().nullable(), field: z.string().min(1), action: z.enum(['correct', 'accept']), value: z.union([z.number(), z.string()]).optional(), note: z.string().max(500).optional(),
  }), req.body);
  if (b.action === 'correct' && b.value === undefined) throw badRequest('value is required to correct a field');
  const v = await tx(async (t) => {
    const cur = await findVersion(req, t.session);
    if (cur.review.status === 'confirmed') throw conflict('The version is already confirmed');
    if (cur.extraction.status !== 'done' || !cur.result) throw conflict('Extraction is not done');
    const target = b.partNumber === null ? (b.field === 'currency' ? cur.result.currency : undefined) : cur.result.lines.find((l) => lineKeyOf(l) === b.partNumber)?.fields.find((f) => f.field === b.field);
    if (!target) throw badRequest('Unknown field', { partNumber: b.partNumber, field: b.field });
    const at = clock.now();
    const correction = { partNumber: b.partNumber, field: b.field, originalValue: target.value, value: b.action === 'accept' ? target.value : (b.value ?? null), ...(b.note ? { note: b.note } : {}), action: b.action, by: new ObjectId(user.id), at };
    const rfq = await cols.rfqs.findOne({ _id: cur.rfqId }, { session: t.session, projection: { partsSnapshot: 1 } });
    const next = { ...cur, corrections: [...cur.corrections, correction] };
    const totals = computeTotals(next, rfq?.partsSnapshot[0]?.partNumber);
    const r = await cols.quoteVersions.findOneAndUpdate(
      { _id: cur._id, 'review.status': 'pending' }, { $push: { corrections: correction }, $set: { ...reviewSummary(next), ...(totals ? { totals } : {}) } }, { returnDocument: 'after', session: t.session },
    );
    if (!r) throw conflict('The version is already confirmed');
    await appendAudit(t, {
      actor: actorOf(user), action: b.action === 'accept' ? 'quote.field_accepted' : 'quote.field_corrected', entity: { type: 'quoteVersion', id: hex(cur._id) }, rfqId: hex(cur.rfqId), supplierId: hex(cur.supplierId),
      data: { partNumber: b.partNumber, field: b.field, originalValue: target.value, value: correction.value },
    });
    t.after(() => emit([rooms.rfqInternal(hex(cur.rfqId))], 'quoteVersion.reviewed', { rfqId: hex(cur.rfqId), versionId: hex(cur._id), supplierId: hex(cur.supplierId), reviewStatus: 'pending', field: b.field, partNumber: b.partNumber }));
    return r;
  });
  res.json(versionView(v, false));
});

quotesRouter.post('/quote-versions/:id/confirm', requireRole('buyer'), async (req, res) => {
  const user = me(req);
  const v = await tx(async (t) => {
    const cur = await findVersion(req, t.session);
    if (cur.review.status === 'confirmed') throw conflict('The version is already confirmed');
    if (cur.extraction.status !== 'done' || !cur.result) throw conflict('Extraction is not done');
    const { pending } = buildReview(cur);
    if (pending.length) throw unprocessable('REVIEW_INCOMPLETE', 'Every flagged field must be corrected or accepted first', { pending });
    const at = clock.now();
    const r = await cols.quoteVersions.findOneAndUpdate(
      { _id: cur._id, 'review.status': 'pending' }, { $set: { review: { status: 'confirmed', confirmedBy: new ObjectId(user.id), confirmedAt: at } } }, { returnDocument: 'after', session: t.session },
    );
    if (!r) throw conflict('The version is already confirmed');
    await appendAudit(t, { actor: actorOf(user), action: 'quote.confirmed', entity: { type: 'quoteVersion', id: hex(cur._id) }, rfqId: hex(cur.rfqId), supplierId: hex(cur.supplierId), from: 'pending', to: 'confirmed' });
    t.after(() => emit([rooms.rfqInternal(hex(cur.rfqId))], 'quoteVersion.reviewed', { rfqId: hex(cur.rfqId), versionId: hex(cur._id), supplierId: hex(cur.supplierId), reviewStatus: 'confirmed' }));
    return r;
  });
  res.json(versionView(v, false));
});

quotesRouter.get('/files/:id', async (req, res) => {
  const f = await cols.files.findOne({ _id: oid(req.params.id), ...scoped(req) });
  if (!f) throw notFound('File');
  await tx((t) => appendAudit(t, { actor: actorOf(me(req)), action: 'file.downloaded', entity: { type: 'file', id: hex(f._id) }, rfqId: hex(f.rfqId), supplierId: hex(f.supplierId) }));
  // Files are immutable (new upload = new id), so the client may cache for a year.
  await sendFileStream(req, res, {
    file: path.join(config.filesDir, f.storagePath), contentType: CONTENT_TYPES[path.extname(f.originalName).toLowerCase()] ?? 'application/octet-stream', etag: `"${f.sha256}"`,
    cacheControl: 'private, max-age=31536000, immutable', downloadName: f.originalName,
  });
});

