/**
 * The edge copy end to end on this Mac, for scripts/verify/shares-edge.mjs (tahta-uyku-kopya):
 * a fake Cloudflare (tests/helpers/fake-cloudflare.ts) gets the REAL deploy (the built viewer's
 * share.html and its closure, collectViewerFiles) and the REAL copy keeper's first publish of a
 * real board (EdgeCopies.open); the test build of the Worker then answers over HTTP on localhost
 * with the fake's KV and ASSETS, so a browser walks the guest's way: /k/<token>, the probe, the
 * bounce, the cookie, /c/<cid>/ and the viewer in copy mode.
 *
 * The board's live origin is a small server here whose probe answer the parent switches:
 * live (204 + nonce), down (listener stopped), hang (never answers), 530 (cloudflared gone).
 *
 *   EDGE_CTX=<_dream_context> EDGE_SLUG=<board> EDGE_OUT=<ready.json> HOME=<scratch> npx tsx scripts/verify/lib/edge-harness.ts
 *
 * Writes EDGE_OUT once every server listens: { worker, ctl, origin, open: {token}, locked: {token, password}, assets }.
 * The control server: GET /mode?m=live|down|hang|530.
 */
import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { CfApi } from '../../../src/lib/shares/edge/cloudflare-api.js';
import { SHARE_PROBE_HEADER, SHARE_PROBE_PATH } from '../../../src/lib/shares/edge/contract.js';
import type { EdgeCredentials } from '../../../src/lib/shares/edge/credentials.js';
import { collectViewerFiles, deployWorker } from '../../../src/lib/shares/edge/deploy.js';
import { EdgeCopies } from '../../../src/lib/shares/edge/publish.js';
import { fakeCloudflare } from '../../../tests/helpers/fake-cloudflare.js';

const ctx = process.env.EDGE_CTX ?? '';
const slug = process.env.EDGE_SLUG ?? '';
const out = process.env.EDGE_OUT ?? '';
if (!ctx || !slug || !out) { console.error('EDGE_CTX, EDGE_SLUG and EDGE_OUT are required'); process.exit(2); }

const listen = (s: Server, host = '127.0.0.1'): Promise<number> => new Promise((done) => s.listen(0, host, () => done((s.address() as { port: number }).port)));

// ─── the Worker, as built for tests (its origin rule lets a loopback origin through) ─────────
// @ts-expect-error a plain .mjs build script
const { buildEdgeWorker } = await import('../../build-edge-copy.mjs');
const dir = mkdtempSync(join(tmpdir(), 'dc-edge-harness-'));
const workerFile: string = await buildEdgeWorker({ test: true, outfile: join(dir, 'worker.test.mjs') });
const worker = (await import(pathToFileURL(workerFile).href)).default as { fetch(req: Request, env: Record<string, unknown>): Promise<Response> };

// ─── the fake account: deploy for real into it ──────────────────────────────────────────────
const cf = fakeCloudflare({ namespaces: [{ id: 'ns1', title: 'dreamcontext-share' }] });
const api = new CfApi(cf.token, { base: 'https://api.cloudflare.com/client/v4', fetchImpl: cf.fetch });
const viewer = await collectViewerFiles();
const deployed = await deployWorker(api, 'acc1', 'ns1', { version: '0.0.0-verify', workerModule: () => workerFile, viewerFiles: async () => viewer });

// ─── the board's live origin, whose probe answer the parent switches ───────────────────────
type Mode = 'live' | 'down' | 'hang' | '530';
let mode: Mode = 'down';
const nonce = randomBytes(16).toString('hex');
const originServer = createServer((req, res) => {
  if (req.url === SHARE_PROBE_PATH) {
    if (mode === 'hang') return; // never answers
    if (mode === '530') { res.writeHead(530, { 'Content-Type': 'text/plain' }); res.end('error code: 1033'); return; }
    res.writeHead(204, { [SHARE_PROBE_HEADER]: nonce }); res.end(); return;
  }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end('<!doctype html><title>live</title><h1 data-live>Canlı pano</h1>');
});
const originPort = await listen(originServer);
const origin = `http://127.0.0.1:${originPort}`;
const sockets = new Set<import('node:net').Socket>();
originServer.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
let originUp = true;
async function setMode(m: Mode): Promise<void> {
  mode = m;
  if (m === 'down' && originUp) {
    originUp = false;
    for (const s of sockets) s.destroy();
    await new Promise<void>((done) => originServer.close(() => done()));
  } else if (m !== 'down' && !originUp) {
    originUp = true;
    await new Promise<void>((done) => originServer.listen(originPort, '127.0.0.1', () => done()));
  }
}

// ─── the copy keeper: the real first publish of the real board ─────────────────────────────
const creds: EdgeCredentials = { v: 1, token: cf.token, accountId: 'acc1', accountName: 'Mehmet test', subdomain: 'mehmet', namespaceId: 'ns1', connectedAt: Date.now() };
const edge = new EdgeCopies({
  home: process.env.HOME ?? dir, pid: process.pid, boot: randomBytes(16).toString('hex'), now: () => Date.now(),
  api: () => api, credentials: () => creds, alive: () => true, ensureWorker: async () => 'current',
  health: async () => ({ status: 200, text: '{"v":1}' }), startTimer: (fn, ms) => { const t = setInterval(fn, ms); return () => clearInterval(t); },
  log: (l) => console.error(l),
});
const tokenOpen = randomBytes(32).toString('base64url');
const tokenLocked = randomBytes(32).toString('base64url');
const password = 'deniz-masa-kalem-7';
const source = { root: ctx, slug };
const a = await edge.open({ shareId: 'sh_open', name: 'Lansman akışı', token: tokenOpen, password: null, origin, nonce, source, onGone: () => {} });
const b = await edge.open({ shareId: 'sh_locked', name: 'Lansman akışı', token: tokenLocked, password, origin, nonce, source, onGone: () => {} });
if (!a.ok || !b.ok) { console.error(`publish failed: ${JSON.stringify({ a, b })}`); process.exit(3); }

// ─── the Worker over HTTP ───────────────────────────────────────────────────────────────────
const env = cf.workerEnv('ns1', { TEST_ORIGIN_RE: '^http://127\\.0\\.0\\.1:\\d+$' });
let workerBase = '';
async function toRequest(req: IncomingMessage): Promise<Request> {
  const chunks: Buffer[] = [];
  if (req.method !== 'GET' && req.method !== 'HEAD') for await (const c of req) chunks.push(c as Buffer);
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v); else if (Array.isArray(v)) for (const x of v) headers.append(k, x);
  return new Request(`${workerBase}${req.url}`, { method: req.method, headers, body: chunks.length ? Buffer.concat(chunks) : undefined });
}
async function send(r: Response, res: ServerResponse): Promise<void> {
  const headers: Record<string, string | string[]> = {};
  r.headers.forEach((v, k) => { if (k !== 'set-cookie') headers[k] = v; });
  const cookies = r.headers.getSetCookie();
  if (cookies.length) headers['set-cookie'] = cookies;
  res.writeHead(r.status, headers);
  if (r.body) for await (const c of r.body as unknown as AsyncIterable<Uint8Array>) res.write(c);
  res.end();
}
const workerServer = createServer((req, res) => {
  void (async () => {
    try { await send(await worker.fetch(await toRequest(req), env), res); } catch (e) { res.writeHead(500); res.end(String(e)); }
  })();
});
const workerPort = await listen(workerServer, '::'); // dual stack: "localhost" may resolve to ::1 or 127.0.0.1
// localhost, not 127.0.0.1: the browser keeps the Worker's __Host- cookie (Secure) on localhost only.
workerBase = `http://localhost:${workerPort}`;

const ctl = createServer((req, res) => {
  const m = new URL(req.url ?? '/', 'http://x').searchParams.get('m') as Mode | null;
  if (!m || !['live', 'down', 'hang', '530'].includes(m)) { res.writeHead(400); res.end('mode?'); return; }
  void setMode(m).then(() => { res.writeHead(200); res.end(m); });
});
const ctlPort = await listen(ctl);
await setMode('down');

writeFileSync(out, JSON.stringify({
  worker: workerBase, ctl: `http://127.0.0.1:${ctlPort}`, origin, deployed, assets: viewer.length,
  open: { token: tokenOpen }, locked: { token: tokenLocked, password },
}));
console.error(`edge harness ready: worker ${workerBase}, origin ${origin}, ${viewer.length} viewer files, deploy ${deployed}`);
