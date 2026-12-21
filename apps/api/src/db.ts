import { MongoClient, type ClientSession, type Collection, type Db } from 'mongodb';
import type {
  ApprovalDoc, AuditDoc, AwardDoc, CommentDoc, CounterDoc, FileDoc, JobDoc, NotificationDoc, PartDoc, QuoteDoc, QuoteVersionDoc, RfqDoc, SettingDoc, SupplierDoc, UserDoc,
} from './types';

export interface Cols {
  users: Collection<UserDoc>; suppliers: Collection<SupplierDoc>; parts: Collection<PartDoc>; rfqs: Collection<RfqDoc>; quotes: Collection<QuoteDoc>;
  quoteVersions: Collection<QuoteVersionDoc>; files: Collection<FileDoc>; comments: Collection<CommentDoc>; approvals: Collection<ApprovalDoc>;
  awards: Collection<AwardDoc>; notifications: Collection<NotificationDoc>; jobs: Collection<JobDoc>; auditLog: Collection<AuditDoc>;
  counters: Collection<CounterDoc>; settings: Collection<SettingDoc>;
}

export const cols = {} as Cols;
export const GENESIS = '0'.repeat(64);
let client: MongoClient | null = null;
let database: Db | null = null;

export const getDb = () => {
  if (!database) throw new Error('Database not connected');
  return database;
};

export async function connect(url: string, dbName?: string): Promise<Db> {
  client = new MongoClient(url, { ignoreUndefined: true });
  await client.connect();
  database = client.db(dbName);
  const d = database;
  Object.assign(cols, {
    users: d.collection('users'), suppliers: d.collection('suppliers'), parts: d.collection('parts'), rfqs: d.collection('rfqs'),
    quotes: d.collection('quotes'), quoteVersions: d.collection('quoteVersions'), files: d.collection('files'), comments: d.collection('comments'),
    approvals: d.collection('approvals'), awards: d.collection('awards'), notifications: d.collection('notifications'), jobs: d.collection('jobs'),
    auditLog: d.collection('auditLog'), counters: d.collection('counters'), settings: d.collection('settings'),
  });
  await ensureIndexes();
  return d;
}

export async function disconnect() {
  await client?.close();
  client = null;
  database = null;
}

export const startSession = (): ClientSession => {
  if (!client) throw new Error('Database not connected');
  return client.startSession();
};

export async function ensureIndexes() {
  const d = getDb();
  // Collections must exist before the first transaction touches them.
  const existing = new Set((await d.listCollections().toArray()).map((c) => c.name));
  for (const name of Object.keys(cols)) if (!existing.has(name)) await d.createCollection(name).catch(() => undefined);
  await Promise.all([
    cols.users.createIndex({ email: 1 }, { unique: true }), cols.users.createIndex({ supplierId: 1 }),
    cols.suppliers.createIndex({ state: 1, name: 1 }),
    cols.parts.createIndex({ partNumber: 1 }, { unique: true }),
    cols.rfqs.createIndex({ 'bidList.supplierId': 1, status: 1 }), cols.rfqs.createIndex({ status: 1, _id: -1 }), cols.rfqs.createIndex({ number: 1 }, { unique: true }),
    cols.quotes.createIndex({ rfqId: 1, supplierId: 1 }, { unique: true }), cols.quotes.createIndex({ supplierId: 1, createdAt: -1 }),
    cols.quoteVersions.createIndex({ quoteId: 1, versionNo: 1 }, { unique: true }),
    cols.quoteVersions.createIndex({ rfqId: 1, supplierId: 1, versionNo: -1 }),
    cols.comments.createIndex({ rfqId: 1, supplierId: 1, createdAt: 1 }),
    cols.approvals.createIndex({ status: 1, dueAt: 1 }), cols.approvals.createIndex({ rfqId: 1 }),
    cols.awards.createIndex({ rfqId: 1 }),
    cols.notifications.createIndex({ userId: 1, channel: 1, createdAt: -1 }),
    cols.jobs.createIndex({ dedupeKey: 1 }, { unique: true }), cols.jobs.createIndex({ status: 1, runAt: 1 }), cols.jobs.createIndex({ status: 1, lockedUntil: 1 }), cols.jobs.createIndex({ 'payload.rfqId': 1, status: 1 }),
    cols.auditLog.createIndex({ seq: 1 }, { unique: true }), cols.auditLog.createIndex({ 'entity.type': 1, 'entity.id': 1, seq: 1 }),
    cols.auditLog.createIndex({ rfqId: 1, seq: 1 }), cols.auditLog.createIndex({ action: 1, seq: 1 }),
  ]);
  await dropStaleIndexes();
  await initCounters();
}

/** Indexes removed from the list above; existing databases still carry them (and pay for them on every write). */
const STALE: [keyof Cols, string][] = [
  ['quoteVersions', 'extraction.status_1'], ['rfqs', 'status_1_deadlineAt_1'], ['rfqs', 'buyerId_1_createdAt_-1'], ['files', 'supplierId_1_rfqId_1'], ['notifications', 'userId_1_readAt_1_createdAt_-1'],
];
async function dropStaleIndexes() {
  for (const [col, name] of STALE) {
    try {
      await cols[col].dropIndex(name);
    } catch (e) {
      const code = (e as { code?: number }).code;
      if (code !== 27 && code !== 26) throw e; // IndexNotFound / NamespaceNotFound: already gone
    }
  }
}

/** The audit counter must exist before any transaction uses it (upsert inside a txn would race). */
export async function initCounters() {
  await cols.counters.updateOne({ _id: 'audit' }, { $setOnInsert: { seq: 0, lastHash: GENESIS } }, { upsert: true });
  await cols.settings.updateOne({ _id: 'clock' }, { $setOnInsert: { offsetMs: 0, updatedAt: new Date(0) } }, { upsert: true });
  for (const id of ['rfqNumber', 'supplierCode']) await cols.counters.updateOne({ _id: id }, { $setOnInsert: { seq: 0 } }, { upsert: true });
}
