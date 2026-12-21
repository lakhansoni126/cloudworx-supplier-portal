import { Router } from 'express';
import { ObjectId } from 'mongodb';
import { z } from 'zod';
import { verifyChain } from '../audit';
import { authenticate, me, requireRole } from '../auth';
import { cols } from '../db';
import { decide } from '../domain/approvals';
import { oid } from '../domain/common';
import { badRequest } from '../errors';
import { tx } from '../tx';
import { parse } from '../validate';
import { approvalView } from '../views';
import type { ApprovalDoc } from '../types';

export const approvalsRouter = Router();
approvalsRouter.use(authenticate);

approvalsRouter.get('/approvals', requireRole('manager', 'buyer'), async (req, res) => {
  const { status } = parse(z.object({ status: z.enum(['pending', 'approved', 'rejected']).optional() }), req.query);
  const u = me(req);
  const filter: Record<string, unknown> = { ...(status ? { status } : {}), ...(u.role === 'buyer' ? { requestedBy: new ObjectId(u.id) } : {}) };
  // Overdue first = ascending dueAt (index status+dueAt).
  const rows: ApprovalDoc[] = await cols.approvals.find(filter).sort({ dueAt: 1 }).limit(200).toArray();
  const [rfqs, users] = await Promise.all([
    cols.rfqs.find({ _id: { $in: rows.map((r) => r.rfqId) } }, { projection: { number: 1 } }).toArray(),
    cols.users.find({ _id: { $in: rows.map((r) => r.requestedBy) } }, { projection: { name: 1 } }).toArray(),
  ]);
  res.json(rows.map((a) => ({
    ...(approvalView(a) as object), rfqNumber: rfqs.find((r) => r._id.equals(a.rfqId))?.number ?? '', requestedByName: users.find((x) => x._id.equals(a.requestedBy))?.name ?? '',
  })));
});

approvalsRouter.post('/approvals/:id/decision', requireRole('manager'), async (req, res) => {
  const b = parse(z.object({ decision: z.enum(['approve', 'reject']), comment: z.string().trim().max(1000).optional() }), req.body);
  if (b.decision === 'reject' && !b.comment) throw badRequest('A comment is required to reject');
  const a = await tx((t) => decide(t, me(req), oid(req.params.id), b.decision, b.comment));
  res.json(approvalView(a));
});

approvalsRouter.get('/audit', requireRole('manager'), async (req, res) => {
  const q = parse(z.object({
    entityType: z.string().optional(), entityId: z.string().optional(), rfqId: z.string().optional(), action: z.string().optional(),
    afterSeq: z.coerce.number().int().min(0).default(0), limit: z.coerce.number().int().min(1).max(200).default(50),
  }), req.query);
  const filter: Record<string, unknown> = { seq: { $gt: q.afterSeq } };
  if (q.entityType) filter['entity.type'] = q.entityType;
  if (q.entityId) filter['entity.id'] = q.entityId;
  if (q.rfqId) filter.rfqId = q.rfqId;
  if (q.action) filter.action = q.action;
  const entries = await cols.auditLog.find(filter, { projection: { _id: 0 } }).sort({ seq: 1 }).limit(q.limit).toArray();
  res.json({ entries, nextAfterSeq: entries.length === q.limit ? entries[entries.length - 1].seq : null });
});

approvalsRouter.get('/audit/verify', requireRole('manager'), async (_req, res) => res.json(await verifyChain()));
