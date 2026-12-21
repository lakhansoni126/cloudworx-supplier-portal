import { Router } from 'express';
import { ObjectId } from 'mongodb';
import { z } from 'zod';
import { actorOf, appendAudit } from '../audit';
import { authenticate, isSupplier, me, mySupplierId, requireRole } from '../auth';
import { clock } from '../clock';
import { cols } from '../db';
import { oid } from '../domain/common';
import { badRequest, conflict, notFound } from '../errors';
import { emit, rooms } from '../rt';
import { tx } from '../tx';
import { SENT_PLUS, type CommentDoc } from '../types';
import { parse } from '../validate';
import { dto } from '../views';
import { findRfqFor } from './rfqs';

export const commentsRouter = Router();
commentsRouter.use(authenticate);
const hex = (id: ObjectId) => id.toHexString();
const vec3 = z.tuple([z.number(), z.number(), z.number()]);

commentsRouter.get('/rfqs/:id/comments', async (req, res) => {
  const rfq = await findRfqFor(req, req.params.id);
  const { supplierId } = parse(z.object({ supplierId: z.string().optional() }), req.query);
  // Supplier: own thread, the param is ignored. Internal: optional filter.
  const thread = isSupplier(req) ? { supplierId: mySupplierId(req) } : supplierId ? { supplierId: oid(supplierId) } : {};
  const rows = await cols.comments.find({ rfqId: rfq._id, ...thread }).sort({ createdAt: 1 }).limit(1000).toArray();
  res.json(rows.map(dto));
});

commentsRouter.post('/rfqs/:id/comments', requireRole('buyer', 'manager', 'supplier'), async (req, res) => {
  const user = me(req);
  const rfq = await findRfqFor(req, req.params.id);
  const b = parse(z.object({
    body: z.string().trim().min(1).max(2000), supplierId: z.string().optional(), parentId: z.string().optional(),
    pin: z.object({ nodeName: z.string().min(1).max(200), point: vec3, normal: vec3 }).nullish(),
  }), req.body);
  const threadSupplier = isSupplier(req) ? mySupplierId(req) : b.supplierId ? oid(b.supplierId) : null;
  if (!threadSupplier) throw badRequest('supplierId is required');
  if (!rfq.bidList.some((x) => x.supplierId.equals(threadSupplier))) throw badRequest('supplierId is not on the bid list');
  if (!(SENT_PLUS as string[]).includes(rfq.status)) throw conflict('Comments open once the RFQ is sent');
  const c = await tx(async (t) => {
    if (isSupplier(req)) {
      const s = await cols.suppliers.findOne({ _id: threadSupplier }, { session: t.session, projection: { state: 1 } });
      if (s?.state === 'blocked') throw conflict('Blocked suppliers cannot comment', 'SUPPLIER_BLOCKED');
    }
    const parentId = b.parentId ? oid(b.parentId) : undefined;
    if (parentId && !(await cols.comments.findOne({ _id: parentId, rfqId: rfq._id, supplierId: threadSupplier }, { session: t.session, projection: { _id: 1 } }))) throw notFound('Parent comment');
    const doc: CommentDoc = {
      _id: new ObjectId(), rfqId: rfq._id, partId: rfq.partIds[0], supplierId: threadSupplier, authorId: new ObjectId(user.id), authorRole: user.role, authorName: user.name,
      body: b.body, pin: b.pin ?? null, ...(parentId ? { parentId } : {}), createdAt: clock.now(),
    };
    await cols.comments.insertOne(doc, { session: t.session });
    await appendAudit(t, {
      actor: actorOf(user), action: 'comment.created', entity: { type: 'comment', id: hex(doc._id) }, rfqId: hex(rfq._id), supplierId: hex(threadSupplier), data: { pinned: !!doc.pin },
    });
    // Only the internal room and this supplier's own thread room hear about it.
    t.after(() => emit([rooms.rfqInternal(hex(rfq._id)), rooms.rfqSupplier(hex(rfq._id), hex(threadSupplier))], 'comment.created', dto(doc)));
    return doc;
  });
  res.status(201).json(dto(c));
});

