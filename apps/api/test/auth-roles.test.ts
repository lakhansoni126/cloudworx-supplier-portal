import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { anon, as, loginAs, seedFresh, setupEnv, teardownEnv } from './helpers';

beforeAll(async () => {
  await setupEnv();
  await seedFresh();
});
afterAll(teardownEnv);

describe('auth', () => {
  it('logs in a seeded user and rejects a wrong password', async () => {
    const ok = await anon().post('/api/auth/login').send({ email: 'Buyer@portal.local', password: 'Buyer#2026' });
    expect(ok.status).toBe(200);
    expect(ok.body.user).toMatchObject({ role: 'buyer', email: 'buyer@portal.local' });
    expect(ok.body.user.passwordHash).toBeUndefined();
    const bad = await anon().post('/api/auth/login').send({ email: 'buyer@portal.local', password: 'nope' });
    expect(bad.status).toBe(401);
    expect(bad.body.error.code).toBe('UNAUTHENTICATED');
  });

  it('rejects missing and forged tokens', async () => {
    expect((await anon().get('/api/rfqs')).status).toBe(401);
    expect((await anon().get('/api/rfqs').set('Authorization', 'Bearer abc.def.ghi')).status).toBe(401);
  });

  it('puts supplierId in the token only for supplier users', async () => {
    const t = await loginAs('apex');
    const payload = JSON.parse(Buffer.from(t.split('.')[1], 'base64url').toString());
    expect(payload).toMatchObject({ role: 'supplier' });
    expect(payload.supplierId).toMatch(/^[0-9a-f]{24}$/);
  });
});

describe('role-forbidden routes return 403', () => {
  const any = '64b7f0c2a1b2c3d4e5f60718';
  it.each([
    ['supplier', 'apex', 'post', '/rfqs'],
    ['supplier', 'apex', 'get', '/audit'],
    ['supplier', 'apex', 'post', `/approvals/${any}/decision`],
    ['supplier', 'apex', 'get', '/suppliers'],
    ['buyer', 'buyer', 'post', `/suppliers/${any}/transitions`],
    ['buyer', 'buyer', 'post', `/approvals/${any}/decision`],
    ['manager', 'manager', 'post', '/rfqs'],
  ] as const)('%s on %s %s', async (_role, key, method, url) => {
    const c = await as(key);
    const res = await c[method](url).send({});
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
  });
});
