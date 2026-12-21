import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { io as connectIo, type Socket } from 'socket.io-client';
import { inject } from 'vitest';
import { createApp } from '../src/app';
import { clock } from '../src/clock';
import { config } from '../src/config';
import { cols, connect, disconnect } from '../src/db';
import { stopWorker } from '../src/jobs';
import { runSeed } from '../src/seed/run';
import { initSocket } from '../src/socket';
import { setIo } from '../src/rt';
import type { Server as IoServer } from 'socket.io';

export type Key = 'buyer' | 'manager' | 'apex' | 'kaito' | 'rhein' | 'delta';
const EMAIL: Record<Key, [string, string]> = {
  buyer: ['buyer@portal.local', 'Buyer#2026'], manager: ['manager@portal.local', 'Manager#2026'], apex: ['apex@supplier.local', 'Supplier#2026'],
  kaito: ['kaito@supplier.local', 'Supplier#2026'], rhein: ['rhein@supplier.local', 'Supplier#2026'], delta: ['delta@supplier.local', 'Supplier#2026'],
};

// ---- docs service stub -------------------------------------------------------
const field = (f: string, value: number | string | null, confidence = 1, reason: string | null = null, cell: string | null = null) => ({ field: f, value, confidence, reason, cell, raw: value === null ? null : String(value) });
const line = (over: Record<string, ReturnType<typeof field>> = {}) => ({
  partNumber: 'BRK-1001', row: 7,
  fields: ['partNumber', 'material', 'process', 'overhead', 'tooling', 'logistics', 'margin', 'totalUnitPrice'].map((n) => over[n] ?? field(n, n === 'partNumber' ? 'BRK-1001' : n === 'totalUnitPrice' ? 26.05 : 1, 1)),
});
export const RESULTS = {
  clean: { status: 'ok', currency: field('currency', 'EUR'), columnMap: [], lines: [line()], flags: [], needsReview: false },
  messy: {
    status: 'ok', currency: field('currency', 'USD', 1, 'differs from RFQ currency', 'B4'), columnMap: [],
    lines: [line({ tooling: field('tooling', null, 0, 'empty cell', 'F7'), logistics: field('logistics', 1.85, 0.7, 'parsed from text', 'G7'), totalUnitPrice: field('totalUnitPrice', 20, 0.5, 'total mismatch', 'I7') })],
    flags: [
      { code: 'MISSING_VALUE', severity: 'error', field: 'tooling', partNumber: 'BRK-1001', cell: 'F7', message: 'tooling is empty' },
      { code: 'VALUE_PARSED_FROM_TEXT', severity: 'warning', field: 'logistics', partNumber: 'BRK-1001', cell: 'G7', message: 'parsed 1,85' },
      { code: 'TOTAL_MISMATCH', severity: 'error', field: 'totalUnitPrice', partNumber: 'BRK-1001', cell: 'I7', message: 'total differs from parts', details: { expected: 24.85, actual: 20 } },
      { code: 'CURRENCY_MISMATCH', severity: 'error', field: 'currency', partNumber: null, cell: 'B4', message: 'USD vs EUR' },
    ],
    needsReview: true,
  },
  // The RFQ part BRK-1001 is absent; the workbook has another part's line (docs emits PART_NOT_FOUND + UNKNOWN_PART, no line for the RFQ part).
  missingPart: {
    status: 'ok', currency: field('currency', 'EUR'), columnMap: [], lines: [{ ...line(), partNumber: 'BRK-9999', fields: line().fields.map((f) => (f.field === 'partNumber' ? field('partNumber', 'BRK-9999') : f.field === 'totalUnitPrice' ? field('totalUnitPrice', 1.11) : f)) }],
    flags: [
      { code: 'UNKNOWN_PART', severity: 'warning', field: 'partNumber', partNumber: 'BRK-9999', cell: 'A7', message: 'BRK-9999 is not part of this RFQ' },
      { code: 'PART_NOT_FOUND', severity: 'error', field: 'partNumber', partNumber: 'BRK-1001', cell: null, message: 'expected part BRK-1001 is missing from the workbook' },
    ],
    needsReview: true,
  },
  // Real output of services/docs for seed/samples/sample_messy.xlsx (expected_currency=EUR, part_numbers=[BRK-1001]).
  fixture: JSON.parse(readFileSync(path.join(process.cwd(), 'test/fixtures/sample_messy.docs.json'), 'utf8')),
  unreadable: {
    status: 'failed', currency: field('currency', null, 0, 'unreadable'), columnMap: [], lines: [], needsReview: true,
    flags: [{ code: 'UNREADABLE_FILE', severity: 'error', field: null, partNumber: null, cell: null, message: 'Cannot open workbook' }],
  },
};
export const stub = { mode: 'clean' as 'clean' | 'messy' | 'missingPart' | 'fixture' | 'unreadable' | 'down', calls: [] as { body: string }[] };

// ---- environment -------------------------------------------------------------
let server: Server;
let docsServer: Server;
let tmp: string;
const sockets: Socket[] = [];
let ioServer: IoServer;
export let baseUrl = '';
const tokens = new Map<Key, string>();

export async function setupEnv() {
  tmp = mkdtempSync(path.join(os.tmpdir(), 'portal-test-'));
  config.filesDir = path.join(tmp, 'files');
  config.loginRateMax = 10_000; // every test logs in afresh; the limiter itself is not under test
  await connect(inject('mongoUrl'), `t_${process.pid}_${Math.random().toString(36).slice(2, 8)}`);

  const docs = express();
  docs.post('/extract', express.raw({ type: '*/*', limit: '60mb' }), (req, res) => {
    stub.calls.push({ body: Buffer.isBuffer(req.body) ? req.body.toString('latin1') : '' });
    if (stub.mode === 'down') return void res.status(503).json({ detail: 'down' });
    res.json(RESULTS[stub.mode]);
  });
  docs.get('/health', (_req, res) => void res.json({ ok: true }));
  docsServer = createServer(docs);
  await new Promise<void>((r) => docsServer.listen(0, '127.0.0.1', r));
  config.docsUrl = `http://127.0.0.1:${(docsServer.address() as AddressInfo).port}`;

  server = createServer(createApp());
  ioServer = initSocket(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

export async function teardownEnv() {
  stopWorker();
  sockets.forEach((s) => s.disconnect());
  server.closeAllConnections();
  await ioServer.close();
  setIo(null);
  docsServer.closeAllConnections();
  await new Promise((r) => docsServer.close(r));
  await disconnect();
  rmSync(tmp, { recursive: true, force: true });
}

export async function seedFresh() {
  tokens.clear();
  stub.mode = 'clean';
  stub.calls = [];
  config.maxUploadMb = 30;
  await runSeed({ demo: false });
}

// ---- http helpers ------------------------------------------------------------
export async function loginAs(key: Key): Promise<string> {
  const cached = tokens.get(key);
  if (cached) return cached;
  const [email, password] = EMAIL[key];
  const res = await request(baseUrl).post('/api/auth/login').send({ email, password });
  if (res.status !== 200) throw new Error(`login ${key} failed: ${res.status}`);
  tokens.set(key, res.body.token);
  return res.body.token;
}

export async function as(key: Key) {
  const auth = `Bearer ${await loginAs(key)}`;
  const r = request(baseUrl);
  return {
    get: (u: string) => r.get(`/api${u}`).set('Authorization', auth),
    post: (u: string) => r.post(`/api${u}`).set('Authorization', auth),
    put: (u: string) => r.put(`/api${u}`).set('Authorization', auth),
    patch: (u: string) => r.patch(`/api${u}`).set('Authorization', auth),
    del: (u: string) => r.delete(`/api${u}`).set('Authorization', auth),
  };
}

export const anon = () => request(baseUrl);
export const supplierId = async (key: 'apex' | 'kaito' | 'rhein' | 'delta') => {
  const n = { apex: 'Apex Castings', kaito: 'Kaito Precision', rhein: 'Rheinform Stamping', delta: 'Delta Fasteners' }[key];
  return (await cols.suppliers.findOne({ name: n }))!._id.toHexString();
};
export const partId = async () => (await cols.parts.findOne({}))!._id.toHexString();

export async function advance(hours: number) {
  const res = await (await as('manager')).post('/dev/clock/advance').send({ hours });
  if (res.status !== 200) throw new Error(`advance failed ${res.status} ${JSON.stringify(res.body)}`);
  return res.body as { now: string; jobsRun: { id: string; type: string; status: string }[] };
}

export const hoursFromNow = (h: number) => new Date(clock.now().getTime() + h * 3_600_000).toISOString();

/** Draft RFQ with a bid list; stops before submission. */
export async function draftRfq(opts: { hours?: number; suppliers?: ('apex' | 'kaito' | 'rhein' | 'delta')[] } = {}) {
  const buyer = await as('buyer');
  const created = await buyer.post('/rfqs').send({ partId: await partId(), quantity: 1000, currency: 'EUR', deadlineAt: hoursFromNow(opts.hours ?? 21 * 24) });
  if (created.status !== 201) throw new Error(`create rfq ${created.status} ${JSON.stringify(created.body)}`);
  const rfqId = created.body.id as string;
  const ids = await Promise.all((opts.suppliers ?? ['apex', 'kaito']).map(supplierId));
  const put = await buyer.put(`/rfqs/${rfqId}/bid-list`).send({ supplierIds: ids });
  if (put.status !== 200) throw new Error(`bid-list ${put.status} ${JSON.stringify(put.body)}`);
  return { rfqId, supplierIds: ids };
}

export async function submitRfq(rfqId: string) {
  const res = await (await as('buyer')).post(`/rfqs/${rfqId}/submit-bid-list`).send({});
  if (res.status !== 200) throw new Error(`submit ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.approval.id as string;
}

export async function sentRfq(opts: { hours?: number; suppliers?: ('apex' | 'kaito' | 'rhein' | 'delta')[] } = {}) {
  const d = await draftRfq(opts);
  const approvalId = await submitRfq(d.rfqId);
  const dec = await (await as('manager')).post(`/approvals/${approvalId}/decision`).send({ decision: 'approve' });
  if (dec.status !== 200) throw new Error(`approve ${dec.status} ${JSON.stringify(dec.body)}`);
  const sent = await (await as('buyer')).post(`/rfqs/${d.rfqId}/send`).send({});
  if (sent.status !== 200) throw new Error(`send ${sent.status} ${JSON.stringify(sent.body)}`);
  return { ...d, approvalId };
}

export async function upload(key: 'apex' | 'kaito' | 'rhein' | 'delta', rfqId: string, name = 'quote.xlsx', size = 64) {
  return (await as(key)).post(`/rfqs/${rfqId}/quote/versions`).attach('file', Buffer.alloc(size, 7), name);
}

export function connectSocket(token: string): Socket {
  const s = connectIo(baseUrl, { auth: { token }, transports: ['websocket'], reconnection: false });
  sockets.push(s);
  return s;
}
export const nextEvent = <T>(s: Socket, event: string) => new Promise<T>((resolve) => s.once(event, resolve));
