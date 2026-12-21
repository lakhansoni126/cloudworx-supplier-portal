import { copyFile, mkdir, readFile, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { NodeIO } from '@gltf-transform/core';
import { ObjectId } from 'mongodb';
import { appendAudit, SYSTEM } from '../audit';
import { clock } from '../clock';
import { config } from '../config';
import { cols, initCounters } from '../db';
import { addWorkingDays } from '../domain/workingDays';
import { enqueueJob } from '../domain/common';
import { log } from '../log';
import { tx } from '../tx';
import { seedBench } from './bench';
import type { ApprovalDoc, FileDoc, Locale, PartDoc, QuoteDoc, QuoteVersionDoc, RfqDoc, Role, Site, SupplierDoc, SupplierState, UserDoc } from '../types';

interface SeedData {
  suppliers: { key: string; name: string; country: string; state: SupplierState; stateBeforeBlock?: SupplierDoc['stateBeforeBlock']; blockedReason?: string; sites: Site[]; commodities: string[]; contacts: SupplierDoc['contacts'] }[];
  users: { email: string; password: string; name: string; role: Role; locale: Locale; supplier?: string }[];
  part: Omit<PartDoc, '_id' | 'model' | 'createdAt'> & { model: { fileName: string; source: string; license: string } };
}

const hashes = new Map<string, string>();
async function hashPw(pw: string) {
  let h = hashes.get(pw);
  if (!h) hashes.set(pw, (h = await bcrypt.hash(pw, 10)));
  return h;
}

export async function modelStats(file: string): Promise<{ sizeBytes: number; triangles: number }> {
  const buf = await readFile(file).catch(() => {
    throw new Error(`Model not found at ${file}. Run: npm run gen:model`);
  });
  const doc = await new NodeIO().readBinary(new Uint8Array(buf));
  let triangles = 0;
  for (const mesh of doc.getRoot().listMeshes()) {
    for (const p of mesh.listPrimitives()) triangles += (p.getIndices()?.getCount() ?? p.getAttribute('POSITION')?.getCount() ?? 0) / 3;
  }
  return { sizeBytes: buf.length, triangles };
}

/** Idempotent: wipes every domain collection and recreates the demo data, the clock offset and the first audit entries. */
export async function runSeed(opts: { demo?: boolean } = {}): Promise<void> {
  const data = JSON.parse(await readFile(config.seedFile, 'utf8')) as SeedData;
  await Promise.all(Object.values(cols).map((c) => c.deleteMany({})));
  await initCounters();
  clock.apply(0);
  const now = clock.now();

  const suppliers: (SupplierDoc & { key: string })[] = data.suppliers.map(({ key, ...s }) => ({ key, _id: new ObjectId(), ...s, createdAt: now, updatedAt: now }));
  const codes = suppliers.flatMap((s) => s.sites.map((x) => Number(x.supplierCode?.split('-')[2] ?? 0)));
  await cols.counters.updateOne({ _id: 'supplierCode' }, { $set: { seq: Math.max(0, ...codes) } });
  await cols.suppliers.insertMany(suppliers.map(({ key, ...s }) => (void key, s)));

  const users: UserDoc[] = await Promise.all(
    data.users.map(async (u): Promise<UserDoc> => ({
      _id: new ObjectId(), email: u.email.toLowerCase(), name: u.name, role: u.role, locale: u.locale, passwordHash: await hashPw(u.password), createdAt: now,
      ...(u.supplier ? { supplierId: suppliers.find((s) => s.key === u.supplier)?._id } : {}),
    })),
  );
  await cols.users.insertMany(users);

  const stats = await modelStats(path.join(config.modelsDir, data.part.model.fileName));
  const part: PartDoc = { _id: new ObjectId(), ...data.part, model: { ...data.part.model, ...stats }, createdAt: now };
  await cols.parts.insertOne(part);

  await tx(async (t) => {
    for (const s of suppliers) {
      await appendAudit(t, { actor: SYSTEM, action: 'seed', entity: { type: 'supplier', id: s._id.toHexString() }, supplierId: s._id.toHexString(), to: s.state, data: { name: s.name } });
    }
  });
  if (opts.demo ?? config.seedDemo) await seedDemo(users, suppliers, part);
  if (config.seedBench) await seedBench(users, suppliers, part);
  log.info(`seeded ${suppliers.length} suppliers, ${users.length} users, 1 part`);
}

/** Optional: a sent RFQ with Apex (clean workbook) and Kaito (messy workbook) versions queued for extraction. */
async function seedDemo(users: UserDoc[], suppliers: SupplierDoc[], part: PartDoc) {
  const buyer = users.find((u) => u.role === 'buyer');
  const manager = users.find((u) => u.role === 'manager');
  const apex = suppliers.find((s) => s.name === 'Apex Castings');
  const kaito = suppliers.find((s) => s.name === 'Kaito Precision');
  if (!buyer || !manager || !apex || !kaito) return;
  const samples: [SupplierDoc, string][] = [[apex, 'sample_clean.xlsx'], [kaito, 'sample_messy.xlsx']];
  for (const [, f] of samples) if (!(await stat(path.join(config.samplesDir, f)).catch(() => null))) return log.warn(`SEED_DEMO skipped: ${f} not found in ${config.samplesDir}`);

  const now = clock.now();
  const rfq: RfqDoc = {
    _id: new ObjectId(), number: `RFQ-${now.getUTCFullYear()}-0001`, title: `Demo RFQ for ${part.name}`, partIds: [part._id],
    partsSnapshot: [{ partId: part._id, partNumber: part.partNumber, name: part.name, revision: part.revision }], quantity: part.annualVolume, currency: 'EUR',
    deadlineAt: new Date(now.getTime() + config.defaultRfqDays * 86_400_000), round: 1, status: 'sent', bidList: [apex, kaito].map((s) => ({ supplierId: s._id, addedAt: now, addedBy: buyer._id })),
    buyerId: buyer._id, createdAt: now, updatedAt: now, sentAt: now,
  };
  const approval: ApprovalDoc = {
    _id: new ObjectId(), kind: 'bidlist', rfqId: rfq._id, targetId: rfq._id, requestedBy: buyer._id, requestedAt: now, dueAt: addWorkingDays(now, config.approvalSlaWorkingDays),
    status: 'approved', decidedBy: manager._id, decidedAt: now, escalated: false,
  };
  rfq.bidListApprovalId = approval._id;
  await cols.counters.updateOne({ _id: 'rfqNumber' }, { $set: { seq: 1 } });
  await cols.rfqs.insertOne(rfq);
  await cols.approvals.insertOne(approval);

  await tx(async (t) => {
    const payload = { rfqId: rfq._id.toHexString(), round: 1 };
    await enqueueJob(t, 'rfq.reminder', new Date(Math.max(now.getTime(), rfq.deadlineAt.getTime() - config.reminderHoursBefore * 3_600_000)), payload, `rfq.reminder:${payload.rfqId}:1`);
    await enqueueJob(t, 'rfq.close', rfq.deadlineAt, payload, `rfq.close:${payload.rfqId}:1`);
    await appendAudit(t, { actor: SYSTEM, action: 'rfq.sent', entity: { type: 'rfq', id: payload.rfqId }, rfqId: payload.rfqId, to: 'sent', data: { demo: true } });
    for (const [sup, sample] of samples) {
      const user = users.find((u) => u.supplierId?.equals(sup._id));
      if (!user) continue;
      const src = path.join(config.samplesDir, sample);
      const fileId = new ObjectId();
      await mkdir(path.join(config.filesDir, sup._id.toHexString()), { recursive: true });
      const dest = path.join(config.filesDir, sup._id.toHexString(), fileId.toHexString());
      await copyFile(src, dest);
      const buf = await readFile(src);
      const quoteId = new ObjectId();
      const versionId = new ObjectId();
      const quote: QuoteDoc = { _id: quoteId, rfqId: rfq._id, supplierId: sup._id, status: 'submitted', latestVersionId: versionId, latestVersionNo: 1, documents: [], createdAt: now, updatedAt: now };
      const file: FileDoc = {
        _id: fileId, supplierId: sup._id, rfqId: rfq._id, quoteId, kind: 'cost_breakdown', originalName: sample, mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        sizeBytes: buf.length, sha256: createHash('sha256').update(buf).digest('hex'), storagePath: `${sup._id.toHexString()}/${fileId.toHexString()}`, uploadedBy: user._id, createdAt: now,
      };
      const version: QuoteVersionDoc = {
        _id: versionId, quoteId, rfqId: rfq._id, supplierId: sup._id, versionNo: 1, round: 1, fileId, fileName: sample, submittedBy: user._id, submittedAt: now,
        extraction: { status: 'queued', attempts: 0 }, corrections: [], review: { status: 'pending' },
      };
      await cols.quotes.insertOne(quote, { session: t.session });
      await cols.files.insertOne(file, { session: t.session });
      await cols.quoteVersions.insertOne(version, { session: t.session });
      await enqueueJob(t, 'quote.extract', now, { versionId: versionId.toHexString(), rfqId: payload.rfqId }, `quote.extract:${versionId.toHexString()}`);
      await appendAudit(t, { actor: SYSTEM, action: 'quote.version_submitted', entity: { type: 'quoteVersion', id: versionId.toHexString() }, rfqId: payload.rfqId, supplierId: sup._id.toHexString(), to: 'queued', data: { demo: true, file: sample } });
    }
  });
}
