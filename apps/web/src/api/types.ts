// Shared copy of CONTRACTS.md §3.2
export type Role = 'buyer' | 'manager' | 'supplier';
export type Locale = 'en' | 'ja' | 'hi';
export type User = { id: string; email: string; name: string; role: Role; supplierId?: string; locale: Locale };
export type SupplierState = 'candidate' | 'approved' | 'active' | 'blocked';
export type Supplier = {
  id: string; name: string; country: string; state: SupplierState; stateBeforeBlock?: SupplierState;
  sites: { siteId: string; name: string; city: string; country: string; supplierCode?: string }[];
  commodities: string[];
};
export type Part = {
  id: string; partNumber: string; name: string; revision: string; plmRef: string; material: string; annualVolume: number;
  model: { fileName: string; sizeBytes: number; triangles: number; source: string; license: string }; modelUrl: string;
};
export type ApprovalStatus = 'pending' | 'approved' | 'rejected';
export type Approval = {
  id: string; kind: 'bidlist' | 'award'; rfqId: string; status: ApprovalStatus; requestedAt: string; dueAt: string;
  escalated: boolean; escalatedAt?: string; decidedBy?: string; decidedAt?: string; comment?: string;
};
export type ApprovalRow = Approval & { rfqNumber: string; requestedByName: string };
export type RfqStatus =
  | 'draft' | 'pending_bidlist_approval' | 'approved' | 'sent' | 'closed' | 'award_pending' | 'awarded' | 'cancelled';
export type Award = {
  id: string; rfqId: string; splits: { supplierId: string; supplierName: string; sharePct: number }[];
  rationale: string; status: ApprovalStatus; approvalId: string;
};
export type Rfq = {
  id: string; number: string; title: string; parts: { partId: string; partNumber: string; name: string; revision: string }[];
  quantity: number; currency: string; deadlineAt: string; round: number; status: RfqStatus;
  bidList: { supplierId: string; supplierName: string; supplierState: SupplierState }[];
  bidListApproval?: Approval; award?: Award; createdAt: string; sentAt?: string; closedAt?: string;
};
export type ExtractionStatus = 'queued' | 'processing' | 'done' | 'failed';
export type VersionSummary = {
  id: string; versionNo: number; round: number; fileId: string; fileName: string; submittedAt: string;
  extraction: { status: ExtractionStatus; attempts: number; lastError?: string };
  review: { status: 'pending' | 'confirmed' }; needsReview?: boolean;
  totals?: { totalUnitPrice: number | null; currency: string | null };
};
export type QuoteSummary = {
  id: string; rfqId: string; supplierId: string; supplierName: string; status: string;
  latestVersionNo: number; latestVersion?: VersionSummary;
};
export type SupplierRfq = Omit<Rfq, 'bidList' | 'bidListApproval' | 'award'> & { quote: QuoteSummary; canUpload: boolean };
export type Field = {
  field: string; value: number | string | null; confidence: number; reason: string | null; cell: string | null; raw: string | null;
};
export type Corrected = { value: number | string | null; action: 'correct' | 'accept'; by: string; at: string; note?: string };
export type ReviewField = Field & { flags: string[]; needsReview: boolean; corrected?: Corrected };
export type Flag = {
  code: string; severity: 'error' | 'warning' | 'info'; field: string | null; partNumber: string | null;
  cell: string | null; message: string; details?: Record<string, unknown>;
};
export type ColumnMap = { field: string; header: string; column: string; method: string; score: number; confidence: number };
export type Correction = {
  partNumber: string | null; field: string; originalValue: unknown; value: unknown; note?: string;
  action: 'correct' | 'accept'; by: string; at: string;
};
export type QuoteVersion = VersionSummary & {
  currency: ReviewField; lines: { partNumber: string; row: number; fields: ReviewField[] }[]; flags: Flag[];
  columnMap: ColumnMap[]; corrections?: Correction[];
};
export type ComparisonRow = {
  supplierId: string; supplierName: string; quoteId: string; quoteStatus: string; versionId?: string; versionNo?: number;
  extractionStatus?: ExtractionStatus; reviewStatus?: 'pending' | 'confirmed'; needsReview?: boolean;
  currency: ReviewField | null; fields: Record<string, ReviewField>;
};
export type Comparison = { rfq: Rfq; fields: string[]; rows: ComparisonRow[] };
export type Pin = { nodeName: string; point: [number, number, number]; normal: [number, number, number] };
export type Comment = {
  id: string; rfqId: string; partId: string; supplierId: string; authorRole: Role; authorName: string; body: string;
  pin: Pin | null; parentId?: string; createdAt: string;
};
export type AuditEntry = {
  seq: number; at: string; actor: { type: 'user' | 'system'; userId?: string; role?: string; supplierId?: string };
  action: string; entity: { type: string; id: string }; rfqId?: string; supplierId?: string; from?: string; to?: string;
  data?: Record<string, unknown>; prevHash: string; hash: string;
};
export type Notification = {
  id: string; type: string; title: string; body: string; data: { rfqId?: string }; readAt?: string; createdAt: string;
};
