import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { ObjectId } from 'mongodb';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { config } from '../src/config';
import { cols } from '../src/db';
import { runDueJobs } from '../src/jobs';
import { advance, as, connectSocket, loginAs, nextEvent, seedFresh, sentRfq, setupEnv, stub, teardownEnv, upload } from './helpers';

beforeAll(setupEnv);
afterAll(teardownEnv);
beforeEach(seedFresh);

describe('quote versions', () => {
  it('numbers uploads 1, 2 and leaves version 1 untouched byte for byte', async () => {
    const { rfqId } = await sentRfq();
    const v1 = (await upload('apex', rfqId, 'first.xlsx', 100)).body;
    await runDueJobs();
    const before = await cols.quoteVersions.findOne({ _id: new ObjectId(v1.id) });
    const v2 = (await upload('apex', rfqId, 'second.xlsx', 200)).body;
    await runDueJobs();
    expect([v1.versionNo, v2.versionNo]).toEqual([1, 2]);
    expect(await cols.quoteVersions.findOne({ _id: new ObjectId(v1.id) })).toEqual(before);
    const file = await cols.files.findOne({ _id: before!.fileId });
    const bytes = await readFile(path.join(config.filesDir, file!.storagePath));
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(file!.sha256);
    const list = await (await as('apex')).get(`/quotes/${before!.quoteId.toHexString()}/versions`);
    expect(list.body.map((v: { versionNo: number }) => v.versionNo)).toEqual([2, 1]);
  });

  it('rejects non-workbook uploads (415) and uploads over the size limit (413) without leaving files', async () => {
    const { rfqId } = await sentRfq();
    expect((await upload('apex', rfqId, 'malware.exe')).status).toBe(415);
    config.maxUploadMb = 1;
    const big = await upload('apex', rfqId, 'big.xlsx', 1024 * 1024 + 10);
    expect(big.status).toBe(413);
    expect(big.body.error.code).toBe('FILE_TOO_LARGE');
    expect(await cols.files.countDocuments({})).toBe(0);
  });
});

describe('extraction pipeline', () => {
  it('queues, processes through the doc service, and emits status to the supplier room', async () => {
    const { rfqId } = await sentRfq();
    const s = connectSocket(await loginAs('apex'));
    await nextEvent(s, 'connect');
    await s.emitWithAck('rfq:join', { rfqId });
    const events: string[] = [];
    s.on('quoteVersion.status', (e: { extraction: { status: string } }) => events.push(e.extraction.status));
    const res = await upload('apex', rfqId);
    expect(res.status).toBe(202);
    expect(res.body.extraction.status).toBe('queued');
    await runDueJobs();
    await new Promise((r) => setTimeout(r, 100));
    expect(events).toEqual(['queued', 'processing', 'done']);
    const v = await (await as('apex')).get(`/quote-versions/${res.body.id}`);
    expect(v.body).toMatchObject({ extraction: { status: 'done' }, totals: { totalUnitPrice: 26.05, currency: 'EUR' } });
    expect(stub.calls).toHaveLength(1);
    expect(stub.calls[0].body).toContain('EUR'); // expected_currency forwarded
    expect(stub.calls[0].body).toContain('BRK-1001'); // part_numbers forwarded
  });

  it('keeps the version queued with an attempt count while the doc service is down, then completes after backoff', async () => {
    const { rfqId } = await sentRfq();
    stub.mode = 'down';
    const up = await upload('apex', rfqId);
    await runDueJobs();
    let v = (await cols.quoteVersions.findOne({ _id: new ObjectId(up.body.id) }))!;
    expect(v.extraction).toMatchObject({ status: 'queued', attempts: 1 });
    expect(v.extraction.lastError).toMatch(/503/);
    stub.mode = 'clean';
    expect(await runDueJobs()).toEqual([]); // still backing off
    const r = await advance(0.1);
    expect(r.jobsRun).toEqual([expect.objectContaining({ type: 'quote.extract', status: 'done' })]);
    v = (await cols.quoteVersions.findOne({ _id: v._id }))!;
    expect(v.extraction).toMatchObject({ status: 'done', attempts: 2 });
  });

  it('shows an unreadable workbook as failed to the supplier, and retry re-queues it', async () => {
    const { rfqId } = await sentRfq();
    stub.mode = 'unreadable';
    const up = await upload('apex', rfqId, 'broken.xlsx');
    await runDueJobs();
    const a = await as('apex');
    const failed = await a.get(`/quote-versions/${up.body.id}`);
    expect(failed.body.extraction.status).toBe('failed');
    expect(failed.body.extraction.lastError).toMatch(/UNREADABLE_FILE/);
    expect(failed.body.flags[0].code).toBe('UNREADABLE_FILE');
    expect(await cols.notifications.countDocuments({ type: 'extraction.failed', channel: 'inapp' })).toBe(2); // supplier + buyer
    stub.mode = 'clean';
    const retry = await a.post(`/quote-versions/${up.body.id}/retry`).send({});
    expect(retry.body.extraction.status).toBe('queued');
    await runDueJobs();
    expect((await a.get(`/quote-versions/${up.body.id}`)).body.extraction.status).toBe('done');
    expect((await a.post(`/quote-versions/${up.body.id}/retry`).send({})).status).toBe(409);
  });
});

describe('buyer review', () => {
  it('flags need an explicit correction or acceptance before confirm; originals are kept and hidden from the supplier', async () => {
    const { rfqId } = await sentRfq();
    stub.mode = 'messy';
    const up = await upload('apex', rfqId);
    await runDueJobs();
    const buyer = await as('buyer');
    const id = up.body.id as string;

    const early = await buyer.post(`/quote-versions/${id}/confirm`).send({});
    expect(early.status).toBe(422);
    expect(early.body.error.code).toBe('REVIEW_INCOMPLETE');
    expect(early.body.error.details.pending).toEqual(expect.arrayContaining([
      { partNumber: null, field: 'currency' }, { partNumber: 'BRK-1001', field: 'tooling' }, { partNumber: 'BRK-1001', field: 'logistics' }, { partNumber: 'BRK-1001', field: 'totalUnitPrice' },
    ]));
    expect(early.body.error.details.pending).toHaveLength(4);

    expect((await buyer.patch(`/quote-versions/${id}/fields`).send({ partNumber: 'BRK-1001', field: 'tooling', action: 'correct' })).status).toBe(400);
    const fixed = await buyer.patch(`/quote-versions/${id}/fields`).send({ partNumber: 'BRK-1001', field: 'tooling', action: 'correct', value: 1.2, note: 'per phone call' });
    expect(fixed.status).toBe(200);
    const tooling = fixed.body.lines[0].fields.find((f: { field: string }) => f.field === 'tooling');
    expect(tooling).toMatchObject({ value: null, corrected: { value: 1.2, action: 'correct' }, flags: ['MISSING_VALUE'] });
    expect(fixed.body.corrections[0]).toMatchObject({ field: 'tooling', originalValue: null, value: 1.2 });

    for (const field of ['logistics', 'totalUnitPrice']) {
      expect((await buyer.patch(`/quote-versions/${id}/fields`).send({ partNumber: 'BRK-1001', field, action: 'accept' })).status).toBe(200);
    }
    const cur = await buyer.patch(`/quote-versions/${id}/fields`).send({ partNumber: null, field: 'currency', action: 'correct', value: 'EUR' });
    expect(cur.body.totals).toEqual({ totalUnitPrice: 20, currency: 'EUR' });

    const supplierView = await (await as('apex')).get(`/quote-versions/${id}`);
    expect(supplierView.body.corrections).toBeUndefined();
    expect(JSON.stringify(supplierView.body)).not.toContain('corrected');
    expect(supplierView.body.flags.length).toBe(4);

    const done = await buyer.post(`/quote-versions/${id}/confirm`).send({});
    expect(done.status).toBe(200);
    expect(done.body.review.status).toBe('confirmed');
    expect((await buyer.post(`/quote-versions/${id}/confirm`).send({})).status).toBe(409);
    expect((await buyer.patch(`/quote-versions/${id}/fields`).send({ partNumber: 'BRK-1001', field: 'tooling', action: 'accept' })).status).toBe(409);
    // the stored extraction result is untouched
    const stored = await cols.quoteVersions.findOne({ _id: new ObjectId(id) });
    expect(stored!.result!.lines[0].fields.find((f) => f.field === 'tooling')!.value).toBeNull();
  });

  it('a clean extraction confirms immediately and the comparison endpoint shows effective values', async () => {
    const { rfqId } = await sentRfq();
    const up = await upload('apex', rfqId);
    await runDueJobs();
    stub.mode = 'messy';
    await upload('kaito', rfqId);
    await runDueJobs();
    const buyer = await as('buyer');
    expect((await buyer.post(`/quote-versions/${up.body.id}/confirm`).send({})).status).toBe(200);
    const cmp = await buyer.get(`/rfqs/${rfqId}/comparison`);
    expect(cmp.body.fields).toContain('totalUnitPrice');
    const rows = Object.fromEntries(cmp.body.rows.map((r: { supplierName: string }) => [r.supplierName, r]));
    expect(rows['Apex Castings']).toMatchObject({ reviewStatus: 'confirmed', needsReview: false, extractionStatus: 'done' });
    expect(rows['Kaito Precision'].fields.tooling).toMatchObject({ needsReview: true, flags: ['MISSING_VALUE'] });
  });
});
