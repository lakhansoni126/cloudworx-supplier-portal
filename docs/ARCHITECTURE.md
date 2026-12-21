# Supplier Portal: Architecture Design (Part B)

**Lakhan Soni** · SDE-4 assessment for Cloudworx · December 2026

This document designs the production system. Part C (the repository) is a small working version of it. Throughout
the text, **[Built]** means it runs in the Part C repository today, and **[Design]** means it is the production
design and is not built. Field names, endpoints and flag codes match the code and `docs/CONTRACTS.md`.

| Brief item | Section |
|---|---|
| B1 architecture diagram | 3 |
| B2 choice and reason for each component | 3.2 |
| 1 Domain model and data | 4 |
| 2 Workflow and deadlines | 5 |
| 3 Integrations | 6 |
| 4 Documents and AI | 7 |
| 5 Supplier isolation and security | 8 |
| 6 3D part viewer | 9 |
| 7 Front end | 10 |
| 8 Deployment, operations, sizing | 11 |
| B2 end-to-end sequence | 12 |
| B2 failure sequence (plus two more) | 13 |
| B2 trade-offs rejected, assumptions | 14, 2 |

## 1. Context and goals

A vehicle manufacturer buys parts from about 600 supplier companies (2,000 supplier users) and has 200 internal
users. Onboarding, RFQs and sourcing decisions run on spreadsheets and e-mail today. The portal puts this work in one
place where every step is tracked, time-limited and audited, AI reads supplier workbooks for the buyer, and a 3D model
of each part can be discussed.

Goals, in order: (1) a supplier never sees another supplier's data; (2) deadlines and approvals behave correctly and
cannot be bypassed; (3) every action is audited in a way that shows tampering; (4) the buyer stays in control of
every figure the AI reads; (5) it runs entirely inside the client's network; (6) few moving parts, so a small team can
run it.

## 2. Requirements, numbers and assumptions

**Load, derived from the brief.** 1,500 RFQs a year is about 6 per working day. With 3 to 8 suppliers and 4
documents each, that is about 50,000 documents a year, which matches the brief. I size for a bad day: 10 RFQs closing
on the same day, 8 suppliers each, 4 documents each = 320 documents, most of them in the last 6 hours. That is about
60 documents an hour on average and 150 in the busiest hour. At an average of 6 MB this is about 0.25 GB an hour, or
roughly 1 Mbit/s of upload traffic. The load is small. The hard parts are correctness, isolation and the peak in the
document pipeline, not raw throughput.

**Assumptions** (stated plainly; I would confirm them in the first week):

1. The client provides VMs, one GPU server, an internal certificate authority, a public certificate for the edge,
   DNS, an SMTP relay and a directory that speaks OpenID Connect (OIDC).
2. Suppliers reach the portal over the internet through the client's DMZ. Staff reach it on the internal network.
3. PLM and ERP offer read APIs (REST or OData) and the client grants read-only service accounts. The portal does not
   write to ERP. After an award the buyer creates the purchase order in ERP; the portal gives an export.
4. Part models arrive from PLM as glTF or GLB (as the brief says). Model node names are stable PLM occurrence ids.
5. About 15% of cost workbooks arrive as scanned PDFs. Average document size is 6 MB.
6. One portal for one company. Plants are a field (`plantId`), so a second plant is configuration plus an adapter.
7. The three languages are English, Japanese (the CJK one) and Hindi.
8. Quotes, awards and the audit log are kept for 10 years (typical procurement retention).
9. Awards need the RFQ to be closed (deadline passed, or the buyer closes early once every invited supplier has
   submitted), so no supplier can still change a quote while the buyer decides.

## 3. Architecture overview

### 3.1 Shape of the system

One TypeScript API (Express) holds all business rules. A job worker runs reminders, deadline closing, escalation,
extraction calls, e-mail and integration syncs; jobs live in MongoDB. A separate Python document service reads
workbooks and PDFs and does not touch the database. MongoDB is the system of record. Files live in an object store.
The React app talks only to the API (REST plus socket.io). Only the edge proxy faces the internet.

**[Built]** in Part C with one `docker compose up`: nginx (web), the API with the worker in the same process,
the document service, MongoDB as a one-node replica set (needed for transactions) and a local file volume.
**[Design]** for production: edge proxy, Keycloak, two API and two worker instances, a three-node replica set, MinIO,
ClamAV, GPU inference, the 3D pipeline, integration adapters, monitoring and backups.

![B1 architecture](diagrams/architecture.svg)

### 3.2 Component choices and reasons

| Component | Choice | Why |
|---|---|---|
| Front end | React + TypeScript, Vite, TanStack Query, AG Grid, react-hook-form + zod, i18next (fixed: React) | Query cache plus socket invalidation keeps screens live with little code; AG Grid virtualises large grids |
| 3D viewer | three.js via React Three Fiber and drei (fixed) | Declarative scene; `frameloop="demand"` renders only when something changes |
| API | Node 22, Express, TypeScript, zod, MongoDB driver (fixed: Node/Express/Mongo) | One modular service, so the audit entry and the domain write share one transaction |
| Workflow and jobs | Own state machines as data plus a Mongo-backed job queue | Small, fixed flows; jobs are written in the same transaction as the change that needs them (section 5) |
| Live updates | socket.io with rooms per RFQ and per supplier | Rooms map directly to isolation rules; falls back to polling |
| Document service | Python 3.12, FastAPI, openpyxl, rapidfuzz; later OCR + vLLM | Python has the best document and ML libraries; stateless, so it scales by adding copies |
| AI serving | vLLM on the client's GPUs, open-weight models | OpenAI-style HTTP API, continuous batching, JSON-schema output; no external AI |
| Database | MongoDB 7 replica set (fixed) | Majority writes and transactions; three nodes survive one node loss |
| Files | MinIO (S3 API) [Design]; local volume [Built] | Versioning, object lock (write-once) and encryption on-premise; keeps big files out of the database |
| Identity | Keycloak: staff realm federated to the directory, supplier realm with local accounts + MFA | Password policy, MFA, lockout and resets are not code I want to write by hand |
| Edge | Client WAF or nginx in the DMZ | TLS, rate limits, size caps; exposes only the paths suppliers need |
| Packaging | OCI images, Docker Compose on VMs with Ansible; Helm only if the client already runs Kubernetes | About 15 containers do not need Kubernetes; same images either way |

## 4. Domain model and data

![Data model](diagrams/data-model.svg)

### 4.1 Collections and document shapes

The full field list is in `docs/CONTRACTS.md` section 2. The main shapes:

- **suppliers** `{name, country, state, stateBeforeBlock?, sites[{siteId, city, supplierCode}], contacts[], commodities[]}`.
  Sites are embedded: there are few, they are always read with the supplier, and codes are issued per site on approval.
- **rfqs** `{number, status, round, currency, deadlineAt, partsSnapshot[], bidList[{supplierId, addedBy}], buyerId}`.
  The part data is **copied** at creation, so the RFQ does not change if PLM changes later.
- **quotes** `{rfqId, supplierId, status, latestVersionId, latestVersionNo, documents[]}`: one per invited supplier, created
  on send. It is the invitation and the pointer to the newest version.
- **quoteVersions** `{quoteId, rfqId, supplierId, versionNo, round, fileId, extraction{}, result{}, corrections[], review{}}`.
  Every upload is a new version, and nothing is overwritten. `result` is the service output and is never edited. The buyer's
  corrections are appended next to it with `originalValue`, `value`, `by`, `at`. Summary fields (`needsReview`,
  `pendingCount`, `totals`) let lists skip the large `result`.
- **files** `{supplierId, rfqId, quoteId, kind, sha256, sizeBytes, storagePath = {supplierId}/{fileId}}`; the bytes are in the store.
- **awards** `{rfqId, round, splits[{supplierId, quoteVersionId, sharePct}], rationale, status, approvalId}`. An award points
  at exact versions, so what was approved can always be replayed.
- **approvals**, **comments** (`pin{nodeName, point, normal}`), **jobs**, **notifications**, **auditLog**, **counters**.
- **[Design]** **registrations** (7 steps, each `{status, data, review: OK/NOT_OK, reviewer, dueAt}`), **assessments**
  (quality, engineering, capacity, financial, ESG scores with evidence), **allocations** (commodity × plant → buyer, manager,
  quality engineer, versioned, changes need approval), **plants** (time zone, holiday calendar), **integrationCalls**.

**Embed or reference.** I embed what is small, bounded and always read with its parent (sites, bid list, splits,
extraction result, corrections). I reference what grows without limit or has its own access rules (versions, files,
comments, audit). Every supplier-owned document carries `supplierId`, so one filter enforces isolation everywhere.

### 4.2 Indexes for the main screens [Built]

| Screen | Query | Index |
|---|---|---|
| Buyer RFQ list | by status, newest first | `rfqs {status:1, _id:-1}` |
| Supplier invitations | my RFQs, status ≥ sent | `rfqs {'bidList.supplierId':1, status:1}` |
| Comparison grid | quotes + latest version per supplier, one aggregation | `quotes {rfqId:1, supplierId:1}` unique, `quoteVersions {rfqId:1, supplierId:1, versionNo:-1}` |
| Version history | versions of one quote | `quoteVersions {quoteId:1, versionNo:1}` unique |
| Approvals queue | pending, overdue first | `approvals {status:1, dueAt:1}` |
| Comments per thread | one RFQ, one supplier | `comments {rfqId:1, supplierId:1, createdAt:1}` |
| Audit page and verify | by seq, by RFQ, by entity, by action | `auditLog {seq:1}` unique, `{rfqId:1, seq:1}`, `{'entity.type':1,'entity.id':1, seq:1}`, `{action:1, seq:1}` |
| Worker | due jobs; no duplicate jobs | `jobs {status:1, runAt:1}`, `{dedupeKey:1}` unique |

In production the buyer list also filters by the buyer's allocations: `rfqs {commodity:1, plantId:1, status:1, deadlineAt:1}`.

### 4.3 Transactions

**[Built]** Every mutating request runs in one `withTransaction` (majority read and write concern) that contains the
domain write **and** the audit entry. Examples: an upload writes `files`, `quoteVersions`, `quotes`, the
`quote.extract` job and the audit entry together, so there is never a version without its job or an action without
its audit row. State changes are conditional updates (`{_id, status: from}`); if nothing matched, the answer is 409.
This makes the state machine safe under concurrent requests (tested with parallel transitions). Socket events are sent
only after commit. Reads do not use transactions.

### 4.4 Tamper-evident audit trail

**[Built]** `auditLog` is append-only: no update or delete route exists. Each entry has a gapless `seq` and
`hash = sha256(prevHash + canonicalJson(entry))`. A counter document holds the last seq and hash; taking it inside the
transaction serialises appends. `GET /api/audit/verify` recomputes the chain and returns the first broken `seq`
(tested by tampering one row through the driver).

**[Design]** additions: (1) the API's database user gets a custom role with only `insert` and `find` on `auditLog`,
so even a bug cannot rewrite history; (2) each night a job writes the current head hash to write-once storage (MinIO
object lock) and e-mails it to the security team, so rewriting the whole chain is also detectable; (3) reads of
sensitive data (file downloads, bank details) are audited too, as `file.downloaded` already is; (4) yearly archives
go to write-once storage. If one counter document becomes a bottleneck (well above this load), the chain can be split
per month with each month's first entry pointing to the previous month's head.

## 5. Workflow and deadlines

![State machines](diagrams/state-machines.svg)

### 5.1 Build it or use a workflow engine

**I build it.** The flows are short and fixed: four supplier states, nine RFQ states, simple approvals. Each machine
is a table in `stateMachines.ts`, and one function `assertTransition(machine, from, to, role)` returns a clear 409
`ILLEGAL_TRANSITION {from, to, allowed}`. A workflow engine (Temporal, Camunda) would add a cluster and its own database
to run on-premise, a second place where state lives, and a learning curve for the client's team. I would revisit this
if the client wants business users to edit approval flows themselves.

### 5.2 Approvals and escalation

**[Built]** `approvals {kind: bidlist|award, status, dueAt, escalated}`. `dueAt` is 2 working days after the request.
Creating the approval also creates an `approval.escalate` job at `dueAt`. If the approval is still pending then, the
job sets `escalated`, notifies the managers in-app and by e-mail, and writes `approval.escalated` to the audit log. A
decision cancels the job. The approval queue shows overdue and escalated items first.

**[Design]** Multi-step approvals: `steps[{role, assigneeId, status, dueAt}]`, built from a small policy table (for
example, an award above a value threshold needs manager then director; an allocation change needs the manager). The
assignee comes from the allocation matrix at request time and is stored, so later matrix changes do not move open
approvals. Escalation goes one level up per step, with a deputy for absences. Nobody may approve their own request.
The same mechanism runs registration item reviews (5 working days) and assessment approval.

### 5.3 Time limits and reminders

**[Built]** All domain time comes from `clock.now()`, never `new Date()` (`scripts/check-clock.mjs` checks this before every test and lint run). This makes
deadlines testable: `POST /api/dev/clock/advance` moves a stored offset and runs every due job before it replies. It
is manager-only, off by default in production, and the API refuses to start in production if it is on. Sending an
RFQ creates `rfq.reminder` (deadline − 24 h, only to suppliers without a version in this round) and `rfq.close`
(at the deadline: `sent → closed`, quotes without a version become `no_response`). Jobs have dedupe keys
(`rfq.close:{rfqId}:{round}`), so a job is never doubled; a new round creates new ones.

**[Design]** Reminders at 72 h and 24 h; registration reminders at 7, 3 and 1 days before the 30-day limit; expiry
moves the registration to `expired`, and the buyer can re-invite.

### 5.4 Time zones and holidays

- Every instant is stored in UTC. The buyer enters a deadline as a local date and time in the **plant's** IANA time
  zone (for example `Asia/Kolkata`). It is converted once to an instant. Every supplier gets the same instant, which is fair.
- Each user sees the deadline in their own zone, with the zone name, plus the plant time ("18:00 IST · 21:30 JST").
  **[Built]**: browser-local display with `Intl.DateTimeFormat` and the zone name.
- Working-day SLAs (approvals, registration reviews) are counted in the **approver's plant calendar**: weekends and
  holidays per plant, maintained by an admin and imported yearly. Conversions use a time-zone library, never fixed
  offsets, so daylight saving is handled. **[Built]**: Monday to Friday in UTC plus a `HOLIDAYS` list.
- When a deadline falls on a plant holiday, or in a major holiday of an invited supplier's country (Golden Week,
  Lunar New Year), the date picker warns the buyer. It does not move the date by itself.

## 6. Integrations

All three integrations sit behind small adapters in the worker, one per system, with an interface such as
`getPart(partNo, rev)`, `getModel(...)`, `getSupplier(vendorNo)`. A second plant with its own ERP is a second
adapter plus routing by `plantId`.

| System | What | How | Access control and logging |
|---|---|---|---|
| PLM | Part requirement (number, revision, material, volume) and the GLB model | REST over HTTPS. Search on demand when the buyer creates an RFQ; result cached in `parts` with `syncedAt`; model fetched by a job, then sent to the 3D pipeline | Read-only service account that the client approves, limited to the needed object types; endpoints allow-listed at the firewall |
| ERP | Supplier master (vendor number, verified bank data), purchase history | OData over HTTPS. Nightly sync plus "refresh" on demand | Same. No write-back (assumption 3) |
| E-mail | Invitations, reminders, escalations, results | SMTP 587 with STARTTLS to the client relay. Outbox pattern: the notification row is written in the business transaction, and a job sends it with retries | Templates in three languages; e-mails contain links only, never prices or quote data |

**Logged access.** Every outbound call writes an `integrationCalls` row (system, operation, triggering user or job,
duration, result). Business-relevant reads (for example "part data taken from PLM revision C") also go to the audit log.

**When a system is slow or down.** Timeouts of 10 s for interactive calls. A circuit breaker opens after repeated
failures, so users get a fast answer instead of waiting. Background syncs retry with exponential backoff and jitter.
The UI shows cached data with an "as of" time. RFQ creation works from cached part data; without a cache, the buyer
saves a draft and sees "PLM unavailable". If e-mail is down the outbox simply waits: in-app notifications and the
deadline on screen still work, and deadlines never depend on e-mail delivery. Each integration has its own health
signal and alert.

## 7. Documents and AI

![Document pipeline](diagrams/pipeline-documents.svg)

### 7.1 Workbook path [Built]

1. **Receive.** The API checks invite, deadline, blocked state and rate limits **before** reading any bytes, streams the
   file to `{supplierId}/{fileId}` with a size limit (30 MB) and sha256, and commits the version as `queued` with its job.
   It answers 202. The upload is on time when it is accepted; extraction cannot make it late.
2. **Extract.** The worker calls `POST /extract` on the document service with `expected_currency` and `part_numbers`.
   The service guards against hostile files (zip-bomb checks on total size and compression ratio, at most 64 columns
   and 5,000 rows read, at most 2 parses at once). It finds the sheet and the header row, maps each header by
   **exact** label (confidence 1.0), **alias** from a data table that includes Japanese headers (0.95) or **fuzzy**
   match with rapidfuzz (0.6 to 0.9). It then parses values, including text like `"1,85"` (confidence × 0.7 and a warning).
3. **Validate.** Closed list of flags: `MISSING_VALUE`, `NON_NUMERIC_VALUE`, `TOTAL_MISMATCH` (sum of material,
   process, overhead, tooling, logistics and margin against the total, tolerance max(0.01, 0.5%)),
   `TOTAL_UNVERIFIABLE`, `CURRENCY_MISMATCH` against the RFQ, `COLUMN_RENAMED`, `PART_NOT_FOUND` and others. Every
   field comes back with a value, a confidence, a reason, the cell address and the raw text.
4. **Buyer confirms.** A field needs review if its confidence is below 0.8 or it has a warning or error. The comparison
   grid highlights it; the buyer corrects or accepts it in place. "Confirm version" fails with `REVIEW_INCOMPLETE`
   until every such field is resolved. Confirming is the buyer's sign-off on every figure of that version.

Tests run the clean, renamed, messy and broken samples and assert the exact flag sets.

### 7.2 Scanned PDF path [Design]

- After the virus scan, the file type is decided by its bytes, not its name. A PDF with a text layer goes through
  pdfplumber table extraction into the **same** mapping and validation code.
- A scanned PDF or image is split into page images (pypdfium2). Two readers run: **(a)** OCR with table structure
  (PaddleOCR PP-OCR and PP-Structure, which support CJK), whose cells go into the same header mapping; **(b)** a
  vision-language model, **Qwen2.5-VL-7B-Instruct** (Apache-2.0, strong on documents and CJK; or its successor if our
  benchmark prefers it), asked for the canonical fields with JSON-schema constrained output.
- The two readings are compared field by field. Agreement gives higher confidence; disagreement adds a
  `READERS_DISAGREE` flag. The arithmetic checks still apply. Model readings never exceed confidence 0.9, so they are
  always shown with their reason, and the buyer still confirms every figure.
- A small text model (**Qwen2.5-7B-Instruct**) suggests a mapping only for a header that rules and fuzzy matching
  could not map. The suggestion is flagged `COLUMN_MAPPED_BY_MODEL`. Rules first, models only where rules fail: rules
  are fast, explainable and do not invent numbers.

**Serving.** vLLM on the GPU server, one model per GPU, with an OpenAI-style HTTP API inside the network. Model
weights are brought in once through the client's software-import process, stored with checksums and pinned by
version. Both models fit on one 48 GB GPU at a smaller batch, so losing a GPU reduces speed but does not stop the work.

### 7.3 Queueing at the pre-deadline peak

Uploads never wait for extraction: acceptance is a fast write. Extraction has two job types: `extract.xlsx` (CPU,
about 0.1 to 1 s each, concurrency = CPU cores) and `extract.pdf` (GPU, concurrency set to the vLLM batch size).
Claim order is earliest RFQ deadline first, then oldest. A supplier can have at most 3 jobs in flight, so one
supplier's 30 PDFs cannot starve the others. At the 150-document peak hour with 15% scanned PDFs of about 5 pages,
the GPU sees about 110 pages an hour; one GPU handles several hundred pages an hour at 5 to 10 s per page, so the
second GPU is headroom and failover. Targets: workbook result within 1 minute, scanned PDF within 15 minutes, at peak.
If the GPUs arrive late, workbooks are unaffected, and PDFs go to "manual entry": the buyer types the values into the
same grid, and they are stored as corrections.

### 7.4 Measuring and reporting accuracy

- **Golden set.** About 200 labelled documents: anonymised real workbooks per supplier template, synthetic variants
  (renamed, re-ordered, missing values) and scanned PDFs in the three languages. It runs in CI on every change to
  aliases, rules, prompts or model versions. A release is blocked if field accuracy drops by more than 1 point.
- **Metrics.** Field accuracy (value within tolerance), header-mapping accuracy, flag precision and recall (did we flag
  what was really wrong, and only that), and calibration: accuracy per confidence band, which justifies the 0.8 threshold.
- **In production** the buyer's corrections are the labels. A weekly dashboard shows the correction rate per field,
  per supplier template, per path (rules, OCR, model) and per model version. A monthly report goes to the client.
  Repeated corrections become new aliases (reviewed) and golden-set cases.

## 8. Supplier isolation and security

### 8.1 Roles

Internal: **buyer**, **manager**, **quality engineer**, engineering (read-only), **auditor** (read audit), **admin**
(configuration, no business data). Supplier: **supplier admin** (manages its own users, registration and bank data),
**supplier user** (quotes, comments), supplier viewer. **[Built]** buyer, manager and supplier.

**Authentication [Design].** Staff use OIDC (authorization code + PKCE) to Keycloak, which is federated to the client
directory. Suppliers use the supplier realm with local accounts, mandatory TOTP MFA, lockout and password policy. The two realms
use different signing keys. The API acts as backend-for-frontend: it keeps short-lived access tokens (5 minutes) and
gives the browser an HttpOnly, SameSite=Strict session cookie, so JavaScript never holds a token. **[Built]** local
login with bcrypt and an HS256 JWT (8 h) kept in sessionStorage, which is acceptable for the demo only.

### 8.2 Isolation at every layer [Built unless marked]

1. **API.** `supplierId` comes only from the token. Any `supplierId` in the path, query or body from a supplier is
   ignored (a comment posted with another supplier's id is stored under the caller's).
2. **Queries.** Every supplier-reachable read goes through one scoping helper that adds `{supplierId}` (or
   `{'bidList.supplierId', status ≥ sent}` for RFQs). There is no plain `findById` on those collections.
3. **404, not 403.** "Not yours" and "does not exist" give the same answer, so ids cannot be probed. 403 is used only
   for role-forbidden routes.
4. **Redaction.** Supplier views never include the bid list, other quotes, approvals, audit or the buyer's corrections.
5. **Files.** Stored under `{supplierId}/{fileId}`, never with the client's file name; no static file mount; streamed
   only by owner-checked routes as attachments, with the content type taken from the extension and `nosniff`.
6. **Sockets.** Rooms are joined on the server after the same access check: `rfq:{id}:supplier:{sid}`.
7. **Model files.** A supplier gets a part model only if it is invited to an RFQ with that part.
8. **[Design] Internal scoping.** Buyers see the RFQs of their own commodities and plants from the allocation matrix.

### 8.3 Files: scanning and encryption [Design]

Uploads land in a **quarantine** bucket. ClamAV (clamd, signatures from an internal mirror) scans them over
`INSTREAM`. The type is checked by magic bytes; macros in `.xlsm` are flagged (openpyxl never runs them). Clean files
move to the documents bucket and only then are queued for extraction; infected files are blocked, and the supplier and
security team are told. Encryption in transit: TLS 1.2+ on every hop, including MongoDB and mTLS from the worker to the
document service. At rest: MongoDB Community has no built-in encryption at rest, so the database disks use LUKS (or
MongoDB Enterprise if the client has a licence); MinIO server-side encryption with keys from HashiCorp Vault (KES);
bank details are encrypted again in the application (AES-256-GCM, Vault Transit keys) and shown masked; backups are
encrypted.

### 8.4 Hardening already done in Part C

The API refuses to start with `NODE_ENV=production` if `JWT_SECRET` is the default or shorter than 32 bytes, if the dev
clock is on, or if seeding is on. Login and uploads are rate-limited (per IP; per supplier per minute; per supplier and
RFQ per hour). Helmet on the API. nginx sends a strict Content-Security-Policy (`default-src 'self'`, no inline script,
`frame-ancestors 'none'`), `nosniff` and `X-Frame-Options: DENY`. All decoders and fonts are served locally (no CDN).
The document service has xlsx-bomb and size limits and never answers 500 on bad content.

### 8.5 How I would prove isolation to the security team

1. **Tests [Built].** A table-driven suite logs in as supplier A and tries supplier B's RFQs, quotes, versions, files,
   comments, retries, models and socket rooms by URL and by body; each must give 404, or ignore the foreign id.
2. **Route inventory test [Design].** Every route declares its scope; a test fails the build if a new route has none.
   A lint rule bans unscoped lookups on supplier collections.
3. **Code walkthrough** of the one scoping helper and the redaction functions, which are short enough to read in a meeting.
4. **Pen test** by the client's team with two supplier accounts on staging.
5. **Runtime evidence.** An audit query shows that every `file.downloaded` by a supplier user matches the file's
   `supplierId`, and an alert fires when one supplier account produces a burst of 404s (probing).

## 9. The 3D part viewer

![3D pipeline](diagrams/pipeline-3d.svg)

### 9.1 From an 80 MB CAD export to a web model [Design]

An 80 MB export is typically 2 to 5 million triangles, with repeated fasteners and dense curves. The model worker runs
gltf-transform once per part revision: `dedup`, `weld`, `prune`; `instance` for repeated parts (GPU instancing);
`join` meshes **within** a node by material (fewer draw calls) while keeping one node per PLM occurrence, because pins
attach to nodes; `simplify` with meshoptimizer into a **full** level (at most about 1.5 M triangles) and a **preview**
level (about 50 to 100 k); `quantize` and **Meshopt** compression; textures (rare in CAD) to **KTX2** (ETC1S for colour,
UASTC for normal maps, at most 2048 px).

**Meshopt over Draco:** it decodes much faster with a tiny WASM decoder, keeps instancing, and compresses well with gzip.
Draco gives smaller files for single dense meshes and stays an option. Both decoders are already served locally **[Built]**.

**Targets** on a corporate laptop with integrated graphics (Intel Iris Xe class): preview at most 2 MB, visible in
about 2 s at 10 Mbit/s and 8 s at 2 Mbit/s; full model at most 12 MB, streamed in the background and swapped in with
the same node names so pins do not move; at most 300 draw calls; 30 fps or better (33 ms frame time) while orbiting,
60 fps on discrete GPUs. Files are served with ETag, gzip and a private cache, so a second visit costs nothing.

### 9.2 Viewer behaviour [Built]

Orbit with zoom limits from the model bounds, fit to view, a section plane on X/Y/Z, and an exploded view. The model
loads only when the tab opens, with a progress bar. The frame loop runs on demand, the pixel ratio is capped at 1.5 and
lowered while moving, the model subtree is memoised, and GPU memory is freed on unmount. Live comment and status
updates re-render only the pin layer, never the model. A stats overlay shows load time, triangles and FPS. Lighting uses a local `RoomEnvironment`
(built with `PMREMGenerator`, no download) plus a key and a fill light, because metal parts looked almost black with
plain lights.

**Measured numbers [Built]** (from `docs/PERFORMANCE.md`; one laptop, i7-9750HF, 7.9 GB RAM, GTX 1650, with the API,
database, load generator and browser all on the same machine; the browser used software GL, so these are worst cases):

| What | Result |
|---|---|
| Shipped model (`bracket-assembly.glb`) | 393 KiB, 20,256 triangles |
| Sign in to RFQ list shown (production build, cold cache) | 626 ms median |
| Open viewer to first 3D frame (production build, software GL) | 691 ms median |
| Stress model, 12.5 MiB and 616,448 triangles, after `dedup, weld, simplify, prune, meshopt` | 197 KiB and 112,482 triangles (size down 98 %, triangles down 82 %) |

The optimiser runs with `--join false`, so node names stay and pins and the exploded view still work (merging
same-material parts gave a smaller file but lost the per-part structure). Load time on software GL is mostly shader
compile, not file size, so the saving shows on slow links and in GPU memory. The web bundle (gzip) is react 55 KiB,
libs 68, shell 9, and two lazy chunks: ag-grid 234 KiB for the grid pages and three 250 KiB only when a 3D tab opens.
The 80 MB CAD case in 9.1 is still **[Design]**: it has not been run on a real 80 MB export.

### 9.3 Pins and privacy

A pin is stored as `{nodeName, point, normal}` in the **node's local space** (from `worldToLocal` on the hit point).
It is drawn as a child of that node, so it stays in place when the camera moves, in the exploded view and across levels
of detail. Selecting a comment turns the local point back into world space and moves the camera to it. Clicks only pin
when the pointer moved less than 4 px, so orbit drags do not create pins. **[Design]** Each comment also stores the
model revision. When the part revision changes, pins are re-attached by node id to the nearest surface point; if the
node is gone, the comment stays in the list marked "detached".

Comments carry `supplierId` as the thread key. A supplier reads and writes only its own thread (the id is forced from
the token). The buyer sees one tab per supplier. Socket events go only to that supplier's room and the internal room.

## 10. Front end

- **Six clicks [Built: 4].** From the RFQ list: "New RFQ", "Create and submit for approval", then after the manager
  approves, "Send", "Confirm". This works through defaults: the part from PLM, the quantity from the annual volume,
  the deadline at +21 days, and the bid list pre-filled with eligible suppliers. One button does create + bid list +
  submit. Only irreversible actions ask for confirmation. The e2e test counts the clicks. Confirming a quote is: open Compare, fix each flagged
  cell in place, "Confirm version".
- **Large grids.** AG Grid virtualises rows and columns, so only visible cells exist in the DOM. Lists page on the
  server (the audit log already uses an `afterSeq` cursor). Rows have stable ids, so a socket event updates one row.
  The comparison grid comes from one aggregation.
- **Long forms (7-step registration) [Design].** One route per step, loaded lazily. react-hook-form keeps inputs
  uncontrolled (few re-renders). zod schemas are shared with the API, and validation runs on blur.
- **Autosave [Design].** Two seconds after the last change, and on every step change, the draft is saved with a
  revision number (`PATCH .../steps/:step {rev}`; a 409 shows what changed). A copy is kept in IndexedDB for slow or
  dropped links. Drafts live on the server, so a supplier can continue on another machine. Only submissions are audited, not keystrokes.
- **Three languages from one build [Built].** i18next with one JSON bundle per language, loaded only when chosen.
  Japanese and Devanagari font subsets are bundled locally. Dates and money use `Intl` with the data's currency, never
  the locale's. Server errors come as codes and are translated in the browser. No sentence is built by joining strings.
- **Slow links [Built].** Lazy pages; AG Grid and three.js are separate chunks; nginx serves pre-compressed files and
  caches hashed assets for a year.

## 11. Deployment and operations

**Packaging.** OCI images built in our CI, signed (cosign), with an SBOM and a vulnerability scan. A release is an
offline bundle: images, compose files and Ansible playbooks (or a Helm chart), migration scripts, checksums and
release notes. It goes through the client's file-transfer process into their internal registry (for example Harbor).
Nothing pulls from the internet at runtime.

**Running.** Docker Compose on each VM, managed by systemd and set up by Ansible, with health checks and
`restart: unless-stopped`. If the client already runs Kubernetes (OpenShift, RKE2), the same images ship as a Helm chart.

**Environments.** Our development and CI (the Part C compose file), then **staging** inside the client network
(smaller, anonymised data, used for pen tests and release rehearsal), then **production**.

**Releasing with limited access.** Releases happen in agreed change windows, done by the client's operations team
with a runbook, or by us through their VDI or jump host. Database migrations are expand-then-contract and idempotent,
so the previous version still runs during a rolling restart, and rollback means starting the previous images.
`/api/health` reports the database and the document service **[Built]**; the version and build id are added to it.

**Backups and recovery.** MongoDB: Percona Backup for MongoDB with oplog point-in-time recovery (RPO 5 minutes) and a
nightly full backup. Files: MinIO versioning and object lock on submitted documents, replicated to a second location,
with a nightly copy. Everything is encrypted and kept 30 days, with monthly copies for a year. RTO 4 hours. A restore to
staging is rehearsed each quarter, and the audit chain is verified after the restore.

**Monitoring.** Prometheus (node, MongoDB, DCGM for GPU, vLLM and application metrics), Loki for JSON logs, Grafana
and Alertmanager to the client's on-call channel. Alerts: API error rate and p95 latency; upload failures; age of the
oldest waiting extraction job (over 10 minutes at peak); overdue jobs (`runAt` more than 5 minutes ago); document
service and integration health; replica lag; disk at 80%; certificate expiry; failed backups; nightly audit verify.

**Rough sizing for year 1** (assumptions in section 2):

| Role | Count | vCPU | RAM | Storage |
|---|---|---|---|---|
| Edge proxy (DMZ) | 2 | 2 | 4 GB | 20 GB |
| App: nginx, API, worker | 2 | 8 | 16 GB | 50 GB |
| Processing: document service CPU path, ClamAV, 3D pipeline | 2 | 8 | 32 GB | 200 GB scratch |
| GPU inference (vLLM) | 1 server, 2 × 48 GB GPUs (L40S class) | 32 cores | 256 GB | 2 TB NVMe |
| MongoDB replica set | 3 | 8 | 32 GB | 250 GB SSD each |
| Object store (MinIO, erasure coded) | 4 | 4 | 16 GB | 4 × 2 TB (about 4 TB usable) |
| Keycloak (+ its PostgreSQL) | 2 | 2 | 4 GB | 20 GB |
| Monitoring | 1 | 4 | 16 GB | 500 GB |
| Backup target | | | | 10 TB |

Storage in year 1: documents 50,000 × 6 MB = 300 GB; models about 6,000 new part revisions × 35 MB raw = 210 GB plus
about 70 GB optimised; MongoDB under 20 GB (versions with results about 50 KB each, audit about 1 KB per entry). About
600 GB in total, so 4 TB usable covers three years with replication. CPU is sized for availability (two of each),
not load: the API handles a few requests per second on average.

**Measured on one laptop [Built]** (`docs/PERFORMANCE.md`, 200 RFQs, 10 connections, everything on the same machine):
`GET /rfqs` p95 187 ms (about 70 requests/s from one Node process), RFQ comparison p95 97 ms, version review p95 54 ms,
and the document service `/extract` 14 to 20 ms p50. This is far above the 150 documents an hour peak. The numbers are a
pessimistic baseline, not a capacity test of the production sizing above. Login is slower on purpose (bcrypt, p95 1,328 ms
at 4 connections).

## 12. End-to-end sequence

The brief's scenario: a buyer sends an RFQ to five suppliers; one uploads a filled cost breakdown; the service flags
two missing fields; the buyer corrects them, compares the five quotes and sends an award recommendation for approval.
Every record written is in the green notes.

Points worth noting: the upload and its job are one transaction, so a crash between them is impossible. The supplier
sees "under review" but never the buyer's corrections. Correcting a field never changes `result`; it appends to
`corrections`, which is what the brief asks ("stored next to the original values"). The award points at exact
`quoteVersionId`s, and the approval decision, the RFQ status, the quote statuses and the supplier move to Active are
one transaction.

![End-to-end sequence](diagrams/sequence-e2e.svg)

## 13. Failure sequences

### 13.1 Document service down for 30 minutes before a deadline (the brief's scenario)

![Docs service failure](diagrams/sequence-failure-docs.svg)

- **Suppliers see** "Received at 15:12, on time. Reading is delayed; you do not need to upload again", with the file
  name and its sha256 as a receipt. The status chip says "queued, waiting for document service".
- **The buyer sees** 40 rows "received, extraction pending" and a banner from `/api/health` (`docs: false`).
- **Uploads** are safe: they are stored and committed before extraction is tried. **The deadline** does not move, and
  `rfq.close` runs at 18:00 as normal; accepted versions stay valid even if they are still queued.
- **Recovery [Built].** Failed calls put the version back to `queued` and retry with backoff (2, 4, 8, 16, 32 minutes;
  6 attempts, about an hour in total), so a 30-minute outage recovers by itself. If an outage outlasts all attempts, the
  version shows `failed` and the supplier or the buyer presses Retry, which is allowed after the deadline because it is
  not a new submission. **[Design]** A circuit breaker pauses claiming instead of using up attempts, and when the
  service returns the queue drains with a concurrency limit, earliest deadline first; 40 workbooks take a few minutes.
  The orchestrator restarts the service, and an alert fires within a minute.

### 13.2 The deadline passes during an upload

![Deadline during upload](diagrams/sequence-failure-deadline.svg)

**[Built]** "On time" means accepted before `deadlineAt`; the check runs again inside the transaction, so a slow upload
that finishes at 18:00:40 gets `409 RFQ_CLOSED` and its partial file is deleted. That is correct but harsh on slow
links. **[Design]** Resumable uploads (tus protocol, 5 MB chunks): the session is opened, and audited, before the
deadline; it is accepted if it completes within a grace period that the buyer sets and every supplier sees
(default 15 minutes). The version records both times and is marked `lateByGrace` for the buyer.

### 13.3 MongoDB primary fails

The replica set elects a new primary in about 10 to 12 seconds. The driver retries writes once (`retryWrites`), and
`withTransaction` retries transient transaction errors, so most requests just take longer. Writes use majority write
concern, so no acknowledged write is lost. A job claimed by a worker that dies is taken again after `lockedUntil`
(5 minutes), and handlers are idempotent (conditional updates and dedupe keys), so nothing runs twice in a harmful way.
Socket clients reconnect and refetch.

## 14. Trade-offs considered and rejected

| Rejected | Chosen | Why |
|---|---|---|
| Redis + BullMQ for jobs | Jobs in MongoDB | One less stateful service to run in high availability on-premise; a job is written in the same transaction as the change that needs it (no lost or orphan jobs); thousands of jobs a day is tiny. Revisit above about 100 jobs a second |
| Temporal or Camunda | Own state tables + jobs | Short, fixed flows; an engine brings a cluster, a database and a second source of truth |
| Long-lived JWT in browser storage (Part C) for production | OIDC via Keycloak, backend-for-frontend, HttpOnly cookie | Revocation, MFA, and no token for XSS to steal; Part C keeps the simple scheme the brief allows |
| Microservices per domain | One modular API + one Python service | Audit and domain writes need one transaction; Python only where its libraries win |
| LLM for all extraction | Rules first, models for scans and unknown headers | Rules are deterministic, fast and explainable; a model can invent a number, and arithmetic checks catch only some of that |
| GridFS for files | MinIO (production), volume (Part C) | 1 to 30 MB files would bloat the database, its backups and the oplog; MinIO adds object lock and versioning |
| Draco only | Meshopt by default, Draco supported | Faster decode on weak laptops, works with instancing and gzip |
| Kubernetes from day one | Compose on VMs + Ansible | About 15 containers; fewer moving parts for the client's team; Helm only if they already run Kubernetes |
| Blockchain or ledger database for audit | Hash chain in Mongo + nightly anchoring of the head hash | Same tamper evidence with no new system |
| Presigned download URLs for suppliers | Stream through the API | Every download is checked and audited; the volume is small |
| 403 for foreign resources | 404 | Does not reveal that an id exists |
| Polling only | socket.io rooms, polling as fallback | Live grid and upload status without reloads; rooms follow the isolation rules |

## 15. Risks and what I would do next

**Risks.** (1) Scanned-PDF accuracy is unknown until the golden set exists; the buyer confirmation step limits the
damage, but the time saved may be lower than hoped. (2) Late GPUs: workbooks still work, PDFs fall back to manual entry.
(3) PLM and ERP interfaces and approvals often take longer than the code; the adapters can start against recorded
fixtures. (4) Unstable node names in CAD exports would break pins; the pipeline must check this. (5) Supplier
adoption: suppliers edit templates; the alias table and the correction dashboard are the answer. (6) Translation
quality needs native reviewers for Japanese and Hindi. (7) Part C's compose setup must be confirmed on the client's
Docker version (see the README's known limitations).

**Next steps, in order.** Keycloak and OIDC with the backend-for-frontend cookie; MinIO with quarantine and ClamAV;
the allocation matrix and internal scoping; the registration and assessment flows on the same approval engine;
plant calendars; resumable uploads with grace; the golden set and the PDF path; the 3D pipeline on a real 80 MB model
with before and after numbers; Ansible, monitoring and a restore drill on staging.
