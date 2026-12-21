import { ObjectId } from 'mongodb';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { cols } from '../src/db';
import { runDueJobs } from '../src/jobs';
import { advance, as, hoursFromNow, seedFresh, sentRfq, setupEnv, supplierId, teardownEnv, upload } from './helpers';

beforeAll(setupEnv);
afterAll(teardownEnv);
beforeEach(seedFresh);

async function closedRfqWithQuotes(confirm: ('apex' | 'kaito')[]) {
  const { rfqId } = await sentRfq({ hours: 48 });
  const versions: Record<string, string> = {};
  for (const k of ['apex', 'kaito'] as const) versions[k] = (await upload(k, rfqId)).body.id;
  await runDueJobs();
  const buyer = await as('buyer');
  for (const k of confirm) await buyer.post(`/quote-versions/${versions[k]}/confirm`).send({});
  await advance(49);
  return { rfqId, versions };
}

describe('award', () => {
  it('60/40 split goes through manager approval, activates Kaito and awards the RFQ', async () => {
    const { rfqId } = await closedRfqWithQuotes(['apex', 'kaito']);
    const buyer = await as('buyer');
    const [apex, kaito] = [await supplierId('apex'), await supplierId('kaito')];
    const res = await buyer.post(`/rfqs/${rfqId}/award`).send({ splits: [{ supplierId: apex, sharePct: 60 }, { supplierId: kaito, sharePct: 40 }], rationale: 'dual source' });
    expect(res.status).toBe(201);
    expect(res.body.award.splits.map((s: { supplierName: string }) => s.supplierName)).toEqual(['Apex Castings', 'Kaito Precision']);
    expect((await buyer.get(`/rfqs/${rfqId}`)).body.status).toBe('award_pending');

    const m = await as('manager');
    const dec = await m.post(`/approvals/${res.body.approval.id}/decision`).send({ decision: 'approve' });
    expect(dec.body.status).toBe('approved');
    expect((await m.get(`/rfqs/${rfqId}`)).body.status).toBe('awarded');
    expect((await cols.suppliers.findOne({ _id: new ObjectId(kaito) }))!.state).toBe('active');
    expect((await cols.quotes.find({}).toArray()).map((q) => q.status)).toEqual(['awarded', 'awarded']);
    const actions = (await cols.auditLog.find({ rfqId }).toArray()).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(['award.created', 'award.approved', 'approval.approved']));
    expect(await cols.auditLog.countDocuments({ action: 'supplier.transition', to: 'active', 'actor.type': 'system' })).toBe(1);
    expect((await m.get('/audit/verify')).body.ok).toBe(true);
  });

  it('a rejected award returns the RFQ to closed', async () => {
    const { rfqId } = await closedRfqWithQuotes(['apex']);
    const apex = await supplierId('apex');
    const res = await (await as('buyer')).post(`/rfqs/${rfqId}/award`).send({ splits: [{ supplierId: apex, sharePct: 100 }], rationale: 'single' });
    await (await as('manager')).post(`/approvals/${res.body.approval.id}/decision`).send({ decision: 'reject', comment: 'need two sources' });
    expect((await (await as('buyer')).get(`/rfqs/${rfqId}`)).body.status).toBe('closed');
  });

  it.each([
    ['shares not summing to 100', ['apex', 'kaito'], [50, 40]],
    ['a zero share', ['apex', 'kaito'], [100, 0]],
    ['an unconfirmed version', ['apex', 'kaito'], [60, 40]],
  ] as const)('is refused with AWARD_INVALID for %s', async (name, keys, shares) => {
    const { rfqId } = await closedRfqWithQuotes(name === 'an unconfirmed version' ? ['apex'] : ['apex', 'kaito']);
    const splits = await Promise.all(keys.map(async (k, i) => ({ supplierId: await supplierId(k), sharePct: shares[i] })));
    const res = await (await as('buyer')).post(`/rfqs/${rfqId}/award`).send({ splits, rationale: 'x' });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('AWARD_INVALID');
    expect(res.body.error.details.offenders.length).toBeGreaterThan(0);
  });

  it('can only be proposed on a closed RFQ, and a new round reopens a closed one', async () => {
    const { rfqId } = await sentRfq();
    const buyer = await as('buyer');
    const early = await buyer.post(`/rfqs/${rfqId}/award`).send({ splits: [{ supplierId: await supplierId('apex'), sharePct: 100 }], rationale: 'x' });
    expect(early.status).toBe(409);
    expect(early.body.error.code).toBe('ILLEGAL_TRANSITION');

    await advance(24 * 22);
    expect((await buyer.get(`/rfqs/${rfqId}`)).body.status).toBe('closed');
    const round = await buyer.post(`/rfqs/${rfqId}/rounds`).send({ deadlineAt: hoursFromNow(240) });
    expect(round.status).toBe(200);
    expect(round.body).toMatchObject({ status: 'sent', round: 2 });
    expect((await upload('kaito', rfqId)).body.round).toBe(2);
  });
});
