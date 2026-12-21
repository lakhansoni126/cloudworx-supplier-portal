import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { cols } from '../src/db';
import { anon, as, seedFresh, sentRfq, setupEnv, teardownEnv } from './helpers';

beforeAll(setupEnv);
afterAll(teardownEnv);
beforeEach(seedFresh);

describe('audit log', () => {
  it('verifies after a full life cycle and pinpoints a tampered entry', async () => {
    await sentRfq();
    const m = await as('manager');
    const ok = await m.get('/audit/verify');
    expect(ok.body).toMatchObject({ ok: true, brokenAtSeq: null });
    expect(ok.body.count).toBeGreaterThan(8);

    await cols.auditLog.updateOne({ seq: 6 }, { $set: { action: 'tampered' } });
    const broken = await m.get('/audit/verify');
    expect(broken.body).toMatchObject({ ok: false, brokenAtSeq: 6 });
  });

  it('detects a deleted last entry via the counter', async () => {
    await sentRfq();
    const last = (await cols.auditLog.find().sort({ seq: -1 }).limit(1).toArray())[0];
    await cols.auditLog.deleteOne({ seq: last.seq });
    const res = await (await as('manager')).get('/audit/verify');
    expect(res.body.ok).toBe(false);
  });

  it('keeps seq gapless and the chain valid under 20 parallel writers', async () => {
    const before = await cols.auditLog.countDocuments({});
    await Promise.all(Array.from({ length: 20 }, () => anon().post('/api/auth/login').send({ email: 'buyer@portal.local', password: 'Buyer#2026' })));
    const seqs = (await cols.auditLog.find({}, { projection: { seq: 1 } }).sort({ seq: 1 }).toArray()).map((e) => e.seq);
    expect(seqs).toEqual(Array.from({ length: before + 20 }, (_, i) => i + 1));
    expect((await (await as('manager')).get('/audit/verify')).body.ok).toBe(true);
  });

  it('is readable with filters and exposes no write routes', async () => {
    await sentRfq();
    const m = await as('manager');
    const sent = await m.get('/audit?action=rfq.sent');
    expect(sent.body.entries).toHaveLength(1);
    expect(sent.body.entries[0]).toMatchObject({ action: 'rfq.sent', actor: { type: 'user', role: 'buyer' }, from: 'approved', to: 'sent' });
    const page = await m.get('/audit?limit=3');
    expect(page.body.entries).toHaveLength(3);
    expect(page.body.nextAfterSeq).toBe(page.body.entries[2].seq);
    for (const method of ['del', 'put', 'patch'] as const) expect((await m[method]('/audit/1')).status).toBe(404);
  });
});
