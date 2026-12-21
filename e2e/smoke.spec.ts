import { expect, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';
import path from 'node:path';

const SHOTS = path.resolve(__dirname, '../docs/screenshots');
const SAMPLE = path.resolve(__dirname, '../seed/samples/sample_messy.xlsx');
const MAX_BUYER_CLICKS = 6; // contract R25

const PW = { buyer: 'Buyer#2026', manager: 'Manager#2026', supplier: 'Supplier#2026' };

async function token(request: APIRequestContext, email: string, password: string) {
  const r = await request.post('/api/auth/login', { data: { email, password } });
  expect(r.ok()).toBeTruthy();
  return ((await r.json()) as { token: string }).token;
}
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

async function login(browser: Browser, email: string, password: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'));
  return page;
}

test('RFQ happy path, extraction flags, isolation, clock jobs, 3D pin', async ({ browser, request }) => {
  // ---- buyer: create, submit, (manager approves), send -------------------------------------------
  let clicks = 0;
  const click = async (l: ReturnType<Page['getByRole']>) => { clicks++; await l.click(); };

  const buyer = await login(browser, 'buyer@portal.local', PW.buyer);
  await expect(buyer).toHaveURL(/\/rfqs$/);
  await click(buyer.getByRole('button', { name: 'New RFQ' }));
  await click(buyer.getByRole('button', { name: 'Create and submit for approval' }));
  await expect(buyer).toHaveURL(/\/rfqs\/[0-9a-f]{24}$/);
  const rfqId = buyer.url().split('/').pop()!;
  const h1 = buyer.getByRole('heading', { level: 1 });
  await expect(h1).toContainText('—');
  const rfqNumber = (await h1.innerText()).split(' ')[0];
  await expect(buyer.getByText('Awaiting bid list approval').first()).toBeVisible();
  await buyer.screenshot({ path: path.join(SHOTS, '01-buyer-rfq-pending-approval.png') });

  const manager = await login(browser, 'manager@portal.local', PW.manager);
  await manager.goto('/approvals');
  await manager.getByRole('button', { name: rfqNumber }).click();
  await manager.getByRole('button', { name: 'Approve', exact: true }).click();

  // the buyer page flips to "approved" by itself (socket or 10 s refetch)
  await click(buyer.getByRole('button', { name: 'Send', exact: true }));
  await click(buyer.getByRole('button', { name: 'Confirm' }));
  await expect(buyer.getByText('Sent').first()).toBeVisible();
  console.log(`buyer clicks from RFQ list to sent: ${clicks}`);
  expect(clicks).toBeLessThanOrEqual(MAX_BUYER_CLICKS);

  // ---- supplier A (Apex): upload the messy workbook ----------------------------------------------
  const apex = await login(browser, 'apex@supplier.local', PW.supplier);
  await apex.goto(`/invitations/${rfqId}`);
  await apex.locator('input[type=file][accept]').setInputFiles(SAMPLE);
  await expect(apex.getByText('Done').first()).toBeVisible({ timeout: 60_000 });
  await expect(apex.getByText(/Checks found \d+ errors? and \d+ warnings?/)).toBeVisible();
  await apex.screenshot({ path: path.join(SHOTS, '02-supplier-upload-flags.png') });

  const apexTok = await token(request, 'apex@supplier.local', PW.supplier);
  const apexRfq = (await (await request.get(`/api/rfqs/${rfqId}`, { headers: auth(apexTok) })).json()) as { quote: { id: string } };
  const versions = (await (await request.get(`/api/quotes/${apexRfq.quote.id}/versions`, { headers: auth(apexTok) })).json()) as { id: string }[];
  expect(versions).toHaveLength(1);
  const apexVersion = await (await request.get(`/api/quote-versions/${versions[0].id}`, { headers: auth(apexTok) })).json() as { flags: { code: string }[] };
  const codes = new Set(apexVersion.flags.map((f) => f.code));
  for (const c of ['MISSING_VALUE', 'VALUE_PARSED_FROM_TEXT', 'TOTAL_MISMATCH', 'CURRENCY_MISMATCH']) expect(codes, c).toContain(c);

  // ---- buyer: comparison grid shows flagged cells; resolve and confirm ------------------------------
  await buyer.goto(`/rfqs/${rfqId}/compare`);
  const flagged = buyer.locator('.fcell[data-severity]');
  await expect(flagged.first()).toBeVisible();
    await buyer.screenshot({ path: path.join(SHOTS, '03-comparison-flagged-cells.png') });
  const accept = buyer.getByRole('button', { name: 'Accept' });
  await expect(accept.first()).toBeVisible();
  // AG Grid virtualises columns: resolve what is rendered, scroll sideways, repeat
  let done = 0;
  for (const left of [0, 100000, 0]) {
    await buyer.locator('.ag-body-horizontal-scroll-viewport').evaluate((e, x) => { e.scrollLeft = x; }, left);
    await buyer.waitForTimeout(400);
    while ((await accept.count()) > 0 && done < 10) {
      await accept.first().click();
      await expect(buyer.locator('.fcell-corrected'), 'accepting a flagged cell marks it corrected').not.toHaveCount(0);
      await expect.poll(() => accept.count()).toBeLessThan(10);
      done++;
      await buyer.waitForTimeout(600);
    }
  }
  expect(done).toBeGreaterThanOrEqual(3);
  await expect(buyer.locator('.fcell-corrected').first()).toBeVisible();
  await buyer.getByRole('button', { name: 'Confirm version' }).click();
  await expect(buyer.getByText('Version confirmed')).toBeVisible();

  // ---- isolation: supplier B cannot open supplier A's quote --------------------------------------------
  const kaitoTok = await token(request, 'kaito@supplier.local', PW.supplier);
  const foreign = await request.get(`/api/quote-versions/${versions[0].id}`, { headers: auth(kaitoTok) });
  expect(foreign.status()).toBe(404);
  expect((await request.get(`/api/quotes/${apexRfq.quote.id}/versions`, { headers: auth(kaitoTok) })).status()).toBe(404);

  // ---- 3D viewer: model loads, a pin can be added ------------------------------------------------------
  await buyer.goto(`/rfqs/${rfqId}/viewer`);
  const canvas = buyer.locator('canvas');
  await expect(canvas).toBeVisible({ timeout: 60_000 });
  await buyer.getByLabel('Stats').check().catch(() => buyer.getByRole('button', { name: 'Stats' }).click());
  await expect(buyer.getByText('Triangles')).toBeVisible({ timeout: 60_000 });
  const box = (await canvas.boundingBox())!;
  let pinned = false;
  for (const [fx, fy] of [[0.5, 0.5], [0.45, 0.55], [0.55, 0.5], [0.5, 0.4], [0.4, 0.5], [0.6, 0.6]]) {
    await buyer.mouse.click(box.x + box.width * fx, box.y + box.height * fy);
    if (await buyer.getByText(/^Pin on /).isVisible()) { pinned = true; break; }
  }
  expect(pinned, 'clicking the model creates a pending pin').toBe(true);
  await buyer.getByLabel('Comment', { exact: true }).fill('Check the wall thickness near this bolt.');
  await buyer.getByRole('button', { name: 'Post' }).click();
  await expect(buyer.getByText('Check the wall thickness near this bolt.')).toBeVisible();
  await buyer.screenshot({ path: path.join(SHOTS, '04-viewer-pin.png') });

  // ---- clock: reminder and escalation jobs run -------------------------------------------------------------
  const buyerTok = await token(request, 'buyer@portal.local', PW.buyer);
  const mgrTok = await token(request, 'manager@portal.local', PW.manager);
  const body = { partId: ((await (await request.get('/api/parts', { headers: auth(buyerTok) })).json()) as { id: string }[])[0].id, quantity: 100, currency: 'EUR', deadlineAt: new Date(Date.now() + 40 * 86_400_000).toISOString() };
  const second = (await (await request.post('/api/rfqs', { headers: auth(buyerTok), data: body })).json()) as { id: string };
  const sup = (await (await request.get('/api/suppliers', { headers: auth(buyerTok) })).json()) as { id: string; state: string }[];
  expect((await request.put(`/api/rfqs/${second.id}/bid-list`, { headers: auth(buyerTok), data: { supplierIds: sup.filter((s) => s.state === 'approved' || s.state === 'active').map((s) => s.id) } })).ok()).toBeTruthy();
  expect((await request.post(`/api/rfqs/${second.id}/submit-bid-list`, { headers: auth(buyerTok), data: {} })).ok()).toBeTruthy();
  // first RFQ deadline is ~21 d out: +20 d 1 h is inside its 24 h reminder window; the pending approval is past its 2 working day SLA
  const adv = await request.post('/api/dev/clock/advance', { headers: auth(mgrTok), data: { hours: 481 } });
  expect(adv.ok()).toBeTruthy();
  const jobs = ((await adv.json()) as { jobsRun: { type: string; status: string }[] }).jobsRun.map((j) => j.type);
  expect(jobs).toContain('rfq.reminder');
  expect(jobs).toContain('approval.escalate');
  const audit = (await (await request.get('/api/audit?action=approval.escalated', { headers: auth(mgrTok) })).json()) as { entries: { action: string }[] };
  expect(audit.entries.length).toBeGreaterThan(0);
  await manager.goto('/audit');
  await manager.getByLabel('Action').fill('approval.escalated');
  await expect(manager.locator('code', { hasText: 'approval.escalated' }).first()).toBeVisible();
  await manager.screenshot({ path: path.join(SHOTS, '05-audit-escalation.png') });
});
