// Opt-in volume data for scripts/bench (BENCH_SEED=true). Never runs in the normal seed.
// 10 suppliers (8 biddable), 200 RFQs (5 bidders each, Apex always one), 3 extracted versions per quote.
import { copyFile, mkdir, readFile } from 'node:fs/promises';
import { openAsBlob } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { ObjectId } from 'mongodb';
import { clock } from '../clock';
import { config } from '../config';
import { cols } from '../db';
import { computeTotals, reviewSummary } from '../domain/review';
import { log } from '../log';
import type { ExtractionResult, FileDoc, PartDoc, QuoteDoc, QuoteVersionDoc, RfqDoc, RfqStatus, SupplierDoc, UserDoc } from '../types';

const RFQS = 200;
const BIDDERS = 5;
const VERSIONS = 3;
const SAMPLE = 'sample_clean.xlsx';
const STATUSES: RfqStatus[] = ['sent', 'sent', 'closed', 'awarded'];

/** One real extraction result, reused by every version so the payload size and shape are realistic. */
async function sampleResult(): Promise<ExtractionResult> {
  for (let i = 0; i < 30; i++) {
    const form = new FormData();
    form.append('file', await openAsBlob(path.join(config.samplesDir, SAMPLE)), SAMPLE);
    form.append('expected_currency', 'EUR');
    const res = await fetch(`${config.docsUrl}/extract`, { method: 'POST', body: form }).catch(() => null);
    if (res?.ok) return (await res.json()) as ExtractionResult;
    await new Promise((r) => setTimeout(r, 1000)); // the docs service may still be booting
  }
  throw new Error('BENCH_SEED needs the docs service');
}

export async function seedBench(users: UserDoc[], suppliers: SupplierDoc[], part: PartDoc): Promise<void> {
  const buyer = users.find((u) => u.role === 'buyer');
  const apex = suppliers.find((s) => s.name === 'Apex Castings');
  if (!buyer || !apex) return;
  const result = await sampleResult();
  const now = clock.now();

  const extra: SupplierDoc[] = Array.from({ length: Math.max(0, 10 - suppliers.length) }, (_, i) => ({
    _id: new ObjectId(), name: `Bench Supplier ${i + 1}`, country: 'DE', state: 'active', commodities: [part.commodity], contacts: [],
    sites: [{ siteId: `bench-${i + 1}`, name: 'Main', city: 'Stuttgart', country: 'DE' }], createdAt: now, updatedAt: now,
  }));
  if (extra.length) await cols.suppliers.insertMany(extra);
  const others = [...suppliers, ...extra].filter((s) => s !== apex && (s.state === 'active' || s.state === 'approved'));

  // one stored workbook per supplier, shared by every file row (the download endpoint only needs a real path)
  const sample = path.join(config.samplesDir, SAMPLE);
  const bytes = await readFile(sample);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const stored = new Map<string, string>();
  for (const s of [apex, ...others]) {
    const id = s._id.toHexString();
    await mkdir(path.join(config.filesDir, id), { recursive: true });
    await copyFile(sample, path.join(config.filesDir, id, 'bench-sample'));
    stored.set(id, `${id}/bench-sample`);
  }

  const rfqs: RfqDoc[] = [];
  const quotes: QuoteDoc[] = [];
  const files: FileDoc[] = [];
  const versions: QuoteVersionDoc[] = [];
  const baseSeq = (await cols.counters.findOne({ _id: 'rfqNumber' }))?.seq ?? 0;
  for (let i = 0; i < RFQS; i++) {
    const at = new Date(now.getTime() - (RFQS - i) * 3_600_000);
    const picked = [apex, ...others.slice(i % 4, (i % 4) + BIDDERS - 1)];
    const rfq: RfqDoc = {
      _id: new ObjectId(), number: `RFQ-${now.getUTCFullYear()}-${String(baseSeq + i + 1).padStart(4, '0')}`,
      title: `Bench RFQ ${i + 1} for ${part.name}`, partIds: [part._id], partsSnapshot: [{ partId: part._id, partNumber: part.partNumber, name: part.name, revision: part.revision }],
      quantity: 1000 + i, currency: 'EUR', deadlineAt: new Date(now.getTime() + 14 * 86_400_000), round: 1, status: STATUSES[i % STATUSES.length],
      bidList: picked.map((s) => ({ supplierId: s._id, addedAt: at, addedBy: buyer._id })), buyerId: buyer._id, createdAt: at, updatedAt: at, sentAt: at,
    };
    rfqs.push(rfq);
    for (const s of picked) {
      const quoteId = new ObjectId();
      let latest = quoteId;
      for (let n = 1; n <= VERSIONS; n++) {
        const fileId = new ObjectId();
        const versionId = new ObjectId();
        latest = versionId;
        const v: QuoteVersionDoc = {
          _id: versionId, quoteId, rfqId: rfq._id, supplierId: s._id, versionNo: n, round: 1, fileId, fileName: SAMPLE, submittedBy: buyer._id, submittedAt: at,
          extraction: { status: 'done', attempts: 1, startedAt: at, finishedAt: at, durationMs: 250 }, result, corrections: [], review: { status: 'pending' },
        };
        const totals = computeTotals(v, part.partNumber);
        versions.push({ ...v, ...reviewSummary(v), ...(totals ? { totals, rawTotals: totals } : {}) });
        files.push({
          _id: fileId, supplierId: s._id, rfqId: rfq._id, quoteId, kind: 'cost_breakdown', originalName: SAMPLE, mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          sizeBytes: bytes.length, sha256, storagePath: stored.get(s._id.toHexString()) ?? '', uploadedBy: buyer._id, createdAt: at,
        });
      }
      quotes.push({ _id: quoteId, rfqId: rfq._id, supplierId: s._id, status: 'submitted', latestVersionId: latest, latestVersionNo: VERSIONS, documents: [], createdAt: at, updatedAt: at });
    }
  }
  await cols.counters.updateOne({ _id: 'rfqNumber' }, { $set: { seq: baseSeq + RFQS } }, { upsert: true });
  await cols.rfqs.insertMany(rfqs);
  await cols.quotes.insertMany(quotes);
  await cols.files.insertMany(files);
  await cols.quoteVersions.insertMany(versions);
  log.info(`bench seed: ${RFQS} RFQs, ${quotes.length} quotes, ${versions.length} versions, ${others.length + 1} biddable suppliers`);
}
