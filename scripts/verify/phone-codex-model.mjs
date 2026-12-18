#!/usr/bin/env node
/**
 * A Codex chat on the phone names its Codex model in Chat info, never "opus" (owner 2026-12-18).
 * Built on phone-liquid-glass.mjs (the real server as the Mac, the phone on the tunnel listener).
 * The phone roster holds a Codex tab; a signed-in Codex is a models cache plus a placeholder
 * sign-in (nothing runs on it). Opens the tab, opens Chat info, reads the Model row, opens the
 * model menu and checks it lists Codex models, not Claude ones.
 *   npm run build && ONLY=webkit:iphone-390,webkit:iphone-402 node scripts/verify/phone-codex-model.mjs
 * Screenshots: SHOTS_DIR or tmp/verify/phone-codex-model/
 */

import { spawn, spawnSync } from 'node:child_process';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { homedir } from 'node:os';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import zlib from 'node:zlib';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(realpathSync(tmpdir()), 'dreamcontext-verify-phone-codex-model');
const HOME = join(SCRATCH, 'home');
const PROJ = join(SCRATCH, 'proj');
const OTHER = join(SCRATCH, 'other');
const POWER_LOG = join(SCRATCH, 'power.log');
const SPAWNS = join(HOME, 'spawns.log');
const SHOTS = process.env.SHOTS_DIR || join(REPO, 'tmp', 'verify', 'phone-codex-model');
const TLS_DIR = join(SCRATCH, 'tls');
const CLI = process.env.DC_CLI || join(REPO, 'dist', 'index.js');
const ONLY = process.env.ONLY ? new Set(process.env.ONLY.split(',')) : null;

const STANDIN = `#!${process.execPath}
/** Inert stand-in for \`claude -p --input-format stream-json\`: echoes; "PRESENT" presents three pictures. */
const fs = require('node:fs'); const path = require('node:path'); const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const argv = process.argv.slice(2);
if (!argv.includes('stream-json')) { process.stdout.write('{}\\n'); process.exit(0); }
const at = (f) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : ''; };
const sid = at('--session-id') || at('--resume') || crypto.randomUUID();
fs.appendFileSync(path.join(process.env.HOME, 'spawns.log'), JSON.stringify({ pid: process.pid, sid }) + '\\n');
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
    let reply = 'ECHO ' + text;
    if (text.includes('PRESENT')) {
      const r = spawnSync(process.execPath, [${JSON.stringify(CLI)}, 'present', 'shot-1.png', 'shot-2.png', 'shot-3.png', '--layout', 'filmstrip', '--title', 'Shots'], { cwd: process.cwd(), env: process.env, encoding: 'utf-8' });
      fs.appendFileSync(path.join(process.env.HOME, 'present.log'), (r.stdout || '') + (r.stderr || '') + '\\n');
      reply = 'Here are the three shots.';
    }
    const message = { role: 'assistant', content: [{ type: 'text', text: reply }] };
    row({ type: 'assistant', message }); out({ type: 'assistant', message });
    out({ type: 'result', subtype: 'success', is_error: false, result: reply, num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1 }, session_id: sid });
  }
});
process.stdin.on('end', () => process.exit(0));
`;

const report = {
  pass: 0, fails: [],
  check(label, cond, detail) {
    if (cond) { this.pass++; console.log(`  ✓ ${label}`); }
    else { this.fails.push(label); console.log(`  ✗ ${label}${detail ? `\n      ${detail}` : ''}`); }
  },
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000, step = 150) {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { if (await fn()) return true; } catch { /* retry */ } await sleep(step); }
  return false;
}
const cli = (args, cwd = PROJ) => spawnSync(process.execPath, [CLI, ...args], { cwd, env: { ...process.env, HOME }, encoding: 'utf-8' });
const spawns = () => (existsSync(SPAWNS) ? readFileSync(SPAWNS, 'utf-8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

/** A small solid PNG (w x h, one colour), so the viewer has real pictures to show. */
function png(w, h, [r, g, b]) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (buf) => { let c = 0xffffffff; for (const x of buf) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const o = y * (w * 3 + 1) + 1 + x * 3; raw[o] = r; raw[o + 1] = g; raw[o + 2] = b; }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const LIVE = crypto.randomUUID();
const LIVE_TITLE = 'Running release notes';
const CODEX = crypto.randomUUID();
const CODEX_TITLE = 'Studio design and agents';

function setupScratch() {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(HOME, '.local', 'bin'), PROJ, OTHER, SHOTS]) mkdirSync(d, { recursive: true });
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, STANDIN);
  chmodSync(bin, 0o755);
  for (const [name, dir] of [['proj', PROJ], ['other', OTHER]]) {
    spawnSync('git', ['init', '-q'], { cwd: dir });
    cli(['init', '-y', '--name', name, '--description', `A scratch project for the glass phone check (${name})`], dir);
    const r = cli(['vaults', 'add', name, dir], dir);
    if (r.status !== 0) throw new Error(`vaults add ${name}: ${r.stderr || r.stdout}`);
  }
  writeFileSync(join(PROJ, 'shot-1.png'), png(320, 640, [110, 80, 230]));
  writeFileSync(join(PROJ, 'shot-2.png'), png(320, 640, [40, 160, 120]));
  writeFileSync(join(PROJ, 'shot-3.png'), png(320, 640, [220, 120, 60]));
  const tdir = join(HOME, '.claude', 'projects', PROJ.replace(/[^a-zA-Z0-9]/g, '-'));
  mkdirSync(tdir, { recursive: true });
  const ts = new Date(Date.now() - 3600_000).toISOString();
  const rows = [
    { type: 'user', message: { role: 'user', content: [{ type: 'text', text: LIVE_TITLE }] } },
    { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: `Working on: ${LIVE_TITLE}` }] } },
  ].map((o) => JSON.stringify({ ...o, cwd: PROJ, uuid: crypto.randomUUID(), timestamp: ts, sessionId: LIVE }));
  writeFileSync(join(tdir, `${LIVE}.jsonl`), `${rows.join('\n')}\n`);
  // The Mac's window holds the running chat in a titled tab (the live read takes its title there).
  // The Mac window also holds a Codex tab: the phone seeds its tabs from here (`?of=desktop`).
  const codexTab = { title: CODEX_TITLE, kind: 'chat', sessionId: CODEX, tool: 'codex', model: 'gpt-6-sol', pane: 1, window: 'main', size: 1, bypass: false, minimized: false };
  const macTab = { title: LIVE_TITLE, kind: 'chat', sessionId: LIVE, pane: 0, active: true, window: 'main', size: 1, bypass: false, minimized: false };
  writeFileSync(join(PROJ, '_dream_context', 'state', '.agent-sessions.json'), JSON.stringify({ sessions: [macTab, codexTab], activePane: 0, chatPermissionMode: 'auto', windows: [{ id: 'main', name: 'Chat', activePane: 0 }], generation: 1 }));
  // A signed-in Codex as the registry reads it (nothing runs on it here) and a phone tab on it.
  mkdirSync(join(HOME, '.codex'), { recursive: true });
  // `codex` is fake-codex.mjs (recorded frames, no network, no cost). The bridge reads the plan type
  // from the sign-in, so, as tool-codex-chat.mjs does, the scratch HOME holds a copy of the real file
  // (0600, never printed) that is removed on every exit path.
  writeFileSync(join(HOME, '.local', 'bin', 'codex'), `#!/bin/sh\nexec "${process.execPath}" "${join(REPO, 'scripts/verify/fake-codex.mjs')}" "$@"\n`);
  chmodSync(join(HOME, '.local', 'bin', 'codex'), 0o755);
  copyFileSync(join(process.env.DC_REAL_HOME || homedir(), '.codex', 'auth.json'), join(HOME, '.codex', 'auth.json'));
  chmodSync(join(HOME, '.codex', 'auth.json'), 0o600);
  const dropSignIn = () => rmSync(join(HOME, '.codex', 'auth.json'), { force: true });
  process.on('exit', dropSignIn);
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { dropSignIn(); process.exit(130); });
  writeFileSync(join(HOME, '.codex', 'config.toml'), 'model = "gpt-6-luna"\n');
  writeFileSync(join(HOME, '.codex', 'models_cache.json'), JSON.stringify({ models: [
    { slug: 'gpt-6-luna', display_name: 'GPT-6 Luna', default_reasoning_level: 'medium', supported_reasoning_levels: [{ effort: 'low' }, { effort: 'medium' }, { effort: 'high' }] },
    { slug: 'gpt-6-sol', display_name: 'GPT-6 Sol', default_reasoning_level: 'high', supported_reasoning_levels: [{ effort: 'medium' }, { effort: 'high' }] },
  ] }));
  // A throwaway self-signed certificate for WebKit's https stand-in (argument array, no shell).
  mkdirSync(TLS_DIR, { recursive: true });
  const tls = spawnSync('/usr/bin/openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(TLS_DIR, 'key.pem'), '-out', join(TLS_DIR, 'cert.pem'),
    '-days', '1', '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1,DNS:localhost'], { encoding: 'utf8' });
  if (tls.status !== 0) throw new Error(`openssl: ${tls.stderr}`);
}

function pipeUpgrade(req, socket, head, port, origin) {
  const up = net.connect({ host: '127.0.0.1', port }, () => {
    const lines = [`${req.method} ${req.url} HTTP/1.1`];
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      const k = req.rawHeaders[i];
      const lk = k.toLowerCase();
      let v = req.rawHeaders[i + 1];
      if (lk === 'host') v = `127.0.0.1:${port}`;
      if (lk === 'origin') v = origin(v);
      lines.push(`${k}: ${v}`);
    }
    up.write(`${lines.join('\r\n')}\r\n\r\n`);
    if (head?.length) up.write(head);
    socket.pipe(up); up.pipe(socket);
  });
  up.on('close', () => socket.destroy());
  up.on('error', () => socket.destroy());
  socket.on('error', () => up.destroy());
  socket.on('close', () => up.destroy());
}

/**
 * WebKit refuses a `Secure` session cookie over plain http loopback (it lands on /login), so its
 * phone reaches the tunnel's listener through an https stand-in, as Cloudflare would put it in
 * front: Origin/Referer/Host point back at the listener, Location and page bodies point at the
 * stand-in. Chromium stays on the plain listener.
 */
async function startTlsStandIn(mainPort) {
  const st = { target: null };
  const poll = setInterval(async () => {
    try {
      const s = await (await fetch(`http://127.0.0.1:${mainPort}/api/handsfree/mac/status`)).json();
      const m = s.phase === 'on' && typeof s.url === 'string' ? /^http:\/\/127\.0\.0\.1:(\d+)/.exec(s.url) : null;
      st.target = m ? Number(m[1]) : null;
    } catch { st.target = null; }
  }, 250);
  const port = await freePort();
  const own = `https://127.0.0.1:${port}`;
  const swap = (v, from, to) => (typeof v === 'string' ? v.split(from).join(to) : v);
  const srv = https.createServer({ key: readFileSync(join(TLS_DIR, 'key.pem')), cert: readFileSync(join(TLS_DIR, 'cert.pem')) }, async (req, res) => {
    const target = st.target;
    if (!target) { req.resume(); res.writeHead(530, { 'Content-Type': 'text/html' }); res.end('<h1>530</h1>'); return; }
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
    pipeUpgrade(req, socket, head, target, (v) => swap(v, own, `http://127.0.0.1:${target}`));
  });
  await new Promise((r) => srv.listen(port, '127.0.0.1', r));
  await until(async () => st.target !== null, 10000);
  return { url: (u) => String(u).replace(/^https?:\/\/[^/]+/, own), close: () => { clearInterval(poll); srv.close(); } };
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
  });
}

async function startServer(port) {
  const PATH = ['/usr/bin', '/bin', '/usr/sbin', '/sbin', dirname(process.execPath), join(HOME, '.local', 'bin')].join(':');
  const srv = spawn(process.execPath, [CLI, 'dashboard', '--no-open', '-p', String(port)], {
    cwd: PROJ,
    env: { ...process.env, HOME, PATH, DREAMCONTEXT_DESKTOP: '1', DREAMCONTEXT_MAC_VERIFY_POWER_LOG: POWER_LOG, DREAMCONTEXT_MAC_VERIFY_FAKE_TUNNEL: '1', FAKE_CODEX_FIXTURES: join(REPO, 'src/vendor/t3/apps/server/src/orchestration-v2/testkit/fixtures'), FAKE_CODEX_LOG: join(SCRATCH, 'fake-codex.log'), DREAMCONTEXT_CLI: CLI },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  srv.stderr.on('data', (d) => { const s = String(d); if (/error/i.test(s)) process.stderr.write(`[server] ${s}`); });
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try { if ((await fetch(`http://127.0.0.1:${port}/`)).ok) return srv; } catch { /* not up yet */ }
    await sleep(300);
  }
  srv.kill();
  throw new Error('dashboard server did not come up');
}

async function mac(port, method, path, body) {
  const res = await fetch(`http://127.0.0.1:${port}/api/handsfree/mac/${path}`, {
    method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

const liveIds = async (port) => {
  const r = await fetch(`http://127.0.0.1:${port}/api/agent/live-chats`, { headers: { 'x-dreamcontext-vault': 'proj' } });
  const j = await r.json();
  return (j.chats ?? []).map((c) => c.conversationId);
};

const dismiss = async (page) => {
  for (let i = 0; i < 3; i++) { const x = page.locator('.announcements-modal-close'); if (!(await x.count())) break; await x.first().click().catch(() => {}); await page.waitForTimeout(300); }
};

/** What is on screen: the glass switch, the bars that must be gone, overflow. */
const face = (page) => page.evaluate(() => {
  const vis = (el) => !!el && el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0;
  return {
    glass: document.body.dataset.phoneGlass ?? null,
    titlebar: vis(document.querySelector('[data-testid="ns-titlebar"]')),
    bottomBar: [...document.querySelectorAll('[data-testid^="ns-rail-"]')].some(vis),
    // The home stays mounted under an open chat (owner 2026-12-06): on screen = its host shown.
    home: (() => {
      const host = document.querySelector('.pg-home-host');
      return vis(document.querySelector('[data-testid="pg-home"]')) && !!host && host.dataset.shown !== 'false'
        && getComputedStyle(host).visibility !== 'hidden';
    })(),
    drawer: vis(document.querySelector('[data-testid="chat-drawer"]')),
    overflow: document.documentElement.scrollWidth - window.innerWidth,
    refused: window.__dcPhoneRefused ?? 0,
  };
});

/** The four looks: theme dark/light, light mode (no blur) off/on. */
const LOOKS = [
  { name: 'dark', theme: 'dark', light: false },
  { name: 'light', theme: 'light', light: false },
  { name: 'dark-noblur', theme: 'dark', light: true },
  { name: 'light-noblur', theme: 'light', light: true },
];
async function setLook(page, look) {
  await page.evaluate(({ theme, light }) => {
    document.documentElement.setAttribute('data-theme', theme);
    document.documentElement.dataset.light = light ? 'true' : 'false';
  }, look);
  await page.waitForTimeout(250);
}
async function shootLooks(page, prefix) {
  for (const look of LOOKS) {
    await setLook(page, look);
    await page.screenshot({ path: join(SHOTS, `${prefix}-${look.name}.png`) });
  }
  await setLook(page, LOOKS[0]);
}

/** WCAG contrast of each element's text against its composited background. */
const contrastOf = (page, selectors) => page.evaluate((sels) => {
  const parse = (c) => { const m = c.match(/rgba?\(([^)]+)\)/); if (!m) return null; const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }; };
  const lum = ({ r, g, b }) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const bgOf = (el) => {
    const layers = [];
    for (let n = el; n; n = n.parentElement) { const c = parse(getComputedStyle(n).backgroundColor); if (c && c.a > 0) { layers.push(c); if (c.a >= 1) break; } }
    let out = { r: 255, g: 255, b: 255 };
    if (!layers.length || layers[layers.length - 1].a < 1) { const root = parse(getComputedStyle(document.body).backgroundColor) ?? { r: 0, g: 0, b: 0, a: 1 }; out = root; }
    for (const c of layers.reverse()) out = { r: c.r * c.a + out.r * (1 - c.a), g: c.g * c.a + out.g * (1 - c.a), b: c.b * c.a + out.b * (1 - c.a) };
    return out;
  };
  const res = [];
  for (const s of sels) {
    const el = document.querySelector(s);
    if (!el) continue;
    const fg = parse(getComputedStyle(el).color);
    if (!fg) continue;
    const a = lum(fg); const b = lum(bgOf(el));
    res.push({ s, ratio: Math.round(((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)) * 100) / 100 });
  }
  return res;
}, selectors);

const DEVICES = (devices) => [
  { name: 'iphone-390', ctx: { ...devices['iPhone 13'], viewport: { width: 390, height: 844 } }, glass: 'phone', deep: true },
  // The owner's own iPhone width (his screenshots are 1206 px at 3x): the result shots beside them.
  { name: 'iphone-402', ctx: { ...devices['iPhone 13'], viewport: { width: 402, height: 874 }, deviceScaleFactor: 3 }, glass: 'phone', nav: true },
  { name: 'iphone-375', ctx: { ...devices['iPhone SE'], viewport: { width: 375, height: 667 } }, glass: 'phone' },
  { name: 'ipad-820', ctx: { viewport: { width: 820, height: 1180 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, userAgent: devices['iPad (gen 7)'].userAgent }, glass: 'tablet' },
  { name: 'ipad-1180', ctx: { viewport: { width: 1180, height: 820 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, userAgent: devices['iPad (gen 7)'].userAgent }, glass: null },
];

let server = null;
let tlsStandIn = null;
const browsers = [];
let port = 0;
const errors = [];
const refused = [];
try {
  const { webkit, chromium, devices } = await import('@playwright/test');
  console.log(`· build: ${CLI}`);
  setupScratch();
  port = await freePort();
  server = await startServer(port);

  const { WebSocket: NodeWs } = await import('ws');
  const laptop = new NodeWs(`ws://127.0.0.1:${port}/api/agent/chat?vault=proj&bypass=0&resume=${LIVE}`);
  laptop.on('error', () => {});
  await new Promise((r) => laptop.on('open', r));
  laptop.send(JSON.stringify({ type: 'user', text: 'draft the notes' }));
  report.check('the laptop started the one running chat', await until(() => spawns().length === 1, 15000), JSON.stringify(spawns()));
  await sleep(800);
  laptop.terminate();
  // The Codex chat, running on the Mac like the owner's (a phone opens only what the Mac runs).
  const codexWs = new NodeWs(`ws://127.0.0.1:${port}/api/agent/chat?vault=proj&bypass=0&sessionId=${CODEX}&tool=codex&model=gpt-6-sol`);
  codexWs.on('error', () => {});
  await new Promise((r) => codexWs.on('open', r));
  codexWs.send(JSON.stringify({ type: 'user', text: 'hello codex' }));
  report.check('the Mac runs the Codex chat too', await until(async () => (await liveIds(port)).length === 2, 60000), JSON.stringify(await liveIds(port)));
  await sleep(1500);
  codexWs.terminate();
  report.check('it keeps running detached on the Mac', await until(async () => (await liveIds(port)).includes(LIVE), 10000));

  report.check('Mac mode is set up', (await mac(port, 'POST', 'setup', {})).status === 200);
  const started = await mac(port, 'POST', 'start', { vaults: ['proj', 'other'] });
  report.check('Mac mode starts for both projects (loopback stand-in tunnel)', started.status === 200 && !!started.json.url, JSON.stringify(started.json).slice(0, 200));

  const runs = [
    ...DEVICES(devices).map((d) => ({ ...d, engine: 'webkit' })),
    ...DEVICES(devices).filter((d) => d.name === 'iphone-390' || d.name === 'ipad-820').map((d) => ({ ...d, engine: 'chromium', deep: false, smoke: true })),
  ].filter((d) => !ONLY || ONLY.has(`${d.engine}:${d.name}`) || ONLY.has(d.name));

  for (const d of runs) {
    const tag = `${d.engine}-${d.name}`;
    console.log(`\n· ${tag}`);
    const engine = d.engine === 'webkit' ? webkit : chromium;
    let browser = browsers.find((b) => b.engine === d.engine)?.b;
    if (!browser) { browser = await engine.launch(); browsers.push({ engine: d.engine, b: browser }); }
    const rawQr = (await mac(port, 'POST', 'qr')).json.url;
    if (d.engine === 'webkit' && !tlsStandIn) tlsStandIn = await startTlsStandIn(port);
    const qr = d.engine === 'webkit' ? tlsStandIn.url(rawQr) : rawQr;
    const ctx = await browser.newContext(d.engine === 'webkit' ? { ...d.ctx, ignoreHTTPSErrors: true } : d.ctx);
    // Each local refusal keeps the stack that asked, so a red names its caller.
    await ctx.addInitScript(() => {
      let n = 0;
      window.__dcRefusedStacks = [];
      Object.defineProperty(window, '__dcPhoneRefused', {
        configurable: true,
        get: () => n,
        set: (v) => { n = v; window.__dcRefusedStacks.push(`${window.__dcStep ?? 'start'}: ${String(new Error('refused').stack).slice(0, 600)}`); },
      });
    });
    const page = await ctx.newPage();
    page.on('console', (m) => { if (m.type() === 'error') errors.push(`${tag}: ${m.text().slice(0, 200)}`); });
    page.on('pageerror', (e) => errors.push(`${tag} pageerror: ${String(e).slice(0, 200)}`));
    page.on('response', (r) => { if (r.status() >= 400 && r.status() !== 401) refused.push(`${tag}: ${r.status()} ${r.request().method()} ${new URL(r.url()).pathname}`); });
    await page.goto(qr, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    report.check(`${tag}: signed in, landed in a project`, await until(async () => page.url().includes('vault='), 25000), page.url());
    await page.waitForTimeout(2000);
    await dismiss(page);

    if (d.glass === null) {
      // Landscape tablet: the computer view, unchanged (25 Oct decision).
      const f = await face(page);
      report.check(`${tag}: landscape is the desktop view (no glass, the drawer beside the chat)`, f.glass === null && !f.home, JSON.stringify(f));
      await page.screenshot({ path: join(SHOTS, `${tag}-desktop.png`) });
      await ctx.close();
      continue;
    }

    report.check(`${tag}: the glass face is on (${d.glass})`, await until(async () => (await face(page)).glass === d.glass, 15000), JSON.stringify(await face(page)));
    const f0 = await face(page);
    report.check(`${tag}: All chats home, no title bar, no bottom bar`, f0.home && !f0.titlebar && !f0.bottomBar, JSON.stringify(f0));
    // Every strip item is its own page now (the pager): the row on the page on screen.
    const liveRow = page.locator('.pg-page:not([aria-hidden]) [data-testid="pg-list"] .pg-chat-row, .pg-home-scroll:not(.pg-page) [data-testid="pg-list"] .pg-chat-row', { hasText: LIVE_TITLE }).first();
    const liveRows = page.locator('.pg-page:not([aria-hidden]) [data-testid="pg-list"] .pg-chat-row', { hasText: LIVE_TITLE });
    report.check(`${tag}: All chats lists the Mac's running chat`, await until(async () => (await liveRows.count()) === 1, 15000));
    const chips = await page.locator('.pg-strip .pg-filter-chip-l').allTextContents();
    report.check(`${tag}: the strip names both chosen projects`, chips.some((c) => /proj/i.test(c)) && chips.some((c) => /other/i.test(c)), JSON.stringify(chips));
    report.check(`${tag}: no horizontal overflow (home)`, (await face(page)).overflow <= 1, String((await face(page)).overflow));
    if (d.smoke) await page.screenshot({ path: join(SHOTS, `${tag}-home.png`) });
    else await shootLooks(page, `${tag}-home`);

    // THE CHECK: the Codex tab's Chat info names its Codex model, and its menu lists Codex models.
    await page.evaluate((n) => { window.__dcStep = n; }, 'codex-info');
    const codexRow = page.locator('.pg-page:not([aria-hidden]) [data-testid="pg-list"] .pg-chat-row, .pg-home-scroll:not(.pg-page) [data-testid="pg-list"] .pg-chat-row').filter({ hasNotText: LIVE_TITLE }).first();
    report.check(`${tag}: All chats lists the Codex tab`, await until(async () => (await codexRow.count()) === 1, 15000));
    await codexRow.click();
    report.check(`${tag}: the Codex tab opens under the glass header`, await until(async () => (await page.getByTestId('pg-nav-header').filter({ visible: true }).count()) > 0, 10000));
    await page.waitForTimeout(2500);
    await page.locator('.project-instance:not([hidden]) .pg-nav-id').first().click();
    report.check(`${tag}: the identity opens Chat info`, await until(async () => (await page.locator('.pg-info-sheet').count()) > 0, 5000));
    const modelRow = page.getByTestId('pg-info-model').filter({ visible: true }).first();
    let label = '';
    await until(async () => { label = ((await modelRow.locator('.pg-info-row-v').textContent().catch(() => '')) ?? '').trim(); return /GPT-6/i.test(label); }, 10000);
    report.check(`${tag}: Chat info's Model names the Codex model (got "${label}")`, /GPT-/i.test(label) && !/opus|sonnet|haiku|fable/i.test(label));
    await page.waitForTimeout(600);
    await page.screenshot({ path: join(SHOTS, `${tag}-codex-info.png`) });
    await modelRow.click();
    await page.waitForTimeout(1200);
    const menuText = await page.evaluate(() => [...document.querySelectorAll('[role="menu"], .chat-cmp-menu, .chat-model-picker, [class*="model-menu"], [class*="modelpicker"], [class*="model-picker"]')].map((e) => e.textContent ?? '').join(' | '));
    report.check(`${tag}: the model menu lists Codex models`, /GPT-/i.test(menuText) && !/Opus|Sonnet|Haiku|Fable/.test(menuText), menuText.slice(0, 400));
        await page.screenshot({ path: join(SHOTS, `${tag}-codex-menu.png`) });
    await ctx.close();
    continue;

    if (!d.smoke) {
      // Primary text on glass, blur off (the worst case: the opaque fallback carries contrast).
      for (const look of [LOOKS[2], LOOKS[3]]) {
        await setLook(page, look);
        const cs = await contrastOf(page, ['.pg-chat-row-n', '.pg-tab-item--on .pg-tab-item-l', '.pg-app-header h1, .pg-app-header-title']);
        const low = cs.filter((c) => c.ratio < 4.5);
        report.check(`${tag}: primary text contrast >= 4.5 (${look.name})`, cs.length > 0 && low.length === 0, JSON.stringify(cs));
      }
      await setLook(page, LOOKS[0]);

      // The Apps tab.
      await page.getByTestId('pg-tab-apps').click();
      report.check(`${tag}: the Apps tab opens`, await until(async () => (await page.locator('[data-testid="pg-apps"], [data-testid="pg-apps-empty"], [data-testid="pg-apps-loading"]').count()) > 0, 8000));
      await page.waitForTimeout(800);
      await shootLooks(page, `${tag}-apps`);
      await page.getByTestId('pg-tab-chats').click();
      await page.waitForTimeout(400);
    }

    if (d.deep || d.nav) {
      // The pages (findings 2, 3): one native scroll-snap row, one page per strip item, the chip
      // following the page; a page is never rebuilt by a switch.
      await page.evaluate((n) => { window.__dcStep = n; }, 'pager');
      const pages = await page.locator('[data-testid="pg-pager"] > .pg-page').evaluateAll((els) => els.map((e) => e.dataset.page));
      report.check(`${tag}: the list is a pager, one page per strip item`, pages.length >= 3 && pages[0] === '*all', JSON.stringify(pages));
      await page.evaluate(() => { const all = document.querySelector('.pg-page[data-page="*all"]'); if (all) all.dataset.mark = 'kept'; });
      const otherAt = pages.indexOf('other');
      await page.evaluate((i) => { const el = document.querySelector('[data-testid="pg-pager"]'); el.scrollTo({ left: i * el.clientWidth, behavior: 'smooth' }); }, otherAt);
      await page.waitForTimeout(140);
      await page.screenshot({ path: join(SHOTS, `${tag}-pager-mid.png`) });
      report.check(`${tag}: a sideways page move selects its chip`, await until(async () => (await page.locator('.pg-filter-chip[aria-selected="true"]').getAttribute('data-key')) === 'other', 4000));
      await page.waitForTimeout(400);
      await page.screenshot({ path: join(SHOTS, `${tag}-pager-other.png`) });
      await page.locator('.pg-filter-chip[data-key="*all"]').click();
      report.check(`${tag}: a chip tap brings its page`, await until(async () => page.evaluate(() => { const el = document.querySelector('[data-testid="pg-pager"]'); return Math.round(el.scrollLeft / el.clientWidth) === 0; }), 4000));
      report.check(`${tag}: the page was kept, never rebuilt`, await page.evaluate(() => document.querySelector('.pg-page[data-page="*all"]')?.dataset.mark === 'kept'));
      await page.waitForTimeout(400);

      // Finding 4: a row in ANOTHER project opens straight on its chat: no "Loading project…" and
      // no empty Chat page in between (the project is prepared out of sight, the list waits).
      await page.evaluate((n) => { window.__dcStep = n; }, 'cross-project');
      await page.locator('.pg-filter-chip[data-key="other"]').click();
      await page.waitForTimeout(500);
      await page.evaluate(() => {
        window.__dcSeen = [];
        const look = () => {
          // What the eye sees: the element at three points down the middle of the screen. Under a
          // shown list it is the list; else it must be the chat surface, never a page or a loader.
          const host = document.querySelector('.pg-home-host');
          const homeUp = host && host.dataset.shown !== 'false';
          if (!homeUp) {
            for (const y of [0.3, 0.5, 0.7]) {
              const el = document.elementFromPoint(window.innerWidth / 2, window.innerHeight * y);
              if (!el || el.closest('.pg-home-host, .agent-surface, .pg-shell-notice')) continue;
              window.__dcSeen.push(`${y}: ${(el.closest('[data-region], .project-instance') ?? el).textContent.trim().slice(0, 80)}`);
            }
          }
          window.__dcSeenRaf = requestAnimationFrame(look);
        };
        look();
      });
      await page.getByTestId('pg-pen').click();
      report.check(`${tag}: the pen in another project lands its chat`, await until(async () => (await page.getByTestId('pg-nav-header').filter({ visible: true }).count()) > 0 && !(await face(page)).home, 10000));
      await page.waitForTimeout(600);
      const seen = await page.evaluate(() => { cancelAnimationFrame(window.__dcSeenRaf); return window.__dcSeen; });
      report.check(`${tag}: …with no in-between page on the way`, seen.length === 0, JSON.stringify(seen.slice(0, 3)));
      const back0 = page.locator('[data-testid="pg-nav-back"]').filter({ visible: true }).first();
      if (await back0.count()) await back0.click();
      report.check(`${tag}: back brings the list back`, await until(async () => (await face(page)).home, 6000));
      await page.locator('.pg-filter-chip[data-key="*all"]').click();
      await page.waitForTimeout(600);
    }

    // A row opens the chat under the glass header.
    await page.evaluate((n) => { window.__dcStep = n; }, 'open-chat');
    await liveRow.click();
    report.check(`${tag}: the row opens the chat under the glass header`, await until(async () => (await page.getByTestId('pg-nav-header').filter({ visible: true }).count()) > 0, 10000));
    report.check(`${tag}: …with the Mac's conversation`, await until(async () => ((await page.locator('.project-instance:not([hidden]) .chat-scroll').first().textContent().catch(() => '')) ?? '').includes(LIVE_TITLE), 15000));
    await page.waitForTimeout(800);
    report.check(`${tag}: no horizontal overflow (chat)`, (await face(page)).overflow <= 1, String((await face(page)).overflow));
    if (d.smoke) await page.screenshot({ path: join(SHOTS, `${tag}-chat.png`) });
    else await shootLooks(page, `${tag}-chat`);

    if (d.deep) {
      // The own bubble, a day chip, the info sheet, the viewer.
      await page.evaluate((n) => { window.__dcStep = n; }, 'send');
      const box = page.locator('.project-instance:not([hidden]) .chat-cmp-input').first();
      await box.click();
      await box.fill('PRESENT the shots');
      await page.locator('.project-instance:not([hidden]) .chat-cmp-send.is-enabled').first().click();
      report.check(`${tag}: the own bubble carries its time and tick`, await until(async () => (await page.locator('.project-instance:not([hidden]) [data-testid="pg-bubble-meta"]').count()) > 0, 10000));
      report.check(`${tag}: a day chip stands in the transcript`, (await page.locator('.project-instance:not([hidden]) [data-testid="pg-day-chip"]').count()) > 0);
      await page.evaluate((n) => { window.__dcStep = n; }, 'viewer');
      const viewer = page.getByTestId('phone-present');
      report.check(`${tag}: the presentation opens the full-screen viewer`, await until(async () => (await viewer.count()) === 1, 20000), existsSync(join(HOME, 'present.log')) ? readFileSync(join(HOME, 'present.log'), 'utf8').slice(0, 300) : 'no present log');
      if (await viewer.count()) {
        await page.waitForTimeout(1200);
        const layout = await viewer.getAttribute('data-layout');
        report.check(`${tag}: …in its filmstrip, "1 of 3", a strip of three`, layout === 'filmstrip' && (await page.getByTestId('phone-present-count').textContent())?.includes('3') && (await page.locator('.pg-present-thumb').count()) === 3, String(layout));
        const vb = await viewer.boundingBox();
        report.check(`${tag}: …covering the whole screen`, !!vb && vb.width >= d.ctx.viewport.width - 1 && vb.height >= d.ctx.viewport.height - 1, JSON.stringify(vb));
        await shootLooks(page, `${tag}-present-filmstrip`);
        await page.evaluate((n) => { window.__dcStep = n; }, 'compare');
        await page.getByTestId('phone-present-compare').click();
        report.check(`${tag}: compare shows two pictures`, await until(async () => (await page.locator('.pg-present-slide').count()) === 2, 4000));
        await page.screenshot({ path: join(SHOTS, `${tag}-present-compare.png`) });
        await page.evaluate((n) => { window.__dcStep = n; }, 'close');
        await page.getByTestId('present-close').click();
        report.check(`${tag}: close returns to the chat`, await until(async () => (await viewer.count()) === 0, 4000));
      }
      await page.evaluate((n) => { window.__dcStep = n; }, 'info');
      await page.locator('.project-instance:not([hidden]) .pg-nav-id').first().click();
      report.check(`${tag}: the identity opens the info sheet`, await until(async () => (await page.locator('.pg-info-sheet').count()) > 0, 5000));
      await page.waitForTimeout(500);
      await shootLooks(page, `${tag}-info`);
      await page.getByTestId('pg-info-close').click().catch(() => {});
      await page.waitForTimeout(500);
    }

    await page.evaluate((n) => { window.__dcStep = n; }, 'back');
    if (d.glass === 'phone' && d.engine === 'chromium') {
      // The left-edge back (Telegram's): a finger from the edge pulls the list back.
      await page.evaluate(async () => {
        const target = document.querySelector('.project-instance[data-active] .chat-scroll') ?? document.body;
        const touch = (x) => new Touch({ identifier: 1, target, clientX: x, clientY: 400 });
        const fire = (type, x) => target.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, touches: type === 'touchend' ? [] : [touch(x)], changedTouches: [touch(x)] }));
        fire('touchstart', 6);
        for (let x = 20; x <= 260; x += 30) { fire('touchmove', x); await new Promise((r) => setTimeout(r, 16)); }
        fire('touchend', 260);
      });
      report.check(`${tag}: a drag from the left edge returns to All chats`, await until(async () => (await face(page)).home, 8000), JSON.stringify(await face(page)));
    } else if (d.glass === 'phone') {
      const back = page.locator('[data-testid="pg-nav-back"]').filter({ visible: true }).first();
      if (await back.count()) await back.click();
      report.check(`${tag}: back returns to All chats`, await until(async () => (await face(page)).home, 8000), JSON.stringify(await face(page)));
    } else {
      report.check(`${tag}: portrait tablet keeps the list beside the chat`, (await face(page)).home);
    }
    report.check(`${tag}: no local phone refusal (__dcPhoneRefused 0)`, (await face(page)).refused === 0, JSON.stringify(await page.evaluate(() => window.__dcRefusedStacks ?? [])).slice(0, 1500));
    await ctx.close();
  }

  const errs = errors.filter((e) => !/__TAURI|status of 401/.test(e));
  report.check('no console errors on any device', errs.length === 0, errs.slice(0, 10).join('\n      '));
  report.check('every phone request answered (no 4xx/5xx)', refused.length === 0, refused.slice(0, 10).join('\n      '));
  console.log(`\n  screenshots: ${SHOTS}`);
} catch (err) {
  report.check('the run completed', false, String(err?.stack ?? err));
} finally {
  for (const { b } of browsers) { try { await b.close(); } catch { /* gone */ } }
  if (port) { try { await fetch(`http://127.0.0.1:${port}/api/handsfree/mac/stop`, { method: 'POST' }); } catch { /* gone */ } }
  try { tlsStandIn?.close(); } catch { /* gone */ }
  try { server?.kill('SIGTERM'); } catch { /* gone */ }
}
console.log(`\n${report.pass} passed, ${report.fails.length} failed`);
if (report.fails.length) { for (const f of report.fails) console.log(`  ✗ ${f}`); process.exit(1); }
process.exit(0);
