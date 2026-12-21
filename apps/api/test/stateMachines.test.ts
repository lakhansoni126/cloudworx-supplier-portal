import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { assertTransition } from '../src/domain/stateMachines';
import { as, seedFresh, setupEnv, supplierId, teardownEnv } from './helpers';

beforeAll(setupEnv);
afterAll(teardownEnv);
beforeEach(seedFresh);

describe('transition table (pure)', () => {
  it('allows listed moves and reports allowed targets for illegal ones', () => {
    expect(() => assertTransition('supplier', 'candidate', 'approved', 'manager')).not.toThrow();
    expect(() => assertTransition('rfq', 'closed', 'sent', 'buyer')).not.toThrow();
    expect(() => assertTransition('supplier', 'candidate', 'active', 'manager')).toThrowError(/Illegal/);
    try {
      assertTransition('supplier', 'active', 'candidate', 'manager');
    } catch (e) {
      expect(e).toMatchObject({ status: 409, code: 'ILLEGAL_TRANSITION', details: { from: 'active', to: 'candidate', allowed: ['blocked'] } });
    }
    // a human role using another role's edge is FORBIDDEN, a system-only edge is simply illegal
    expect(() => assertTransition('rfq', 'pending_bidlist_approval', 'approved', 'buyer')).toThrowError(expect.objectContaining({ status: 403 }));
    expect(() => assertTransition('rfq', 'sent', 'closed', 'buyer')).toThrowError(expect.objectContaining({ status: 409 }));
  });
});

describe('supplier state machine over the API', () => {
  it('candidate -> approved issues one code per site from the counter', async () => {
    const m = await as('manager');
    const res = await m.post(`/suppliers/${await supplierId('rhein')}/transitions`).send({ to: 'approved' });
    expect(res.status).toBe(200);
    expect(res.body.state).toBe('approved');
    expect(res.body.sites).toHaveLength(1);
    expect(res.body.sites[0].supplierCode).toBe('SUP-DE-00005');
  });

  it('blocking needs a reason and unblocking only restores the previous state', async () => {
    const m = await as('manager');
    const id = await supplierId('kaito');
    expect((await m.post(`/suppliers/${id}/transitions`).send({ to: 'blocked' })).status).toBe(400);
    const blocked = await m.post(`/suppliers/${id}/transitions`).send({ to: 'blocked', reason: 'audit finding' });
    expect(blocked.body).toMatchObject({ state: 'blocked', stateBeforeBlock: 'approved' });
    const wrong = await m.post(`/suppliers/${id}/transitions`).send({ to: 'active' });
    expect(wrong.status).toBe(409);
    expect(wrong.body.error).toMatchObject({ code: 'ILLEGAL_TRANSITION', details: { allowed: ['approved'] } });
    const back = await m.post(`/suppliers/${id}/transitions`).send({ to: 'approved' });
    expect(back.body.state).toBe('approved');
    expect(back.body.stateBeforeBlock).toBeUndefined();
  });

  it.each([
    ['rhein', 'active'], // candidate -> active
    ['kaito', 'active'], // approved -> active only via award
    ['apex', 'candidate'], // active -> candidate
  ] as const)('%s -> %s is 409 ILLEGAL_TRANSITION with allowed[]', async (key, to) => {
    const res = await (await as('manager')).post(`/suppliers/${await supplierId(key)}/transitions`).send({ to });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ILLEGAL_TRANSITION');
    expect(Array.isArray(res.body.error.details.allowed)).toBe(true);
  });

  it('a concurrent double transition succeeds exactly once', async () => {
    const m = await as('manager');
    const id = await supplierId('rhein');
    const results = await Promise.all([1, 2].map(() => m.post(`/suppliers/${id}/transitions`).send({ to: 'approved' })));
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const sup = await m.get(`/suppliers/${id}`);
    expect(sup.body.sites[0].supplierCode).toBe('SUP-DE-00005'); // code issued once
  });
});
