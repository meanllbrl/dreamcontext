#!/usr/bin/env node
/**
 * The phone's push subscription, kept by the app itself (owner 2026-12-12: a Super question at
 * 16:22 reached neither the app nor iOS; the server found NO device to push to).
 *
 *   npm run build && node scripts/verify/handsfree-push-keeper.mjs
 *
 * WHAT IT DRIVES: the real dashboard server (scratch HOME, `DREAMCONTEXT_MAC_VERIFY_FAKE_TUNNEL=1`,
 * a local fake push service through `DREAMCONTEXT_MAC_VERIFY_PUSH_ORIGIN`), Mac mode on for one
 * project, the phone at 402 x 874 @3x (the owner's iPhone). The browser's Notification permission
 * and PushManager are stood in (headless Chromium has no push service), with real P-256 keys, so
 * the Mac's push is decrypted here exactly as the phone would.
 *
 *   ask        permission never asked: the one-tap card is on screen; its tap turns them on and the
 *              Mac holds the subscription; the Mac disc's sheet says "on" for this phone
 *   new sign   every device signed out (what a new sign-in, a Return or an expiry does), then the
 *              phone signs in again with the permission already granted: NO tap, the app hands its
 *              subscription to the Mac by itself, and a finished turn reaches the fake push service
 *
 * Screenshots: DC_SHOTS (default /tmp/hf-push-keeper-shots), result-1.png ... result-3.png.
 */
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTheme } from './lib/measure.mjs';
import { drawerShown } from './lib/phone-shell.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(realpathSync(tmpdir()), 'dreamcontext-verify-push-keeper');
const HOME = join(SCRATCH, 'home');
const PROJ = join(SCRATCH, 'lantern');
const SHOTS = process.env.DC_SHOTS || '/tmp/hf-push-keeper-shots';
const CLI = process.env.DC_CLI || join(REPO, 'dist', 'index.js');
const PUSH_FILE = join(HOME, '.dreamcontext', 'handsfree-mac', 'push.json');

const STANDIN = `#!${process.execPath}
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
    setTimeout(() => {
      const message = { role: 'assistant', content: [{ type: 'text', text: 'Done: ' + text }] };
      row({ type: 'assistant', message }); out({ type: 'assistant', message });
      out({ type: 'result', subtype: 'success', is_error: false, result: 'ok', num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1 }, session_id: sid });
    }, 1500);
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
async function until(fn, ms = 15000, step = 100) {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { if (await fn()) return true; } catch { /* retry */ } await sleep(step); }
  return false;
}
const cli = (args, cwd = PROJ) => spawnSync(process.execPath, [CLI, ...args], { cwd, env: { ...process.env, HOME }, encoding: 'utf-8' });
const held = () => { try { return Object.keys(JSON.parse(readFileSync(PUSH_FILE, 'utf8'))).length; } catch { return 0; } };

function setupScratch() {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(HOME, '.local', 'bin'), PROJ, SHOTS]) mkdirSync(d, { recursive: true });
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, STANDIN);
  chmodSync(bin, 0o755);
  spawnSync('git', ['init', '-q'], { cwd: PROJ });
  cli(['init', '-y', '--name', 'lantern', '--description', 'A scratch project for the push keeper check'], PROJ);
  const r = cli(['vaults', 'add', 'lantern', PROJ], PROJ);
  if (r.status !== 0) throw new Error(`vaults add: ${r.stderr || r.stdout}`);
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
  });
}

/** A fake push service: records every push; the phone's keys decrypt it. */
function startFakePush() {
  const got = [];
  const srv = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => { got.push({ path: req.url, body: Buffer.concat(chunks) }); res.writeHead(201); res.end(); });
  });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({ origin: `http://127.0.0.1:${srv.address().port}`, got, close: () => srv.close() })));
}

/** RFC 8291 decryption, as the phone's browser does it: the payload object, or null. */
function decryptPush(keys, body) {
  try {
    const salt = body.subarray(0, 16);
    const idlen = body[20];
    const asPublic = body.subarray(21, 21 + idlen);
    const ct = body.subarray(21 + idlen);
    const shared = keys.ecdh.computeSecret(asPublic);
    const uaPublic = keys.ecdh.getPublicKey();
    const ikm = Buffer.from(crypto.hkdfSync('sha256', shared, keys.auth, Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]), 32));
    const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
    const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
    const d = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
    d.setAuthTag(ct.subarray(ct.length - 16));
    let plain = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
    let end = plain.length - 1;
    while (end >= 0 && plain[end] === 0) end--;
    if (plain[end] !== 2) return null;
    return JSON.parse(plain.subarray(0, end).toString('utf8'));
  } catch { return null; }
}

async function startServer(port, pushOrigin) {
  const PATH = ['/usr/bin', '/bin', '/usr/sbin', '/sbin', dirname(process.execPath), join(HOME, '.local', 'bin')].join(':');
  const srv = spawn(process.execPath, [CLI, 'dashboard', '--no-open', '-p', String(port)], {
    cwd: PROJ,
    env: { ...process.env, HOME, PATH, DREAMCONTEXT_DESKTOP: '1', DREAMCONTEXT_MAC_VERIFY_POWER_LOG: join(SCRATCH, 'power.log'), DREAMCONTEXT_MAC_VERIFY_FAKE_TUNNEL: '1', DREAMCONTEXT_MAC_VERIFY_PUSH_ORIGIN: pushOrigin },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  srv.stderr.on('data', (d) => { const s = String(d); if (/error|handsfree-push/i.test(s)) process.stderr.write(`[server] ${s}`); });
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

/** A laptop chat that finishes one turn (the edge that pushes). */
async function laptopTurn(port, text) {
  const { WebSocket: NodeWs } = await import('ws');
  const pin = crypto.randomUUID();
  const ws = new NodeWs(`ws://127.0.0.1:${port}/api/agent/chat?vault=lantern&bypass=0&sessionId=${pin}`);
  ws.on('error', () => {});
  await new Promise((r) => ws.on('open', r));
  ws.send(JSON.stringify({ type: 'user', text }));
  return ws;
}

/**
 * The browser's notification permission and push manager, stood in (headless Chromium has no push
 * service). `permission` starts as given; `requestPermission` grants. The subscription carries the
 * real keys and the fake service's endpoint; `subscribed` = iOS still has one from before.
 */
function pushStandIn(cfg) {
  let permission = cfg.permission;
  let key = null;
  const mk = () => ({
    endpoint: cfg.endpoint,
    options: { applicationServerKey: key },
    unsubscribe: async () => { current = null; return true; },
    toJSON: () => ({ endpoint: cfg.endpoint, expirationTime: null, keys: { p256dh: cfg.p256dh, auth: cfg.auth } }),
  });
  let current = cfg.subscribed ? mk() : null;
  window.__push = { subscribes: 0, prompts: 0 };
  const pm = {
    getSubscription: async () => current,
    subscribe: async (o) => {
      if (permission !== 'granted') throw new DOMException('not allowed', 'NotAllowedError');
      window.__push.subscribes++;
      const k = o.applicationServerKey;
      key = k instanceof ArrayBuffer ? k : new Uint8Array(k).buffer.slice(0);
      current = mk();
      return current;
    },
    permissionState: async () => (permission === 'granted' ? 'granted' : 'prompt'),
  };
  class FakeNotification {
    static get permission() { return permission; }
    static async requestPermission() { window.__push.prompts++; permission = 'granted'; return permission; }
  }
  window.Notification = FakeNotification;
  // The owner's Home Screen app (an iPhone tab would show "Add to Home Screen" first).
  try { Object.defineProperty(Navigator.prototype, 'standalone', { configurable: true, get: () => true }); } catch { /* read-only */ }
  if (!('PushManager' in window)) window.PushManager = function PushManager() {};
  if (typeof ServiceWorkerRegistration !== 'undefined') {
    Object.defineProperty(ServiceWorkerRegistration.prototype, 'pushManager', { configurable: true, get: () => pm });
  }
}

let server = null;
let browser = null;
let port = 0;
let fake = null;
const errors = [];
const sockets = [];

try {
  const { chromium, devices } = await import('@playwright/test');
  console.log(`· build: ${CLI}\n· shots: ${SHOTS}`);
  setupScratch();
  fake = await startFakePush();
  browser = await chromium.launch();
  port = await freePort();
  server = await startServer(port, fake.origin);
  report.check('Mac mode is set up', (await mac(port, 'POST', 'setup', {})).status === 200);
  const started = await mac(port, 'POST', 'start', { vaults: ['lantern'] });
  report.check('Mac mode starts (loopback stand-in tunnel)', started.status === 200 && !!started.json.url, JSON.stringify(started.json).slice(0, 200));

  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  const keys = { ecdh, auth: crypto.randomBytes(16) };
  const standIn = { endpoint: `${fake.origin}/push/owner-iphone`, p256dh: ecdh.getPublicKey().toString('base64url'), auth: keys.auth.toString('base64url') };

  const phone = async (permission, subscribed) => {
    const ctx = await browser.newContext({ ...devices['iPhone 13'], viewport: { width: 402, height: 874 }, deviceScaleFactor: 3, colorScheme: 'dark' });
    await setTheme(ctx, 'dark');
    await ctx.addInitScript(pushStandIn, { ...standIn, permission, subscribed });
    const page = await ctx.newPage();
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });
    page.on('pageerror', (e) => errors.push(`pageerror: ${String(e).slice(0, 200)}`));
    const qr = (await mac(port, 'POST', 'qr')).json.url;
    await page.goto(qr, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    return { ctx, page };
  };

  // ── 1. Never asked: the one tap ──────────────────────────────────────────────────
  console.log('\n· 1. permission never asked: the one-tap card');
  const a = await phone('default', false);
  report.check('signed in, the home is on screen', await until(() => drawerShown(a.page), 25000));
  const card = a.page.locator('[data-testid="pg-push-ask"]');
  report.check('the card "Notifications are off on this phone" is on screen', await until(async () => card.isVisible(), 10000));
  report.check('nothing was asked or sent before the tap', held() === 0 && (await a.page.evaluate(() => window.__push.prompts)) === 0);
  // The Home Screen app's opening clip ends first (the card sits on the first screen under it).
  await until(async () => (await a.page.locator('#dc-splash').count()) === 0, 10000, 50);
  await a.page.waitForTimeout(800);
  await a.page.screenshot({ path: join(SHOTS, 'result-1.png') });
  await card.locator('.pg-notice-a').click();
  report.check('one tap: the system prompt, a subscription, and the Mac holds it', await until(async () => held() === 1, 10000), `held=${held()}`);
  report.check('the card is gone once they are on', await until(async () => (await card.count()) === 0, 5000));
  await a.page.locator('[data-testid="pg-mac-disc"]').click();
  const row = a.page.locator('[data-testid="push-optin"]');
  report.check('the Mac disc\'s sheet says notifications are on for this phone', await until(async () => (await row.getAttribute('data-state')) === 'on', 8000), await row.innerText().catch(() => '(no row)'));
  await a.page.waitForTimeout(600);
  await a.page.screenshot({ path: join(SHOTS, 'result-2.png') });
  await a.ctx.close();

  // ── 2. A new sign-in: the Mac forgot the phone; the app hands it over by itself ──────────
  console.log('\n· 2. every device signed out, then a new sign-in with the permission granted');
  const rv = await mac(port, 'POST', 'devices/revoke-all');
  report.check('signing every device out drops the subscription (the 16:22 state: no device to push to)', rv.status === 200 && held() === 0, JSON.stringify(rv.json));
  const b = await phone('granted', true);
  report.check('signed in again, the home is on screen', await until(() => drawerShown(b.page), 25000));
  report.check('with no tap the Mac holds this phone\'s subscription again', await until(async () => held() === 1, 15000), `held=${held()}`);
  report.check('no prompt was raised and no card is shown', (await b.page.evaluate(() => window.__push.prompts)) === 0 && (await b.page.locator('[data-testid="pg-push-ask"]').count()) === 0);
  const status = await b.page.evaluate(async () => (await fetch('/api/handsfree/push/subscription', { credentials: 'same-origin' })).json());
  report.check('the Mac answers "subscribed" with a tag, never the endpoint', status.subscribed === true && /^[0-9a-f]{16}$/.test(status.endpointTag ?? '') && !JSON.stringify(status).includes('owner-iphone'), JSON.stringify(status).slice(0, 160));
  await b.page.locator('[data-testid="pg-mac-disc"]').click();
  await until(async () => (await b.page.locator('[data-testid="push-optin"]').getAttribute('data-state')) === 'on', 8000);
  await b.page.waitForTimeout(600);
  await b.page.screenshot({ path: join(SHOTS, 'result-3.png') });

  // The app goes to the background (home swipe): the next notice is an iOS notification.
  await b.page.evaluate(async () => { await fetch('/api/handsfree/phone/away', { method: 'POST', credentials: 'same-origin' }); });
  await b.ctx.close();
  const from = fake.got.length;
  sockets.push(await laptopTurn(port, 'Release notes for the lantern app'));
  const landed = await until(async () => fake.got.slice(from).some((g) => decryptPush(keys, g.body)?.kind === 'turn'), 20000);
  report.check('a finished turn reaches the phone\'s push service, and the phone\'s keys decrypt it', landed, JSON.stringify(fake.got.slice(from).map((g) => decryptPush(keys, g.body))).slice(0, 300));

  const errs = errors.filter((e) => !/__TAURI|status of 401|status of 404/i.test(e));
  report.check('no console errors', errs.length === 0, errs.slice(0, 8).join('\n      '));
} catch (err) {
  report.check('the run completed', false, String(err?.stack ?? err));
} finally {
  for (const s of sockets) { try { s.terminate(); } catch { /* gone */ } }
  try { await browser?.close(); } catch { /* gone */ }
  if (port) { try { await fetch(`http://127.0.0.1:${port}/api/handsfree/mac/stop`, { method: 'POST' }); } catch { /* gone */ } }
  try { server?.kill('SIGTERM'); } catch { /* gone */ }
  try { fake?.close(); } catch { /* gone */ }
}
console.log(`\n${report.pass} passed, ${report.fails.length} failed`);
if (report.fails.length) { for (const f of report.fails) console.log(`  ✗ ${f}`); process.exit(1); }
process.exit(0);
