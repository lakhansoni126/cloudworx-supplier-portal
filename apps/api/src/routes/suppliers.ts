import { Router } from 'express';
import path from 'node:path';
import { z } from 'zod';
import { actorOf, appendAudit } from '../audit';
import { authenticate, INTERNAL, isSupplier, me, mySupplierId, requireRole } from '../auth';
import { clock } from '../clock';
import { config } from '../config';
import { cols } from '../db';
import { oid } from '../domain/common';
import { allowedFrom, assertTransition } from '../domain/stateMachines';
import { ApiError, badRequest, notFound } from '../errors';
import { sendFileStream } from '../sendFile';
import { tx } from '../tx';
import { SENT_PLUS, type SupplierState } from '../types';
import { parse } from '../validate';
import { partView, supplierView } from '../views';

export const suppliersRouter = Router();
suppliersRouter.use(authenticate);

suppliersRouter.get('/suppliers', requireRole(...INTERNAL), async (req, res) => {
  const { state } = parse(z.object({ state: z.enum(['candidate', 'approved', 'active', 'blocked']).optional() }), req.query);
  const rows = await cols.suppliers.find(state ? { state } : {}).sort({ state: 1, name: 1 }).toArray();
  res.json(rows.map(supplierView));
});

suppliersRouter.get('/suppliers/:id', async (req, res) => {
  const id = oid(req.params.id);
  // Supplier: only its own id; another id is the same 404 as a missing one.
  if (isSupplier(req) && !mySupplierId(req).equals(id)) throw notFound('Supplier');
  const s = await cols.suppliers.findOne({ _id: id });
  if (!s) throw notFound('Supplier');
  res.json(supplierView(s));
});

const pad5 = (n: number) => String(n).padStart(5, '0');

suppliersRouter.post('/suppliers/:id/transitions', requireRole('manager'), async (req, res) => {
  const id = oid(req.params.id);
  const body = parse(z.object({ to: z.enum(['candidate', 'approved', 'active', 'blocked']), reason: z.string().trim().min(1).max(500).optional() }), req.body);
  if (body.to === 'blocked' && !body.reason) throw badRequest('A reason is required to block a supplier');
  const updated = await tx(async (t) => {
    const s = await cols.suppliers.findOne({ _id: id }, { session: t.session });
    if (!s) throw notFound('Supplier');
    assertTransition('supplier', s.state, body.to, 'manager');
    if (s.state === 'blocked' && body.to !== s.stateBeforeBlock) {
      throw new ApiError(409, 'ILLEGAL_TRANSITION', `A blocked supplier can only return to ${s.stateBeforeBlock}`, { from: s.state, to: body.to, allowed: s.stateBeforeBlock ? [s.stateBeforeBlock] : [] });
    }
    const set: Record<string, unknown> = { state: body.to, updatedAt: clock.now() };
    const unset: Record<string, ''> = {};
    if (body.to === 'blocked') {
      set.stateBeforeBlock = s.state;
      set.blockedReason = body.reason;
    } else if (s.state === 'blocked') {
      unset.stateBeforeBlock = '';
      unset.blockedReason = '';
    }
    if (body.to === 'approved') {
      // One supplier code per site, issued on approval.
      const sites = [];
      for (const site of s.sites) {
        if (site.supplierCode) { sites.push(site); continue; }
        const c = await cols.counters.findOneAndUpdate({ _id: 'supplierCode' }, { $inc: { seq: 1 } }, { returnDocument: 'after', upsert: true, session: t.session });
        sites.push({ ...site, supplierCode: `SUP-${site.country || s.country}-${pad5(c?.seq ?? 0)}` });
      }
      set.sites = sites;
    }
    const r = await cols.suppliers.updateOne({ _id: id, state: s.state }, { $set: set, ...(Object.keys(unset).length ? { $unset: unset } : {}) }, { session: t.session });
    if (r.matchedCount === 0) throw new ApiError(409, 'ILLEGAL_TRANSITION', 'Supplier state changed concurrently', { from: s.state, to: body.to, allowed: allowedFrom('supplier', s.state, 'manager') });
    await appendAudit(t, { actor: actorOf(me(req)), action: 'supplier.transition', entity: { type: 'supplier', id: id.toHexString() }, supplierId: id.toHexString(), from: s.state, to: body.to, ...(body.reason ? { data: { reason: body.reason } } : {}) });
    return { ...s, ...(set as object), state: body.to as SupplierState } as typeof s;
  });
  const fresh = await cols.suppliers.findOne({ _id: updated._id });
  res.json(supplierView(fresh ?? updated));
});

suppliersRouter.get('/parts', requireRole(...INTERNAL), async (_req, res) => {
  res.json((await cols.parts.find().sort({ partNumber: 1 }).toArray()).map(partView));
});

/** Supplier may see a part only through an RFQ it is invited to (status >= sent). */
async function partFor(req: Parameters<typeof me>[0], idRaw: string) {
  const id = oid(idRaw);
  if (isSupplier(req)) {
    const invited = await cols.rfqs.findOne({ partIds: id, 'bidList.supplierId': mySupplierId(req), status: { $in: SENT_PLUS } }, { projection: { _id: 1 } });
    if (!invited) throw notFound('Part');
  }
  const part = await cols.parts.findOne({ _id: id });
  if (!part) throw notFound('Part');
  return part;
}

suppliersRouter.get('/parts/:id', async (req, res) => res.json(partView(await partFor(req, req.params.id))));

suppliersRouter.get('/parts/:id/model', async (req, res) => {
  const part = await partFor(req, req.params.id);
  // The generated model is content-addressed by size+mtime ETag; 1 day private cache, revalidated with If-None-Match.
  await sendFileStream(req, res, { file: path.join(config.modelsDir, part.model.fileName), contentType: 'model/gltf-binary', cacheControl: 'private, max-age=86400' });
});
