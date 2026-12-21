import type { ObjectId } from 'mongodb';

export type Role = 'buyer' | 'manager' | 'supplier';
export type Locale = 'en' | 'ja' | 'hi';
export type SupplierState = 'candidate' | 'approved' | 'active' | 'blocked';
export type RfqStatus = 'draft' | 'pending_bidlist_approval' | 'approved' | 'sent' | 'closed' | 'award_pending' | 'awarded' | 'cancelled';
export const SENT_PLUS: RfqStatus[] = ['sent', 'closed', 'award_pending', 'awarded'];

export interface UserDoc { _id: ObjectId; email: string; name: string; role: Role; supplierId?: ObjectId; passwordHash: string; locale: Locale; createdAt: Date }
export interface Site { siteId: string; name: string; city: string; country: string; supplierCode?: string }
export interface SupplierDoc {
  _id: ObjectId; name: string; country: string; state: SupplierState; stateBeforeBlock?: Exclude<SupplierState, 'blocked'>;
  sites: Site[]; commodities: string[]; contacts: { name: string; email: string; phone?: string }[]; blockedReason?: string; createdAt: Date; updatedAt: Date;
}
export interface PartDoc {
  _id: ObjectId; partNumber: string; name: string; revision: string; plmRef: string; commodity: string; annualVolume: number; material: string;
  model: { fileName: string; sizeBytes: number; triangles: number; source: string; license: string }; createdAt: Date;
}
export interface RfqDoc {
  _id: ObjectId; number: string; title: string; partIds: ObjectId[];
  partsSnapshot: { partId: ObjectId; partNumber: string; name: string; revision: string }[];
  quantity: number; currency: string; deadlineAt: Date; round: number; status: RfqStatus;
  bidList: { supplierId: ObjectId; addedAt: Date; addedBy: ObjectId }[];
  bidListApprovalId?: ObjectId; awardId?: ObjectId; buyerId: ObjectId; createdAt: Date; updatedAt: Date;
  sentAt?: Date; closedAt?: Date; reminderSentAt?: Date; cancelReason?: string;
}
export type QuoteStatus = 'invited' | 'submitted' | 'no_response' | 'awarded' | 'not_awarded';
export interface QuoteDoc {
  _id: ObjectId; rfqId: ObjectId; supplierId: ObjectId; status: QuoteStatus; latestVersionId?: ObjectId; latestVersionNo: number;
  documents: { fileId: ObjectId; kind: string; uploadedAt: Date }[]; createdAt: Date; updatedAt: Date;
}
export interface Field { field: string; value: number | string | null; confidence: number; reason: string | null; cell: string | null; raw: string | null }
export interface Flag { code: string; severity: 'error' | 'warning' | 'info'; field: string | null; partNumber: string | null; cell: string | null; message: string; details?: Record<string, unknown> }
export interface ColumnMap { field: string; header: string; column: string; method: string; score: number; confidence: number }
export interface ExtractionResult {
  schemaVersion?: string; status: 'ok' | 'failed'; sheet?: string | null; headerRow?: number | null; currency: Field; columnMap: ColumnMap[];
  lines: { partNumber: string | null; row: number; fields: Field[] }[]; flags: Flag[]; needsReview: boolean; processingMs?: number;
}
export type ExtractionStatus = 'queued' | 'processing' | 'done' | 'failed';
export interface Correction { partNumber: string | null; field: string; originalValue: number | string | null; value: number | string | null; note?: string; action: 'correct' | 'accept'; by: ObjectId; at: Date }
export interface QuoteVersionDoc {
  _id: ObjectId; quoteId: ObjectId; rfqId: ObjectId; supplierId: ObjectId; versionNo: number; round: number; fileId: ObjectId; fileName: string;
  submittedBy: ObjectId; submittedAt: Date;
  extraction: { status: ExtractionStatus; attempts: number; lastError?: string; startedAt?: Date; finishedAt?: Date; durationMs?: number };
  result?: ExtractionResult; corrections: Correction[];
  review: { status: 'pending' | 'confirmed'; confirmedBy?: ObjectId; confirmedAt?: Date };
  /** Effective (corrected) values: internal only. */
  totals?: { totalUnitPrice: number | null; currency: string | null };
  /** Same from the raw extraction: what the supplier may see. */
  rawTotals?: { totalUnitPrice: number | null; currency: string | null };
  /** Denormalised from buildReview at extraction finish and on each correction, so lists never load `result`. */
  needsReview?: boolean; pendingCount?: number;
}
export interface FileDoc {
  _id: ObjectId; supplierId: ObjectId; rfqId: ObjectId; quoteId: ObjectId; kind: 'cost_breakdown' | 'technical_review' | 'logistics' | 'quality';
  originalName: string; mime: string; sizeBytes: number; sha256: string; storagePath: string; uploadedBy: ObjectId; createdAt: Date;
}
export interface Pin { nodeName: string; point: [number, number, number]; normal: [number, number, number] }
export interface CommentDoc {
  _id: ObjectId; rfqId: ObjectId; partId: ObjectId; supplierId: ObjectId; authorId: ObjectId; authorRole: Role; authorName: string;
  body: string; pin: Pin | null; parentId?: ObjectId; createdAt: Date;
}
export interface ApprovalDoc {
  _id: ObjectId; kind: 'bidlist' | 'award'; rfqId: ObjectId; targetId: ObjectId; requestedBy: ObjectId; requestedAt: Date; dueAt: Date;
  status: 'pending' | 'approved' | 'rejected'; decidedBy?: ObjectId; decidedAt?: Date; comment?: string; escalated: boolean; escalatedAt?: Date;
}
export interface AwardDoc {
  _id: ObjectId; rfqId: ObjectId; round: number; splits: { supplierId: ObjectId; quoteVersionId: ObjectId; sharePct: number }[]; rationale: string;
  status: 'pending' | 'approved' | 'rejected'; approvalId: ObjectId; createdBy: ObjectId; createdAt: Date; decidedAt?: Date;
}
export type NotificationType = 'rfq.invited' | 'rfq.reminder' | 'rfq.closed' | 'approval.requested' | 'approval.escalated' | 'approval.decided' | 'extraction.done' | 'extraction.failed' | 'award.decided';
export interface NotificationDoc {
  _id: ObjectId; userId: ObjectId; type: NotificationType; title: string; body: string; data: { rfqId?: string; approvalId?: string; versionId?: string };
  channel: 'inapp' | 'email'; readAt?: Date; createdAt: Date;
}
export type JobType = 'rfq.reminder' | 'rfq.close' | 'approval.escalate' | 'quote.extract';
export interface JobDoc {
  _id: ObjectId; type: JobType; runAt: Date; status: 'pending' | 'running' | 'done' | 'failed' | 'cancelled'; attempts: number; maxAttempts: number;
  lastError?: string; lockedUntil?: Date; payload: { rfqId?: string; round?: number; approvalId?: string; versionId?: string }; dedupeKey: string; createdAt: Date; finishedAt?: Date;
}
export type EntityType = 'supplier' | 'rfq' | 'quote' | 'quoteVersion' | 'approval' | 'award' | 'comment' | 'clock' | 'file' | 'user';
export interface AuditActor { type: 'user' | 'system'; userId?: string; role?: Role; supplierId?: string }
export interface AuditDoc {
  _id: ObjectId; seq: number; at: Date; actor: AuditActor; action: string; entity: { type: EntityType; id: string };
  rfqId?: string; supplierId?: string; from?: string; to?: string; data?: Record<string, unknown>; prevHash: string; hash: string;
}
export interface CounterDoc { _id: string; seq: number; lastHash?: string }
export interface SettingDoc { _id: string; offsetMs: number; updatedAt: Date }

export interface AuthUser { id: string; role: Role; supplierId?: string; name: string }
