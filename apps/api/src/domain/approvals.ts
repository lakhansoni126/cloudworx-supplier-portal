import { ObjectId } from 'mongodb';
import { actorOf, appendAudit } from '../audit';
import { clock } from '../clock';
import { config } from '../config';
import { cols } from '../db';
import { ApiError, conflict, notFound } from '../errors';
import { notifyUsers, usersWithRole } from '../notify';
import type { Tx } from '../tx';
import type { ApprovalDoc, AuthUser, RfqDoc } from '../types';
import { cancelJobs, enqueueJob, ineligible, moveRfq } from './common';
import { emitApproval, emitRfqUpdated } from './events';
import { addWorkingDays } from './workingDays';
import { usersOfSuppliers } from '../notify';

/** Creates the approval, its escalation job and the manager notification (caller already moved the RFQ). */
export async function requestApproval(t: Tx, user: AuthUser, rfq: RfqDoc, kind: ApprovalDoc['kind'], targetId: ObjectId): Promise<ApprovalDoc> {
  const requestedAt = clock.now();
  const a: ApprovalDoc = {
    _id: new ObjectId(), kind, rfqId: rfq._id, targetId, requestedBy: new ObjectId(user.id), requestedAt,
    dueAt: addWorkingDays(requestedAt, config.approvalSlaWorkingDays), status: 'pending', escalated: false,
  };
  await cols.approvals.insertOne(a, { session: t.session });
  await enqueueJob(t, 'approval.escalate', a.dueAt, { approvalId: a._id.toHexString(), rfqId: rfq._id.toHexString() }, `approval.escalate:${a._id.toHexString()}`);
  await notifyUsers(t, await usersWithRole(t, 'manager'), {
    type: 'approval.requested', title: `Approval needed: ${rfq.number}`, body: `A ${kind} approval is waiting, due ${a.dueAt.toISOString()}.`,
    data: { rfqId: rfq._id.toHexString(), approvalId: a._id.toHexString() },
  });
  await appendAudit(t, { actor: actorOf(user), action: 'approval.requested', entity: { type: 'approval', id: a._id.toHexString() }, rfqId: rfq._id.toHexString(), data: { kind, dueAt: a.dueAt } });
  t.after(() => emitApproval(a));
  return a;
}

/** Manager decision for bid-list and award approvals; all effects commit together with the audit entries. */
export async function decide(t: Tx, user: AuthUser, id: ObjectId, decision: 'approve' | 'reject', comment?: string): Promise<ApprovalDoc> {
  const approval = await cols.approvals.findOne({ _id: id }, { session: t.session });
  if (!approval) throw notFound('Approval');
  const rfq = await cols.rfqs.findOne({ _id: approval.rfqId }, { session: t.session });
  if (!rfq) throw notFound('RFQ');
  const approved = decision === 'approve';
  const decidedAt = clock.now();
  const r = await cols.approvals.findOneAndUpdate(
    { _id: id, status: 'pending' },
    { $set: { status: approved ? 'approved' : 'rejected', decidedBy: new ObjectId(user.id), decidedAt, ...(comment ? { comment } : {}) } },
    { returnDocument: 'after', session: t.session },
  );
  if (!r) throw conflict('Approval is not pending');
  await cancelJobs(t, { dedupeKey: `approval.escalate:${id.toHexString()}` });
  const rfqId = rfq._id.toHexString();
  let rfqTo = rfq.status;

  if (approval.kind === 'bidlist') {
    if (approved) {
      const bad = await ineligible(t, rfq.bidList.map((b) => b.supplierId));
      if (bad.length) throw new ApiError(409, 'BIDLIST_INELIGIBLE', 'A bid-list supplier is no longer eligible', { ineligible: bad });
    }
    rfqTo = approved ? 'approved' : 'draft';
    await moveRfq(t, rfq._id, 'pending_bidlist_approval', rfqTo, 'manager');
  } else {
    const award = await cols.awards.findOne({ _id: approval.targetId }, { session: t.session });
    if (!award) throw notFound('Award');
    rfqTo = approved ? 'awarded' : 'closed';
    await moveRfq(t, rfq._id, 'award_pending', rfqTo, 'manager');
    await cols.awards.updateOne({ _id: award._id }, { $set: { status: approved ? 'approved' : 'rejected', decidedAt } }, { session: t.session });
    if (approved) {
      const winners = award.splits.map((s) => s.supplierId);
      await cols.quotes.updateMany({ rfqId: rfq._id, supplierId: { $in: winners } }, { $set: { status: 'awarded', updatedAt: decidedAt } }, { session: t.session });
      await cols.quotes.updateMany({ rfqId: rfq._id, supplierId: { $nin: winners } }, { $set: { status: 'not_awarded', updatedAt: decidedAt } }, { session: t.session });
      // approved -> active happens only here, on award approval (system actor).
      for (const sid of winners) {
        const s = await cols.suppliers.findOneAndUpdate({ _id: sid, state: 'approved' }, { $set: { state: 'active', updatedAt: decidedAt } }, { session: t.session });
        if (s) await appendAudit(t, { actor: { type: 'system' }, action: 'supplier.transition', entity: { type: 'supplier', id: sid.toHexString() }, supplierId: sid.toHexString(), rfqId, from: 'approved', to: 'active', data: { reason: 'award approved' } });
      }
      await appendAudit(t, { actor: { type: 'user', userId: user.id, role: user.role }, action: 'award.approved', entity: { type: 'award', id: award._id.toHexString() }, rfqId, from: 'pending', to: 'approved' });
    } else {
      await appendAudit(t, { actor: { type: 'user', userId: user.id, role: user.role }, action: 'award.rejected', entity: { type: 'award', id: award._id.toHexString() }, rfqId, from: 'pending', to: 'rejected' });
    }
    await notifyUsers(t, await usersOfSuppliers(t, award.splits.map((s) => s.supplierId)), {
      type: 'award.decided', title: `${rfq.number}: award ${approved ? 'approved' : 'rejected'}`, body: comment ?? '', data: { rfqId },
    });
  }

  await notifyUsers(t, [approval.requestedBy], {
    type: 'approval.decided', title: `${rfq.number}: ${approval.kind} ${approved ? 'approved' : 'rejected'}`, body: comment ?? '', data: { rfqId, approvalId: id.toHexString() },
  });
  await appendAudit(t, {
    actor: { type: 'user', userId: user.id, role: user.role }, action: approved ? 'approval.approved' : 'approval.rejected', entity: { type: 'approval', id: id.toHexString() },
    rfqId, from: 'pending', to: r.status, data: { kind: approval.kind, rfqFrom: rfq.status, rfqTo, ...(comment ? { comment } : {}) },
  });
  t.after(() => {
    emitApproval(r);
    emitRfqUpdated({ ...rfq, status: rfqTo });
  });
  return r;
}
