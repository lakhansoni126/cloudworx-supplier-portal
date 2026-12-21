import { createHash } from 'node:crypto';
import { clock } from './clock';
import { cols, GENESIS } from './db';
import type { AuditActor, AuditDoc, AuthUser, EntityType } from './types';
import type { Tx } from './tx';

export const SYSTEM: AuditActor = { type: 'system' };
export const actorOf = (u: AuthUser): AuditActor => ({ type: 'user', userId: u.id, role: u.role, ...(u.supplierId ? { supplierId: u.supplierId } : {}) });

/** Keys sorted, dates as ISO strings, ids as hex, undefined dropped. */
export function canonicalJson(v: unknown): string {
  if (v === undefined) return 'null';
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (v instanceof Date) return JSON.stringify(v.toISOString());
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  const o = v as Record<string, unknown>;
  if (typeof o._bsontype === 'string') return JSON.stringify(String(v));
  return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(',')}}`;
}

export const computeHash = (e: Omit<AuditDoc, '_id' | 'hash'>) => createHash('sha256').update(e.prevHash + canonicalJson(e)).digest('hex');

export interface AuditInput {
  actor: AuditActor; action: string; entity: { type: EntityType; id: string };
  rfqId?: string; supplierId?: string; from?: string; to?: string; data?: Record<string, unknown>;
}

/** Must run inside the same transaction as the domain write. The counter doc serialises concurrent appends. */
export async function appendAudit(t: Tx, input: AuditInput): Promise<void> {
  const c = await cols.counters.findOneAndUpdate({ _id: 'audit' }, { $inc: { seq: 1 } }, { returnDocument: 'after', session: t.session });
  if (!c) throw new Error('audit counter missing');
  const entry: Omit<AuditDoc, '_id' | 'hash'> = { seq: c.seq, at: clock.now(), ...input, prevHash: c.lastHash ?? GENESIS };
  const hash = computeHash(entry);
  await cols.auditLog.insertOne({ ...entry, hash } as AuditDoc, { session: t.session });
  await cols.counters.updateOne({ _id: 'audit' }, { $set: { lastHash: hash } }, { session: t.session });
}

export async function verifyChain(): Promise<{ ok: boolean; count: number; brokenAtSeq: number | null }> {
  let prev = GENESIS;
  let count = 0;
  for await (const doc of cols.auditLog.find().sort({ seq: 1 })) {
    const { _id, hash, ...rest } = doc;
    void _id;
    if (doc.seq !== count + 1 || doc.prevHash !== prev || computeHash(rest) !== hash) return { ok: false, count, brokenAtSeq: doc.seq };
    prev = hash;
    count++;
  }
  const counter = await cols.counters.findOne({ _id: 'audit' });
  if (counter && (counter.seq !== count || (counter.lastHash ?? GENESIS) !== prev)) return { ok: false, count, brokenAtSeq: count + 1 };
  return { ok: true, count, brokenAtSeq: null };
}
