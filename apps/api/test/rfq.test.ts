import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { cols } from '../src/db';
import { as, draftRfq, sentRfq, seedFresh, setupEnv, submitRfq, supplierId, teardownEnv } from './helpers';

beforeAll(setupEnv);
afterAll(teardownEnv);
beforeEach(seedFresh);

describe('bid-list rule', () => {
  it('rejects candidate and blocked suppliers with their states, accepts approved and active', async () => {
    const buyer = await as('buyer');
    const { rfqId } = await draftRfq();
    const [rhein, delta, apex, kaito] = await Promise.all((['rhein', 'delta', 'apex', 'kaito'] as const).map(supplierId));
    const bad = await buyer.put(`/rfqs/${rfqId}/bid-list`).send({ supplierIds: [rhein, delta, apex] });
    expect(bad.status).toBe(422);
    expect(bad.body.error.code).toBe('SUPPLIER_NOT_ELIGIBLE');
    expect(bad.body.error.details.ineligible).toEqual(expect.arrayContaining([{ supplierId: rhein, state: 'candidate' }, { supplierId: delta, state: 'blocked' }]));
    expect(bad.body.error.details.ineligible).toHaveLength(2);
    const ok = await buyer.put(`/rfqs/${rfqId}/bid-list`).send({ supplierIds: [apex, kaito] });
    expect(ok.status).toBe(200);
    expect(ok.body.bidList.map((b: { supplierState: string }) => b.supplierState).sort()).toEqual(['active', 'approved']);
  });

  it('is frozen after the bid list is submitted', async () => {
    const buyer = await as('buyer');
    const { rfqId, supplierIds } = await draftRfq();
    await submitRfq(rfqId);
    const res = await buyer.put(`/rfqs/${rfqId}/bid-list`).send({ supplierIds: [supplierIds[0]] });
    expect(res.status).toBe(409);
    expect((await buyer.patch(`/rfqs/${rfqId}`).send({ quantity: 5 })).status).toBe(409);
  });

  it('send is refused when a supplier was blocked after approval', async () => {
    const { rfqId, supplierIds } = await draftRfq();
    const approvalId = await submitRfq(rfqId);
    const m = await as('manager');
    await m.post(`/approvals/${approvalId}/decision`).send({ decision: 'approve' });
    await m.post(`/suppliers/${supplierIds[1]}/transitions`).send({ to: 'blocked', reason: 'late finding' });
    const res = await (await as('buyer')).post(`/rfqs/${rfqId}/send`).send({});
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('BIDLIST_INELIGIBLE');
    expect((await m.get(`/rfqs/${rfqId}`)).body.status).toBe('approved');
  });

  it('refuses to submit an empty bid list', async () => {
    const res = await (await as('buyer')).post('/rfqs').send({ partId: (await cols.parts.findOne({}))!._id.toHexString(), quantity: 10, currency: 'EUR' });
    const sub = await (await as('buyer')).post(`/rfqs/${res.body.id}/submit-bid-list`).send({});
    expect(sub.status).toBe(422);
  });
});

describe('RFQ life cycle', () => {
  it('cannot be sent before the manager approves', async () => {
    const { rfqId } = await draftRfq();
    const buyer = await as('buyer');
    const early = await buyer.post(`/rfqs/${rfqId}/send`).send({});
    expect(early.status).toBe(409);
    expect(early.body.error.code).toBe('ILLEGAL_TRANSITION');
    await submitRfq(rfqId);
    expect((await buyer.post(`/rfqs/${rfqId}/send`).send({})).status).toBe(409);
  });

  it('a manager rejection returns the RFQ to draft with the comment kept', async () => {
    const { rfqId } = await draftRfq();
    const approvalId = await submitRfq(rfqId);
    const m = await as('manager');
    expect((await m.post(`/approvals/${approvalId}/decision`).send({ decision: 'reject' })).status).toBe(400);
    const rej = await m.post(`/approvals/${approvalId}/decision`).send({ decision: 'reject', comment: 'add a second source' });
    expect(rej.body).toMatchObject({ status: 'rejected', comment: 'add a second source' });
    expect((await m.get(`/rfqs/${rfqId}`)).body.status).toBe('draft');
    expect((await m.post(`/approvals/${approvalId}/decision`).send({ decision: 'approve' })).status).toBe(409);
  });

  it('sending creates one quote per supplier, reminder and close jobs, notifications and audit entries', async () => {
    const { rfqId, supplierIds } = await sentRfq();
    expect(await cols.quotes.countDocuments({})).toBe(2);
    const jobs = await cols.jobs.find({ 'payload.rfqId': rfqId, type: { $in: ['rfq.reminder', 'rfq.close'] } }).toArray();
    expect(jobs.map((j) => j.type).sort()).toEqual(['rfq.close', 'rfq.reminder']);
    const invited = await cols.notifications.find({ type: 'rfq.invited', channel: 'inapp' }).toArray();
    expect(invited).toHaveLength(2);
    expect(await cols.notifications.countDocuments({ type: 'rfq.invited', channel: 'email' })).toBe(2);
    const actions = (await cols.auditLog.find({ rfqId }).sort({ seq: 1 }).toArray()).map((a) => a.action);
    expect(actions).toEqual(['rfq.created', 'rfq.bidlist_set', 'approval.requested', 'rfq.bidlist_submitted', 'approval.approved', 'rfq.sent']);
    expect((await (await as('apex')).get(`/rfqs/${rfqId}`)).body.canUpload).toBe(true);
    expect(supplierIds).toHaveLength(2);
  });
});
