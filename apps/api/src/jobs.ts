import { openAsBlob } from 'node:fs';
import path from 'node:path';
import { ObjectId } from 'mongodb';
import { appendAudit, SYSTEM } from './audit';
import { clock } from './clock';
import { config } from './config';
import { cols } from './db';
import { moveRfq } from './domain/common';
import { emitApproval, emitRfqUpdated, emitVersionStatus } from './domain/events';
import { computeTotals, reviewSummary } from './domain/review';
import { log } from './log';
import { notifyUsers, usersOfSuppliers, usersWithRole } from './notify';
import { tx, type Tx } from './tx';
import type { ExtractionResult, JobDoc, QuoteVersionDoc } from './types';

const MIN = 60_000;
// Longer than the 60 s docs fetch, so a slow extraction is never reclaimed and run twice.
const LOCK_MS = 5 * MIN;

// ---------------------------------------------------------------- handlers

async function reminder(job: JobDoc) {
  const rfqId = new ObjectId(job.payload.rfqId);
  await tx(async (t) => {
    const rfq = await cols.rfqs.findOne({ _id: rfqId }, { session: t.session });
    if (!rfq || rfq.status !== 'sent' || rfq.round !== job.payload.round) return;
    const done = await cols.quoteVersions.distinct('supplierId', { rfqId, round: rfq.round }, { session: t.session });
    const waiting = rfq.bidList.map((b) => b.supplierId).filter((s) => !done.some((d) => d.equals(s)));
    await notifyUsers(t, await usersOfSuppliers(t, waiting), {
      type: 'rfq.reminder', title: `Reminder: ${rfq.number} closes soon`, body: `Submit your quote before ${rfq.deadlineAt.toISOString()}.`, data: { rfqId: rfqId.toHexString() },
    });
    await cols.rfqs.updateOne({ _id: rfqId }, { $set: { reminderSentAt: clock.now() } }, { session: t.session });
    await appendAudit(t, { actor: SYSTEM, action: 'rfq.reminder_sent', entity: { type: 'rfq', id: rfqId.toHexString() }, rfqId: rfqId.toHexString(), data: { suppliers: waiting.map(String) } });
  });
}

async function closeRfq(job: JobDoc) {
  const rfqId = new ObjectId(job.payload.rfqId);
  await tx(async (t) => {
    const rfq = await cols.rfqs.findOne({ _id: rfqId }, { session: t.session });
    if (!rfq || rfq.status !== 'sent' || rfq.round !== job.payload.round) return;
    const closedAt = clock.now();
    await moveRfq(t, rfqId, 'sent', 'closed', 'system', { closedAt });
    // Still 'invited' = nothing submitted in this round.
    await cols.quotes.updateMany({ rfqId, status: 'invited' }, { $set: { status: 'no_response', updatedAt: closedAt } }, { session: t.session });
    await notifyUsers(t, [rfq.buyerId], { type: 'rfq.closed', title: `${rfq.number} closed`, body: 'Submissions are closed.', data: { rfqId: rfqId.toHexString() } });
    await appendAudit(t, { actor: SYSTEM, action: 'rfq.closed', entity: { type: 'rfq', id: rfqId.toHexString() }, rfqId: rfqId.toHexString(), from: 'sent', to: 'closed' });
    t.after(() => emitRfqUpdated({ ...rfq, status: 'closed' }));
  });
}

async function escalate(job: JobDoc) {
  const approvalId = new ObjectId(job.payload.approvalId);
  await tx(async (t) => {
    const a = await cols.approvals.findOneAndUpdate(
      { _id: approvalId, status: 'pending', escalated: false }, { $set: { escalated: true, escalatedAt: clock.now() } }, { returnDocument: 'after', session: t.session },
    );
    if (!a) return;
    const rfq = await cols.rfqs.findOne({ _id: a.rfqId }, { session: t.session });
    await notifyUsers(t, await usersWithRole(t, 'manager'), {
      type: 'approval.escalated', title: `Approval overdue: ${rfq?.number ?? ''}`, body: `The ${a.kind} approval was due ${a.dueAt.toISOString()}.`,
      data: { rfqId: a.rfqId.toHexString(), approvalId: a._id.toHexString() },
    });
    await appendAudit(t, { actor: SYSTEM, action: 'approval.escalated', entity: { type: 'approval', id: a._id.toHexString() }, rfqId: a.rfqId.toHexString(), data: { kind: a.kind, dueAt: a.dueAt } });
    t.after(() => emitApproval(a));
  });
}

const failedMessage = (r: ExtractionResult) => {
  const f = r.flags.find((x) => x.severity === 'error') ?? r.flags[0];
  return f ? `${f.code}: ${f.message}` : 'Extraction failed';
};

/** Stores the terminal outcome (done / failed) and tells the supplier and the buyer. */
async function finishExtraction(t: Tx, v: QuoteVersionDoc, patch: Partial<QuoteVersionDoc>, extraction: QuoteVersionDoc['extraction']) {
  const rfq = await cols.rfqs.findOne({ _id: v.rfqId }, { session: t.session });
  const next: QuoteVersionDoc = { ...v, ...patch, extraction };
  const totals = computeTotals(next, rfq?.partsSnapshot[0]?.partNumber);
  const updated = await cols.quoteVersions.findOneAndUpdate(
    { _id: v._id, 'extraction.status': { $in: ['queued', 'processing'] } },
    { $set: { extraction, ...(patch.result ? { result: patch.result, ...reviewSummary(next) } : {}), ...(totals ? { totals, rawTotals: totals } : {}) } }, { returnDocument: 'after', session: t.session },
  );
  if (!updated) return;
  const ok = extraction.status === 'done';
  const users = [...(await usersOfSuppliers(t, [v.supplierId])), ...(rfq ? [rfq.buyerId] : [])];
  await notifyUsers(t, users, {
    type: ok ? 'extraction.done' : 'extraction.failed', title: ok ? `Quote v${v.versionNo} extracted` : `Quote v${v.versionNo} could not be read`,
    body: ok ? 'Extraction finished.' : extraction.lastError ?? 'Extraction failed.', data: { rfqId: v.rfqId.toHexString(), versionId: v._id.toHexString() },
  });
  await appendAudit(t, {
    actor: SYSTEM, action: ok ? 'extraction.done' : 'extraction.failed', entity: { type: 'quoteVersion', id: v._id.toHexString() },
    rfqId: v.rfqId.toHexString(), supplierId: v.supplierId.toHexString(), from: 'processing', to: extraction.status,
    data: { flags: patch.result?.flags.length ?? 0, ...(extraction.lastError ? { error: extraction.lastError } : {}) },
  });
  t.after(() => emitVersionStatus(updated));
}

async function extract(job: JobDoc) {
  const versionId = new ObjectId(job.payload.versionId);
  const started = clock.now();
  const v = await tx(async (t) => {
    const cur = await cols.quoteVersions.findOneAndUpdate(
      { _id: versionId, 'extraction.status': { $in: ['queued', 'processing'] } },
      { $set: { 'extraction.status': 'processing', 'extraction.attempts': job.attempts, 'extraction.startedAt': started } }, { returnDocument: 'after', session: t.session },
    );
    if (!cur) return null;
    await appendAudit(t, { actor: SYSTEM, action: 'extraction.started', entity: { type: 'quoteVersion', id: versionId.toHexString() }, rfqId: cur.rfqId.toHexString(), supplierId: cur.supplierId.toHexString(), from: 'queued', to: 'processing', data: { attempt: job.attempts } });
    t.after(() => emitVersionStatus(cur));
    return cur;
  });
  if (!v) return;

  const [rfq, file] = await Promise.all([cols.rfqs.findOne({ _id: v.rfqId }), cols.files.findOne({ _id: v.fileId })]);
  if (!rfq || !file) throw new Error('rfq or file missing');
  const failedExt = (lastError: string): QuoteVersionDoc['extraction'] => ({ status: 'failed', attempts: job.attempts, lastError, startedAt: started, finishedAt: clock.now() });

  let res: Response;
  try {
    const form = new FormData();
    form.append('file', await openAsBlob(path.join(config.filesDir, file.storagePath)), file.originalName);
    form.append('expected_currency', rfq.currency);
    form.append('part_numbers', JSON.stringify(rfq.partsSnapshot.map((p) => p.partNumber)));
    res = await fetch(`${config.docsUrl}/extract`, { method: 'POST', body: form, signal: AbortSignal.timeout(60_000) });
  } catch (e) {
    return retryable(job, v, started, `document service unreachable: ${(e as Error).message}`, failedExt);
  }
  if (res.status >= 500) return retryable(job, v, started, `document service error ${res.status}`, failedExt);
  if (res.status !== 200) {
    await tx((t) => finishExtraction(t, v, {}, failedExt(`document service rejected the file (${res.status})`)));
    return;
  }
  const result = (await res.json()) as ExtractionResult;
  const finishedAt = clock.now();
  const ok = result.status === 'ok';
  await tx((t) =>
    finishExtraction(t, v, { result }, {
      status: ok ? 'done' : 'failed', attempts: job.attempts, startedAt: started, finishedAt, durationMs: finishedAt.getTime() - started.getTime(),
      ...(ok ? {} : { lastError: failedMessage(result) }),
    }),
  );
}

/** Network/5xx: stay queued for the job backoff; after the last attempt show failed. */
async function retryable(job: JobDoc, v: QuoteVersionDoc, started: Date, message: string, failedExt: (e: string) => QuoteVersionDoc['extraction']): Promise<never> {
  await tx(async (t) => {
    if (job.attempts >= job.maxAttempts) return finishExtraction(t, v, {}, failedExt(message));
    const updated = await cols.quoteVersions.findOneAndUpdate(
      { _id: v._id, 'extraction.status': 'processing' },
      { $set: { 'extraction.status': 'queued', 'extraction.attempts': job.attempts, 'extraction.lastError': message, 'extraction.startedAt': started } },
      { returnDocument: 'after', session: t.session },
    );
    if (updated) t.after(() => emitVersionStatus(updated));
  });
  throw new Error(message);
}

const handlers: Record<JobDoc['type'], (job: JobDoc) => Promise<void>> = {
  'rfq.reminder': reminder, 'rfq.close': closeRfq, 'approval.escalate': escalate, 'quote.extract': extract,
};

// ---------------------------------------------------------------- worker

export interface JobRun { id: string; type: string; status: string }
let chain: Promise<unknown> = Promise.resolve();
let waiting: Promise<JobRun[]> | null = null;

/** Runs every due job until none is left. Drains never overlap; callers arriving meanwhile share the one drain queued behind the current one. */
export function runDueJobs(): Promise<JobRun[]> {
  if (!waiting) {
    const p: Promise<JobRun[]> = chain.then(() => {
      waiting = null;
      return drain();
    });
    waiting = p;
    chain = p.catch(() => undefined);
  }
  return waiting;
}

const EXHAUSTED = { $expr: { $gte: ['$attempts', '$maxAttempts'] } };

/** Atomically takes one due job (pending, or running with an expired lock and attempts left). Safe to call concurrently. */
export function claimJob(now: Date): Promise<JobDoc | null> {
  return cols.jobs.findOneAndUpdate(
    { $or: [{ status: 'pending', runAt: { $lte: now } }, { status: 'running', lockedUntil: { $lt: now }, $expr: { $lt: ['$attempts', '$maxAttempts'] } }] },
    { $set: { status: 'running', lockedUntil: new Date(now.getTime() + LOCK_MS) }, $inc: { attempts: 1 } },
    { sort: { runAt: 1 }, returnDocument: 'after' },
  );
}

/** Marks the version failed so it never stays queued/processing behind a dead job. No-op if it already finished. */
async function failVersion(job: JobDoc, message: string) {
  if (job.type !== 'quote.extract' || !job.payload.versionId) return;
  await tx(async (t) => {
    const v = await cols.quoteVersions.findOne({ _id: new ObjectId(job.payload.versionId) }, { session: t.session });
    if (v) await finishExtraction(t, v, {}, { status: 'failed', attempts: job.attempts, lastError: message, ...(v.extraction.startedAt ? { startedAt: v.extraction.startedAt } : {}), finishedAt: clock.now() });
  });
}

/** Jobs whose worker died on their last attempt: nobody will ever finish them, so fail them (and their version). */
async function failExhausted(now: Date) {
  for (;;) {
    const dead = await cols.jobs.findOneAndUpdate(
      { status: 'running', lockedUntil: { $lt: now }, ...EXHAUSTED },
      { $set: { status: 'failed', lastError: 'worker stopped before the job finished', finishedAt: now }, $unset: { lockedUntil: '' } }, { returnDocument: 'after' },
    );
    if (!dead) return;
    log.warn(`job ${dead.type} ${dead._id.toHexString()} abandoned after ${dead.attempts} attempts`);
    await failVersion(dead, 'extraction was interrupted').catch((e) => log.error('failVersion', e));
  }
}

async function drain(): Promise<JobRun[]> {
  const out: JobRun[] = [];
  await failExhausted(clock.now());
  for (;;) {
    const job = await claimJob(clock.now());
    if (!job) return out;
    // Conditional: a retry that reset the job meanwhile (attempts back to 0) must not be overwritten.
    const mine = { _id: job._id, status: 'running' as const, attempts: job.attempts };
    let status: JobDoc['status'] = 'done';
    try {
      await handlers[job.type](job);
      await cols.jobs.updateOne(mine, { $set: { status: 'done', finishedAt: clock.now() }, $unset: { lockedUntil: '' } });
    } catch (e) {
      const last = job.attempts >= job.maxAttempts;
      status = last ? 'failed' : 'pending';
      log.warn(`job ${job.type} ${job._id.toHexString()} attempt ${job.attempts} failed: ${(e as Error).message}`);
      if (last) await failVersion(job, (e as Error).message).catch((err) => log.error('failVersion', err));
      await cols.jobs.updateOne(
        mine,
        { $set: { status, lastError: (e as Error).message, runAt: new Date(clock.now().getTime() + 2 ** job.attempts * MIN), ...(last ? { finishedAt: clock.now() } : {}) }, $unset: { lockedUntil: '' } },
      );
    }
    out.push({ id: job._id.toHexString(), type: job.type, status });
  }
}

let timer: NodeJS.Timeout | null = null;
export function startWorker() {
  if (timer) return;
  timer = setInterval(() => void runDueJobs().catch((e) => log.error('worker error', e)), config.workerPollMs);
}
export const stopWorker = () => {
  if (timer) clearInterval(timer);
  timer = null;
};

