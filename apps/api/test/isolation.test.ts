import { readdirSync } from 'node:fs';
import path from 'node:path';
import { ObjectId } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { config } from '../src/config';
import { cols } from '../src/db';
import { runDueJobs } from '../src/jobs';
import { as, connectSocket, draftRfq, loginAs, nextEvent, partId, seedFresh, sentRfq, setupEnv, submitRfq, supplierId, teardownEnv, upload } from './helpers';

// Supplier A = Apex, B = Kaito (both invited), Rheinform is never invited.
let rfqId = '';
let kaitoOnlyRfq = '';
let bQuoteId = '';
let bVersionId = '';
let bFileId = '';
let part = '';
let kaitoId = '';

beforeAll(async () => {
  await setupEnv();
  await seedFresh();
  ({ rfqId } = await sentRfq());
  const up = await upload('kaito', rfqId);
  bVersionId = up.body.id;
  await upload('apex', rfqId);
  await runDueJobs();
  const v = await cols.quoteVersions.findOne({ _id: new ObjectId(bVersionId) });
  bQuoteId = v!.quoteId.toHexString();
  bFileId = v!.fileId.toHexString();
  part = await partId();
  kaitoId = await supplierId('kaito');
  const d = await draftRfq({ suppliers: ['kaito'] });
  kaitoOnlyRfq = d.rfqId;
  const approvalId = await submitRfq(kaitoOnlyRfq);
  await (await as('manager')).post(`/approvals/${approvalId}/decision`).send({ decision: 'approve' });
  await (await as('buyer')).post(`/rfqs/${kaitoOnlyRfq}/send`).send({});
});
afterAll(teardownEnv);

describe('supplier isolation (A = Apex)', () => {
  it('lists only its own invitations and hides internal data', async () => {
    const a = await as('apex');
    const list = await a.get('/rfqs');
    expect(list.body.map((r: { id: string }) => r.id)).toEqual([rfqId]);
    const one = await a.get(`/rfqs/${rfqId}`);
    expect(one.body.bidList).toBeUndefined();
    expect(one.body.bidListApproval).toBeUndefined();
    expect(one.body.quote.supplierName).toBe('Apex Castings');
  });

  it.each([
    ['uninvited RFQ', (id: Record<string, string>) => `/rfqs/${id.kaitoOnlyRfq}`, 'get'],
    ['B quote versions', (id: Record<string, string>) => `/quotes/${id.bQuoteId}/versions`, 'get'],
    ['B version', (id: Record<string, string>) => `/quote-versions/${id.bVersionId}`, 'get'],
    ['B file', (id: Record<string, string>) => `/files/${id.bFileId}`, 'get'],
    ['B retry', (id: Record<string, string>) => `/quote-versions/${id.bVersionId}/retry`, 'post'],
    ['B supplier record', (id: Record<string, string>) => `/suppliers/${id.kaitoId}`, 'get'],
    ['quotes of an uninvited RFQ', (id: Record<string, string>) => `/rfqs/${id.kaitoOnlyRfq}/quotes`, 'get'],
    ['comments of an uninvited RFQ', (id: Record<string, string>) => `/rfqs/${id.kaitoOnlyRfq}/comments`, 'get'],
    ['upload to an uninvited RFQ', (id: Record<string, string>) => `/rfqs/${id.kaitoOnlyRfq}/quote/versions`, 'upload'],
    ['malformed id', () => '/quote-versions/not-an-id', 'get'],
  ] as const)('%s -> 404 NOT_FOUND', async (_n, url, method) => {
    const a = await as('apex');
    const u = url({ kaitoOnlyRfq, bQuoteId, bVersionId, bFileId, kaitoId });
    const res = method === 'upload' ? await a.post(u).attach('file', Buffer.from('x'), 'q.xlsx') : await a[method](u);
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });

  it('GET /rfqs/:id/quotes returns only its own quote', async () => {
    const res = await (await as('apex')).get(`/rfqs/${rfqId}/quotes`);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].supplierName).toBe('Apex Castings');
  });

  it('comments: thread param and body supplierId are ignored', async () => {
    const k = await as('kaito');
    await k.post(`/rfqs/${rfqId}/comments`).send({ body: 'Kaito private question' });
    const a = await as('apex');
    const posted = await a.post(`/rfqs/${rfqId}/comments`).send({ body: 'hello', supplierId: kaitoId });
    expect(posted.status).toBe(201);
    expect(posted.body.supplierId).toBe(await supplierId('apex'));
    const list = await a.get(`/rfqs/${rfqId}/comments?supplierId=${kaitoId}`);
    expect(list.body.map((c: { body: string }) => c.body)).toEqual(['hello']);
    const buyer = await (await as('buyer')).get(`/rfqs/${rfqId}/comments`);
    expect(buyer.body).toHaveLength(2);
  });

  it('upload ignores a supplierId in the body and stores under the token supplier', async () => {
    const apexId = await supplierId('apex');
    const res = await (await as('apex')).post(`/rfqs/${rfqId}/quote/versions`).field('supplierId', kaitoId).attach('file', Buffer.alloc(32, 1), 'quote.xlsx');
    expect(res.status).toBe(202);
    const f = await cols.files.findOne({ _id: (await cols.quoteVersions.findOne({ _id: new ObjectId(res.body.id) }))!.fileId });
    expect(f!.supplierId.toHexString()).toBe(apexId);
    expect(f!.storagePath.startsWith(`${apexId}/`)).toBe(true);
    expect(readdirSync(path.join(config.filesDir, apexId)).length).toBeGreaterThan(0);
  });

  it('the model stream is owner-checked: invited ok, uninvited 404', async () => {
    expect((await (await as('apex')).get(`/parts/${part}/model`)).status).toBe(200);
    const rhein = await (await as('rhein')).get(`/parts/${part}/model`);
    expect(rhein.status).toBe(404);
    expect((await (await as('rhein')).get(`/parts/${part}`)).status).toBe(404);
  });

  it('owner downloads the file; the download is audited', async () => {
    const res = await (await as('kaito')).get(`/files/${bFileId}`);
    expect(res.status).toBe(200);
    expect(res.headers['content-disposition']).toContain("filename*=UTF-8''quote.xlsx");
    expect(await cols.auditLog.countDocuments({ action: 'file.downloaded', 'entity.id': bFileId })).toBe(1);
  });
});

describe('socket rooms', () => {
  it('refuses to join an uninvited RFQ and never leaks another supplier thread', async () => {
    const a = connectSocket(await loginAs('apex'));
    const k = connectSocket(await loginAs('kaito'));
    await Promise.all([nextEvent(a, 'connect'), nextEvent(k, 'connect')]);
    const ack = (s: typeof a, id: string) => s.emitWithAck('rfq:join', { rfqId: id }) as Promise<{ ok: boolean; error?: string }>;
    expect(await ack(a, kaitoOnlyRfq)).toEqual({ ok: false, error: 'NOT_FOUND' });
    expect(await ack(a, rfqId)).toEqual({ ok: true });
    expect(await ack(k, rfqId)).toEqual({ ok: true });
    const leaked: unknown[] = [];
    a.on('comment.created', (c) => leaked.push(c));
    const own = nextEvent<{ body: string }>(k, 'comment.created');
    await (await as('kaito')).post(`/rfqs/${rfqId}/comments`).send({ body: 'only for kaito' });
    expect((await own).body).toBe('only for kaito');
    await new Promise((r) => setTimeout(r, 150));
    expect(leaked).toEqual([]);
  });

  it('rejects a socket with a bad token', async () => {
    const s = connectSocket('garbage');
    const err = await new Promise<Error>((r) => s.once('connect_error', r));
    expect(err.message).toBe('UNAUTHENTICATED');
  });
});
