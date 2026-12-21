// API + docs latency benchmark against the running native stack.
//   BENCH_SEED=true LOGIN_RATE_MAX=100000 SEED_DEMO=true npm --prefix apps/api run dev:mem   (api, :4000)
//   node scripts/bench/api.mjs [--duration 8] [--connections 10]
import autocannon from 'autocannon';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const API = process.env.API_URL ?? 'http://localhost:4000/api';
const DOCS = process.env.DOCS_URL ?? 'http://localhost:8000';
const flag = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? d : Number(process.argv[i + 1]); };
const duration = flag('duration', 8);
const connections = flag('connections', 10);

const call = async (p, token, init = {}) => {
  const r = await fetch(`${API}${p}`, { ...init, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...init.headers } });
  if (!r.ok) throw new Error(`${p} -> ${r.status}`);
  return r;
};
const login = async (email, password) => (await (await call('/auth/login', null, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) })).json()).token;

const rows = [];
async function run(name, url, opts = {}) {
  await new Promise((r) => setTimeout(r, 2000)); // let the previous run drain
  const r = await autocannon({ url: `${API}${url}`, duration, connections, ...opts });
  const row = {
    name, req_s: Math.round(r.requests.average), p50: r.latency.p50, p95: pct(r, 95), p99: r.latency.p99,
    non2xx: r.non2xx, errors: r.errors, mb_s: +(r.throughput.average / 1e6).toFixed(1),
  };
  rows.push(row);
  console.error(`${name}: ${row.req_s} req/s p50 ${row.p50} ms p95 ${row.p95} ms (non2xx ${r.non2xx}, 304s ${r['3xx']}, timeouts ${r.timeouts}, errors ${r.errors})`);
}
// autocannon exposes fixed percentiles (p50, p90, p97_5, p99); p95 is interpolated between p90 and p97_5.
const pct = (r, p) => +(r.latency.p90 + ((r.latency.p97_5 - r.latency.p90) * (p - 90)) / 7.5).toFixed(1);

const buyer = await login('buyer@portal.local', 'Buyer#2026');
const supplier = await login('apex@supplier.local', 'Supplier#2026');
const auth = (t) => ({ Authorization: `Bearer ${t}` });

const list = await (await call('/rfqs?limit=200', buyer)).json();
const rfq = list.find((r) => r.status === 'sent' && r.number.startsWith('RFQ') && r.title.startsWith('Bench')) ?? list[0];
const quotes = await (await call(`/rfqs/${rfq.id}/quotes`, buyer)).json();
const versions = await (await call(`/quotes/${quotes[0].id}/versions`, buyer)).json();
const parts = await (await call('/parts', buyer)).json();
console.error(`data: ${list.length} RFQs on first page, rfq ${rfq.number}, ${quotes.length} quotes, ${versions.length} versions`);

// login: bcrypt cost makes this the one CPU-bound endpoint
await run('login', '/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'buyer@portal.local', password: 'Buyer#2026' }), connections: 4 });
await run('GET /rfqs (buyer, 100 rows)', '/rfqs', { headers: auth(buyer) });
await run('GET /rfqs (supplier)', '/rfqs', { headers: auth(supplier) });
await run('GET /rfqs/:id/comparison', `/rfqs/${rfq.id}/comparison`, { headers: auth(buyer) });
await run('GET /quote-versions/:id (review)', `/quote-versions/${versions[0].id}`, { headers: auth(buyer) });

const modelPath = `/parts/${parts[0].id}/model`;
const model = await call(modelPath, buyer);
const etag = model.headers.get('etag');
const modelBytes = (await model.arrayBuffer()).byteLength;
await run(`GET model 200 (${(modelBytes / 1024).toFixed(0)} KiB)`, modelPath, { headers: auth(buyer) });
await run('GET model 304 (If-None-Match)', modelPath, { headers: { ...auth(buyer), 'if-none-match': etag } });
await run('GET /files/:id (xlsx)', `/files/${versions[0].fileId}`, { headers: auth(buyer) });

// docs /extract: single and 2 concurrent, N requests each
const docs = [];
for (const name of ['sample_clean.xlsx', 'sample_messy.xlsx']) {
  const bytes = readFileSync(path.join(ROOT, 'seed/samples', name));
  const once = async () => {
    const form = new FormData();
    form.append('file', new Blob([bytes]), name);
    form.append('expected_currency', 'EUR');
    const t0 = performance.now();
    const r = await fetch(`${DOCS}/extract`, { method: 'POST', body: form });
    await r.arrayBuffer();
    if (!r.ok) throw new Error(`extract ${r.status}`);
    return performance.now() - t0;
  };
  const q = (a, p) => { const s = [...a].sort((x, y) => x - y); return +s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)].toFixed(1); };
  await once(); // warm-up
  for (const conc of [1, 2]) {
    const N = 40;
    const lat = [];
    const t0 = performance.now();
    await Promise.all(Array.from({ length: conc }, async () => { for (let i = 0; i < N / conc; i++) lat.push(await once()); }));
    const secs = (performance.now() - t0) / 1000;
    const row = { name: `docs /extract ${name} x${conc}`, req_s: +(N / secs).toFixed(1), p50: q(lat, 50), p95: q(lat, 95), p99: q(lat, 99), non2xx: 0, errors: 0, mb_s: 0 };
    rows.push(row);
    console.error(`${row.name}: ${row.req_s} req/s p50 ${row.p50} ms p95 ${row.p95} ms`);
  }
}
console.log(JSON.stringify(rows, null, 1));
