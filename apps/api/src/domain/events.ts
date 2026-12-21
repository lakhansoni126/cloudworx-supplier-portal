import { emit, rooms } from '../rt';
import { SENT_PLUS, type QuoteVersionDoc, type RfqDoc } from '../types';

export function emitVersionStatus(v: QuoteVersionDoc) {
  const rfqId = v.rfqId.toHexString();
  const supplierId = v.supplierId.toHexString();
  emit([rooms.rfqInternal(rfqId), rooms.rfqSupplier(rfqId, supplierId)], 'quoteVersion.status', {
    rfqId, quoteId: v.quoteId.toHexString(), supplierId, versionId: v._id.toHexString(), versionNo: v.versionNo,
    extraction: { status: v.extraction.status, attempts: v.extraction.attempts, ...(v.extraction.lastError ? { lastError: v.extraction.lastError } : {}) },
    ...(v.needsReview !== undefined ? { needsReview: v.needsReview } : {}),
  });
}

export function emitRfqUpdated(r: Pick<RfqDoc, '_id' | 'status' | 'deadlineAt' | 'round' | 'bidList'>) {
  const sentPlus = (SENT_PLUS as string[]).includes(r.status);
  emit([rooms.internal, ...(sentPlus ? r.bidList.map((b) => rooms.supplier(b.supplierId.toHexString())) : [])], 'rfq.updated', {
    rfqId: r._id.toHexString(), status: r.status, deadlineAt: r.deadlineAt, round: r.round,
  });
}

export const emitApproval = (a: { _id: { toHexString(): string }; rfqId: { toHexString(): string }; status: string; escalated: boolean }) =>
  emit([rooms.internal], 'approval.updated', { approvalId: a._id.toHexString(), rfqId: a.rfqId.toHexString(), status: a.status, escalated: a.escalated });
