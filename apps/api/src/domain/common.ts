import { ObjectId } from 'mongodb';
import { clock } from '../clock';
import { cols } from '../db';
import { ApiError, notFound } from '../errors';
import type { Tx } from '../tx';
import type { JobDoc, RfqDoc, RfqStatus } from '../types';
import { assertTransition, type Actor } from './stateMachines';

/** Invalid ids are the same 404 as missing ones. */
export function oid(v: unknown): ObjectId {
  if (typeof v === 'string' && /^[0-9a-fA-F]{24}$/.test(v)) return new ObjectId(v);
  throw notFound();
}

/** Explicit source-status check for state-changing routes (moveRfq's conditional update still guards the race). */
export function assertStatus(rfq: Pick<RfqDoc, 'status'>, from: RfqStatus, to: RfqStatus): void {
  if (rfq.status !== from) throw new ApiError(409, 'ILLEGAL_TRANSITION', `RFQ is ${rfq.status}, expected ${from}`, { from: rfq.status, to, allowed: [] });
}

/** assertTransition + conditional update `{_id, status: from}`; matchedCount 0 -> 409 (unbypassable under concurrency). */
export async function moveRfq(t: Tx, id: ObjectId, from: RfqStatus, to: RfqStatus, actor: Actor, set: Partial<RfqDoc> = {}, unset: string[] = []): Promise<void> {
  assertTransition('rfq', from, to, actor);
  const r = await cols.rfqs.updateOne(
    { _id: id, status: from },
    { $set: { ...set, status: to, updatedAt: clock.now() }, ...(unset.length ? { $unset: Object.fromEntries(unset.map((k) => [k, ''])) } : {}) },
    { session: t.session },
  );
  if (r.matchedCount === 0) throw new ApiError(409, 'ILLEGAL_TRANSITION', `RFQ is no longer ${from}`, { from, to, allowed: [] });
}

/** Bid-list members must be approved or active. Returns offenders (missing suppliers count as 'unknown'). */
export async function ineligible(t: Tx, supplierIds: ObjectId[]): Promise<{ supplierId: string; state: string }[]> {
  const found = await cols.suppliers.find({ _id: { $in: supplierIds } }, { session: t.session }).toArray();
  return supplierIds
    .map((id) => ({ id, s: found.find((x) => x._id.equals(id)) }))
    .filter(({ s }) => !s || (s.state !== 'approved' && s.state !== 'active'))
    .map(({ id, s }) => ({ supplierId: id.toHexString(), state: s?.state ?? 'unknown' }));
}

const MAX_ATTEMPTS: Record<JobDoc['type'], number> = { 'quote.extract': 6, 'rfq.reminder': 3, 'rfq.close': 3, 'approval.escalate': 3 };

const newJob = (type: JobDoc['type'], payload: JobDoc['payload'], dedupeKey: string) =>
  ({ _id: new ObjectId(), type, maxAttempts: MAX_ATTEMPTS[type], payload, dedupeKey, createdAt: clock.now() });

export async function enqueueJob(t: Tx, type: JobDoc['type'], runAt: Date, payload: JobDoc['payload'], dedupeKey: string): Promise<void> {
  await cols.jobs.updateOne(
    { dedupeKey },
    { $setOnInsert: { ...newJob(type, payload, dedupeKey), runAt, status: 'pending', attempts: 0 } },
    { upsert: true, session: t.session },
  );
}

/** enqueueJob that also resets an existing (finished) job to pending with a fresh attempt budget. */
export async function requeueJob(t: Tx, type: JobDoc['type'], runAt: Date, payload: JobDoc['payload'], dedupeKey: string): Promise<void> {
  await cols.jobs.updateOne(
    { dedupeKey },
    { $set: { status: 'pending', runAt, attempts: 0 }, $unset: { lastError: '', lockedUntil: '', finishedAt: '' }, $setOnInsert: newJob(type, payload, dedupeKey) },
    { upsert: true, session: t.session },
  );
}

export async function cancelJobs(t: Tx, filter: { dedupeKey?: string; 'payload.rfqId'?: string }): Promise<void> {
  await cols.jobs.updateMany({ ...filter, status: 'pending' }, { $set: { status: 'cancelled', finishedAt: clock.now() } }, { session: t.session });
}
