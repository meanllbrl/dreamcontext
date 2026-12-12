#!/usr/bin/env node
/**
 * Hands-free on a PERMANENT address (task her-mac-in-hic-degismeyen-bir-adresi-olur…, plan
 * "Verify + docs"): AC1, AC2, AC5, AC6, AC7, AC9, AC21, AC26, AC27, AC28 end to end.
 *
 *   npm run build && node scripts/verify/handsfree-fixed-address.mjs
 *
 * WHAT IT DRIVES, all on loopback, nothing leaves the machine:
 *  - the fake Cloudflare API of the edge's own tests (`handsfree-fake-cf.mjs`, Node >= 22.6);
 *  - the real edge Worker under `wrangler dev --local` (D1 + MacBox persisted in the scratch dir);
 *  - the real dashboard server in a scratch HOME (DREAMCONTEXT_DESKTOP=1, the power runner only
 *    LOGS, DREAMCONTEXT_MAC_VERIFY_FAKE_TUNNEL=1, DREAMCONTEXT_EDGE_URL at the edge, the owner key
 *    handed down stdin the way the desktop shell does);
 *  - a TUNNEL STAND-IN on one fixed port: it forwards to the phone listener while a lease run is on
 *    (the phone listener's port changes at every start; the real tunnel hides that) and answers 530
 *    otherwise, exactly what Cloudflare answers for a tunnel with no connector;
 *  - an EDGE SHIM in front of the edge: the off page's wake comes from the stand-in's loopback
 *    origin, which the edge's CORS rule (only `https://<slug>.dreamcontext.app`) rightly refuses,
 *    so the shim presents that origin to the edge and hands the answer back to the page. The
 *    edge's own checks (signature, nonce, kid, limits) all run unchanged;
 *  - Chromium phones at 390 and a WebKit iPhone for the install branch; the Mac window at 1440
 *    and 820, light and dark.
 *
 * HONEST LIMITS: no real Cloudflare, no real iPhone (AC22/AC23 are the owner's walk after
 * go-live), and the lease tunnel is the stand-in (the real cloudflared run is unit-tested).
 *
 * FAILURE POLICY: collect, don't fail fast; exit 0 iff every check passed.
 * Screenshots: _dream_context/tmp/super-prompts/sabit-link-yapim/ in the brain when it exists,
 * else tmp/verify-handsfree-fixed-address/.
 */

import { spawn, spawnSync } from 'node:child_process';
import http from 'node:http';
import net from 'node:net';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { submit, newChat, closeDrawer } from './lib/phone-shell.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(realpathSync(tmpdir()), 'dreamcontext-verify-handsfree-fixed');
const HOME = join(SCRATCH, 'home');
const PROJ = join(SCRATCH, 'proj');     // the Mac's last project (B)
const OTHER = join(SCRATCH, 'other');   // the phone's last chat (A)
const EDGE_STATE = join(SCRATCH, 'edge-state');
const POWER_LOG = join(SCRATCH, 'power.log');
const BRAIN_SHOTS = join(homedir(), 'projects', 'dreamcontext-brain', '_dream_context', 'tmp', 'super-prompts', 'sabit-link-yapim');
const SHOTS = existsSync(dirname(BRAIN_SHOTS)) ? BRAIN_SHOTS : join(REPO, 'tmp', 'verify-handsfree-fixed-address');
// The launch-wakes-the-Mac frames (owner 2026-12-03), beside the brain's Super evidence when present.
const BRAIN_SUPER = join(homedir(), 'projects', 'dreamcontext-brain', '_dream_context', 'tmp', 'super');
const AUTO_SHOTS = existsSync(BRAIN_SUPER) ? join(BRAIN_SUPER, 'pwa-otomatik-uyandir') : join(REPO, 'tmp', 'verify-handsfree-fixed-address', 'autowake');
const CLI = join(REPO, 'dist', 'index.js');
const EDGE_DIR = join(REPO, 'services', 'edge');
const OWNER_KEY = crypto.randomBytes(32).toString('base64url');

const STANDIN = `#!${process.execPath}
/** Inert stand-in for \`claude -p --input-format stream-json\`: ECHO per turn, transcript rows with cwd. */
const fs = require('node:fs'); const path = require('node:path'); const crypto = require('node:crypto');
const argv = process.argv.slice(2);
if (!argv.includes('stream-json')) { process.stdout.write('{}\\n'); process.exit(0); }
const at = (f) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : ''; };
const sid = at('--session-id') || at('--resume') || crypto.randomUUID();
const dir = path.join(process.env.HOME, '.claude', 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'));
fs.mkdirSync(dir, { recursive: true });
const transcript = path.join(dir, sid + '.jsonl');
const row = (o) => fs.appendFileSync(transcript, JSON.stringify({ ...o, cwd: process.cwd(), uuid: crypto.randomUUID(), timestamp: new Date().toISOString(), sessionId: sid }) + '\\n');
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
let inited = false; let buf = '';
process.stdin.on('data', (c) => {
  buf += c.toString('utf-8'); let nl;
  while ((nl = buf.indexOf('\\n')) !== -1) {
    const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
    if (!line) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (o.type !== 'user') continue;
    const text = ((o.message && o.message.content) || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
    if (!inited) { inited = true; out({ type: 'system', subtype: 'init', session_id: sid, model: 'claude-opus-5', cwd: process.cwd(), permissionMode: 'auto', slash_commands: [] }); }
    row({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } });
    const message = { role: 'assistant', content: [{ type: 'text', text: 'ECHO ' + text }] };
    row({ type: 'assistant', message }); out({ type: 'assistant', message });
    out({ type: 'result', subtype: 'success', is_error: false, result: 'ECHO', num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1 }, session_id: sid });
  }
});
process.stdin.on('end', () => process.exit(0));
`;

const report = {
  pass: 0, fails: [],
  check(label, cond, detail) {
    if (cond) { this.pass++; console.log(`  ✓ ${label}`); }
    else { this.fails.push(label); console.log(`  ✗ ${label}${detail ? `\n      ${String(detail).slice(0, 600)}` : ''}`); }
  },
  note(msg) { console.log(`  ${msg}`); },
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The edge lets one wake per slug through per UTC minute (LIMITS.wakePerSlugMinute, bucket
 *  floor(now/60)); a second wake inside the same minute meets "Tried too often". Each wake of this
 *  run waits for the next minute after the previous one. */
let lastWakeAt = 0;
async function wakeWindow() {
  if (lastWakeAt) {
    const wait = (Math.floor(lastWakeAt / 60000) + 1) * 60000 + 1500 - Date.now();
    if (wait > 0) { console.log(`  (waiting ${Math.ceil(wait / 1000)} s: one wake per address per minute)`); await sleep(wait); }
  }
  lastWakeAt = Date.now();
}
async function until(fn, ms = 15000, step = 150) {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { if (await fn()) return true; } catch { /* retry */ } await sleep(step); }
  return false;
}
const children = [];
function track(child, tag) {
  children.push(child);
  child.stderr?.on('data', (d) => { const s = String(d); if (/error|uncaught/i.test(s) && !/ExperimentalWarning/.test(s)) process.stderr.write(`[${tag}] ${s}`); });
  return child;
}

/** A Node >= 22.12 (wrangler's floor; the fake also needs type stripping). */
function node22() {
  const [maj, min] = process.versions.node.split('.').map(Number);
  if (maj > 22 || (maj === 22 && min >= 12)) return process.execPath;
  const base = join(homedir(), '.nvm', 'versions', 'node');
  const found = existsSync(base) ? readdirSync(base).filter((v) => /^v(2[2-9]|[3-9]\d)\./.test(v)).sort().reverse() : [];
  for (const v of found) {
    const [M, m] = v.slice(1).split('.').map(Number);
    if (M > 22 || m >= 12) return join(base, v, 'bin', 'node');
  }
  throw new Error('a Node >= 22.12 is needed for wrangler and the fake Cloudflare API');
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
  });
}

function cli(args, cwd = PROJ) {
  return spawnSync(process.execPath, [CLI, ...args], { cwd, env: { ...process.env, HOME }, encoding: 'utf-8' });
}

function setupScratch() {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(HOME, '.local', 'bin'), PROJ, OTHER, EDGE_STATE, SHOTS]) mkdirSync(d, { recursive: true });
  for (const d of [PROJ, OTHER]) mkdirSync(join(HOME, '.claude', 'projects', d.replace(/[^a-zA-Z0-9]/g, '-')), { recursive: true });
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, STANDIN);
  chmodSync(bin, 0o755);
  writeFileSync(join(HOME, '.dreamcontext', 'agent-ui.json'), JSON.stringify({ enabled: true, restoreTabs: true, defaultAgent: 'claude', autoTitle: false, chatView: true, screenMigrated: true, chatPermissionMode: 'auto' }));
  for (const [name, path] of [['proj', PROJ], ['other', OTHER]]) {
    cli(['init', '-y', '--name', name, '--description', 'A scratch project for the fixed-address check'], path);
    const r = cli(['vaults', 'add', name, path]);
    if (r.status !== 0) throw new Error(`vaults add ${name}: ${r.stderr || r.stdout}`);
  }
}

/** Every transcript row of a project whose text is `text` (the user's own turns). */
function userTurns(dir, text) {
  const tdir = join(HOME, '.claude', 'projects', dir.replace(/[^a-zA-Z0-9]/g, '-'));
  const hits = [];
  if (!existsSync(tdir)) return hits;
  for (const f of readdirSync(tdir).filter((x) => x.endsWith('.jsonl'))) {
    for (const line of readFileSync(join(tdir, f), 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        const o = JSON.parse(line);
        // A chat's first turn carries the app's own notes after his words (`<dc-browser …>`).
        if (o.type === 'user' && (o.message?.content ?? []).some((b) => b.type === 'text' && (b.text === text || b.text.startsWith(`${text}<dc-`)))) hits.push(f.replace(/\.jsonl$/, ''));
      } catch { /* a partial line */ }
    }
  }
  return hits;
}

// ─── The fake Cloudflare API and the edge ─────────────────────────────────────────────────
async function startFakeCf(n22) {
  const port = await freePort();
  const child = track(spawn(n22, ['--experimental-strip-types', '--no-warnings', join(REPO, 'scripts', 'verify', 'handsfree-fake-cf.mjs'), String(port)], { stdio: ['ignore', 'pipe', 'pipe'] }), 'fake-cf');
  const up = await until(async () => (await fetch(`http://127.0.0.1:${port}/__state`)).ok, 15000);
  if (!up) throw new Error('the fake Cloudflare API did not come up');
  return {
    port,
    state: async () => (await fetch(`http://127.0.0.1:${port}/__state`)).json(),
    fail: (op, status) => fetch(`http://127.0.0.1:${port}/__fail`, { method: 'POST', body: JSON.stringify({ op, status }) }),
    child,
  };
}

async function startEdge(n22, cfPort) {
  const env = { ...process.env, PATH: `${dirname(n22)}:${process.env.PATH}`, WRANGLER_SEND_METRICS: 'false', CI: '1' };
  const wrangler = join(EDGE_DIR, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
  const mig = spawnSync(n22, [wrangler, 'd1', 'migrations', 'apply', 'dc_edge', '--local', '--persist-to', EDGE_STATE], { cwd: EDGE_DIR, env, encoding: 'utf8' });
  if (mig.status !== 0) throw new Error(`d1 migrations: ${mig.stderr || mig.stdout}`);
  const port = await freePort();
  const vars = { CF_API_BASE: `http://127.0.0.1:${cfPort}/client/v4`, ACCOUNT_ID: 'acc-verify', ZONE_ID: 'zone-verify', CF_API_TOKEN: 'test-token', ADMIN_KEY: 'verify-admin-key', STATS_KEY: 'verify-stats-key' };
  const args = [wrangler, 'dev', '--local', '--ip', '127.0.0.1', '--port', String(port), '--persist-to', EDGE_STATE, '--show-interactive-dev-session=false'];
  for (const [k, v] of Object.entries(vars)) args.push('--var', `${k}:${v}`);
  const child = track(spawn(n22, args, { cwd: EDGE_DIR, env, stdio: ['ignore', 'pipe', 'pipe'] }), 'edge');
  const up = await until(async () => (await fetch(`http://127.0.0.1:${port}/v1/health`)).ok, 60000, 500);
  if (!up) throw new Error('the local edge did not come up');
  return { port, child };
}

// ─── The edge shim (the page's origin, as the edge sees it in production) ───────────────────
function startEdgeShim(edgePort, ctx) {
  const srv = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const pageOrigin = req.headers.origin;
    const headers = { ...req.headers, host: `127.0.0.1:${edgePort}` };
    if (pageOrigin && req.url.startsWith('/v1/wake') && ctx.slug) headers.origin = `https://${ctx.slug}.dreamcontext.app`;
    const isWake = req.url.startsWith('/v1/wake') && req.method === 'POST';
    // A wake reaching the edge is the sleeping Mac waking: the stand-in's "asleep" ends (telefon-handsfree-ayir D6).
    if (isWake) ctx.onWake?.();
    // The wake's answer is read below: ask the edge for it uncompressed (a gzip body never parses).
    if (isWake) delete headers['accept-encoding'];
    const up = http.request({ host: '127.0.0.1', port: edgePort, method: req.method, path: req.url, headers }, async (r) => {
      const out = { ...r.headers };
      if (pageOrigin && out['access-control-allow-origin']) out['access-control-allow-origin'] = pageOrigin;
      if (!isWake) { res.writeHead(r.statusCode ?? 502, out); r.pipe(res); return; }
      // The wake's answer is read (its `result`: starting, already_on, on_quick), then handed back.
      const b = [];
      for await (const c of r) b.push(c);
      const text = Buffer.concat(b).toString('utf8');
      let result = null;
      try { result = JSON.parse(text).result ?? null; } catch { /* not JSON */ }
      ctx.wakes.push(r.statusCode);
      ctx.results.push(result);
      ctx.answers.push(`${r.statusCode} ${text.slice(0, 160)}`);
      delete out['content-length'];
      res.writeHead(r.statusCode ?? 502, out);
      res.end(text);
    });
    up.on('error', () => { res.writeHead(502); res.end(); });
    up.end(Buffer.concat(chunks));
  });
  srv.on('upgrade', (req, socket, head) => pipeUpgrade(req, socket, head, edgePort, {}));
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({ port: srv.address().port, close: () => srv.close() })));
}

function pipeUpgrade(req, socket, head, port, rewrite) {
  const up = net.connect({ host: '127.0.0.1', port }, () => {
    const lines = [`${req.method} ${req.url} HTTP/1.1`];
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      const k = req.rawHeaders[i];
      let v = req.rawHeaders[i + 1];
      const lk = k.toLowerCase();
      if (lk === 'host') v = `127.0.0.1:${port}`;
      if (lk === 'origin' && rewrite.origin) v = rewrite.origin(v);
      lines.push(`${k}: ${v}`);
    }
    up.write(`${lines.join('\r\n')}\r\n\r\n`);
    if (head?.length) up.write(head);
    socket.pipe(up); up.pipe(socket);
  });
  up.on('error', () => socket.destroy());
  socket.on('error', () => up.destroy());
}

// ─── The tunnel stand-in ───────────────────────────────────────────────────────────────────
/** One fixed origin for the phone (the address that never changes). Forwards to the phone
 *  listener while the phone LINK is up on the lease (telefon-handsfree-ayir: no run needed); 530
 *  otherwise (Cloudflare's answer with no connector). `asleep` plays a sleeping Mac (the app runs,
 *  the phone cannot reach it) until a wake reaches the edge. */
async function startStandIn(mainPort) {
  const st = { target: null, hits: 0, asleep: false };
  const poll = setInterval(async () => {
    try {
      const s = await (await fetch(`http://127.0.0.1:${mainPort}/api/handsfree/mac/status`)).json();
      const url = s.phone?.url ?? s.url;
      const m = s.phone?.phase === 'up' && s.phone?.mode === 'lease' && typeof url === 'string' ? /^http:\/\/127\.0\.0\.1:(\d+)$/.exec(url) : null;
      st.target = m ? Number(m[1]) : null;
    } catch { st.target = null; }
  }, 250);
  const port = await freePort();
  const own = `http://127.0.0.1:${port}`;
  const swap = (v, from, to) => (typeof v === 'string' ? v.split(from).join(to) : v);
  const srv = http.createServer(async (req, res) => {
    st.hits++;
    const target = st.asleep ? null : st.target;
    if (!target) { res.writeHead(530, { 'Content-Type': 'text/html' }); res.end('<h1>530: the origin is unreachable</h1>'); return; }
    const phoneOrigin = `http://127.0.0.1:${target}`;
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const headers = { ...req.headers, host: `127.0.0.1:${target}` };
    if (headers.origin) headers.origin = swap(headers.origin, own, phoneOrigin);
    if (headers.referer) headers.referer = swap(headers.referer, own, phoneOrigin);
    delete headers['accept-encoding'];
    const up = http.request({ host: '127.0.0.1', port: target, method: req.method, path: req.url, headers }, async (r) => {
      const out = { ...r.headers };
      if (out.location) out.location = swap(out.location, phoneOrigin, own);
      const ct = String(out['content-type'] ?? '');
      if (/text\/html|json|manifest/.test(ct) && !/event-stream/.test(ct)) {
        const b = [];
        for await (const c of r) b.push(c);
        const text = swap(Buffer.concat(b).toString('utf8'), phoneOrigin, own);
        delete out['content-length'];
        res.writeHead(r.statusCode ?? 502, out);
        res.end(text);
        return;
      }
      res.writeHead(r.statusCode ?? 502, out);
      r.pipe(res);
    });
    up.on('error', () => { if (!res.headersSent) { res.writeHead(530); res.end(); } });
    up.end(Buffer.concat(chunks));
  });
  srv.on('upgrade', (req, socket, head) => {
    const target = st.asleep ? null : st.target;
    if (!target) { socket.end('HTTP/1.1 530 Unreachable\r\n\r\n'); return; }
    pipeUpgrade(req, socket, head, target, { origin: (v) => swap(v, own, `http://127.0.0.1:${target}`) });
  });
  await new Promise((r) => srv.listen(port, '127.0.0.1', r));
  return { port, origin: own, st, local: (u) => (typeof u === 'string' ? u.replace(/^http:\/\/127\.0\.0\.1:\d+/, own) : u), close: () => { clearInterval(poll); srv.close(); } };
}

// ─── The dashboard server ─────────────────────────────────────────────────────────────────
async function startServer(port, edgeShimPort) {
  const PATH = ['/usr/bin', '/bin', '/usr/sbin', '/sbin', dirname(process.execPath), join(HOME, '.local', 'bin')].join(':');
  // The calling session's own app pids must not reach this server: with DREAMCONTEXT_DESKTOP=1 it
  // watches DREAMCONTEXT_PARENT_PID, and a session that outlived an app restart carries a dead
  // one, so the server shut itself down 2 s after boot. This server's parent is this script.
  const env = { ...process.env };
  for (const k of ['DREAMCONTEXT_PARENT_PID', 'DREAMCONTEXT_SERVER_PID', 'DREAMCONTEXT_TAB_SESSION']) delete env[k];
  const srv = track(spawn(process.execPath, [CLI, 'dashboard', '--no-open', '-p', String(port)], {
    cwd: PROJ,
    env: {
      ...env, HOME, PATH, DREAMCONTEXT_DESKTOP: '1', DREAMCONTEXT_MAC_VERIFY_POWER_LOG: POWER_LOG,
      DREAMCONTEXT_MAC_VERIFY_FAKE_TUNNEL: '1', DREAMCONTEXT_EDGE_URL: `http://127.0.0.1:${edgeShimPort}`,
      DREAMCONTEXT_OWNER_KEY_STDIN: '1',
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  }), 'server');
  srv.stdin.write(`${OWNER_KEY}\n`);
  // A server that leaves mid-run is said at once (it used to show only as a later ECONNREFUSED).
  srv.on('exit', (code, sig) => console.log(`[server] exited (code ${code}, signal ${sig})`));
  const up = await until(async () => (await fetch(`http://127.0.0.1:${port}/`)).ok, 30000, 300);
  if (!up) { srv.kill(); throw new Error('dashboard server did not come up'); }
  return srv;
}

function macCall(port, method, path, body, owner = false) {
  const headers = { ...(body ? { 'Content-Type': 'application/json' } : {}) };
  if (owner) Object.assign(headers, { 'x-dreamcontext-owner-key': OWNER_KEY, Origin: `http://127.0.0.1:${port}`, 'Sec-Fetch-Site': 'same-origin' });
  return fetch(`http://127.0.0.1:${port}/api/handsfree/mac/${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined })
    .then(async (r) => ({ status: r.status, json: await r.json().catch(() => ({})) }));
}

/** Console errors and 5xx of a page (a 530 from the stand-in while the Mac is off is the point). */
function watch(page, tag) {
  const errors = []; const bad = [];
  page.on('console', (m) => { if (m.type() === 'error' && !/530|Failed to load resource/.test(m.text())) errors.push(`${tag}: ${m.text().slice(0, 200)}`); });
  page.on('pageerror', (e) => errors.push(`${tag} pageerror: ${String(e).slice(0, 200)}`));
  page.on('response', (r) => { if (r.status() >= 500 && r.status() !== 530) bad.push(`${tag}: ${r.status()} ${r.request().method()} ${r.url().replace(/^https?:\/\/[^/]+/, '')}`); });
  return { errors, bad };
}

/** The phone's service worker as the page sees it: controlling, and its cache holding the off page. */
async function swState(page) {
  return page.evaluate(async () => {
    const out = { controller: navigator.serviceWorker?.controller?.scriptURL ?? null, regs: 0, caches: [], offline: false };
    try {
      const regs = await navigator.serviceWorker.getRegistrations();
      out.regs = regs.length;
      out.states = regs.map((r) => ({ active: r.active?.state ?? null, installing: r.installing?.state ?? null, waiting: r.waiting?.state ?? null }));
      out.caches = await caches.keys();
      out.offline = !!(await caches.match('/handsfree-offline.html'));
    } catch (e) { out.error = String(e); }
    out.ready = !!out.controller && out.offline;
    return out;
  }).catch((e) => ({ ready: false, evalError: String(e).slice(0, 200) }));
}

const dismiss = async (page) => {
  for (let i = 0; i < 3; i++) {
    const g = page.getByRole('button', { name: 'Got it' });
    if (await g.isVisible().catch(() => false)) { await g.click(); await page.waitForTimeout(300); continue; }
    const x = page.locator('.announcements-modal-close');
    if (!(await x.count())) break;
    await x.first().click().catch(() => {});
    await page.waitForTimeout(300);
  }
};

async function main() {
  const { chromium, webkit, devices } = await import('playwright');
  const n22 = node22();
  console.log(`scratch: ${SCRATCH}\nshots: ${SHOTS}`);
  setupScratch();
  const cf = await startFakeCf(n22);
  const edge = await startEdge(n22, cf.port);
  const shimCtx = { slug: null, wakes: [], results: [], answers: [], onWake: null };
  const shim = await startEdgeShim(edge.port, shimCtx);
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  let server = await startServer(port, shim.port);
  const tun = await startStandIn(port);
  shimCtx.onWake = () => { tun.st.asleep = false; };
  const status = async () => (await macCall(port, 'GET', 'status')).json;
  const powerArmed = () => (existsSync(POWER_LOG) ? readFileSync(POWER_LOG, 'utf8') : '').includes('disablesleep 1');
  const liveTunnelIds = async () => (await cf.state()).tunnels.filter((t) => !t.deleted).map((t) => t.id ?? t.name).sort().join(',');
  const watchers = [];
  const browser = await chromium.launch();
  let wk = null;

  try {
    // ── A: the Mac window, first time ────────────────────────────────────────────────────
    console.log('\n── A: the Mac sheet, first time (D20: one button, no project list)');
    const deskCtx = await browser.newContext({ viewport: { width: 1440, height: 950 } });
    // The desktop shell's key on the owner's own taps (ownerKey() reads it from Tauri; here a header).
    await deskCtx.route('**/api/handsfree/mac/**', (r) => r.continue({ headers: { ...r.request().headers(), 'x-dreamcontext-owner-key': OWNER_KEY } }));
    const desk = await deskCtx.newPage();
    watchers.push(watch(desk, 'desk'));
    await desk.addInitScript(() => { Object.defineProperty(window, '__TAURI_INTERNALS__', { value: { invoke: () => Promise.reject(new Error('verify')) }, configurable: true }); });
    await desk.goto(`${base}/?vault=proj`, { waitUntil: 'domcontentloaded' });
    await desk.waitForTimeout(3500);
    await dismiss(desk);
    for (let i = 0; i < 2; i++) { await desk.keyboard.press('Escape'); await desk.waitForTimeout(200); }
    const addr0 = (await macCall(port, 'GET', 'address')).json;
    report.check('AC25 the edge answers: the address offer stands, nothing registered yet', addr0.offer === true && addr0.registered === false, JSON.stringify(addr0));
    const openSheet = async () => {
      if (await desk.locator('[data-testid="hf-sheet"]:visible').count()) return true;
      await desk.locator('[data-testid="hf-button"]:visible').first().click();
      return until(async () => (await desk.locator('[data-testid="hf-mac-panel"]:visible').count()) > 0, 8000);
    };
    const closeSheet = async () => { await desk.locator('.hf-sheet-head .hf-icon-btn').first().click().catch(() => {}); await desk.waitForTimeout(400); };
    report.check('the sheet opens on the Mac panel', await openSheet());
    // The panel renders an empty section until its first status arrives: wait for the button.
    await until(async () => (await desk.locator('[data-testid="hf-mac-pair"]:visible').count()) > 0, 8000);
    report.check('AC21/AC26 first time: one main button, no project checklist', (await desk.locator('[data-testid="hf-mac-pair"]:visible').count()) === 1
      && (await desk.locator('[data-testid="hf-mac-panel"] input[type="checkbox"]:visible').count()) === 0);
    const sheetShots = async (name) => {
      for (const [w, h] of [[1440, 950], [820, 1000]]) {
        for (const scheme of ['light', 'dark']) {
          await desk.setViewportSize({ width: w, height: h });
          await desk.emulateMedia({ colorScheme: scheme });
          await desk.waitForTimeout(350);
          await desk.screenshot({ path: join(SHOTS, `result-${name}-${w}-${scheme}.png`) });
        }
      }
      await desk.setViewportSize({ width: 1440, height: 950 });
      await desk.emulateMedia({ colorScheme: 'light' });
    };
    await sheetShots('1-first-time');

    // ── B: "Telefonu bağla": ONE owner act (/pair): the address, the link, the QR (D10) ──────
    console.log('\n── B: Telefonu bağla: /pair registers the address, brings the phone link up, mints the QR; no run');
    const pairResp = desk.waitForResponse((r) => r.url().endsWith('/api/handsfree/mac/pair') && r.request().method() === 'POST', { timeout: 120000 }).catch(() => null);
    await desk.locator('[data-testid="hf-mac-pair"]').click();
    const pr = await pairResp;
    const prBody = pr ? await pr.json().catch(() => ({})) : {};
    const passphrase = prBody.passphrase ?? null;
    const slug = prBody.address?.slug;
    report.check('AC1 the pairing registers the address and shows a passphrase once', pr?.status() === 200 && /^[a-z2-7]{10}$/.test(slug ?? '') && /^\S+( \S+){5}$/.test(passphrase ?? ''), JSON.stringify({ s: pr?.status(), slug, hasPass: !!passphrase }));
    shimCtx.slug = slug;
    const qrUrl1 = prBody.url ?? null;
    report.check('the pairing mints a one-time QR', /\/login\?t=[A-Za-z0-9_-]{43}$/.test(qrUrl1 ?? ''), qrUrl1);
    const s1 = await status();
    report.check('D10 pairing opens no run: hands-free off, the phone link up on the dreamcontext.app address (lease), every project exposed',
      s1.phase === 'off' && s1.phone?.phase === 'up' && s1.phone?.mode === 'lease' && s1.address?.slug === slug && JSON.stringify([...(s1.exposedVaults ?? [])].sort()) === '["other","proj"]', JSON.stringify(s1).slice(0, 400));
    report.check('criterion 7 pairing never arms power', !powerArmed());
    const cf1 = await cf.state();
    const liveTunnels = cf1.tunnels.filter((t) => !t.deleted);
    report.check('the edge leased one tunnel and wrote only this slug\'s CNAME', liveTunnels.length === 1 && cf1.records.length === 1 && cf1.records[0].name === `${slug}.dreamcontext.app`, JSON.stringify({ t: liveTunnels.length, r: cf1.records.map((x) => x.name) }));
    report.check('the panel shows the address, the QR and the passphrase box', await until(async () => (await desk.locator('[data-testid="hf-mac-qr"] svg').count()) > 0
      && (await desk.locator('[data-testid="hf-mac-pass"]').count()) > 0 && (await desk.locator('[data-testid="hf-mac-address-card"]').innerText().catch(() => '')).includes(s1.url ?? slug), 15000));
    report.check('criterion 12 the Telefon card says bağlı with hands-free off', await until(async () => (await desk.locator('[data-testid="hf-mac-phone-row"][data-phase="up"]:visible').count()) > 0, 10000));
    await sheetShots('2-pairing');

    // ── C: the phone pairs by the QR (Chromium, fixed host) ────────────────────────────────
    console.log('\n── C: the QR on a phone (Chromium 390, fixed host)');
    const phoneCtx = await browser.newContext({ ...devices['iPhone 13'], userAgent: devices['Pixel 7'].userAgent });
    const phone = await phoneCtx.newPage();
    watchers.push(watch(phone, 'phone'));
    await until(async () => tun.st.target !== null, 5000);
    await phone.goto(tun.local(qrUrl1), { waitUntil: 'domcontentloaded' });
    report.check('AC5 a Chromium tab opening the QR is paired by the page\'s token post', await until(async () => !phone.url().includes('/login'), 20000), phone.url());
    await phone.waitForTimeout(2500);
    await dismiss(phone);
    const man = await phone.evaluate(async () => { const r = await fetch('/manifest.webmanifest', { credentials: 'same-origin' }); return r.ok ? r.json() : null; }).catch(() => null);
    report.check('the paired app\'s manifest opens at / (no token)', man && man.start_url === '/', JSON.stringify(man));
    const devs1 = (await macCall(port, 'GET', 'devices')).json.devices ?? [];
    report.check('AC6 the panel-minted QR pairs a KEPT device', devs1.length === 1 && devs1[0].kept === true && devs1[0].pairedVia === 'qr', JSON.stringify(devs1));
    report.check('C5 the phone made its wake key on the fixed host', await until(async () => ((await macCall(port, 'GET', 'devices')).json.devices ?? []).some((d) => d.wake), 15000));
    // The phone home's project strip (PhoneStrip): one chip per project, beside "All".
    const projectChips = '[data-testid="pg-chip-proj"], [data-testid="pg-chip-other"]';
    report.check('AC26 the phone lists every project', await until(async () => (await phone.locator(projectChips).count()) === 2, 15000), String(await phone.locator(projectChips).count()));
    // The off page only exists if the worker took over and cached it WHILE the Mac answered.
    report.check('AC9 the service worker controls the phone and holds the off page', await until(async () => (await swState(phone)).ready, 20000), JSON.stringify(await swState(phone)));
    report.check('"Uygulamayı yükle" is offered on the fixed host only after an install prompt (none in a test tab): no broken button', (await phone.locator('.hf-install-btn:visible, [data-testid="hf-install"]:visible').count()) <= 1);
    await phone.screenshot({ path: join(SHOTS, 'result-phone-390-paired.png') });

    // ── D: the iPhone branch (WebKit): no spend in Safari, the install guide, start_url ──────
    console.log('\n── D: the iPhone install branch (WebKit, iPhone UA)');
    // The first phone's sign-in closed the pairing window (the link stays on `paired`): a second
    // phone is "Telefon ekle", i.e. /pair again, which mints no new passphrase (criterion 7).
    const sPaired = await status();
    report.check('the phone\'s sign-in closes the pairing window; the link stays up for the paired phone', sPaired.phase === 'off' && sPaired.phone?.phase === 'up', JSON.stringify(sPaired.phone));
    const add2 = (await macCall(port, 'POST', 'pair', {}, true)).json;
    report.check('criterion 7 a second "Telefon ekle" mints no passphrase (the first phone stays signed in)', add2.passphrase === null && /\/login\?t=/.test(add2.url ?? ''), JSON.stringify({ pass: add2.passphrase, url: add2.url }));
    const qr2 = add2.url;
    try {
      wk = await webkit.launch();
      const sCtx = await wk.newContext({ ...devices['iPhone 13'] });
      const safari = await sCtx.newPage();
      await safari.goto(tun.local(qr2), { waitUntil: 'domcontentloaded' });
      report.check('AC5 iPhone Safari (not standalone): the install guide, the token not spent', await until(async () => safari.locator('#guide').isVisible(), 8000)
        && (await safari.url()).includes('/login'));
      const href = await safari.locator('link[rel="manifest"]').getAttribute('href').catch(() => null);
      const sMan = href ? await safari.evaluate(async (h) => (await fetch(h)).json(), href).catch(() => null) : null;
      const tok = /t=([A-Za-z0-9_-]{43})/.exec(qr2 ?? '')?.[1];
      report.check('AC5 its manifest carries start_url /login?t=<token>', !!sMan && sMan.start_url === `/login?t=${tok}`, JSON.stringify({ href, sMan }));
      const badMan = await safari.evaluate(async () => (await fetch('/manifest.webmanifest?t=bad')).json()).catch(() => null);
      report.check('AC5 a malformed token gives a plain start_url /', badMan?.start_url === '/', JSON.stringify(badMan));
      await safari.screenshot({ path: join(SHOTS, 'result-iphone-install-guide.png') });
      const appCtx = await wk.newContext({ ...devices['iPhone 13'] });
      await appCtx.addInitScript(() => { Object.defineProperty(Navigator.prototype, 'standalone', { get: () => true, configurable: true }); });
      const app = await appCtx.newPage();
      const postSeen = [];
      app.on('response', (r) => { if (r.url().includes('/api/handsfree/login') && r.request().method() === 'POST') postSeen.push(r.status()); });
      await app.goto(tun.local(`${tun.origin}/login?t=${tok}`), { waitUntil: 'domcontentloaded' });
      report.check('AC5 the same URL opened standalone (the installed app) pairs', await until(async () => postSeen.includes(200) || !app.url().includes('/login'), 15000), JSON.stringify({ postSeen, url: app.url() }));
      await sCtx.close(); await appCtx.close();
    } catch (e) {
      report.check('the WebKit iPhone branch ran', false, String(e));
    }

    // ── D2: the wake key rides the sign-in: a phone whose app code never ran still holds one ──
    // (owner's iPhone, 2026-12-03: paired, then the pairing run closed before the app made a key).
    console.log('\n── D2: pairing with the app\'s code blocked: the Mac holds the key from the sign-in alone');
    const qr3 = (await macCall(port, 'POST', 'pair', {}, true)).json.url;
    const bareCtx = await browser.newContext({ ...devices['iPhone 13'], userAgent: devices['Pixel 7'].userAgent });
    await bareCtx.route(/\/assets\//, (r) => r.abort());
    const bare = await bareCtx.newPage();
    const known = new Set(((await macCall(port, 'GET', 'devices')).json.devices ?? []).map((d) => d.id));
    const loginAns = [];
    // The status only: the page leaves for / at once, which can discard the reply's body before a
    // read (run 3). The Mac's own device record is the proof.
    bare.on('response', (r) => { if (r.url().includes('/api/handsfree/login') && r.request().method() === 'POST') loginAns.push(r.status()); });
    await bare.goto(tun.local(qr3), { waitUntil: 'domcontentloaded' }).catch(() => {});
    await until(async () => loginAns.length > 0, 15000);
    const fresh = ((await macCall(port, 'GET', 'devices')).json.devices ?? []).filter((d) => !known.has(d.id));
    report.check('C5 the sign-in itself saves the wake key (the app\'s code never ran)', loginAns[0] === 200 && fresh.length === 1 && fresh[0].wake === true && fresh[0].kept === true, JSON.stringify({ loginAns, fresh }));
    await bareCtx.close();

    // ── E: the passphrase fallback ─────────────────────────────────────────────────────────
    console.log('\n── E: the passphrase fallback (a spent token, no cookie)');
    const ppCtx = await browser.newContext({ ...devices['iPhone 13'], userAgent: devices['Pixel 7'].userAgent });
    const pp = await ppCtx.newPage();
    await pp.goto(tun.local(qrUrl1), { waitUntil: 'domcontentloaded' });
    const ppShown = await until(async () => pp.locator('#p').isVisible(), 10000);
    report.check('AC5 a spent token without a cookie shows the passphrase login', ppShown, await pp.locator('body').innerText().catch(() => ''));
    if (passphrase && ppShown) {
      await pp.locator('#p').fill(passphrase);
      await pp.locator('#go').click();
      report.check('AC5/AC6 the registration passphrase pairs a kept device', await until(async () => !pp.url().includes('/login'), 15000)
        && await until(async () => ((await macCall(port, 'GET', 'devices')).json.devices ?? []).some((d) => d.pairedVia === 'passphrase' && d.kept), 8000), pp.url());
    } else if (!passphrase) report.check('a passphrase was shown to try', false);
    await ppCtx.close();

    // ── F: hands-free OFF, the phone chats; "Şimdi aç" restarts nothing; Dönüş keeps the phone ──
    console.log('\n── F: the phone chats with hands-free off; Şimdi aç and Dönüş leave the phone link and its socket alone');
    let chatSockets = 0;
    phone.on('websocket', (ws) => { if (ws.url().includes('/api/agent/chat')) chatSockets++; });
    await newChat(phone, 'other');
    const pc = phone.locator('.chat-cmp-input:visible').first();
    await until(async () => (await pc.count()) > 0, 15000);
    await pc.click(); await pc.fill('PHONE ONE'); await submit(phone);
    report.check('criterion 1 hands-free off: the kept phone\'s chat in "other" answers', await until(async () => (await phone.locator('body').innerText().catch(() => '')).includes('ECHO PHONE ONE'), 20000)
      && (await status()).phase === 'off', JSON.stringify((await status()).phase));
    const phoneConv = userTurns(OTHER, 'PHONE ONE')[0];
    report.check('its conversation is on disk (the remembered chat)', !!phoneConv);
    // "Şimdi aç" on the panel: power and hands-free, never the listener or the tunnel (criterion 2).
    const before = await status();
    const tunnelsBefore = await liveTunnelIds();
    const socketsBefore = chatSockets;
    await openSheet();
    await until(async () => (await desk.locator('[data-testid="hf-mac-open-now"]:visible').count()) > 0, 8000);
    await desk.locator('[data-testid="hf-mac-open-now"]').first().click();
    report.check('"Şimdi aç" turns hands-free on and arms power', await until(async () => (await status()).phase === 'on', 30000) && powerArmed(), JSON.stringify((await status()).phase));
    const sOn = await status();
    report.check('criterion 2 "Şimdi aç" restarts neither the phone listener nor the tunnel (same address, same lease tunnel)',
      sOn.phone?.url === before.phone?.url && sOn.phone?.phase === 'up' && (await liveTunnelIds()) === tunnelsBefore, JSON.stringify({ before: before.phone, after: sOn.phone, tunnelsBefore, now: await liveTunnelIds() }));
    await sheetShots('4-on');
    // Dönüş from the panel: hands-free ends, the kept phone stays connected (criterion 3, D5).
    await desk.locator('[data-testid="hf-mac-return"]').click().catch(async () => { await macCall(port, 'POST', 'stop', {}); });
    report.check('Return: hands-free off', await until(async () => (await status()).phase === 'off', 15000), JSON.stringify(await status()).slice(0, 300));
    const sRet = await status();
    report.check('D5 Return with a kept phone keeps the lease\'s record and tunnel (the link stays up)',
      sRet.phone?.phase === 'up' && (await cf.state()).records.length === 1 && (await liveTunnelIds()) === tunnelsBefore, JSON.stringify({ phone: sRet.phone, cf: (await cf.state()).records.length }));
    await pc.click().catch(() => {}); await pc.fill('AFTER RETURN').catch(() => {}); await submit(phone).catch(() => {});
    report.check('criterion 3 after Return the phone still chats on the SAME socket (no 4411, no reconnect)', await until(async () => (await phone.locator('body').innerText().catch(() => '')).includes('ECHO AFTER RETURN'), 20000)
      && chatSockets === socketsBefore, JSON.stringify({ socketsBefore, now: chatSockets }));
    await closeDrawer(phone);
    const devs2 = (await macCall(port, 'GET', 'devices')).json.devices ?? [];
    report.check('AC6 kept devices stay paired after Return', devs2.filter((d) => d.kept).length >= 2, JSON.stringify(devs2));
    await desk.waitForTimeout(800);
    await sheetShots('3-everyday-off');

    // ── G: the Mac asleep: the off page; a message wakes it and lands in the remembered chat ──
    console.log('\n── G: the Mac asleep (the stand-in unreachable): the off page, a message from it wakes the Mac and lands once in "other"; no run');
    const swBefore = await swState(phone);
    tun.st.asleep = true;
    const t0 = Date.now();
    await phone.reload({ waitUntil: 'domcontentloaded' }).catch(() => {});
    const offShown = await until(async () => (await phone.locator('#h').innerText().catch(() => '')).length > 0 && (await phone.locator('#cf').isVisible().catch(() => false)), 10000);
    report.check(`AC9 the cached off page shows with its composer (${Date.now() - t0} ms)`, offShown && Date.now() - t0 < 10000, `${(await phone.locator('body').innerText().catch(() => '')).slice(0, 200)} | worker before reload: ${JSON.stringify(swBefore)}`);
    report.check('…addressed to the remembered chat', (await phone.locator('#tot').innerText().catch(() => '')).includes('PHONE ONE'), await phone.locator('#tot').innerText().catch(() => ''));
    await phone.screenshot({ path: join(SHOTS, 'result-phone-390-off-page.png') });
    if (offShown) {
    await phone.locator('#tx').fill('FROM THE OFF PAGE');
    await wakeWindow();
    await phone.locator('#send').click();
    report.check('D6 the wake to an up link answers already_on and the page goes on', await until(async () => shimCtx.results.at(-1) === 'already_on', 15000)
      && await until(async () => !phone.url().includes('offline') && (await phone.locator('#wake').count()) === 0, 20000), JSON.stringify({ answers: shimCtx.answers, url: phone.url() }));
    const sWoken = await status();
    report.check('D6 opening the app starts no run; the link exposes every project', sWoken.phase === 'off' && JSON.stringify([...(sWoken.exposedVaults ?? [])].sort()) === '["other","proj"]', JSON.stringify(sWoken).slice(0, 300));
    report.check('AC28 the text arrives exactly once in that same conversation in "other"', await until(async () => userTurns(OTHER, 'FROM THE OFF PAGE').length === 1, 45000)
      && userTurns(OTHER, 'FROM THE OFF PAGE')[0] === phoneConv, JSON.stringify(userTurns(OTHER, 'FROM THE OFF PAGE')));
    await sleep(3000);
    report.check('AC28 …never twice, and nothing in "proj"', userTurns(OTHER, 'FROM THE OFF PAGE').length === 1 && userTurns(PROJ, 'FROM THE OFF PAGE').length === 0);
    } else tun.st.asleep = false;
    report.check('AC1 the address never changed', (await status()).address?.slug === slug);
    await phone.screenshot({ path: join(SHOTS, 'result-phone-390-delivered.png') });
    await desk.waitForTimeout(800);
    report.check('D6 the Mac panel still shows hands-free off and the Telefon card bağlı', (await desk.locator('[data-testid="hf-mac-panel"][data-phase="off"]:visible').count()) > 0
      && (await desk.locator('[data-testid="hf-mac-phone-row"][data-phase="up"]:visible').count()) > 0);
    const adv = desk.locator('[data-testid="hf-mac-advanced"]');
    if (await adv.count()) {
      await adv.first().click();
      await desk.waitForTimeout(500);
      report.check('AC21 "Gelişmiş": Çanta modu, Yeni şifre, Kendi alan adın, Adresi bırak; no "Kalıcı adres al"',
        (await desk.locator('[data-testid="hf-mac-bag-row"]').count()) > 0 && (await desk.locator('[data-testid="hf-mac-new-password"]').count()) > 0
        && (await desk.locator('[data-testid="hf-mac-own-domain"]').count()) > 0 && (await desk.locator('[data-testid="hf-mac-release"]').count()) > 0
        && (await desk.locator('.hf-mac-advanced-body button', { hasText: /Kalıcı adres al|Get a permanent address/i }).count()) === 0);
      await sheetShots('5-advanced');
      await adv.first().click().catch(() => {});
    } else report.check('"Gelişmiş" is on the panel', false);

    // ── H: the off page only while the Mac cannot be reached; Uyandır alone ────────────────────
    console.log('\n── H: the app reaches the Mac with hands-free off; asleep: the off page, Uyandır (no text) opens the app');
    await phone.reload({ waitUntil: 'domcontentloaded' }).catch(() => {});
    report.check('D5 hands-free off and awake: the phone opens the app, never the off page', await until(async () => (await phone.locator('#wake').count()) === 0 && !phone.url().includes('/login')
      && (await phone.locator('.chat-cmp-input, [data-testid="pg-home"], [data-drawer-project], [data-testid="drawer"]').count()) > 0, 15000), phone.url());
    tun.st.asleep = true;
    await phone.reload({ waitUntil: 'domcontentloaded' }).catch(() => {});
    report.check('the off page once the Mac cannot be reached', await until(async () => phone.locator('#wake').isVisible(), 10000));
    await phone.screenshot({ path: join(SHOTS, 'result-phone-390-off-page-asleep.png') });
    await wakeWindow();
    await phone.locator('#wake').click({ timeout: 5000 }).catch(() => {});
    report.check('D6 Uyandır: the page reloads into the app (kept device, no login), no run', await until(async () => (await phone.locator('#wake').count()) === 0 && !phone.url().includes('/login'), 40000)
      && (await status()).phase === 'off', `${phone.url()} | ${(await status()).phase}`);

    // ── H2: opening the app wakes the Mac by itself (owner 2026-12-03: "like Telegram") ──────
    console.log('\n── H2: opening the app (a launch, no button) while the Mac sleeps: one wake, already_on, the app');
    tun.st.asleep = true;
    await wakeWindow();
    const wakeReqs = [];
    const onWakeReq = (r) => { if (r.url().endsWith('/v1/wake') && r.method() === 'POST') wakeReqs.push(Date.now()); };
    phone.on('request', onWakeReq);
    mkdirSync(AUTO_SHOTS, { recursive: true });
    await phone.goto(`${tun.origin}/`, { waitUntil: 'domcontentloaded' }).catch(() => {});
    let frame = 0;
    const inApp = async () => (await phone.locator('#wake').count()) === 0 && (await phone.locator('.chat-cmp-input, [data-testid="pg-home"], [data-drawer-project], [data-testid="drawer"]').count()) > 0;
    const landed = await until(async () => {
      frame++;
      if (frame <= 12) await phone.screenshot({ path: join(AUTO_SHOTS, `autowake-${String(frame).padStart(2, '0')}.png`) }).catch(() => {});
      return inApp();
    }, 60000, 1500);
    await phone.waitForTimeout(1500);
    await phone.screenshot({ path: join(AUTO_SHOTS, 'autowake-final.png') }).catch(() => {});
    phone.off('request', onWakeReq);
    report.check('opening the app sent exactly one wake, with no button pressed', wakeReqs.length === 1, String(wakeReqs.length));
    report.check('D6 that wake met an up link: already_on, no run', shimCtx.results.at(-1) === 'already_on' && (await status()).phase === 'off', JSON.stringify({ answers: shimCtx.answers.slice(-3), phase: (await status()).phase }));
    report.check('…and the page went on into the app by itself (no login, no off page)', landed && !phone.url().includes('/login'), `${phone.url()} | ${(await phone.locator('body').innerText().catch(() => '')).slice(0, 200)}`);

    // ── I: the app closed: mac_offline; reopened: the link comes back by itself (criterion 1) ──
    console.log('\n── I: the app closed (mac_offline), then reopened: the phone link comes back from paired, no run');
    server.kill('SIGTERM');
    await until(async () => { try { await fetch(`${base}/`); return false; } catch { return true; } }, 10000);
    await phone.reload({ waitUntil: 'domcontentloaded' }).catch(() => {});
    if (await until(async () => phone.locator('#wake').isVisible(), 12000)) {
      await wakeWindow();
      await phone.locator('#wake').click();
      report.check('AC7 with the app closed the wake is mac_offline: the reasons card', await until(async () => phone.locator('#why').isVisible(), 20000), await phone.locator('#h').innerText().catch(() => ''));
      await phone.screenshot({ path: join(SHOTS, 'result-phone-390-mac-offline.png') });
    } else report.check('the off page shows with the app closed', false);
    tun.st.asleep = false;
    server = await startServer(port, shim.port);
    const tBoot = Date.now();
    const relinked = await until(async () => { const s = await status(); return s.phone?.phase === 'up' && s.phase === 'off'; }, 90000, 500);
    report.check(`criterion 1 after the app reopens the link is up by itself from paired, hands-free off (${Math.round((Date.now() - tBoot) / 1000)} s)`, relinked, JSON.stringify((await status()).phone));
    await phone.goto(`${tun.origin}/`, { waitUntil: 'domcontentloaded' }).catch(() => {});
    report.check('…and the phone opens the app again (kept device, no login, no run)', await until(async () => (await phone.locator('#wake').count()) === 0 && !phone.url().includes('/login')
      && (await phone.locator('.chat-cmp-input, [data-testid="pg-home"], [data-drawer-project], [data-testid="drawer"]').count()) > 0, 30000) && (await status()).phase === 'off', phone.url());

    // ── J: the last kept device revoked turns the address off; a pairing on a failing lease ──
    console.log('\n── J: "Hepsini çıkar" turns the address off (G3); a pairing with the lease failing goes quick (criterion 9)');
    await macCall(port, 'POST', 'devices/revoke-all', {});
    report.check('G3 revoking the last kept device: the link goes down within 5 s, the lease\'s record and tunnel go',
      await until(async () => (await status()).phone?.phase === 'off', 5000) && await until(async () => { const s = await cf.state(); return s.records.length === 0 && s.tunnels.every((t) => t.deleted); }, 8000),
      JSON.stringify({ phone: (await status()).phone, cf: JSON.stringify(await cf.state()).slice(0, 200) }));
    await cf.fail('tunnel_create', 500);
    const q = await macCall(port, 'POST', 'pair', {}, true);
    report.check('criterion 9 a pairing with the lease failing falls back to a quick address with its reason; still no run', q.status === 200 && q.json.phone?.mode === 'quick' && !!q.json.phone?.reason && q.json.phase === 'off', JSON.stringify(q.json).slice(0, 300));
    await macCall(port, 'POST', 'pair/cancel', {}, true);

    // ── Console ───────────────────────────────────────────────────────────────────────────
    const errs = watchers.flatMap((w) => w.errors);
    const bad = watchers.flatMap((w) => w.bad);
    report.check('no console error on the Mac window or the phone', errs.length === 0, errs.slice(0, 8).join('\n      '));
    report.check('no 5xx (a 530 from the stand-in while off is expected)', bad.length === 0, bad.slice(0, 8).join('\n      '));
  } finally {
    await browser.close().catch(() => {});
    await wk?.close().catch(() => {});
    tun.close(); shim.close();
    for (const c of children) { try { c.kill('SIGTERM'); } catch { /* gone */ } }
  }
  console.log(`\n${report.pass} passed, ${report.fails.length} failed`);
  if (report.fails.length) { for (const f of report.fails) console.log(`  ✗ ${f}`); }
  report.note(`screenshots: ${SHOTS}`);
  process.exit(report.fails.length ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  for (const c of children) { try { c.kill('SIGTERM'); } catch { /* gone */ } }
  process.exit(1);
});
