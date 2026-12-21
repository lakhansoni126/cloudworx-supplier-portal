// Browser timings via Playwright (software GL, so 3D numbers are a worst case): login -> RFQ list, and first 3D frame.
// Usage: node scripts/bench/web.mjs [--shot docs/screenshots/06-viewer-lighting.png]
import { chromium } from '@playwright/test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const BASE = process.env.WEB_URL ?? 'http://localhost:5173';
const shot = process.argv.includes('--shot') ? path.resolve(ROOT, process.argv[process.argv.indexOf('--shot') + 1]) : null;
const RUNS = Number(process.env.RUNS ?? 5);

const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const out = { loginToList: [], firstFrame: [] };

for (let i = 0; i < RUNS; i++) {
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 } }); // cold cache each run
  const page = await ctx.newPage();
  await page.goto(`${BASE}/login`);
  await page.getByLabel('Email').fill('buyer@portal.local');
  await page.getByLabel('Password').fill('Buyer#2026');
  const t0 = Date.now();
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL(/\/rfqs$/);
  await page.getByRole('row').nth(1).waitFor(); // first data row rendered
  out.loginToList.push(Date.now() - t0);

  // first demo RFQ that has a viewer (sent): open it via the list link
  const sent = await page.evaluate(async () => {
    const r = await fetch('/api/rfqs?status=sent', { headers: { Authorization: `Bearer ${sessionStorage.getItem('sp.token') ?? ''}` } });
    return r.ok ? r.json() : [];
  });
  const id = sent[0]?.id;
  if (id) {
    const t1 = Date.now();
    await page.goto(`${BASE}/rfqs/${id}/viewer`);
    await page.locator('canvas').waitFor({ timeout: 60_000 });
    await page.waitForFunction(() => {
      const c = document.querySelector('canvas');
      return !!c && c.width > 0 && !document.querySelector('.viewer-overlay');
    }, null, { timeout: 60_000 });
    out.firstFrame.push(Date.now() - t1);
    if (shot && i === RUNS - 1) { await page.waitForTimeout(1500); await page.screenshot({ path: shot }); }
  }
  await ctx.close();
}
// --- model load: serve each GLB through the model route, read the viewer's own stats panel (load time = fetch + parse + first frame)
const models = process.env.MODELS ? process.env.MODELS.split(',') : [];
const modelRes = [];
for (const file of models) {
  const body = readFileSync(path.resolve(ROOT, file));
  const times = [];
  let triangles = 0;
  for (let i = 0; i < RUNS; i++) {
    const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 } });
    const page = await ctx.newPage();
    await page.route('**/api/parts/*/model', (r) => r.fulfill({ status: 200, contentType: 'model/gltf-binary', body }));
    await page.goto(`${BASE}/login`);
    await page.getByLabel('Email').fill('buyer@portal.local');
    await page.getByLabel('Password').fill('Buyer#2026');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.waitForURL(/\/rfqs$/);
    const id = (await page.evaluate(async () => (await fetch('/api/rfqs?status=sent', { headers: { Authorization: `Bearer ${sessionStorage.getItem('sp.token')}` } })).json()))[0].id;
    await page.goto(`${BASE}/rfqs/${id}/viewer`);
    await page.getByLabel('Stats').check({ timeout: 60_000 });
    const dd = page.locator('.viewer-stats dd');
    await page.waitForFunction(() => /\d+ ms/.test(document.querySelector('.viewer-stats dd')?.textContent ?? ''), null, { timeout: 120_000 });
    times.push(parseInt(await dd.nth(0).innerText(), 10));
    await page.waitForTimeout(1200);
    triangles = Number((await dd.nth(1).innerText()).replace(/\D/g, ''));
    await ctx.close();
  }
  modelRes.push({ file, bytes: body.length, triangles, loadMs: { median: median(times), all: times } });
}
await browser.close();
if (models.length) console.log(JSON.stringify({ models: modelRes }));
console.log(JSON.stringify({ runs: RUNS, loginToListMs: { median: median(out.loginToList), all: out.loginToList }, firstFrameMs: { median: median(out.firstFrame), all: out.firstFrame } }));
