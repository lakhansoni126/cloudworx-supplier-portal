# Cloudworx Supplier Portal

A small supplier portal for the SDE-4 assessment (Part C). A buyer creates an RFQ for one part, a manager approves
the bid list, the buyer sends it, suppliers upload a cost breakdown workbook, a Python service extracts and checks
the numbers, and the buyer reviews flagged cells in a comparison grid. There is also a 3D viewer with pinned comments.
Everything runs on your own machine. No cloud service, no CDN, no external AI.

## Architecture

| Part | Folder | Tech |
|---|---|---|
| API and background worker | `apps/api` | Express, TypeScript, MongoDB 7 (replica set for transactions), socket.io |
| Document service | `services/docs` | FastAPI, openpyxl, rapidfuzz |
| Web app | `apps/web` | React 18, Vite, TanStack Query, AG Grid, react-three-fiber, i18next |
| Seed data, sample workbooks, 3D model | `seed/` | JSON, `.xlsx`, `.glb` |
| End-to-end test | `e2e/` | Playwright (chromium) |

The API calls the document service when a quote is uploaded and processes it in the background. The web app talks to
the API only (REST plus websocket). Details: [docs/CONTRACTS.md](docs/CONTRACTS.md) (data model, endpoints, state
machines, algorithm) and [docs/IMPLEMENTATION_PLAN.md](docs/IMPLEMENTATION_PLAN.md).

## Quick start with Docker

```
docker compose up --build
```

Open http://localhost:8080. The API is on :4000 and the document service on :8000 for debugging.
Copy `.env.example` to `.env` if you want to change settings. The compose file starts MongoDB as a single-node
replica set and initialises it by itself.

## Quick start without Docker (Windows, macOS, Linux)

Needs Node 22+ and Python 3.12+. MongoDB is not needed: the API downloads and runs a temporary one on first start
(about 160 MB, once, so the first start is slow).

```
npm install
npm run install:all
cd services/docs && python -m venv .venv && .venv/Scripts/pip install -r requirements-dev.txt && cd ../..
npm run dev:all
```

(On macOS/Linux use `.venv/bin/pip`.) This starts the document service (:8000), the API with demo data (:4000) and the
web app on http://localhost:5173. Data is in memory and resets on restart.

### Logins (dev-only passwords)

| Email | Password | Role |
|---|---|---|
| buyer@portal.local | Buyer#2026 | buyer |
| manager@portal.local | Manager#2026 | manager |
| apex@supplier.local | Supplier#2026 | supplier (Apex Castings, active) |
| kaito@supplier.local | Supplier#2026 | supplier (Kaito Precision, approved) |
| rhein@supplier.local | Supplier#2026 | supplier (Rheinform, candidate) |
| delta@supplier.local | Supplier#2026 | supplier (Delta Fasteners, blocked) |

## Performance

Measured on the native stack with 200 RFQs, 10 suppliers and 3,000 extracted versions (i7-9750HF, 7.9 GB): `GET /rfqs`
(100 rows) p50 133 ms / p95 187 ms, comparison p50 65 ms, review p50 50 ms, model 304 revalidation p50 28 ms, document
extraction 15-40 ms. Production build: sign-in to RFQ list 0.63 s, first 3D frame 0.7 s (software GL); login page JS
is about 130 KiB gzip, the 3D chunk (250 KiB) loads only on the 3D tab; a 12.5 MiB, 616k-triangle model shrinks to
197 KiB with meshopt. Method, tables and findings: [docs/PERFORMANCE.md](docs/PERFORMANCE.md). Re-run with
`BENCH_SEED=true LOGIN_RATE_MAX=100000 npm run dev:all` then `node scripts/bench/api.mjs`.

## Tests

| Command | What | Result at time of writing |
|---|---|---|
| `npm run test:all` | api, web and docs tests | all green |
| `npm --prefix apps/api test` | API (Vitest, Supertest, in-memory Mongo) | 82 passed |
| `npm run test:docs` | document service (pytest) | 23 passed |
| `npm --prefix apps/web test` | web (Vitest, Testing Library) | 10 passed |
| `npm run e2e` | Playwright smoke through the real UI (starts `dev:all` if it is not running) | 1 passed (about 40 s) |
| `npm run lint` | ESLint (typescript-eslint, react-hooks) plus tsc | 0 errors, 1 warning (see limitations) |

Run `npx playwright install chromium` once before the e2e test.
The e2e test walks the whole flow: buyer creates and submits an RFQ, manager approves, buyer sends, supplier uploads
`seed/samples/sample_messy.xlsx`, the four expected flags appear, the buyer sees flagged cells, resolves them and
confirms the version, supplier B gets 404 on supplier A's quote, the clock is moved forward to trigger the reminder
and the approval escalation, and a pin is added in the 3D viewer. Screenshots are in `docs/screenshots/`.

![Comparison grid](docs/screenshots/03-comparison-flagged-cells.png)
![3D viewer with a pin](docs/screenshots/04-viewer-pin.png)

## Click count for the RFQ path (R25)

From the RFQ list the buyer needs **4 clicks** to get an RFQ to "sent": New RFQ, Create and submit for approval
(creates the RFQ, fills the bid list with all eligible suppliers and submits it), then after the manager approves:
Send, Confirm. The limit is 6. With an already approved RFQ it is 3 (open, Send, Confirm). The e2e test counts and
asserts this.

## Feature checklist

C1 = core portal, C2 = document extraction, C3 = 3D viewer. P = plus item.

| Area | Item | Status |
|---|---|---|
| C1 | Seed data, sign-in, roles | Done |
| C1 | Supplier state machine with clear errors | Done |
| C1 | RFQ create, bid-list rule, manager approval, send | Done |
| C1 | Supplier quote versions, isolation (404 on foreign ids) | Done |
| C1 | Reminder 24 h before deadline, close at deadline, simulated clock | Done |
| C1 | Append-only audit log with hash chain and verify | Done |
| C2 | Template and 3 samples (clean, renamed, messy) plus a broken file | Done |
| C2 | Extraction, column mapping, validation flags, confidence, corrections kept next to originals | Done |
| C2 | Buyer must confirm every figure | Done |
| C3 | Viewer: orbit, zoom limits from model bounds, fit, section, exploded view | Done |
| C3 | Pins on the surface, stable under camera moves, per-supplier threads | Done |
| C3 | Load time, triangles, FPS overlay | Done (numbers depend on your GPU) |
| P | Model optimisation script for a 10 MB+ model (R27) | Script only, before/after numbers not recorded |
| P | Scanned PDF extraction with a local model (R28) | Not done: PDFs are stored and flagged `UNSUPPORTED_FORMAT` |
| P | Live updates over websocket | Done |
| P | Award split across two suppliers with approval | Done |
| P | English, Japanese, Hindi, locale dates and currency, fonts bundled | Done |
| P | Approval escalation | Done |
| Not built | 7-step registration, assessment scoring, allocation matrix, OIDC, PLM/ERP, file scanning, real email | Part B design only |

## Assumptions

1. Escalation goes to all managers. Approval SLA is 2 working days (Mon to Fri, UTC, optional `HOLIDAYS`).
2. The reminder goes to invited suppliers with no version in the current round. Email is simulated (outbox rows and console).
3. A submission is an upload of the cost breakdown. Each upload is a new version. On-time is decided when it is accepted.
4. One part per RFQ. No currency conversion in the comparison.
5. Margin is an absolute amount per unit. Totals are compared with a tolerance of max(0.01, 0.5%).
6. Approved becomes Active only through an approved award. Unblocking restores the previous state.
7. A supplier gets 404 (not 403) for other suppliers' resources.
8. Scanned PDF extraction is optional and not built.
9. The third language is Hindi (the brief asks for two Asian languages, Japanese is the CJK one).

## Performance notes

- Web build (gzip): React 52 KB, app libraries 68 KB, app code about 10 KB. AG Grid (234 KB) and three.js (252 KB)
  are separate chunks loaded only on the pages that need them. Pages are lazy. The 3D viewer chunk (6 KB) loads when you
  hover or open the tab.
- Japanese and Devanagari fonts and their translations are bundled locally and load only when that language is chosen.
  The Japanese subset is 1.1 MB (woff2), Devanagari 50 KB.
- Viewer: demand frame loop, pixel ratio capped at 1.5, adaptive DPR while orbiting, model memoised, GPU memory freed
  on unmount, zoom limited to the model bounds, Draco/Meshopt decoders served locally. The seed model is 0.4 MB.
- nginx serves pre-gzipped assets and gzips `.glb`.
- API: indexes on the hot queries (14 `createIndex` calls), one aggregation for the comparison grid, uploads
  and file downloads are streamed, responses are compressed.

## AI tools used

Claude Code (Anthropic) was used for scaffolding, writing tests and drafting code and documents. Design decisions
(contracts, state machines, isolation rules, hash-chained audit, extraction algorithm) and the review and
verification of the results are by the author. Running the test suites and the e2e test was part of the verification.

## Known limitations

- **The compose file has not been run on this machine (no Docker at the time of writing).** It is checked for syntax
  only. The Dockerfiles and nginx config have not been built here either. The native run and the e2e test are verified.
- The dev server uses an in-memory MongoDB, so data is lost on restart (set `MEM_PERSIST=1` to keep it).
- The 3D model is procedurally generated (CC0, by this repository). It looks dark under the simple two-light setup.
- The viewer stats overlay is the source for load time, triangles and FPS. They are not recorded here because they
  depend on the GPU. The e2e test uses software rendering.
- ESLint reports one `exhaustive-deps` warning in `PartViewer.tsx`: the camera animation must only restart when the
  selected comment changes.
- `typescript-eslint` does not support TypeScript 7 yet, so the API uses TypeScript 6.
- The dev clock endpoint is manager-only and is for demos. Turn it off in production (`ENABLE_DEV_CLOCK=false`).
- Scanned PDF extraction and the 10 MB+ model benchmark are not done.
