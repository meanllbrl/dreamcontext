#!/usr/bin/env node
/**
 * A dreamcontext App on ONE permanent link under the Mac's fixed address, installed on a phone as
 * its own app (task her-mac-in-hic-degismeyen-bir-adresi-olur…, plan B app-sabit-pwa, "Verify +
 * docs", criterion 8). End to end on loopback, nothing leaves the machine (except step 9's quick
 * tunnel, which is today's trycloudflare link and needs the network).
 *
 *   dreamcontext builder heavy -- npm run build
 *   dreamcontext builder heavy -- node scripts/verify/app-fixed-link.mjs
 *
 * WHAT IT DRIVES (the seam of handsfree-fixed-address.mjs, reused):
 *  - the fake Cloudflare API (`handsfree-fake-cf.mjs`, Node >= 22.12) and the real edge Worker under
 *    `wrangler dev --local` (services/edge/node_modules must be installed), behind a shim that can
 *    play "edge down";
 *  - the real dashboard server from dist/ in a scratch HOME under the OS temp dir (the
 *    DREAMCONTEXT_MAC_VERIFY_POWER_LOG + DREAMCONTEXT_MAC_VERIFY_FAKE_TUNNEL seams: cloudflared is a
 *    stand-in, the lease probe and the App host probe pass), the owner key down stdin;
 *  - a hands-free tunnel stand-in (the phone's `<slug>.dreamcontext.app`, http);
 *  - App host stand-ins: one per App host AND per engine, so two Apps are two real browser origins.
 *    Each one forwards to the App host listener (its port read from the lease's cloudflared config),
 *    sets `Host: <slug>-<key>.dreamcontext.app` and `cf-connecting-ip`, and maps every stand-in
 *    origin in Origin/Referer to its https App origin, as Cloudflare would. Chromium gets an http
 *    stand-in (it refuses a service worker over a self-signed certificate); WebKit gets an https one
 *    with a throwaway self-signed certificate (it refuses `Secure` cookies over http). Cookies ignore
 *    ports, so one browser context holds one App's session at a time, except where step 5 means it.
 *  - REAL TUNNEL: a scratch HOME opens none (src/lib/scratch-home.ts). Only step 9's server gets
 *    DREAMCONTEXT_VERIFY_REAL_TUNNEL=1, so the fictional App C is reachable from the internet, at an
 *    unguessable address, for as long as its share sheet is read.
 *  - Chromium and WebKit at 390 (phone) and 1440 (desktop); the share sheet also at 820.
 *
 * HONEST LIMITS (printed as SKIP): no real iOS (Home Screen install, start_url choice, the jar after
 * 24 h: criterion 9 after go-live); "standalone" is emulated (navigator.standalone and the
 * display-mode media query); "ten minutes later" is shortened to "still up after the Return".
 *
 * FAILURE POLICY: collect, don't fail fast; exit 0 iff every check passed (SKIPs do not fail).
 * Screenshots: tmp/verify/app-fixed-link/ in the repo.
 */

import { spawn, spawnSync } from 'node:child_process';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import crypto from 'node:crypto';
import { appendFileSync, chmodSync, constants, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(realpathSync(tmpdir()), 'dreamcontext-verify-app-fixed-link');
const HOME = join(SCRATCH, 'home');
const PROJ = join(SCRATCH, 'proj');
const EDGE_STATE = join(SCRATCH, 'edge-state');
const TLS_DIR = join(SCRATCH, 'tls');
const POWER_LOG = join(SCRATCH, 'power.log');
const SHOTS = join(REPO, 'tmp', 'verify', 'app-fixed-link');
const CLI = join(REPO, 'dist', 'index.js');
const EDGE_DIR = join(REPO, 'services', 'edge');
const MAC_DIR = join(HOME, '.dreamcontext', 'handsfree-mac');
const OWNER_KEY = crypto.randomBytes(32).toString('base64url');
const ZONE = 'dreamcontext.app';

const APP_A = { slug: 'not-defteri', name: 'Not Defteri' };
const APP_B = { slug: 'sayac', name: 'Sayac Paneli' };
// Never shared before step 9: the only App whose first link can fall back to quick (D13 keeps A and B fixed).
const APP_C = { slug: 'yeni-pano', name: 'Yeni Pano' };
const PASSWORD = 'verify-pass-1';

const report = {
  pass: 0, fails: [], skips: [],
  check(label, cond, detail) {
    if (cond) { this.pass++; console.log(`  ✓ ${label}`); }
    else { this.fails.push(label); console.log(`  ✗ ${label}${detail ? `\n      ${String(detail).slice(0, 600)}` : ''}`); }
    return !!cond;
  },
  skip(label, why) { this.skips.push(`${label}: ${why}`); console.log(`  - SKIP ${label}: ${why}`); },
  note(msg) { console.log(`  ${msg}`); },
};
const step = (s) => console.log(`\n── ${s}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000, every = 150) {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { if (await fn()) return true; } catch { /* retry */ } await sleep(every); }
  return false;
}
const children = [];
/** Every line a child printed, kept in SHOTS/<tag>.log and in memory (a red check quotes it). */
const CHILD_LOG = [];
function track(child, tag) {
  children.push(child);
  mkdirSync(SHOTS, { recursive: true });
  const file = join(SHOTS, `${tag}.log`);
  writeFileSync(file, '');
  const keep = (d) => {
    const s = String(d);
    appendFileSync(file, s);
    for (const line of s.split('\n')) if (line.trim()) CHILD_LOG.push({ tag, at: Date.now(), line });
  };
  child.stdout?.on('data', keep);
  child.stderr?.on('data', (d) => { keep(d); const s = String(d); if (/error|uncaught/i.test(s) && !/ExperimentalWarning/.test(s)) process.stderr.write(`[${tag}] ${s}`); });
  return child;
}
function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
  });
}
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
const cli = (args, cwd = PROJ) => spawnSync(process.execPath, [CLI, ...args], { cwd, env: { ...process.env, HOME }, encoding: 'utf-8' });

// ─── The test Apps (fictional; their files live only in the scratch dir) ─────────────────────
const WIDGET_DOC = { v: 1, title: APP_A.name, big: { value: '3', label: 'Not' }, status: { text: 'Hazır', tone: 'ok' }, rows: [{ label: 'Son', value: 'bugün' }] };
function appServer(name) {
  return `import http from 'node:http';
import crypto from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dc } from './lib/dc.mjs';
const ROOT = fileURLToPath(new URL('.', import.meta.url));
const SECRET = process.env.DC_GATEWAY_SECRET || '';
const NAME = ${JSON.stringify(name)};
const CSP = "default-src 'self'; connect-src 'self' http://127.0.0.1:* https://127.0.0.1:* ws: wss:; style-src 'self' 'unsafe-inline'; img-src 'self' data:";
const PDF = Buffer.from('%PDF-1.4\\n%verify\\n');
dc.actions(['hello', 'widget']);
const server = http.createServer(async (req, res) => {
  if (SECRET === '' || req.headers['x-dc-gateway-secret'] !== SECRET) { res.writeHead(401); res.end(); return; }
  const p = new URL(req.url, 'http://app').pathname;
  const json = (s, b, h = {}) => { res.writeHead(s, { 'content-type': 'application/json', ...h }); res.end(JSON.stringify(b)); };
  const pdf = (h) => { res.writeHead(200, { 'content-type': 'application/pdf', ...h }); res.end(PDF); };
  if (p === '/health') return json(200, dc.health());
  if (p === '/api/hello') return json(200, { hello: NAME, pid: process.pid });
  if (p === '/api/widget') return json(200, ${JSON.stringify(WIDGET_DOC)});
  if (p === '/api/cors') return json(200, { secret: 'app-data' }, { 'access-control-allow-origin': req.headers.origin || '*', 'access-control-allow-credentials': 'true' });
  if (p === '/doc-none.pdf') return pdf({});
  if (p === '/doc-public.pdf') return pdf({ 'cache-control': 'public, max-age=3600' });
  if (p === '/doc-cdn.pdf') return pdf({ 'cdn-cache-control': 'max-age=3600' });
  if (p === '/app-sw.js') { res.writeHead(200, { 'content-type': 'text/javascript' }); res.end("self.addEventListener('fetch',function(){});"); return; }
  const file = p === '/' ? 'index.html' : p === '/probe.js' ? 'probe.js' : null;
  if (!file) { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('not found'); return; }
  const data = await readFile(join(ROOT, 'public', file));
  res.writeHead(200, { 'content-type': file.endsWith('.js') ? 'text/javascript' : 'text/html; charset=utf-8', 'content-security-policy': CSP, 'cross-origin-opener-policy': 'same-origin' });
  res.end(data);
});
// A bare WebSocket: the handshake, then the socket stays open (the verify watches it get cut).
server.on('upgrade', (req, sock) => {
  if (SECRET === '' || req.headers['x-dc-gateway-secret'] !== SECRET) { sock.destroy(); return; }
  const accept = crypto.createHash('sha1').update(String(req.headers['sec-websocket-key']) + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  sock.write('HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: ' + accept + '\\r\\n\\r\\n');
  sock.on('data', () => {}); sock.on('error', () => {});
});
server.listen(Number(process.env.PORT), process.env.HOST || '127.0.0.1');
`;
}
const APP_PAGE = (name) => `<!doctype html><html lang="tr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${name}</title></head>
<body><h1 id="title">${name}</h1><pre id="probe"></pre><script src="/probe.js"></script></body></html>
`;
// App code: what it can read of the history it was reached through (D19 Z3), and a WebSocket.
const PROBE_JS = `(function(){
var n=window.navigation;
var out={href:location.href,referrer:document.referrer,hasNav:!!n,
 entries:n&&n.entries?n.entries().map(function(e){return e.url;}):null,
 from:n&&n.activation&&n.activation.from?n.activation.from.url:null};
window.__probe=out;document.getElementById('probe').textContent=JSON.stringify(out);
window.__ws=function(){return new Promise(function(res){var w=new WebSocket((location.protocol==='https:'?'wss://':'ws://')+location.host+'/ws');window.__sock=w;window.__wsClosed=false;
w.onopen=function(){res('open');};w.onerror=function(){res('error');};w.onclose=function(){window.__wsClosed=true;};});};
})();
`;

function makeApp(app, withWidget) {
  const made = cli(['apps', 'new', app.slug, '--name', app.name]);
  if (made.status !== 0) throw new Error(`apps new ${app.slug}: ${made.stdout}${made.stderr}`);
  const root = join(`${PROJ}-apps`, app.slug);
  const m = JSON.parse(readFileSync(join(root, 'dreamcontext-app.json'), 'utf-8'));
  m.actions.push({ id: 'widget', title: 'Phone widget summary', method: 'GET', path: '/api/widget', does: 'The short summary the phone widget shows.' });
  if (withWidget) m.widget = { tool: 'widget', every: 15 };
  writeFileSync(join(root, 'dreamcontext-app.json'), JSON.stringify(m, null, 2));
  writeFileSync(join(root, 'server.mjs'), appServer(app.name));
  writeFileSync(join(root, 'public', 'index.html'), APP_PAGE(app.name));
  writeFileSync(join(root, 'public', 'probe.js'), PROBE_JS);
  rmSync(join(root, 'public', 'app.js'), { force: true });
}

const STANDIN_CLAUDE = `#!${process.execPath}\nprocess.stdout.write('{}\\n');\n`;
function setupScratch() {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext', 'bin'), join(HOME, '.local', 'bin'), PROJ, EDGE_STATE, TLS_DIR, SHOTS]) mkdirSync(d, { recursive: true });
  writeFileSync(join(HOME, '.local', 'bin', 'claude'), STANDIN_CLAUDE);
  chmodSync(join(HOME, '.local', 'bin', 'claude'), 0o755);
  // Step 9's quick link needs cloudflared: the one this Mac already has, never a download. A copy
  // (a clone on APFS): the product takes a symlink for a planted file, drops it and downloads its own.
  const realBin = join(homedir(), '.dreamcontext', 'bin');
  const cf = existsSync(realBin) ? readdirSync(realBin).find((f) => f.startsWith('cloudflared')) : undefined;
  if (cf) copyFileSync(join(realBin, cf), join(HOME, '.dreamcontext', 'bin', cf), constants.COPYFILE_FICLONE);
  writeFileSync(join(HOME, '.dreamcontext', 'agent-ui.json'), JSON.stringify({ enabled: true, defaultAgent: 'claude', autoTitle: false, chatView: true, screenMigrated: true }));
  cli(['init', '-y', '--name', 'proj', '--description', 'A scratch project for the fixed App link check'], PROJ);
  const r = cli(['vaults', 'add', 'proj', PROJ]);
  if (r.status !== 0) throw new Error(`vaults add: ${r.stderr || r.stdout}`);
  makeApp(APP_A, true);
  makeApp(APP_B, false);
  makeApp(APP_C, false);
  // A throwaway self-signed certificate for WebKit's https stand-ins (argument array, no shell).
  const tls = spawnSync('/usr/bin/openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(TLS_DIR, 'key.pem'), '-out', join(TLS_DIR, 'cert.pem'),
    '-days', '1', '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1,DNS:localhost'], { encoding: 'utf8' });
  if (tls.status !== 0) throw new Error(`openssl: ${tls.stderr}`);
  return !!cf;
}

// ─── Fake Cloudflare, the edge and its shim ─────────────────────────────────────────────────
async function startFakeCf(n22) {
  const port = await freePort();
  track(spawn(n22, ['--experimental-strip-types', '--no-warnings', join(REPO, 'scripts', 'verify', 'handsfree-fake-cf.mjs'), String(port)], { stdio: ['ignore', 'pipe', 'pipe'] }), 'fake-cf');
  if (!(await until(async () => (await fetch(`http://127.0.0.1:${port}/__state`)).ok, 15000))) throw new Error('the fake Cloudflare API did not come up');
  return { port, state: async () => (await fetch(`http://127.0.0.1:${port}/__state`)).json() };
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
  track(spawn(n22, args, { cwd: EDGE_DIR, env, stdio: ['ignore', 'pipe', 'pipe'] }), 'edge');
  if (!(await until(async () => (await fetch(`http://127.0.0.1:${port}/v1/health`)).ok, 60000, 500))) throw new Error('the local edge did not come up');
  return { port };
}
/** In front of the edge; `ctx.down` makes it answer like an unreachable edge (step 9). */
function startEdgeShim(edgePort, ctx) {
  const srv = http.createServer(async (req, res) => {
    if (ctx.down) { req.socket.destroy(); return; }
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const up = http.request({ host: '127.0.0.1', port: edgePort, method: req.method, path: req.url, headers: { ...req.headers, host: `127.0.0.1:${edgePort}` } }, (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers);
      r.pipe(res);
    });
    up.on('error', () => { res.writeHead(502); res.end(); });
    up.end(Buffer.concat(chunks));
  });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({ port: srv.address().port, close: () => srv.close() })));
}

function pipeUpgrade(req, socket, head, port, rewrite) {
  const up = net.connect({ host: '127.0.0.1', port }, () => {
    const lines = [`${req.method} ${req.url} HTTP/1.1`];
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      const k = req.rawHeaders[i];
      const lk = k.toLowerCase();
      if (rewrite.drop?.includes(lk)) continue;
      let v = req.rawHeaders[i + 1];
      if (lk === 'host') v = rewrite.host ?? `127.0.0.1:${port}`;
      if (lk === 'origin' && rewrite.origin) v = rewrite.origin(v);
      lines.push(`${k}: ${v}`);
    }
    for (const [k, v] of Object.entries(rewrite.add ?? {})) lines.push(`${k}: ${v}`);
    up.write(`${lines.join('\r\n')}\r\n\r\n`);
    if (head?.length) up.write(head);
    socket.pipe(up); up.pipe(socket);
  });
  // A cut on the Mac's side is a cut for the browser (Cloudflare closes the client socket too).
  up.on('close', () => socket.destroy());
  up.on('error', () => socket.destroy());
  socket.on('error', () => up.destroy());
  socket.on('close', () => up.destroy());
}

// ─── The hands-free tunnel stand-in (the phone's own origin), as in handsfree-fixed-address ──
async function startPhoneStandIn(mainPort) {
  const st = { target: null };
  const poll = setInterval(async () => {
    try {
      const s = await (await fetch(`http://127.0.0.1:${mainPort}/api/handsfree/mac/status`)).json();
      const m = s.phase === 'on' && typeof s.url === 'string' ? /^http:\/\/127\.0\.0\.1:(\d+)$/.exec(s.url) : null;
      st.target = m ? Number(m[1]) : null;
    } catch { st.target = null; }
  }, 250);
  const port = await freePort();
  const own = `http://127.0.0.1:${port}`;
  const swap = (v, from, to) => (typeof v === 'string' ? v.split(from).join(to) : v);
  const srv = http.createServer(async (req, res) => {
    const target = st.target;
    if (!target) { res.writeHead(530, { 'Content-Type': 'text/html' }); res.end('<h1>530</h1>'); return; }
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
        delete out['content-length'];
        res.writeHead(r.statusCode ?? 502, out);
        res.end(swap(Buffer.concat(b).toString('utf8'), phoneOrigin, own));
        return;
      }
      res.writeHead(r.statusCode ?? 502, out);
      r.pipe(res);
    });
    up.on('error', () => { if (!res.headersSent) { res.writeHead(530); res.end(); } });
    up.end(Buffer.concat(chunks));
  });
  srv.on('upgrade', (req, socket, head) => {
    const target = st.target;
    if (!target) { socket.end('HTTP/1.1 530 Unreachable\r\n\r\n'); return; }
    pipeUpgrade(req, socket, head, target, { origin: (v) => swap(v, own, `http://127.0.0.1:${target}`) });
  });
  await new Promise((r) => srv.listen(port, '127.0.0.1', r));
  return { origin: own, st, local: (u) => (typeof u === 'string' ? u.replace(/^https?:\/\/[^/]+/, own) : u), close: () => { clearInterval(poll); srv.close(); } };
}

// ─── App host stand-ins: Cloudflare in front of the App host listener ─────────────────────────
/** stand-in origin → the https App origin it stands for (every stand-in, every engine). */
const ORIGIN_MAP = new Map();
/** Every answer of every App host stand-in: {via, method, path, status, headers, origin}. */
const HOST_LOG = [];
let ipSeq = 10;

/** The App host listener's port: the wildcard rule of the live lease's cloudflared config. */
function appListenerPort() {
  try {
    const yml = readFileSync(join(MAC_DIR, 'cloudflared-lease.yml'), 'utf8');
    const m = new RegExp(`"\\*\\.${ZONE.replace('.', '\\.')}"\\s*\\n\\s*service: http://127\\.0\\.0\\.1:(\\d+)`).exec(yml);
    return m ? Number(m[1]) : null;
  } catch { return null; }
}
const mapOrigin = (v) => (typeof v === 'string' && ORIGIN_MAP.has(v) ? ORIGIN_MAP.get(v) : v);
function mapReferer(v) {
  if (typeof v !== 'string') return v;
  for (const [from, to] of ORIGIN_MAP) if (v.startsWith(`${from}/`) || v === from) return to + v.slice(from.length);
  return v;
}

const standIns = new Map();
/** The stand-in of App host `host` for `engine` ('chromium' → http, 'webkit' → https). */
async function standInFor(host, engine) {
  const id = `${host}|${engine}`;
  if (standIns.has(id)) return standIns.get(id);
  const tls = engine === 'webkit';
  const port = await freePort();
  const own = `${tls ? 'https' : 'http'}://127.0.0.1:${port}`;
  const appOrigin = `https://${host}`;
  const ip = `203.0.113.${ipSeq++}`;
  ORIGIN_MAP.set(own, appOrigin);
  const handler = (req, res) => {
    const target = appListenerPort();
    // No lease (the tunnel is down): what Cloudflare answers for a tunnel with no connector.
    if (!target) { req.resume(); res.writeHead(530, { 'Content-Type': 'text/html' }); res.end('<h1>530: the origin is unreachable</h1>'); return; }
    const headers = { ...req.headers, host, 'cf-connecting-ip': ip };
    delete headers['accept-encoding'];
    if (headers.origin) headers.origin = mapOrigin(headers.origin);
    if (headers.referer) headers.referer = mapReferer(headers.referer);
    const up = http.request({ host: '127.0.0.1', port: target, method: req.method, path: req.url, headers }, (r) => {
      const out = { ...r.headers };
      if (typeof out.location === 'string' && out.location.startsWith(appOrigin)) out.location = own + out.location.slice(appOrigin.length);
      HOST_LOG.push({ at: Date.now(), via: own, method: req.method, path: req.url, status: r.statusCode, headers: r.headers, origin: req.headers.origin ?? null });
      res.writeHead(r.statusCode ?? 502, out);
      r.pipe(res);
    });
    up.on('error', () => { if (!res.headersSent) { res.writeHead(530); res.end(); } });
    req.pipe(up);
  };
  const srv = tls ? https.createServer({ key: readFileSync(join(TLS_DIR, 'key.pem')), cert: readFileSync(join(TLS_DIR, 'cert.pem')) }, handler) : http.createServer(handler);
  srv.on('upgrade', (req, socket, head) => {
    const target = appListenerPort();
    if (!target) { socket.end('HTTP/1.1 530 Unreachable\r\n\r\n'); return; }
    pipeUpgrade(req, socket, head, target, { host, origin: mapOrigin, drop: ['cf-connecting-ip'], add: { 'cf-connecting-ip': ip } });
  });
  await new Promise((r) => srv.listen(port, '127.0.0.1', r));
  const s = { host, engine, origin: own, ip, url: (u) => String(u).replace(/^https:\/\/[^/]+/, own), close: () => srv.close() };
  standIns.set(id, s);
  return s;
}

/** A page on ANOTHER site (localhost vs the 127.0.0.1 App hosts) with one anchor. */
async function startOtherSite() {
  const srv = http.createServer((req, res) => {
    const to = new URL(req.url, 'http://x').searchParams.get('to') ?? '/';
    const esc = to.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><meta charset="utf-8"><title>Mesaj</title><p>Bak bu app'e:</p><a id="go" href="${esc}">link</a>`);
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { origin: `http://localhost:${srv.address().port}`, close: () => srv.close() };
}

// ─── The dashboard server ─────────────────────────────────────────────────────────────────
async function startServer(port, edgeShimPort, { realTunnel = false } = {}) {
  const PATH = ['/usr/bin', '/bin', '/usr/sbin', '/sbin', dirname(process.execPath), join(HOME, '.local', 'bin')].join(':');
  const env = { ...process.env };
  for (const k of ['DREAMCONTEXT_PARENT_PID', 'DREAMCONTEXT_SERVER_PID', 'DREAMCONTEXT_TAB_SESSION', 'DREAMCONTEXT_APP_RUNNER', 'DREAMCONTEXT_VERIFY_REAL_TUNNEL']) delete env[k];
  const srv = track(spawn(process.execPath, [CLI, 'dashboard', '--no-open', '-p', String(port)], {
    cwd: PROJ,
    env: {
      ...env, HOME, PATH, DREAMCONTEXT_DESKTOP: '1', DREAMCONTEXT_MAC_VERIFY_POWER_LOG: POWER_LOG,
      DREAMCONTEXT_MAC_VERIFY_FAKE_TUNNEL: '1', DREAMCONTEXT_EDGE_URL: `http://127.0.0.1:${edgeShimPort}`,
      DREAMCONTEXT_OWNER_KEY_STDIN: '1', ...(realTunnel ? { DREAMCONTEXT_VERIFY_REAL_TUNNEL: '1' } : {}),
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  }), 'server');
  srv.stdin.write(`${OWNER_KEY}\n`);
  srv.on('exit', (code, sig) => console.log(`  [server] exited (code ${code}, signal ${sig})`));
  if (!(await until(async () => (await fetch(`http://127.0.0.1:${port}/`)).ok, 30000, 300))) { srv.kill(); throw new Error('dashboard server did not come up'); }
  return srv;
}
async function stopServer(srv, port) {
  srv.kill('SIGTERM');
  await until(async () => { try { await fetch(`http://127.0.0.1:${port}/`); return false; } catch { return true; } }, 15000);
}

/** A call to the main listener; `owner` adds what the owner's own page sends (key, Origin, same-origin). */
async function api(port, method, path, body, owner = true) {
  const headers = { ...(body ? { 'Content-Type': 'application/json' } : {}) };
  if (owner) Object.assign(headers, { 'x-dreamcontext-owner-key': OWNER_KEY, Origin: `http://127.0.0.1:${port}`, 'Sec-Fetch-Site': 'same-origin' });
  const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: await r.json().catch(() => ({})) };
}

// ─── Reading the scratch Mac store (the verify's own scratch HOME, never the owner's) ────────
const readJson = (p) => { try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; } };
const leaseHosts = () => readJson(join(MAC_DIR, 'lease.json'))?.hosts ?? [];
const edgeSlug = () => {
  for (const f of existsSync(MAC_DIR) ? readdirSync(MAC_DIR) : []) {
    const j = f.endsWith('.json') ? readJson(join(MAC_DIR, f)) : null;
    if (j && typeof j.slug === 'string' && /^[a-z2-7]{10}$/.test(j.slug)) return j.slug;
  }
  return null;
};
function hostRecord(appHash) {
  const dir = join(MAC_DIR, 'app-hosts');
  for (const f of existsSync(dir) ? readdirSync(dir) : []) {
    const j = readJson(join(dir, f));
    if (j?.appHash === appHash) return j;
  }
  return null;
}

/** The chain of a live ticket (`?i=`) of an App, from the store. */
function ticketChain(appHash, ticket) {
  const id = crypto.createHash('sha256').update(ticket ?? '').digest('hex');
  return hostRecord(appHash)?.tickets?.find((t) => t.idSha256 === id)?.chain ?? null;
}
/** The home token (`<chain>.<mac>`) in an installed App's URL, or null. */
const homeTokenIn = (u) => /\?h=([A-Za-z0-9_-]{12}\.[A-Za-z0-9_-]{43})$/.exec(u ?? '')?.[1] ?? null;
/** The base host's rule while the phone can come in: the phone listener on loopback. */
const PHONE_RULE = /^http:\/\/127\.0\.0\.1:\d+$/;
/** The service the lease's cloudflared config routes `host` to, or null when it has no rule. */
function leaseRule(host) {
  try {
    const lines = readFileSync(join(MAC_DIR, 'cloudflared-lease.yml'), 'utf8').split('\n').map((l) => l.trim());
    const at = lines.indexOf(`- hostname: ${host}`);
    return at < 0 ? null : /^service: (.+)$/.exec(lines[at + 1] ?? '')?.[1] ?? null;
  } catch { return null; }
}

// ─── Browser helpers ──────────────────────────────────────────────────────────────────────
const STANDALONE = () => {
  Object.defineProperty(Navigator.prototype, 'standalone', { get: () => true, configurable: true });
  const mm = window.matchMedia.bind(window);
  window.matchMedia = (q) => (/display-mode:\s*standalone/.test(q) ? { matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false } : mm(q));
};
const SHELL = `window.__TAURI_INTERNALS__ = { invoke: async (cmd) => (cmd === 'owner_key' ? ${JSON.stringify(OWNER_KEY)} : cmd === 'confirm_dialog' ? true : null), transformCallback: () => 0, metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } } }; window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };`;

/** Console errors and crashes of every page; `quiet` covers a deliberate refusal (App code probing the gate). */
const watchers = [];
function watch(page, tag) {
  const w = { tag, errors: [], quiet: false };
  page.on('console', (m) => {
    if (m.type() !== 'error' || w.quiet) return;
    const t = m.text();
    // A failed resource is the gate's or the off page's deliberate status (401/403/421/503/530), judged by its own check.
    if (/Failed to load resource|status of (40[13]|421|429|503|530)|530/.test(t)) return;
    w.errors.push(`${tag}: ${t.slice(0, 220)}`);
  });
  page.on('pageerror', (e) => { if (!w.quiet) w.errors.push(`${tag} pageerror: ${String(e).slice(0, 220)}`); });
  watchers.push(w);
  return w;
}
async function quietly(w, fn) { w.quiet = true; try { return await fn(); } finally { await sleep(300); w.quiet = false; } }

const bodyText = (p) => p.locator('body').innerText().catch(() => '');
const isOff = async (p) => (await bodyText(p)).includes('Bu app şu an açılamıyor');
const isOpenOnce = async (p) => (await bodyText(p)).includes('Bu cihazda bu app henüz açılmadı');
const isPassword = async (p) => (await p.locator('input#p[type=password]').count()) > 0;
// Never waits for #title: a page without it (the off page) would hold innerText() for Playwright's
// 30 s default, spending a whole until() budget on one try (measured in run 7).
const appTitle = async (p, app) => {
  const t = p.locator('#title');
  return (await t.count()) > 0 && (await t.first().innerText({ timeout: 2000 }).catch(() => '')) === app.name;
};
async function openApp(p, app, ms = 15000) { return until(async () => (await appTitle(p, app)) && new URL(p.url()).pathname === '/', ms); }

/** D19 Z3: App code on `/` sees no door credential (ticket, home token, link) in history, activation or referrer. */
async function doorIsolated(p, label) {
  const probe = await p.evaluate(() => window.__probe ?? null).catch(() => null);
  const urls = probe ? [...(probe.entries ?? []), probe.from ?? '', probe.referrer ?? '', probe.href] : [];
  const leak = urls.filter((u) => /[?&][ih]=|\/k\/|[?&]link=/.test(u));
  report.check(`3 door isolation (${label}): no ?i=, no ?h= and no /k/ in navigation.entries(), activation.from or document.referrer${probe && !probe.hasNav ? ' (no Navigation API here: referrer and href only)' : ''}`,
    !!probe && leak.length === 0, JSON.stringify({ probe, leak }));
}
async function wsOpen(p) { return p.evaluate(() => window.__ws()).catch((e) => String(e)); }
async function wsClosed(p) { return p.evaluate(() => window.__wsClosed === true).catch(() => true); }

function sessionsOf(appHash) { return hostRecord(appHash)?.sessions ?? []; }
// Every cookie the context holds for that host (cookies ignore ports). Not ctx.cookies(url):
// Playwright drops Secure cookies for an http URL on 127.0.0.1 (measured), so the __Host- session never came back.
const cookieHeader = async (ctx, url) => (await ctx.cookies()).filter((c) => c.domain === new URL(url).hostname).map((c) => `${c.name}=${c.value}`).join('; ');
/** A request with exactly these headers: Node's fetch() always sends Sec-Fetch-Mode: cors (measured), so it cannot stand in for a navigation. */
function rawGet(url, headers) {
  return new Promise((resolve) => {
    const u = new URL(url);
    const rq = http.request({ host: u.hostname, port: u.port, path: u.pathname + u.search, method: 'GET', headers }, (r) => { r.resume(); resolve({ status: r.statusCode, location: r.headers.location ?? null }); });
    rq.on('error', (e) => resolve({ status: 0, location: String(e) }));
    rq.end();
  });
}

// ─── The dashboard pages ──────────────────────────────────────────────────────────────────
async function dismiss(page) {
  for (let i = 0; i < 3; i++) {
    const g = page.getByRole('button', { name: 'Got it' });
    if (await g.isVisible().catch(() => false)) { await g.click(); await page.waitForTimeout(300); continue; }
    const x = page.locator('.announcements-modal-close');
    if (!(await x.count())) break;
    await x.first().click().catch(() => {});
    await page.waitForTimeout(300);
  }
}
async function gotoApps(page) {
  const tab = page.getByTestId('ns-tab-apps');
  if (await tab.isVisible().catch(() => false)) { await tab.click(); return; }
  const more = page.getByTestId('ns-tab-more');
  if (await more.isVisible().catch(() => false)) { await more.click(); await page.getByRole('menuitem', { name: /^(Apps|Uygulamalar)/ }).first().click({ timeout: 10000 }); return; }
  // The glass phone (pwa-liquid-glass): its tab bar's Apps tab, the list [data-testid=pg-apps].
  if (await page.evaluate(() => !!document.body.dataset.phoneGlass).catch(() => false)) {
    await page.getByTestId('pg-tab-apps').click({ timeout: 10000 });
    await page.locator('[data-testid="pg-apps"]').waitFor({ state: 'visible', timeout: 10000 });
    return;
  }
  // The old phone's bottom bar: More → Apps.
  await page.getByTestId('ns-rail-more').click({ timeout: 10000 });
  await page.getByTestId('ns-more-apps').click({ timeout: 10000 });
}
async function foldChat(page) {
  for (let i = 0; i < 3 && (await page.locator('.agent-surface.expanded').count()); i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(400); }
}

/** The share sheet of `app` on the Mac window, shot at 1440 and 820. */
async function sheetShots(browser, base, app, name, opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 950 } });
  await ctx.addInitScript(SHELL);
  const page = await ctx.newPage();
  watch(page, `sheet-${name}`);
  try {
    await page.goto(`${base}/?vault=proj`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2500);
    await dismiss(page);
    await foldChat(page);
    await gotoApps(page);
    await page.locator('.app-tile').filter({ hasText: app.name }).first().locator('.app-tile__open').click({ timeout: 15000 });
    await page.locator('[data-testid="live-share-app"]').last().click({ timeout: 10000 });
    await page.locator('.share-sheet').last().waitFor({ state: 'visible', timeout: 10000 });
    // The link's notice line sits under the link, so it shows once the link is open (a quick tunnel takes 20-40 s).
    if (opts.notice) await page.locator('.share-sheet [data-testid^="live-share-notice-"]').last().waitFor({ state: 'visible', timeout: 90000 }).catch(() => {});
    await page.waitForTimeout(600);
    for (const [w, h] of [[1440, 950], [820, 1000]]) {
      await page.setViewportSize({ width: w, height: h });
      await page.waitForTimeout(400);
      await page.screenshot({ path: join(SHOTS, `sheet-${name}-${w}.png`) });
    }
    // Awaited here: a bare `return promise` lets the finally close the page first, and the text came back ''.
    return await page.locator('.share-sheet').last().innerText().catch(() => '');
  } catch (e) {
    report.check(`10 the share sheet (${name}) opened for its screenshots`, false, String(e).split('\n')[0]);
    return '';
  } finally {
    await ctx.close().catch(() => {});
  }
}

// ─── main ─────────────────────────────────────────────────────────────────────────────────
async function main() {
  const { chromium, webkit, devices } = await import('playwright');
  const n22 = node22();
  console.log(`scratch: ${SCRATCH}\nshots: ${SHOTS}`);
  const haveCloudflared = setupScratch();
  const cf = await startFakeCf(n22);
  const edge = await startEdge(n22, cf.port);
  const shimCtx = { down: false };
  const shim = await startEdgeShim(edge.port, shimCtx);
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  let server = await startServer(port, shim.port);
  const tun = await startPhoneStandIn(port);
  const other = await startOtherSite();
  // A Turkish phone is Turkish in every request: a context's locale does not reach the service worker's
  // own script fetch, the browser's language does.
  const chrome = await chromium.launch({ args: ['--lang=tr-TR', '--accept-lang=tr-TR'] });
  const wk = await webkit.launch();
  const PHONE = { ...devices['iPhone 13'], locale: 'tr-TR', userAgent: devices['Pixel 7'].userAgent };          // Chromium "Android" phone at 390
  const IPHONE = { ...devices['iPhone 13'], locale: 'tr-TR', ignoreHTTPSErrors: true };                                                   // WebKit iPhone (Safari's own UA)
  const DESK = { locale: 'tr-TR', viewport: { width: 1440, height: 950 } };
  const apps = (await api(port, 'GET', '/api/apps?vault=proj', null)).json;
  const rows = apps.apps ?? apps;
  const hashOf = (app) => (Array.isArray(rows) ? rows : []).find((a) => a.slug === app.slug)?.hash;
  const hashA = hashOf(APP_A);
  const hashB = hashOf(APP_B);
  const hashC = hashOf(APP_C);
  report.check('setup: the three scratch Apps are registered', !!hashA && !!hashB && !!hashC, JSON.stringify(apps).slice(0, 300));

  try {
    // ── 1: the owner opens App A from the phone surface ────────────────────────────────────
    step('1: Telefonda aç from the paired phone; install page; manifest; standalone launches');
    const reg = await api(port, 'POST', '/api/handsfree/mac/address', {});
    report.check('the Mac registers its fixed address', reg.status === 200 && /^[a-z2-7]{10}$/.test(reg.json.slug ?? ''), JSON.stringify(reg).slice(0, 300));
    const slug = reg.json.slug ?? edgeSlug();
    const start = await api(port, 'POST', '/api/handsfree/mac/start', {});
    report.check('hands-free starts on the lease', start.status === 200 && await until(async () => (await api(port, 'GET', '/api/handsfree/mac/status', null, false)).json.phase === 'on', 30000), JSON.stringify(start).slice(0, 300));
    const qr = (await api(port, 'POST', '/api/handsfree/mac/qr', {})).json.url;
    const phoneCtx = await chrome.newContext(PHONE);
    const phone = await phoneCtx.newPage();
    const wPhone = watch(phone, 'phone');
    await until(async () => tun.st.target !== null, 8000);
    await phone.goto(tun.local(qr), { waitUntil: 'domcontentloaded' });
    report.check('the phone pairs by the QR (a kept device)', await until(async () => !phone.url().includes('/login'), 20000)
      && await until(async () => ((await api(port, 'GET', '/api/handsfree/mac/devices', null)).json.devices ?? []).some((d) => d.kept), 10000), phone.url());
    await phone.waitForTimeout(2000);
    await dismiss(phone);
    // The open route answers https://<host>/__share/install?i=…: the phone reaches that host through its stand-in.
    let hostA = null;
    await phone.route('**/api/handsfree/apps/*/open', async (route) => {
      const r = await route.fetch();
      const j = await r.json().catch(() => ({}));
      if (typeof j.url === 'string') {
        hostA = new URL(j.url).host;
        j.url = (await standInFor(hostA, 'chromium')).url(j.url);
      }
      await route.fulfill({ response: r, json: j });
    });
    let installOwnerHref = null;
    try {
      await gotoApps(phone);
      const tile = phone.locator('.app-tile').filter({ hasText: APP_A.name }).first();
      await tile.waitFor({ state: 'visible', timeout: 15000 });
      report.check('1 the phone App card offers "Telefonda aç"', (await tile.locator('[data-testid="app-phone-open"]').count()) === 1);
      await phone.screenshot({ path: join(SHOTS, 'phone-app-card-390.png') });
      await tile.locator('[data-testid="app-phone-open"]').click();
      report.check('1 Telefonda aç lands on the App host\'s install page with ?i= (owner-open → owner session → install ticket)',
        await until(async () => /\/__share\/install\?i=/.test(phone.url()) && (await phone.locator('#use').count()) === 1, 20000), `${phone.url()} | ${(await bodyText(phone)).slice(0, 200)}`);
      installOwnerHref = phone.url();
    } catch (e) { report.check('1 the phone reached Telefonda aç', false, String(e).split('\n')[0]); }
    const keyA = hostA ? hostA.split('.')[0].split('-')[1] : null;
    report.check('1 the App host is <slug>-<key>.dreamcontext.app and live at the edge', !!hostA && hostA === `${slug}-${keyA}.${ZONE}` && leaseHosts().includes(hostA), JSON.stringify({ hostA, hosts: leaseHosts() }));
    const sA = hostA ? await standInFor(hostA, 'chromium') : null;
    const sAw = hostA ? await standInFor(hostA, 'webkit') : null;
    await phone.screenshot({ path: join(SHOTS, 'install-owner-390.png') });
    // The manifest (fetched like the browser does: no cookie needed, the ticket rides the URL).
    let startUrl = null;
    if (sA && installOwnerHref) {
      const href = await phone.locator('link[rel="manifest"]').getAttribute('href').catch(() => null);
      const man = href ? await (await fetch(`${sA.origin}${href}`)).json().catch(() => null) : null;
      startUrl = man?.start_url ?? null;
      // The home token, never the page's ticket: that one is single-use and gone by a later launch (92353b3cc).
      const home = homeTokenIn(startUrl);
      report.check('1 manifest: the App\'s name, start_url /__share/install?h=<home token>, scope /, display standalone, icons with the same ?h=',
        man?.name === APP_A.name && !!home && startUrl === `/__share/install?h=${home}` && man.scope === '/' && man.display === 'standalone'
        && Array.isArray(man.icons) && man.icons.length >= 2 && man.icons.every((i) => homeTokenIn(i.src) === home), JSON.stringify(man));
      const icon = man?.icons?.[0] ? await fetch(`${sA.origin}${man.icons[0].src}`) : null;
      report.check('1 the icon answers a PNG', icon?.status === 200 && /image\/png/.test(icon.headers.get('content-type') ?? ''), String(icon?.status));
      const ticket = new URL(installOwnerHref).searchParams.get('i');
      const chainOfTicket = ticketChain(hashA, ticket);
      report.check('1 the install page\'s ticket and the manifest\'s home token name the same device chain, and the ticket is not in the manifest',
        !!chainOfTicket && home?.split('.')[0] === chainOfTicket && !JSON.stringify(man).includes(ticket), JSON.stringify({ chainOfTicket, home }));
      // "Şimdi kullan" (branch 3): strip, then the App.
      await phone.locator('#use').click();
      report.check('1 "Şimdi kullan" opens the App', await openApp(phone, APP_A), phone.url());
      await doorIsolated(phone, 'after an owner open');
    }
    // A standalone-emulated launch with the ticket (the installed App's own jar).
    const ownerAppCtx = await chrome.newContext(PHONE);
    await ownerAppCtx.addInitScript(STANDALONE);
    let ownerApp = await ownerAppCtx.newPage();
    watch(ownerApp, 'owner-app');
    if (sA && startUrl) {
      await ownerApp.goto(`${sA.origin}${startUrl}`, { waitUntil: 'domcontentloaded' });
      report.check('1 the standalone launch with the ticket gets its own session and opens the App', await openApp(ownerApp, APP_A, 20000), `${ownerApp.url()} | ${(await bodyText(ownerApp)).slice(0, 200)}`);
      await doorIsolated(ownerApp, 'after a Home Screen launch');
      const owners = sessionsOf(hashA).filter((s) => s.kind === 'owner');
      report.check('1 one owner chain, two sibling sessions (the phone\'s browser + the installed App)', owners.length === 2 && new Set(owners.map((s) => s.chain)).size === 1, JSON.stringify(owners.map((s) => ({ c: s.chain, i: s.installed }))));
      for (const [label, url] of [['manifest start_url', startUrl], ['page-URL', new URL(installOwnerHref).pathname + new URL(installOwnerHref).search]]) {
        const p = await ownerAppCtx.newPage();
        watch(p, `owner-relaunch-${label}`);
        await p.goto(`${sA.origin}${url}`, { waitUntil: 'domcontentloaded' });
        report.check(`1 a later launch (${label} form) opens the App: no install page, no open-once page`, await openApp(p, APP_A) && !(await isOpenOnce(p)) && (await p.locator('#use, form[data-auto]').count()) === 0, p.url());
        await p.close();
      }
      report.skip('1 Home Screen install on a real iPhone (which URL iOS launches, the jar)', 'real iOS behaviour: criterion 9 after go-live; here the standalone launch is emulated');
    }
    await phoneCtx.close();

    // ── 2: a guest: link + password + install + a second jar ──────────────────────────────────
    step('2: the guest link, the password once, the install, a link tapped on another site');
    const openA = await api(port, 'POST', '/api/shares', { kind: 'app', vault: 'proj', slug: APP_A.slug, password: PASSWORD });
    const shareA = openA.json.id;
    report.check('2 the App share opens as a fixed link', [200, 201].includes(openA.status) && openA.json.fixed === true
      && await until(async () => ((await api(port, 'GET', '/api/shares', null)).json.shares ?? []).some((s) => s.id === shareA && s.state === 'open'), 15000), JSON.stringify(openA).slice(0, 300));
    const linkA = (await api(port, 'POST', `/api/shares/${shareA}/reveal`, {})).json.link;
    report.check('2 the link is https://<slug>-<key>.dreamcontext.app/k/<token>', new RegExp(`^https://${hostA?.replace(/\./g, '\\.')}/k/[A-Za-z0-9_-]{43}$`).test(linkA ?? ''), linkA);
    const guestCtx = await chrome.newContext({ ...PHONE });
    const guest = await guestCtx.newPage();
    const wGuest = watch(guest, 'guest');
    await guest.goto(sA.url(linkA), { waitUntil: 'domcontentloaded' });
    report.check('2 the link shows the password page, its URL keeps /k/<token>', await isPassword(guest) && guest.url().includes('/k/'), guest.url());
    await guest.fill('#p', 'wrong-password');
    await guest.locator('form button[type=submit]').click();
    report.check('2/4 a wrong password comes back to /k/<token> with its error', await until(async () => guest.url().includes('/k/') && (await bodyText(guest)).includes('Şifre yanlış'), 10000), guest.url());
    await guest.fill('#p', PASSWORD);
    await guest.locator('form button[type=submit]').click();
    report.check('2 the right password → the install page (mobile), ?i= kept while it shows', await until(async () => /\/__share\/install\?i=/.test(guest.url()) && (await guest.locator('#use').count()) === 1, 10000), guest.url());
    await guest.screenshot({ path: join(SHOTS, 'install-guest-390.png') });
    const gHref = await guest.locator('link[rel="manifest"]').getAttribute('href').catch(() => null);
    const gMan = gHref ? await (await fetch(`${sA.origin}${gHref}`)).json().catch(() => null) : null;
    await guest.locator('#use').click();
    report.check('2 "Şimdi kullan" opens the App', await openApp(guest, APP_A), guest.url());
    await doorIsolated(guest, 'after "Şimdi kullan", install page in page-URL mode');
    const gAppCtx = await chrome.newContext(PHONE);
    await gAppCtx.addInitScript(STANDALONE);
    let gApp = await gAppCtx.newPage();
    watch(gApp, 'guest-app');
    await gApp.goto(`${sA.origin}${gMan?.start_url ?? '/'}`, { waitUntil: 'domcontentloaded' });
    report.check('2 the installed App (a second jar) opens with no password', await openApp(gApp, APP_A, 20000) && !(await isPassword(gApp)), gApp.url());
    // The link tapped on another site (localhost vs 127.0.0.1): the Lax cookie rides, no password, one chain.
    await guest.goto(`${other.origin}/?to=${encodeURIComponent(sA.url(linkA))}`, { waitUntil: 'domcontentloaded' });
    await guest.locator('#go').click();
    await until(async () => !guest.url().startsWith(other.origin), 10000);
    report.check('2 the link from another site: no password page (mobile → install page with a fresh ticket)', await until(async () => /\/__share\/install\?i=/.test(guest.url()), 10000) && !(await isPassword(guest)), guest.url());
    const guestChains = new Set(sessionsOf(hashA).filter((s) => s.kind === 'guest').map((s) => s.chain));
    report.check('2 still ONE guest chain for that device (both jars, the link again)', guestChains.size === 1, JSON.stringify([...guestChains]));
    const listed = ((await api(port, 'GET', '/api/shares', null)).json.shares ?? []).find((s) => s.id === shareA);
    report.check('2 the sheet lists at most one device for it', Array.isArray(listed?.guests) && listed.guests.length <= 1, JSON.stringify(listed?.guests));
    // Branch 3 in standalone (Android shares Chrome's jar): the script goes to / without posting.
    const bHref = guest.url();
    const b3 = await guestCtx.newPage();
    watch(b3, 'guest-b3');
    await b3.addInitScript(STANDALONE);
    await b3.goto(bHref, { waitUntil: 'domcontentloaded' });
    report.check('3 a branch-3 standalone launch goes straight to the App', await openApp(b3, APP_A), b3.url());
    await doorIsolated(b3, 'after a branch-3 Android standalone launch');
    await b3.close();
    await guest.goto(`${sA.origin}/`, { waitUntil: 'domcontentloaded' });
    await openApp(guest, APP_A);
    // A desktop password bounce (1440): `/k/` → password → `/`.
    const deskCtx = await chrome.newContext(DESK);
    const desk = await deskCtx.newPage();
    watch(desk, 'desk-guest');
    await desk.goto(sA.url(linkA), { waitUntil: 'domcontentloaded' });
    await desk.fill('#p', PASSWORD).catch(() => {});
    await desk.locator('form button[type=submit]').click().catch(() => {});
    report.check('3 a desktop guest lands on the App after the password', await openApp(desk, APP_A), desk.url());
    await doorIsolated(desk, 'after a desktop password bounce');

    // ── 4: the hand-off (Safari's own UA, in-app UAs) ─────────────────────────────────────────
    step('4: hand-off: door URLs keep their credential while they show; a fresh context reaches the same page');
    const handoffs = [
      { label: 'WebKit, Safari\'s own User-Agent', engine: wk, opts: IPHONE, s: sAw, lead: null },
      { label: 'WebKit, iOS Instagram in-app', engine: wk, opts: { ...IPHONE, userAgent: `${IPHONE.userAgent} Instagram 300.0.0.0` }, s: sAw, lead: "Safari'de aç" },
      { label: 'Chromium, Android in-app WebView', engine: chrome, opts: { ...PHONE, userAgent: devices['Pixel 7'].userAgent.replace('Mobile', 'Mobile; wv) Instagram 300.0.0.0 (x') }, s: sA, lead: "Chrome'da aç" },
    ];
    let wkGuest = null;
    for (const h of handoffs) {
      const ctx = await h.engine.newContext(h.opts);
      const p = await ctx.newPage();
      watch(p, `handoff-${h.label}`);
      const fresh = async (url, want) => {
        const c2 = await h.engine.newContext(h.opts);
        const p2 = await c2.newPage();
        watch(p2, `handoff-fresh-${h.label}`);
        await p2.goto(url, { waitUntil: 'domcontentloaded' });
        await p2.waitForTimeout(500);
        const ok = want === 'password' ? await isPassword(p2) : (await p2.locator('form[data-auto], #use').count()) > 0;
        const bad = await isOpenOnce(p2) || (await bodyText(p2)).includes('kapalı');
        await c2.close();
        return ok && !bad;
      };
      await p.goto(h.s.url(linkA), { waitUntil: 'domcontentloaded' });
      report.check(`4 ${h.label}: the password page keeps /k/<token> in location.href`, await isPassword(p) && p.url().includes('/k/'), p.url());
      if (h.lead) report.check(`4 ${h.label}: "${h.lead}" leads`, (await p.locator('main > p.lead, main p.lead').first().innerText().catch(() => '')).includes(h.lead) || (await bodyText(p)).split('\n').slice(0, 3).join(' ').includes(h.lead), (await bodyText(p)).slice(0, 200));
      report.check(`4 ${h.label}: the same URL in a fresh context reaches the password page`, await fresh(p.url(), 'password'));
      await p.fill('#p', 'wrong-password');
      await p.locator('form button[type=submit]').click();
      await until(async () => (await bodyText(p)).includes('Şifre yanlış'), 10000);
      report.check(`4 ${h.label}: after a wrong password the URL still holds /k/<token>, and a fresh context reaches the password page`, p.url().includes('/k/') && await fresh(p.url(), 'password'), p.url());
      await p.fill('#p', PASSWORD);
      await p.locator('form button[type=submit]').click();
      await until(async () => /\/__share\/install\?i=/.test(p.url()), 10000);
      report.check(`4 ${h.label}: the install page keeps ?i= and a fresh context reaches the install page (never closed/open-once)`, /\/__share\/install\?i=/.test(p.url()) && await fresh(p.url(), 'install'), p.url());
      if (h.engine === wk && !h.lead) { wkGuest = { ctx, p }; await p.screenshot({ path: join(SHOTS, 'install-guest-webkit-390.png') }); } else await ctx.close();
    }

    // ── 5: App code against the gate ───────────────────────────────────────────────────────
    step('5: App code: fetch of the door, window.open of a door page, its own service worker');
    const tokenA = new URL(linkA).pathname;
    const appProbes = async (p, w, label) => {
      const r = await quietly(w, () => p.evaluate(async (path) => {
        const out = {};
        try { out.k = (await fetch(path)).status; } catch (e) { out.k = String(e); }
        try { out.install = (await fetch('/__share/install')).status; } catch (e) { out.install = String(e); }
        const win = window.open('/__share/off', '_blank');
        await new Promise((r2) => setTimeout(r2, 2000));
        out.handle = !win || win.closed ? 'none' : (() => { try { return win.location.href; } catch (e) { return 'blocked'; } })();
        try { win?.close(); } catch { /* gone */ }
        try { await navigator.serviceWorker.register('/app-sw.js', { scope: '/' }); out.sw = 'registered'; } catch (e) { out.sw = 'refused'; }
        return out;
      }, tokenA)).catch((e) => ({ error: String(e) }));
      report.check(`5 ${label}: fetch('/k/<token>') and fetch('/__share/install') with a guest session = 403`, r.k === 403 && r.install === 403, JSON.stringify(r));
      report.check(`5 ${label}: window.open of a door page gets no handle (COOP)`, r.handle === 'none', JSON.stringify(r));
      report.check(`5 ${label}: the App's own service worker fails to register`, r.sw === 'refused', JSON.stringify(r));
    };
    await appProbes(guest, wGuest, 'Chromium');
    for (const pg of guestCtx.pages()) if (pg !== guest) await pg.close().catch(() => {});
    if (wkGuest) {
      await wkGuest.p.goto(`${sAw.origin}/`, { waitUntil: 'domcontentloaded' });
      if (await openApp(wkGuest.p, APP_A)) await appProbes(wkGuest.p, watchers.at(-1), 'WebKit');
      else report.check('5 WebKit guest reached the App', false, wkGuest.p.url());
      await wkGuest.ctx.close();
    }
    // App B (its own origin, same site before the PSL entry) fetching App A with credentials.
    const openB = await api(port, 'POST', '/api/shares', { kind: 'app', vault: 'proj', slug: APP_B.slug, password: null });
    const shareB = openB.json.id;
    await until(async () => ((await api(port, 'GET', '/api/shares', null)).json.shares ?? []).some((s) => s.id === shareB && s.state === 'open'), 15000);
    const linkB = (await api(port, 'POST', `/api/shares/${shareB}/reveal`, {})).json.link;
    const hostB = linkB ? new URL(linkB).host : null;
    if (hostB) {
      const sB = await standInFor(hostB, 'chromium');
      const xCtx = await chrome.newContext(DESK);
      const pb = await xCtx.newPage();
      const wB = watch(pb, 'app-b');
      await pb.goto(sB.url(linkB), { waitUntil: 'domcontentloaded' });
      report.check('5 App B opens on its own origin', await openApp(pb, APP_B), pb.url());
      // A's session lands in the same jar (cookies ignore ports): the request from B carries it.
      const pa = await xCtx.newPage();
      watch(pa, 'app-a-in-b-jar');
      await pa.goto(sA.url(linkA), { waitUntil: 'domcontentloaded' });
      await pa.fill('#p', PASSWORD).catch(() => {});
      await pa.locator('form button[type=submit]').click().catch(() => {});
      await openApp(pa, APP_A);
      const before = HOST_LOG.length;
      const res = await quietly(wB, () => pb.evaluate(async (u) => { try { const r = await fetch(u, { credentials: 'include' }); return `read ${r.status} ${await r.text()}`; } catch (e) { return 'refused'; } }, `${sA.origin}/api/cors`));
      const seen = HOST_LOG.slice(before).find((e) => e.path === '/api/cors' && e.via === sA.origin);
      report.check('5 App B fetching App A with credentials: refused (403 at the gate, no Access-Control-* header)',
        res === 'refused' && (!seen || (seen.status === 403 && !Object.keys(seen.headers).some((k) => k.startsWith('access-control-')))), JSON.stringify({ res, seen: seen && { s: seen.status, h: Object.keys(seen.headers) } }));
      const aCookie = await cookieHeader(xCtx, sA.origin);
      const raw = await fetch(`${sA.origin}/api/cors`, { headers: { Cookie: aCookie, Origin: sB.origin, 'Sec-Fetch-Site': 'same-site', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' } });
      report.check('5 …the same request with A\'s live cookie, from B\'s origin: 403, no Access-Control-Allow-*', raw.status === 403 && ![...raw.headers.keys()].some((k) => k.startsWith('access-control-')), `${raw.status} ${[...raw.headers.keys()]}`);
      const own = await fetch(`${sA.origin}/api/cors`, { headers: { Cookie: aCookie, Origin: sA.origin, 'Sec-Fetch-Site': 'same-origin' } });
      report.check('5 …from A\'s own origin it is read, and the echoed Access-Control-* headers never leave', own.status === 200 && ![...own.headers.keys()].some((k) => k.startsWith('access-control-')), `${own.status} ${[...own.headers.keys()]}`);
      await xCtx.close();
    } else report.check('5 App B\'s fixed link opened', false, JSON.stringify(openB).slice(0, 300));
    // Every dashboard path on an App host is refused (no session: the closed page; with one: never the dashboard).
    const ownerCookie = await cookieHeader(ownerAppCtx, sA.origin);
    for (const path of ['/api/vaults', '/api/shares', '/api/handsfree/mac/status', '/api/apps', '/api/handsfree/mac/devices']) {
      const anon = await fetch(`${sA.origin}${path}`, { headers: { 'Sec-Fetch-Site': 'same-origin' } });
      const signed = await fetch(`${sA.origin}${path}`, { headers: { Cookie: ownerCookie, 'Sec-Fetch-Site': 'same-origin' } });
      const st = await signed.text();
      report.check(`5 ${path} on the App host: refused without a session (${anon.status}); with one it is the App's own 404, never the dashboard (${signed.status})`,
        [401, 403, 421].includes(anon.status) && !/"(vaults|shares|phase|devices|apps)"\s*:/.test(st), st.slice(0, 160));
    }
    const lp = appListenerPort();
    if (lp) {
      const noCf = await fetch(`http://127.0.0.1:${lp}/`, { headers: { Host: hostA } }).catch(() => null);
      report.check('5 the App host listener without cf-connecting-ip: 421', noCf?.status === 421, String(noCf?.status));
      const dashHost = await new Promise((resolve) => {
        const rq = http.request({ host: '127.0.0.1', port: lp, path: '/api/vaults', headers: { Host: `127.0.0.1:${port}`, 'cf-connecting-ip': '203.0.113.99' } }, (r) => { r.resume(); resolve(r.statusCode); });
        rq.on('error', () => resolve(null)); rq.end();
      });
      report.check('5 the dashboard\'s own Host on the App host listener: 421', dashHost === 421, String(dashHost));
    }

    // ── 7: G8 headers ─────────────────────────────────────────────────────────────────────
    step('7: G8: nothing an App host answers is cacheable by Cloudflare');
    for (const f of ['doc-none.pdf', 'doc-public.pdf', 'doc-cdn.pdf']) {
      const r = await fetch(`${sA.origin}/${f}`, { headers: { Cookie: ownerCookie, 'Sec-Fetch-Site': 'same-origin' } });
      report.check(`7 /${f}: Cache-Control private, no-store; no CDN-Cache-Control`, r.status === 200 && r.headers.get('cache-control') === 'private, no-store'
        && !r.headers.has('cdn-cache-control') && !r.headers.has('cloudflare-cdn-cache-control'), `${r.status} ${r.headers.get('cache-control')} ${r.headers.get('cdn-cache-control')}`);
    }
    const idx = await fetch(`${sA.origin}/`, { headers: { Cookie: ownerCookie, 'Sec-Fetch-Site': 'same-origin' } });
    const csp = idx.headers.get('content-security-policy') ?? '';
    report.check('7 the App\'s own COOP is dropped; its CSP stays beside frame-ancestors \'self\'', !idx.headers.has('cross-origin-opener-policy') && /frame-ancestors 'self'/.test(csp) && /connect-src 'self'/.test(csp), `${csp} | coop ${idx.headers.get('cross-origin-opener-policy')}`);

    // ── 6: lifecycle ──────────────────────────────────────────────────────────────────────
    step('6: lifecycle: Return, close, reopen, Stop/Start, renew, Çıkar');
    const baseHost = `${slug}.${ZONE}`;
    const ruleBefore = leaseRule(baseHost);
    await api(port, 'POST', '/api/handsfree/mac/stop', {});
    report.check('6 Return: hands-free off', await until(async () => (await api(port, 'GET', '/api/handsfree/mac/status', null, false)).json.phase === 'off', 15000));
    // D5 (session.ts stop): Return ends the run, never a paired phone's link. The way in closes when the
    // last kept phone is signed out, checked after the restart below.
    await sleep(1500);
    const afterStop = (await api(port, 'GET', '/api/handsfree/mac/status', null)).json;
    report.check('6 Return: the paired phone keeps its address (same rule, link up) and the App host stayed',
      PHONE_RULE.test(ruleBefore ?? '') && leaseRule(baseHost) === ruleBefore && afterStop.phone?.phase === 'up' && leaseHosts().includes(baseHost) && leaseHosts().includes(hostA),
      JSON.stringify({ ruleBefore, ruleAfter: leaseRule(baseHost), phone: afterStop.phone, hosts: leaseHosts() }));
    ownerApp = await ownerAppCtx.newPage();
    watch(ownerApp, 'owner-app-after-return');
    await ownerApp.goto(`${sA.origin}/`, { waitUntil: 'domcontentloaded' });
    const afterReturn = await openApp(ownerApp, APP_A, 20000);
    if (!afterReturn) report.note('(if this is a 421: the known bug "App host never comes up with hands-free off", the lead fixes it with keeper.routedHosts())');
    report.check('6 after the Return the owner\'s installed App still opens', afterReturn, `${ownerApp.url()} | ${(await bodyText(ownerApp)).slice(0, 120)}`);
    await sleep(6000);
    const hello = await ownerApp.evaluate(async () => (await fetch('/api/hello')).json()).catch(() => null);
    report.check('6 its backend is still up after the Return (ten minutes shortened to 6 s past the 5 s sweep)', hello?.hello === APP_A.name, JSON.stringify(hello));
    report.skip('6 "ten minutes later"', 'shortened: the check above runs past one idle sweep (5 s), not ten minutes');

    // Close: the guest's socket is cut, the owner's stays; the guest's launch shows the off page.
    gApp = await gAppCtx.newPage();
    watch(gApp, 'guest-app-2');
    await gApp.goto(`${sA.origin}/`, { waitUntil: 'domcontentloaded' });
    await openApp(gApp, APP_A);
    report.check('6 both WebSockets open (owner, guest)', (await wsOpen(ownerApp)) === 'open' && (await wsOpen(gApp)) === 'open');
    await api(port, 'POST', `/api/shares/${shareA}/close`, {});
    report.check('6 close: the guest\'s WebSocket is cut within ~1 s', await until(() => wsClosed(gApp), 1500, 100));
    report.check('6 close: the owner\'s WebSocket stays', !(await wsClosed(ownerApp)));
    const gLaunch = await gAppCtx.newPage();
    watch(gLaunch, 'guest-launch-closed');
    await gLaunch.goto(`${sA.origin}/`, { waitUntil: 'domcontentloaded' });
    report.check('6 close: the guest\'s standalone launch shows the off page, not open-once', await isOff(gLaunch) && !(await isOpenOnce(gLaunch)), (await bodyText(gLaunch)).slice(0, 160));
    await gLaunch.screenshot({ path: join(SHOTS, 'off-page-390.png') });
    await gLaunch.close();
    await sheetShots(chrome, base, APP_A, 'closed');
    // A paused /k/<token> → /__share/off (token-free).
    await guest.goto(sA.url(linkA), { waitUntil: 'domcontentloaded' });
    report.check('6 a paused /k/<token> redirects to /__share/off', await until(async () => new URL(guest.url()).pathname === '/__share/off', 8000), guest.url());
    // Reopen: same link, no password.
    const re = await api(port, 'POST', '/api/shares', { kind: 'app', vault: 'proj', slug: APP_A.slug });
    await until(async () => ((await api(port, 'GET', '/api/shares', null)).json.shares ?? []).some((s) => s.id === shareA && s.state === 'open'), 15000);
    const linkA2 = (await api(port, 'POST', `/api/shares/${shareA}/reveal`, {})).json.link;
    report.check('6 reopen: the same link, byte for byte', [200, 201].includes(re.status) && linkA2 === linkA, `${linkA2} vs ${linkA}`);
    await guest.locator('a[href="/"]').first().click().catch(() => {});
    report.check('6 reopen: "Yeniden dene" opens the App with no password', await openApp(guest, APP_A), guest.url());
    await doorIsolated(guest, 'after a paused /k/<token>');
    await sheetShots(chrome, base, APP_A, 'open');
    // Owner Stop / Start.
    // The worker carries its off page in the language of the phone that fetches it: each gets its own, never the other.
    const offOf = async (al) => (await (await fetch(`${sA.origin}/__share/sw.js`, { headers: { 'accept-language': al } })).text());
    const OFF_EN = 'This app cannot be opened right now';
    const OFF_TR = 'Bu app şu an açılamıyor';
    const swEn = await offOf('en-US,en;q=0.9');
    const swTr = await offOf('tr-TR,tr;q=0.9');
    report.check('6 an English phone\'s worker has the English off page, not the Turkish', swEn.includes(OFF_EN) && !swEn.includes(OFF_TR), swEn.slice(0, 200));
    report.check('6 a Turkish phone\'s worker has the Turkish off page, not the English', swTr.includes(OFF_TR) && !swTr.includes(OFF_EN), swTr.slice(0, 200));
    await api(port, 'POST', `/api/apps/${APP_A.slug}/stop?vault=proj`, {});
    const stopped = await ownerAppCtx.newPage();
    watch(stopped, 'owner-stopped');
    report.check('6 owner Stop: the installed App shows the off page', await until(async () => { await stopped.goto(`${sA.origin}/`, { waitUntil: 'domcontentloaded' }); return isOff(stopped); }, 10000, 1000), (await bodyText(stopped)).slice(0, 160));
    const startLog = HOST_LOG.length;
    const startAt = Date.now();
    const started = await api(port, 'POST', `/api/apps/${APP_A.slug}/launch?vault=proj`, { owner: true });
    let reopenedAfter = null;
    // Each try: when it began, how long the navigation took, how it ended.
    const tries = [];
    const reopened = await until(async () => {
      const t0 = Date.now();
      let end = 'ok';
      try { await stopped.goto(`${sA.origin}/`, { waitUntil: 'domcontentloaded' }); } catch (e) { end = String(e).split('\n')[0].slice(0, 60); }
      const ok = end === 'ok' && await appTitle(stopped, APP_A);
      tries.push(`+${t0 - startAt}ms ${Date.now() - t0}ms ${ok ? 'app' : end === 'ok' ? 'not app' : end}`);
      if (ok) reopenedAfter = Date.now() - startAt;
      return ok;
    }, 30000, 1500);
    // Evidence on a red: what Start answered, whether A's host is back in the lease, what the host
    // answered (with when), the App's own state and log, and the server's App host and keeper lines.
    const startSeen = HOST_LOG.slice(startLog).filter((e) => e.via === sA.origin).slice(-8).map((e) => `+${e.at - startAt}ms ${e.method} ${e.path} ${e.status}`);
    const appState = reopened ? null : await api(port, 'GET', `/api/apps/${APP_A.slug}/status?vault=proj`, null);
    const appLog = reopened ? null : await api(port, 'GET', `/api/apps/${APP_A.slug}/logs?vault=proj&n=15`, null);
    const serverSeen = CHILD_LOG.filter((e) => e.tag === 'server' && e.at >= startAt && /\[(app-hosts|lease-keeper|app-host)\]/.test(e.line)).slice(0, 12).map((e) => `+${e.at - startAt}ms ${e.line.slice(0, 160)}`);
    // The same navigation without our service worker in between (the owner's own cookies).
    const direct = reopened ? null : await rawGet(`${sA.origin}/`, { cookie: await cookieHeader(ownerAppCtx, sA.origin), 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none', accept: 'text/html' });
    report.check('6 owner Start: it opens again', reopened, `${(await bodyText(stopped)).slice(0, 80)} | after ${reopenedAfter}ms | tries ${JSON.stringify(tries)} | app ${JSON.stringify({ state: appState?.json?.state, error: appState?.json?.lastError ?? appState?.json?.error })} | app log ${JSON.stringify((appLog?.json?.lines ?? []).map((l) => String(typeof l === 'string' ? l : l?.text ?? JSON.stringify(l)).slice(0, 140)))} | direct ${JSON.stringify(direct)} | start ${started.status} ${JSON.stringify(started.json).slice(0, 120)} | A ${hostA} in lease ${leaseHosts().includes(hostA)} | lease ${JSON.stringify(leaseHosts())} | listener ${appListenerPort()} | host ${JSON.stringify(startSeen)} | server ${JSON.stringify(serverSeen)}`);
    await stopped.close();
    // Renew cuts.
    gApp = await gAppCtx.newPage();
    watch(gApp, 'guest-app-3');
    await gApp.goto(`${sA.origin}/`, { waitUntil: 'domcontentloaded' });
    await openApp(gApp, APP_A);
    await wsOpen(gApp);
    const ren = await api(port, 'POST', `/api/shares/${shareA}/renew`, {});
    const linkA3 = ren.json.link;
    report.check('6 renew: a new link', ren.status === 200 && typeof linkA3 === 'string' && linkA3 !== linkA, JSON.stringify(ren).slice(0, 200));
    report.check('6 renew: the guest\'s WebSocket is cut', await until(() => wsClosed(gApp), 1500, 100));
    const gAfter = await gAppCtx.newPage();
    watch(gAfter, 'guest-after-renew');
    await gAfter.goto(`${sA.origin}/`, { waitUntil: 'domcontentloaded' });
    report.check('6 renew: the guest\'s next launch shows open-once', await isOpenOnce(gAfter), (await bodyText(gAfter)).slice(0, 160));
    await gAfter.close();
    const oldLink = await rawGet(sA.url(linkA), { 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document', 'Sec-Fetch-Site': 'none' });
    report.check('6 renew: the old link redirects to /__share/closed', oldLink.status === 303 && oldLink.location === '/__share/closed', `${oldLink.status} ${oldLink.location}`);
    // Çıkar: a new guest, a live socket, then out.
    const g2Ctx = await chrome.newContext(PHONE);
    const g2 = await g2Ctx.newPage();
    watch(g2, 'guest2');
    await g2.goto(sA.url(linkA3), { waitUntil: 'domcontentloaded' });
    await g2.fill('#p', PASSWORD).catch(() => {});
    await g2.locator('form button[type=submit]').click().catch(() => {});
    await until(async () => (await g2.locator('#use').count()) === 1, 10000);
    await g2.locator('#use').click().catch(() => {});
    await openApp(g2, APP_A);
    report.check('6 the new guest\'s WebSocket opens', (await wsOpen(g2)) === 'open');
    const g2Cookie = await cookieHeader(g2Ctx, sA.origin);
    const chain = sessionsOf(hashA).filter((s) => s.kind === 'guest').map((s) => s.chain)[0];
    const out = chain ? await api(port, 'POST', `/api/shares/${shareA}/guests/${chain}/revoke`, {}) : { status: 0 };
    report.check('6 Çıkar answers 204', out.status === 204, String(out.status));
    report.check('6 Çıkar: the live WebSocket is cut', await until(() => wsClosed(g2), 1500, 100));
    const g2Launch = await g2Ctx.newPage();
    watch(g2Launch, 'guest2-launch');
    await g2Launch.goto(`${sA.origin}/`, { waitUntil: 'domcontentloaded' });
    report.check('6 Çıkar: the next launch shows open-once', await isOpenOnce(g2Launch), (await bodyText(g2Launch)).slice(0, 160));
    await g2Launch.screenshot({ path: join(SHOTS, 'open-once-390.png') });
    const removed = await fetch(`${sA.origin}/doc-none.pdf`, { headers: { Cookie: g2Cookie, 'Sec-Fetch-Site': 'same-origin' } });
    report.check('7 G8: a removed guest\'s next fetch of the .pdf gets the closed page', removed.status === 401 && /text\/html/.test(removed.headers.get('content-type') ?? ''), String(removed.status));
    await g2Ctx.close();

    // ── 8: the widget on the fixed host ────────────────────────────────────────────────────
    step('8: the phone widget rides the App\'s fixed host');
    const on = await api(port, 'POST', `/api/apps/${APP_A.slug}/widget?vault=proj`, { on: true });
    report.check('8 the widget turns on', on.status === 200, JSON.stringify(on).slice(0, 200));
    const inst = await api(port, 'POST', `/api/apps/${APP_A.slug}/widget/install?vault=proj`, {});
    const wUrl = inst.json.url;
    report.check('8 the install link is on the App\'s fixed host', typeof wUrl === 'string' && new URL(wUrl).host === hostA && new URL(wUrl).pathname === '/__widget/install', JSON.stringify(inst).slice(0, 200));
    let widgetKey = null;
    if (typeof wUrl === 'string') {
      const wCtx = await chrome.newContext(PHONE);
      const wp = await wCtx.newPage();
      watch(wp, 'widget-install');
      await wp.goto(sA.url(wUrl), { waitUntil: 'domcontentloaded' });
      const script = await wp.locator('#code').inputValue().catch(() => '');
      widgetKey = /"key":"([A-Za-z0-9_-]{20,128})"/.exec(script)?.[1] ?? null;
      report.check('8 the install page shows the script with its key, pointing at the fixed host', !!widgetKey && script.includes(`https://${hostA}/__widget/summary.json`), script.slice(0, 200));
      await wCtx.close();
    }
    if (widgetKey) {
      const sum = await fetch(`${sA.origin}/__widget/summary.json`, { headers: { Authorization: `Bearer ${widgetKey}` } });
      const body = await sum.json().catch(() => null);
      report.check('8 /__widget/summary.json on the fixed host answers with that key, no cookie set', sum.status === 200 && !!body && !sum.headers.has('set-cookie'), `${sum.status} ${JSON.stringify(body).slice(0, 200)}`);
    }
    const ws = (await api(port, 'GET', `/api/apps/${APP_A.slug}/widget?vault=proj`, null)).json;
    const cfProcs = spawnSync('/usr/bin/pgrep', ['-fl', 'cloudflared'], { encoding: 'utf8' }).stdout.split('\n').filter((l) => l.includes(SCRATCH));
    report.check('8 no quick tunnel while the App is fixed-hosted (address not temporary, no cloudflared of this HOME)', ws?.address?.temporary === false && String(ws?.address?.url ?? '').includes(hostA) && cfProcs.length === 0, JSON.stringify({ address: ws?.address, cfProcs }));
    await api(port, 'POST', `/api/apps/${APP_A.slug}/widget?vault=proj`, { on: false }, false);

    // ── 6 (end): restart reopens with the same link ────────────────────────────────────────
    step('6: a server restart reopens the same link');
    await api(port, 'POST', `/api/shares/${shareB}/close`, {});
    await stopServer(server, port);
    server = await startServer(port, shim.port);
    report.check('6 restart: the fixed link is open again, byte for byte', await until(async () => ((await api(port, 'GET', '/api/shares', null)).json.shares ?? []).some((s) => s.id === shareA && s.state === 'open'), 30000)
      && (await api(port, 'POST', `/api/shares/${shareA}/reveal`, {})).json.link === linkA3);
    const afterRestart = await ownerAppCtx.newPage();
    watch(afterRestart, 'owner-after-restart');
    report.check('6 restart: the owner\'s installed App opens (persisted session)', await until(async () => { await afterRestart.goto(`${sA.origin}/`, { waitUntil: 'domcontentloaded' }); return appTitle(afterRestart, APP_A); }, 30000, 1500), (await bodyText(afterRestart)).slice(0, 160));

    // The last kept phone signed out: the base host stops reaching the phone listener (a bare 503 while an
    // App host needs the base record, else no record at all); the shared App stays live.
    const upAgain = await until(async () => PHONE_RULE.test(leaseRule(baseHost) ?? ''), 20000);
    const signedOut = await api(port, 'POST', '/api/handsfree/mac/devices/revoke-all', {});
    const wayInClosed = () => (leaseHosts().includes(baseHost) ? leaseRule(baseHost) === 'http_status:503' : leaseRule(baseHost) === null);
    report.check('6 the last phone signed out: the base host no longer reaches the phone, the shared App host stays',
      upAgain && signedOut.status === 200 && await until(async () => wayInClosed() && leaseHosts().includes(hostA) && appListenerPort() !== null, 15000),
      JSON.stringify({ upAgain, signedOut, rule: leaseRule(baseHost), hosts: leaseHosts() }));

    // ── 9: quick fallback with the edge down ───────────────────────────────────────────────
    step('9: the edge down: a handed-out link stays itself (D13); a never-shared App falls back to quick and says why');
    await stopServer(server, port);
    shimCtx.down = true;
    server = await startServer(port, shim.port, { realTunnel: true });
    await sleep(3000);
    const rb = await api(port, 'POST', '/api/shares', { kind: 'app', vault: 'proj', slug: APP_B.slug, password: null });
    const rbLink = rb.json.id ? (await api(port, 'POST', `/api/shares/${rb.json.id}/reveal`, {})).json.link : null;
    report.check('9 D13: App B\'s handed-out link reopens as itself, fixed, naming why it is not reachable', [200, 201].includes(rb.status) && rb.json.fixed === true && rb.json.reason === 'edge_unreachable' && rbLink === linkB, JSON.stringify({ status: rb.status, fixed: rb.json.fixed, reason: rb.json.reason, same: rbLink === linkB }));
    const q = await api(port, 'POST', '/api/shares', { kind: 'app', vault: 'proj', slug: APP_C.slug, password: null });
    report.check('9 a never-shared App opens as a quick link with its reason', [200, 201].includes(q.status) && q.json.fixed === false && q.json.reason === 'no_fixed_address', JSON.stringify(q).slice(0, 300));
    if (!haveCloudflared) report.skip('9 the quick tunnel itself', 'no cloudflared in ~/.dreamcontext/bin to link; the reason line is still checked');
    const sheetC = await sheetShots(chrome, base, APP_C, 'quick-fallback', { notice: true });
    report.check('9 the sheet says why (the quick-reason line)', /kalıcı adres|permanent address/i.test(sheetC), sheetC.slice(0, 300));
    const sheetBRetry = await sheetShots(chrome, base, APP_B, 'edge-retrying', { notice: true });
    report.check('9 the fixed link\'s sheet says it is retrying and the link stays the same', /yeniden deneniyor|trying again/i.test(sheetBRetry), sheetBRetry.slice(0, 300));
    for (const id of [q.json.id, rb.json.id]) if (id) await api(port, 'POST', `/api/shares/${id}/close`, {});
    shimCtx.down = false;

    // ── 10: console ────────────────────────────────────────────────────────────────────────
    const errs = watchers.flatMap((w) => w.errors);
    report.check('10 no console error on any page', errs.length === 0, errs.slice(0, 10).join('\n      '));
    void wPhone;
  } finally {
    await chrome.close().catch(() => {});
    await wk.close().catch(() => {});
    tun.close(); shim.close(); other.close();
    for (const s of standIns.values()) s.close();
    for (const c of children) { try { c.kill('SIGTERM'); } catch { /* gone */ } }
  }
  console.log(`\n${report.pass} passed, ${report.fails.length} failed, ${report.skips.length} skipped`);
  for (const f of report.fails) console.log(`  ✗ ${f}`);
  for (const s of report.skips) console.log(`  - SKIP ${s}`);
  console.log(`  screenshots: ${SHOTS}`);
  process.exit(report.fails.length ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  for (const c of children) { try { c.kill('SIGTERM'); } catch { /* gone */ } }
  process.exit(1);
});
