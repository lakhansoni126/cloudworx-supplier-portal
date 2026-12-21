import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { createReadStream, existsSync } from 'node:fs';
import path from 'node:path';
import { ObjectId } from 'mongodb';
import { z } from 'zod';
import { actorOf, appendAudit } from '../audit';
import { authenticate, me, requireRole, signToken } from '../auth';
import { clock } from '../clock';
import { config } from '../config';
import { cols, getDb } from '../db';
import { oid } from '../domain/common';
import { ApiError, notFound } from '../errors';
import { runDueJobs } from '../jobs';
import { emitAll } from '../rt';
import { tx } from '../tx';
import { parse } from '../validate';
import { dto, userView } from '../views';

export const publicRouter = Router();
export const systemRouter = Router();

// Compared against when the user does not exist, so both failures cost one bcrypt round (no timing oracle).
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 10);

publicRouter.post('/auth/login', async (req, res) => {
  const { email, password } = parse(z.object({ email: z.string(), password: z.string() }), req.body);
  const user = await cols.users.findOne({ email: email.trim().toLowerCase() });
  if (!(await bcrypt.compare(password, user?.passwordHash ?? DUMMY_HASH)) || !user) throw new ApiError(401, 'UNAUTHENTICATED', 'Invalid email or password');
  const supplierId = user.supplierId?.toHexString();
  await tx((t) =>
    appendAudit(t, {
      actor: { type: 'user', userId: user._id.toHexString(), role: user.role, ...(supplierId ? { supplierId } : {}) },
      action: 'auth.login', entity: { type: 'user', id: user._id.toHexString() }, ...(supplierId ? { supplierId } : {}),
    }),
  );
  res.json({ token: signToken(user), user: userView(user) });
});

publicRouter.get('/health', async (_req, res) => {
  const mongo = await getDb().command({ ping: 1 }).then(() => true, () => false);
  const docs = await fetch(`${config.docsUrl}/health`, { signal: AbortSignal.timeout(2000) }).then((r) => r.ok, () => false);
  res.json({ ok: mongo, mongo, docs, now: clock.now() });
});

systemRouter.use(authenticate);

systemRouter.get('/auth/me', async (req, res) => {
  const u = await cols.users.findOne({ _id: oid(me(req).id) });
  if (!u) throw new ApiError(401, 'UNAUTHENTICATED', 'User no longer exists');
  res.json(userView(u));
});

const clockState = () => ({ now: clock.now(), offsetMs: clock.offsetMs() });
systemRouter.get('/clock', (_req, res) => res.json(clockState()));

const devClock = (_req: unknown, _res: unknown, next: (e?: unknown) => void) => (config.enableDevClock ? next() : next(notFound()));

systemRouter.post('/dev/clock/advance', devClock, requireRole('manager'), async (req, res) => {
  const { hours } = parse(z.object({ hours: z.number().gt(0).max(2000) }), req.body);
  const before = clock.now();
  const offset = await tx(async (t) => {
    const o = await clock.advance(Math.round(hours * 3_600_000), t.session);
    await appendAudit(t, { actor: actorOf(me(req)), action: 'clock.advanced', entity: { type: 'clock', id: 'clock' }, data: { hours, from: before, offsetMs: o } });
    return o;
  });
  clock.apply(offset);
  emitAll('clock.changed', clockState());
  const jobsRun = await runDueJobs();
  res.json({ ...clockState(), jobsRun });
});

systemRouter.post('/dev/clock/reset', devClock, requireRole('manager'), async (req, res) => {
  await tx(async (t) => {
    await clock.reset(t.session);
    await appendAudit(t, { actor: actorOf(me(req)), action: 'clock.reset', entity: { type: 'clock', id: 'clock' }, data: { reset: true } });
  });
  clock.apply(0);
  emitAll('clock.changed', clockState());
  res.json(clockState());
});

systemRouter.get('/notifications', async (req, res) => {
  const rows = await cols.notifications.find({ userId: oid(me(req).id), channel: 'inapp' }).sort({ createdAt: -1 }).limit(50).toArray();
  res.json(rows.map(dto));
});

systemRouter.post('/notifications/:id/read', async (req, res) => {
  const r = await cols.notifications.updateOne({ _id: oid(req.params.id), userId: new ObjectId(me(req).id), channel: 'inapp' }, { $set: { readAt: clock.now() } });
  if (r.matchedCount === 0) throw notFound();
  res.status(204).end();
});

systemRouter.get('/templates/cost-breakdown', (_req, res) => {
  const file = path.join(config.samplesDir, 'template_cost_breakdown.xlsx');
  if (!existsSync(file)) throw notFound('Template');
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="cost_breakdown_template.xlsx"');
  res.setHeader('Cache-Control', 'private, max-age=3600');
  createReadStream(file).pipe(res);
});
