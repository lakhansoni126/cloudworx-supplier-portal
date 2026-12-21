import { ObjectId } from 'mongodb';
import { io as connectIo } from 'socket.io-client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { signToken } from '../src/auth';
import { config } from '../src/config';
import { cols } from '../src/db';
import { claimJob, runDueJobs } from '../src/jobs';
import type { UserDoc } from '../src/types';
import { advance, anon, as, baseUrl, connectSocket, draftRfq, hoursFromNow, loginAs, seedFresh, sentRfq, setupEnv, stub, submitRfq, supplierId, teardownEnv, upload } from './helpers';

beforeAll(setupEnv);
afterAll(teardownEnv);
beforeEach(seedFresh);

const past = (ms: number) => new Date(Date.now() - ms);

describe('state guards', () => {
  it('send on a closed RFQ is a clean 409 (not a duplicate-key 500) and rounds on an approved RFQ is refused', async () => {
    const buyer = await as('buyer');
    const { rfqId } = await sentRfq({ hours: 48 });
    await advance(49);
    const send = await buyer.post(`/rfqs/${rfqId}/send`).send({});
    expect([send.status, send.body.error.code]).toEqual([409, 'ILLEGAL_TRANSITION']);

    const d = await draftRfq();
    const approvalId = await submitRfq(d.rfqId);
    await (await as('manager')).post(`/approvals/${approvalId}/decision`).send({ decision: 'approve' });
    const rounds = await buyer.post(`/rfqs/${d.rfqId}/rounds`).send({ deadlineAt: hoursFromNow(100) });
    expect([rounds.status, rounds.body.error.code]).toEqual([409, 'ILLEGAL_TRANSITION']);
    expect((await buyer.get(`/rfqs/${d.rfqId}`)).body).toMatchObject({ status: 'approved', round: 1 });
  });

  it('award is refused when the latest version is from an older round', async () => {
    const { rfqId } = await sentRfq({ hours: 48 });
    const buyer = await as('buyer');
    const up = await upload('apex', rfqId);
    await runDueJobs();
    await buyer.post(`/quote-versions/${up.body.id}/confirm`).send({});
    await advance(49);
    expect((await buyer.post(`/rfqs/${rfqId}/rounds`).send({ deadlineAt: hoursFromNow(48) })).status).toBe(200);
    await advance(49);
    const res = await buyer.post(`/rfqs/${rfqId}/award`).send({ splits: [{ supplierId: await supplierId('apex'), sharePct: 100 }], rationale: 'x' });
    expect(res.status).toBe(422);
    expect(res.body.error.details.offenders).toEqual([expect.objectContaining({ reason: 'no quote in the current round' })]);
  });
});

describe('extraction contract', () => {
  it('a workbook without the RFQ part cannot be confirmed and the comparison shows no price for it', async () => {
    const { rfqId } = await sentRfq();
    stub.mode = 'missingPart';
    const up = await upload('apex', rfqId);
    await runDueJobs();
    const buyer = await as('buyer');
    const res = await buyer.post(`/quote-versions/${up.body.id}/confirm`).send({});
    expect([res.status, res.body.error.code]).toEqual([422, 'REVIEW_INCOMPLETE']);
    expect(res.body.error.details.pending).toContainEqual({ partNumber: 'BRK-1001', field: null });
    const cmp = await buyer.get(`/rfqs/${rfqId}/comparison`);
    expect(cmp.body.rows.find((r: { supplierName: string }) => r.supplierName === 'Apex Castings').fields).toEqual({});
  });

  it('real docs output for sample_messy.xlsx: upload -> review -> confirm; suppliers never see corrected totals', async () => {
    const { rfqId } = await sentRfq();
    stub.mode = 'fixture';
    const up = await upload('apex', rfqId);
    await runDueJobs();
    const buyer = await as('buyer');
    const id = up.body.id as string;
    const early = await buyer.post(`/quote-versions/${id}/confirm`).send({});
    expect(early.status).toBe(422);
    expect(early.body.error.details.pending).toEqual(expect.arrayContaining([
      { partNumber: null, field: 'currency' }, { partNumber: 'BRK-1001', field: 'tooling' }, { partNumber: 'BRK-1001', field: 'totalUnitPrice' },
    ]));
    for (const field of ['tooling', 'logistics', 'totalUnitPrice']) {
      expect((await buyer.patch(`/quote-versions/${id}/fields`).send({ partNumber: 'BRK-1001', field, action: field === 'tooling' ? 'correct' : 'accept', value: 1.2 })).status).toBe(200);
    }
    const cur = await buyer.patch(`/quote-versions/${id}/fields`).send({ partNumber: null, field: 'currency', action: 'correct', value: 'EUR' });
    expect(cur.body).toMatchObject({ needsReview: false, pendingCount: 0, totals: { totalUnitPrice: 20, currency: 'EUR' } });
    expect((await buyer.post(`/quote-versions/${id}/confirm`).send({})).status).toBe(200);
    const mine = await (await as('apex')).get(`/quote-versions/${id}`);
    expect(mine.body.totals).toEqual({ totalUnitPrice: 20, currency: 'USD' }); // raw extraction, not the buyer's EUR correction
    const stored = await cols.quoteVersions.findOne({ _id: new ObjectId(id) });
    expect(stored).toMatchObject({ needsReview: false, pendingCount: 0 });
  });
});

describe('job queue', () => {
  const enqueue = async (over: Record<string, unknown> = {}) => {
    const _id = new ObjectId();
    await cols.jobs.insertOne({ _id, type: 'rfq.reminder', runAt: past(1000), status: 'pending', attempts: 0, maxAttempts: 3, payload: { rfqId: _id.toHexString(), round: 1 }, dedupeKey: `t:${_id}`, createdAt: new Date(), ...over } as never);
    return _id;
  };

  it('concurrent claims hand a job to exactly one worker', async () => {
    await enqueue();
    const got = await Promise.all(Array.from({ length: 6 }, () => claimJob(new Date())));
    expect(got.filter(Boolean)).toHaveLength(1);
    expect(got.find(Boolean)).toMatchObject({ status: 'running', attempts: 1 });
  });

  it('reclaims a stale lock, but a job out of attempts is failed instead of reclaimed forever', async () => {
    const stale = await enqueue({ status: 'running', attempts: 1, lockedUntil: past(1000) });
    expect(await claimJob(new Date())).toMatchObject({ _id: stale, attempts: 2 });
    const dead = await enqueue({ status: 'running', attempts: 3, lockedUntil: past(1000) });
    expect(await claimJob(new Date())).toBeNull();
    await runDueJobs();
    expect(await cols.jobs.findOne({ _id: dead })).toMatchObject({ status: 'failed' });
  });

  it('an unexpected error on the last attempt fails the version instead of leaving it processing', async () => {
    const { rfqId } = await sentRfq();
    const up = await upload('apex', rfqId);
    const v = (await cols.quoteVersions.findOne({ _id: new ObjectId(up.body.id) }))!;
    await cols.files.deleteOne({ _id: v.fileId }); // handler throws "rfq or file missing"
    await cols.jobs.updateOne({ dedupeKey: `quote.extract:${up.body.id}` }, { $set: { attempts: 5 } }); // maxAttempts 6: next claim is the last
    expect(await runDueJobs()).toEqual([expect.objectContaining({ type: 'quote.extract', status: 'failed' })]);
    expect((await cols.quoteVersions.findOne({ _id: v._id }))!.extraction).toMatchObject({ status: 'failed', lastError: expect.stringMatching(/missing/) });
    expect(await cols.auditLog.countDocuments({ action: 'extraction.failed', 'entity.id': up.body.id })).toBe(1);
  });

  it('retry recreates a missing job, and cancelling the RFQ fails versions that would never run', async () => {
    const { rfqId } = await sentRfq();
    stub.mode = 'unreadable';
    const up = await upload('apex', rfqId);
    await runDueJobs();
    await cols.jobs.deleteOne({ dedupeKey: `quote.extract:${up.body.id}` });
    stub.mode = 'clean';
    expect((await (await as('apex')).post(`/quote-versions/${up.body.id}/retry`).send({})).status).toBe(200);
    expect(await cols.jobs.findOne({ dedupeKey: `quote.extract:${up.body.id}` })).toMatchObject({ status: 'pending', attempts: 0, maxAttempts: 6 });
    expect(await runDueJobs()).toEqual([expect.objectContaining({ status: 'done' })]);

    const second = await upload('kaito', rfqId);
    expect((await (await as('buyer')).post(`/rfqs/${rfqId}/cancel`).send({ reason: 'dropped' })).status).toBe(200);
    expect((await cols.quoteVersions.findOne({ _id: new ObjectId(second.body.id) }))!.extraction).toMatchObject({ status: 'failed', lastError: 'RFQ cancelled' });
  });
});

describe('supplier guards', () => {
  it('a blocked supplier can neither upload nor comment, and nothing is written to disk for the refused upload', async () => {
    const { rfqId } = await sentRfq();
    const apex = await supplierId('apex');
    expect((await (await as('manager')).post(`/suppliers/${apex}/transitions`).send({ to: 'blocked', reason: 'audit' })).status).toBe(200);
    const up = await upload('apex', rfqId);
    expect([up.status, up.body.error.code]).toEqual([409, 'SUPPLIER_BLOCKED']);
    const c = await (await as('apex')).post(`/rfqs/${rfqId}/comments`).send({ body: 'hello' });
    expect([c.status, c.body.error.code]).toEqual([409, 'SUPPLIER_BLOCKED']);
    expect(await cols.files.countDocuments({})).toBe(0);
  });

  it('rate-limits uploads per supplier', async () => {
    const { rfqId } = await sentRfq();
    config.uploadRatePerMin = 2;
    try {
      const codes = [];
      for (let i = 0; i < 3; i++) codes.push((await upload('apex', rfqId)).status);
      expect(codes).toEqual([202, 202, 429]);
    } finally {
      config.uploadRatePerMin = 30;
    }
  });

  it('serves the Content-Type from the file extension, not the client-declared mime, and limits extra documents', async () => {
    const { rfqId } = await sentRfq();
    const a = await as('apex');
    const up = await a.post(`/rfqs/${rfqId}/quote/versions`).attach('file', Buffer.alloc(32, 1), { filename: 'q.xlsx', contentType: 'text/html' });
    const v = await cols.quoteVersions.findOne({ _id: new ObjectId(up.body.id) });
    const dl = await a.get(`/files/${v!.fileId.toHexString()}`);
    expect(dl.headers['content-type']).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    const doc = await a.post(`/rfqs/${rfqId}/quote/documents`).field('kind', 'quality').attach('file', Buffer.alloc(8, 1), 'page.html');
    expect(doc.status).toBe(415);
  });
});

describe('dev clock and sockets', () => {
  it('only the manager may move the clock; reset is audited as clock.reset', async () => {
    expect((await (await as('buyer')).post('/dev/clock/advance').send({ hours: 1 })).status).toBe(403);
    const m = await as('manager');
    expect((await m.post('/dev/clock/advance').send({ hours: 1 })).status).toBe(200);
    expect((await m.post('/dev/clock/reset').send({})).status).toBe(200);
    expect(await cols.auditLog.countDocuments({ action: 'clock.reset' })).toBe(1);
    expect(await cols.auditLog.countDocuments({ action: 'clock.advanced' })).toBe(1);
  });

  it('rejects a supplier token without a supplierId at the socket handshake, and accepts a normal one', async () => {
    const bad = signToken({ _id: new ObjectId(), role: 'supplier', name: 'x' } as UserDoc);
    const s = connectIo(baseUrl, { auth: { token: bad }, transports: ['websocket'], reconnection: false });
    const err = await new Promise<Error>((resolve) => s.once('connect_error', resolve));
    s.disconnect();
    expect(err.message).toBe('UNAUTHENTICATED');
    const ok = connectSocket(await loginAs('apex'));
    await new Promise<void>((r) => ok.once('connect', () => r()));
    expect(ok.connected).toBe(true);
    expect((await anon().post('/api/auth/login').send({ email: 'nobody@x.test', password: 'whatever' })).status).toBe(401);
  });
});
