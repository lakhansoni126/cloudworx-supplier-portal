# Performance

All numbers were measured on one laptop with everything on the same machine (API, in-memory MongoDB, document
service, Vite, load generator and browser compete for the same CPU), so they are a pessimistic baseline.

## Machine and method

- Intel Core i7-9750HF (6 cores / 12 threads), 7.9 GB RAM, NVIDIA GTX 1650, Windows 11, Node 22.19.
- Native stack (`npm run dev:all`): API on `tsx` with in-memory MongoDB replica set, Python document service on uvicorn.
- Data: `BENCH_SEED=true` adds 10 suppliers (8 biddable), 200 RFQs, 1,000 quotes, 3,000 extracted versions (3 per quote),
  on top of the normal demo data. It lives in `apps/api/src/seed/bench.ts` and is off unless the variable is set.
- Run it yourself:
  ```
  BENCH_SEED=true LOGIN_RATE_MAX=100000 npm run dev:all
  node scripts/bench/api.mjs                       # API and docs latency (autocannon, 10 connections, 8 s per endpoint)
  node scripts/bench/web.mjs                       # browser timings (Playwright); WEB_URL=http://localhost:4173 for the production build
  MODELS=seed/models/bracket-high.glb node scripts/bench/web.mjs
  ```
  `LOGIN_RATE_MAX` lifts the per-IP login limiter, otherwise the login benchmark only measures 429s.
- autocannon reports p50, p90, p97.5 and p99. **p95 is linearly interpolated between p90 and p97.5.**
- docs `/extract` is measured with a plain `fetch` loop (40 requests after a warm-up), single and 2 concurrent.
- Browser runs use a fresh context per run (cold cache) and software GL (SwiftShader), so 3D numbers are a worst case;
  a real GPU only makes the first frame faster.

## API (200 RFQs, 10 connections unless noted)

| Endpoint | req/s | p50 ms | p95 ms |
|---|---|---|---|
| `POST /auth/login` (4 connections, bcrypt cost 10) | 7 | 413 | 1328 |
| `GET /rfqs` buyer, 100 rows (~96 KB JSON) | 71 | 133 | 187 |
| `GET /rfqs` supplier | 70 | 141 | 165 |
| `GET /rfqs/:id/comparison` (5 suppliers) | 145 | 65 | 97 |
| `GET /quote-versions/:id` (review) | 196 | 50 | 54 |
| `GET /parts/:id/model` 200 (393 KiB) | 189 | 53 | 77 |
| `GET /parts/:id/model` 304 (`If-None-Match`) | 343 | 28 | 37 |
| `GET /files/:id` (xlsx download, audited) | 100 | 53 | 348 |
| docs `/extract` sample_clean, 1 client | 67 | 14 | 16 |
| docs `/extract` sample_clean, 2 concurrent | 63 | 27 | 43 |
| docs `/extract` sample_messy, 1 client | 49 | 20 | 21 |
| docs `/extract` sample_messy, 2 concurrent | 47 | 42 | 63 |

Reading the table:

- Latency at 10 connections is mostly queueing: one Node process serves about 70 list requests/s, about 14 ms of
  service time per 100-row list. Single-request latency of `GET /rfqs` is about 95 ms including process start of curl.
- Login is bcrypt on purpose (about 100 ms of CPU per attempt, blocks the event loop); the limiter protects it.
- File downloads write an audit entry (`file.downloaded`, hash-chained, serialised), which causes the p95 tail.
  This is a contract requirement, so it was left alone.
- A 304 revalidation of the 393 KiB model is about 2x faster than the 200 and moves no body.
- Extraction takes 15-40 ms, so a queued upload is `done` in well under a second; the worker poll (1 s) dominates.

## Web

Gzip sizes from `vite build` (production):

| Chunk | gzip KiB | Loaded |
|---|---|---|
| index (app shell) | 9.0 | always |
| react (react, react-dom, router, scheduler) | 55.2 | always |
| libs (query, i18next, socket.io, zod, forms) | 67.6 | always |
| aggrid | 233.9 | separate chunk, fetched with the grid pages |
| three (three, R3F, drei) | 249.6 | separate chunk, fetched with the 3D tab |
| pages (RfqDetail 6.1, ViewerWithComments 5.7, others under 3) | about 25 | on navigation |
| CSS (app 2.6, ag-grid 37.5) | 40 | always / with grid |

The login screen therefore downloads about 130 KiB gzip of JavaScript; the 250 KiB three chunk is only fetched when a
3D tab opens. CJK and Devanagari fonts are only requested for those locales.

Playwright, cold cache, 5 runs, production build (`vite preview`), 200 RFQs in the list:

| Measure | median | runs (ms) |
|---|---|---|
| Sign in click to RFQ list rows rendered | 626 ms | 855, 739, 626, 616, 612 |
| Open viewer to first 3D frame (software GL, model 393 KiB) | 691 ms | 437, 968, 691, 2317, 688 |

Against the Vite dev server (unbundled modules) the same measures are 725 ms and 2605 ms.

## 3D model optimisation (R27)

`npm --prefix apps/api run model:optimize` generates a 1024-segment model and runs glTF-Transform
(`dedup, weld, simplify, prune, meshopt`). Node names are kept (`--join false`) because pins and the exploded view
address nodes by name; merging same-material parts gave 536 KB but lost the per-part structure.

| Model | Size | Triangles rendered | Load to first frame (dev server, software GL, median of 3) |
|---|---|---|---|
| `bracket-assembly.glb` (shipped demo model) | 393 KiB | 20,256 | 2.2 s |
| `bracket-high.glb` (stress, generated) | 12.5 MiB | 616,448 | 2.6 s |
| `bracket-high.opt.glb` (meshopt + simplify) | 197 KiB | 112,482 | 3.5 s (2.6-4.2) |

Size drops 98 % and triangles 82 % (the simplifier removes coplanar and over-tessellated detail). Load time on
software GL is dominated by shader compile and context setup, not by the file, so the three loads are within noise of
each other; the saving shows on slow links (12.5 MiB vs 197 KiB) and in GPU memory. `useGLTF(url, DRACO, true)` already
enables the meshopt decoder; it is WebAssembly compiled from inline bytes, allowed by the nginx CSP (`'wasm-unsafe-eval'`).
The optimised file was loaded and rendered by the real viewer in the runs above (the dev server sends no CSP, so the
CSP itself is checked by reading `apps/web/nginx.conf`, not by a browser run; nginx is not available here).

## What is already optimised, and its effect

| Optimisation | Effect |
|---|---|
| Lists use keyset pagination and indexes (`status, _id`), no per-row queries | `GET /rfqs` stays at one query per related collection for 100 rows |
| Comparison is one aggregation with `$lookup` and projection | 65 ms p50 for 5 suppliers |
| Version summaries never load `result`; `needsReview`/`pendingCount` denormalised | review and list endpoints stay under 60 ms |
| Model served with ETag, `Cache-Control: max-age`, Range, streaming | 304 revalidation 28 ms, no body |
| Viewer: `frameloop="demand"`, adaptive DPR, memoised model, shared clipping plane | idle viewer costs no GPU frames |
| Code-split three and ag-grid; manual vendor chunks | login screen about 130 KiB gzip |
| Local PMREM environment (no CDN HDR) | lit metallic materials with no network request |

## Findings from measuring

1. **The production web build was blank.** `vite build` warned `Circular chunk: three -> react -> three` and the page
   threw `Cannot read properties of undefined (reading 'useLayoutEffect')`, because `scheduler` sat in the `three`
   chunk while `react-dom` needs it. Dev mode and the e2e test (dev server) hid it. Fixed in `apps/web/vite.config.ts`
   (scheduler moved to the `react` chunk); the circular warning is gone and the build renders.
2. **List views used `ObjectId.equals` inside per-row `.find()`** (O(rows x related)). Replaced with hex-keyed maps in
   `apps/api/src/views.ts`. Before and after, same data: `GET /rfqs` buyer p50 112 -> 133 ms, p95 146 -> 187 ms; supplier
   p50 153 -> 141 ms. That is within run-to-run noise (the machine is shared with the load generator), so the real
   bottleneck at 100 rows is JSON assembly and serialisation of 96 KB, not the lookups. The change is harmless and
   kept, but it is not a measured win. Nothing exceeded p95 200 ms apart from login (bcrypt, intended) and audited file
   downloads (contract).
3. Viewer lighting: metallic PBR materials rendered nearly black with only a hemisphere and a directional light. A locally
   generated `RoomEnvironment` (PMREMGenerator, no download) plus key and fill lights fixes it
   (`docs/screenshots/06-viewer-lighting.png`).
