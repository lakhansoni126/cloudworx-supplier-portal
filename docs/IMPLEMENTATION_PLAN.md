# SDE-4 Implementation Plan — Lakhan Soni

Supplier Portal for a vehicle manufacturer. Part A of the Cloudworx assessment.
Received Sat 19 Dec 2026. Plan sent Mon 21 Dec 2026. Full submission (design PDF and repo) by Sat 26 Dec 2026.

## 1. Components and stack

- **API (C1):** Node 22, Express, TypeScript, Zod validation, MongoDB driver, JWT sign-in for seeded users, Vitest with mongodb-memory-server.
- **Workflow and jobs (C1):** hand-written supplier state machine (pure function, one table of legal moves); RFQ deadline, 24h reminder and close run by a Mongo-backed job poller with a simulated clock (`POST /admin/clock`).
- **Audit (C1):** append-only `audit` collection, each row hash-chained to the previous one; manager-only read endpoint.
- **Document service (C2):** Python 3.12, FastAPI, openpyxl and pandas; header matching by synonyms plus fuzzy match; validation rules for missing values, total vs parts, and currency vs RFQ; pytest on the three sample workbooks.
- **Front end (C3):** React, TypeScript, Vite, React Router, TanStack Query and Table, react-hook-form, i18next.
- **3D viewer (C3):** three.js with React Three Fiber and drei; pins stored as mesh-local coordinates plus normal, rendered as HTML anchors that follow the mesh; Khronos sample model, source cited.
- **Packaging:** one `docker compose up` (api, web, docs, mongo, seed job).

## 2. Build order and hours (about 14 h plus 2 h buffer)

| # | Step | Hours |
|---|------|-------|
| 1 | Repo, compose, seed data, auth and roles | 1.5 |
| 2 | State machine, bid-list rule, RFQ life cycle, quote versions | 2.5 |
| 3 | Supplier isolation (one query helper, every route), audit log | 1.5 |
| 4 | Deadline job, simulated clock, API tests | 1.5 |
| 5 | Python service, template, three samples, validation, tests | 2.5 |
| 6 | Buyer and supplier screens, quote grid with editable flagged fields | 2.5 |
| 7 | 3D viewer, pins, camera focus, measurements | 2.0 |
| 8 | README, click count, plan-vs-actual notes | 0.5 |
| 9 | Part B design document and diagram (separate, due with repo) | buffer |

The upload-to-buyer-confirmation path is finished first, then breadth.

## 3. AI tool use

- **Claude Code:** scaffolding, boilerplate, test drafts, README, gltf-transform commands.
- **Copilot-style inline completion:** small edits only.
- **Not delegated:** state machine rules, isolation checks, validation rules and pin maths. I write these myself.
- **Checking output:** read every diff; run type-check, lint and tests before each commit; write isolation tests by hand and try hostile URLs and bodies; check extraction against the three samples by eye; measure 3D numbers myself. The README lists tools and how they were used.

## 4. Risks and cut order

1. **No Docker on my machine on day 1.** Mitigation: develop natively, verify compose once Docker is installed; keep compose simple, with healthchecks.
2. **Messy workbooks.** Mitigation: rule-based extraction with per-field confidence, flag when unsure, buyer always confirms.
3. **Pin stability and 3D performance.** Mitigation: anchor pins to mesh-local space; load a Draco or Meshopt model; report honest numbers.

**Cut first:** WebSocket live updates (use polling), then Chinese or Japanese locale, then exploded view, then award split, then optimisation report. Never cut: upload to buyer confirmation, isolation, audit, tests.

## 5. Assumptions

- Local dev machine had no Docker on day 1; services are developed and tested natively (Node 22, Python 3.12, MongoDB via mongodb-memory-server in tests) and the compose file is verified once Docker is installed.
- PLM is mocked by one seeded part; no real ERP, email or OIDC. Email is written to the audit log and a console outbox.
- Local JWT replaces the client directory sign-in.
- Working days are Monday to Friday; no holiday calendar in Part C.
- Files are stored on a local volume; scanning and encryption are described in Part B only.
- Local AI extraction (Ollama) is a plus item, done only if time allows.

## 6. Repo layout

`apps/api` (Express), `apps/web` (React), `services/docs` (FastAPI), `seed` (users, suppliers, part, samples), `docs` (plan, design PDF, diagram).

## 7. Acceptance criteria

- AC1 Sign-in works for buyer, manager and four suppliers; roles are enforced.
- AC2 Illegal supplier state changes return a clear 409 error.
- AC3 Only Approved or Active suppliers can join a bid list.
- AC4 Manager approves the bid list, then the buyer sends the RFQ.
- AC5 Suppliers submit and revise quotes; every version is kept.
- AC6 A supplier cannot read another supplier's RFQs, quotes, files or comments, by URL or body.
- AC7 Reminder at 24h and close at deadline run after moving the simulated clock.
- AC8 Audit log is append-only and readable by the manager only.
- AC9 Upload shows background status: queued, processing, done.
- AC10 The three samples give the expected flags (renamed columns mapped; missing, total and currency flagged).
- AC11 Buyer corrections are stored next to the original values.
- AC12 Send RFQ takes six clicks or fewer, counted in the README.
- AC13 Viewer: orbit, zoom, fit; pins stay put and focus on selection; threads are private per supplier.
- AC14 Tests pass; README gives load time, triangles, frame rate and hardware.
