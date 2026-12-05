#!/usr/bin/env node
/**
 * The phone while its project's Super Agent restarts or is closed (owner 2026-12-05: "süper
 * çalışırken mobilde bu tip bir ara ekran görmek çok kötü", "Kapalı superi açamıyor").
 *
 *   npm run build && node scripts/verify/phone-super-restart.mjs
 *
 * The real server over Mac mode's loopback tunnel stand-in (as handsfree-super-phone.mjs), a
 * signed-in phone at 390x844, and a stand-in `claude` that echoes.
 *   1. The phone is in the live Super chat.
 *   2. The Super's process ends under the open chat: sampled every 100 ms, the empty Chat page
 *      ("No open chats") never shows; the chat says Starting while the phone starts it once
 *      (POST /api/agent/super-wake), the mirror joins and the Super answers.
 *   3. It ends again: no second silent start, the chat says it is not running with a Start tap;
 *      back to the drawer, a tap on the closed row lands in the Super chat (never the empty page),
 *      starts it, and the woken Super answers.
 * Screenshots: tmp/verify-phone-super-restart/*.png
 */


import { spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import { chmodSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { back, chatShown, drawerShape, drawerShown, openSuper, submit } from './lib/phone-shell.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(realpathSync(tmpdir()), 'dreamcontext-verify-phone-super-restart');
const HOME = join(SCRATCH, 'home');
const PROJ = join(SCRATCH, 'proj');
const POWER_LOG = join(SCRATCH, 'power.log');
const SHOTS = join(REPO, 'tmp', 'verify-phone-super-restart');
const CLI = join(REPO, 'dist', 'index.js');

/** Inert stand-in for `claude -p --input-format stream-json`: it echoes every user turn. */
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
    const text = ((o.message && o.message.content) || []).filter((b) => b.type === 'text').map((b) => b.text)[0] || '';
    if (!inited) { inited = true; out({ type: 'system', subtype: 'init', session_id: sid, model: 'claude-opus-5', cwd: process.cwd(), permissionMode: 'auto', slash_commands: [] }); }
    row({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } });
    const said = text.startsWith('[super') ? 'Two chats are running; nothing needs you.' : 'ECHO ' + text;
    const message = { role: 'assistant', content: [{ type: 'text', text: said }] };
    row({ type: 'assistant', message }); out({ type: 'assistant', message });
    out({ type: 'result', subtype: 'success', is_error: false, result: said, num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1 }, session_id: sid });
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

function setupScratch() {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(HOME, '.local', 'bin'), PROJ, SHOTS]) mkdirSync(d, { recursive: true });
  spawnSync('git', ['init', '-q'], { cwd: PROJ });
  mkdirSync(join(HOME, '.claude', 'projects', PROJ.replace(/[^a-zA-Z0-9]/g, '-')), { recursive: true });
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, STANDIN);
  chmodSync(bin, 0o755);
  cli(['init', '-y', '--name', 'proj', '--description', 'A scratch project for the Super Agent phone check']);
  const r = cli(['vaults', 'add', 'proj', PROJ]);
  if (r.status !== 0) throw new Error(`vaults add: ${r.stderr || r.stdout}`);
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
    env: { ...process.env, HOME, PATH, DREAMCONTEXT_DESKTOP: '1', DREAMCONTEXT_MAC_VERIFY_POWER_LOG: POWER_LOG, DREAMCONTEXT_MAC_VERIFY_FAKE_TUNNEL: '1' },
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

async function api(port, method, path, body) {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    method, headers: { 'X-Dreamcontext-Vault': 'proj', ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}


/** Is the project's empty Chat page ("No open chats") on screen right now? */
const emptyShown = (p) => p.evaluate(() => [...document.querySelectorAll('[data-testid="chat-empty"]')].some((e) => {
  const r = e.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden';
})).catch(() => false);

/** Sample the screen every 100 ms for `ms`: how many samples showed the empty Chat page, and
 *  whether the Super chat's Starting line showed (the first time it does, `shot` is taken). */
async function watchEmpty(p, ms, shot, untilStarting = false) {
  let seen = 0; let samples = 0; let starting = false;
  const end = Date.now() + ms;
  while (Date.now() < end && !(untilStarting && starting)) {
    samples++;
    if (await emptyShown(p)) seen++;
    if (!starting && await p.locator('[data-testid="mirror-starting"]:visible').count().catch(() => 0)) {
      starting = true;
      if (shot) await p.screenshot({ path: shot }).catch(() => {});
    }
    await sleep(100);
  }
  return { seen, samples, starting };
}

let server = null;
let browser = null;
const sockets = [];
const stopSuper = (sid) => spawnSync('pkill', ['-f', sid]);
try {
  const { chromium, devices } = await import('@playwright/test');
  const { WebSocket: NodeWs } = await import('ws');
  console.log('· scratch vault, server, Mac mode over the loopback stand-in…');
  setupScratch();
  const port = await freePort();
  server = await startServer(port);
  report.check('Mac mode is set up', (await api(port, 'POST', '/api/handsfree/mac/setup', {})).status === 200);
  report.check('Mac mode starts for the project', (await api(port, 'POST', '/api/handsfree/mac/start', { vaults: ['proj'] })).status === 200);
  const qr = (await api(port, 'POST', '/api/handsfree/mac/qr')).json.url;

  const laptop = (q) => {
    const ws = new NodeWs(`ws://127.0.0.1:${port}/api/agent/chat?vault=proj&bypass=0&${q}`);
    const s = { ws, frames: [], closed: null };
    ws.on('message', (d) => { try { s.frames.push(JSON.parse(String(d))); } catch { /* partial */ } });
    ws.on('close', (code) => { s.closed = code; });
    ws.on('error', () => {});
    sockets.push(s);
    return new Promise((resolve) => { ws.on('open', () => resolve(s)); ws.on('close', () => resolve(s)); });
  };

  const en = await api(port, 'POST', '/api/super/enable', {});
  const SUPER = en.json.session;
  report.check('the hand-over records a super session', en.status === 200 && typeof SUPER === 'string', JSON.stringify(en.json).slice(0, 200));
  const win = await laptop(`mode=super&sessionId=${SUPER}`);
  report.check('the window\'s Super Agent socket is open', win.closed === null);

  browser = await chromium.launch();
  const ctx = await browser.newContext({ ...devices['iPhone 13'], viewport: { width: 390, height: 844 } });
  await markAnnouncementsSeen(ctx, `http://127.0.0.1:${port}`);
  const phone = await ctx.newPage();
  const errors = []; const wakes = [];
  phone.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });
  phone.on('pageerror', (e) => errors.push(`pageerror: ${String(e).slice(0, 200)}`));
  phone.on('response', (r) => { if (r.url().includes('/api/agent/super-wake')) wakes.push(r.status()); });
  const vis = (sel) => phone.locator(`${sel}:visible`);
  const paneText = async () => (await vis('.chat-pane').first().innerText().catch(() => '')).replace(/\s+/g, ' ');
  const wire = () => phone.evaluate(async () => (await fetch('/api/agent/live-chats', { credentials: 'same-origin', headers: { 'X-Dreamcontext-Vault': 'proj' } })).json());

  console.log('\n── 1. The phone in the live Super chat');
  await phone.goto(qr, { waitUntil: 'domcontentloaded', timeout: 45_000 });
  report.check('signed in, landed in the project', await until(async () => phone.url().includes('vault=proj'), 25000), phone.url());
  for (let i = 0; i < 3; i++) { const x = phone.locator('.announcements-modal-close'); if (!(await x.count())) break; await x.first().click().catch(() => {}); await phone.waitForTimeout(300); }
  report.check('the drawer is open', await until(() => drawerShown(phone), 20000));
  report.check('the Super row is listed', await until(async () => (await drawerShape(phone, 'proj')).super, 20000));
  await openSuper(phone);
  report.check('the Super chat opens with its composer', await until(async () => (await chatShown(phone)) && (await vis('.chat-cmp-input').count()) > 0, 15000));
  const box = vis('.chat-cmp-input').first();
  await box.click(); await box.fill('first words'); await phone.waitForTimeout(150); await submit(phone);
  report.check('its answer comes back (the Super runs)', await until(async () => (await paneText()).includes('ECHO first words'), 20000), (await paneText()).slice(-160));

  console.log('\n── 2. The Super\'s process ends under the open chat: the phone stays and starts it once');
  stopSuper(SUPER);
  // Sampled from the moment the process ends until the Starting line shows: the phone reads the
  // Mac every 3 s, so the start goes out on the next read and the stand-in is back a second later.
  const w1 = await watchEmpty(phone, 15000, join(SHOTS, 'restart-starting.png'), true);
  report.check(`no empty Chat page while the Super is away (${w1.seen}/${w1.samples} samples)`, w1.seen === 0);
  report.check('the Super chat stays on screen, saying it is starting', w1.starting && await chatShown(phone), (await paneText()).slice(-120));
  report.check('the phone asked the Mac to start it (POST /agent/super-wake)', await until(async () => wakes.length > 0, 25000), JSON.stringify(wakes));
  report.check('the Mac runs the Super again', await until(async () => (await wire()).supers?.[0]?.live === true, 40000), JSON.stringify(await wire()).slice(0, 200));
  report.check('the mirror joins: the Starting line goes, the composer is back', await until(async () => (await vis('[data-testid="mirror-starting"]').count()) === 0 && (await vis('.chat-cmp-input').count()) > 0, 40000));
  const box1 = vis('.chat-cmp-input').first();
  await box1.click(); await box1.fill('after restart'); await phone.waitForTimeout(150); await submit(phone);
  report.check('the restarted Super answers the phone', await until(async () => (await paneText()).includes('ECHO after restart'), 25000), (await paneText()).slice(-160));
  await phone.screenshot({ path: join(SHOTS, 'restart-back.png') });

  console.log('\n── 3. It ends again: no second silent start; a plain line with Start, then a tap on the closed row');
  const wakesBefore = wakes.length;
  stopSuper(SUPER);
  report.check('the Mac lists the Super as not running again', await until(async () => (await wire()).supers?.[0]?.live === false, 20000));
  report.check('the chat says it is not running, with a Start tap (never "starting" with nothing starting)', await until(async () => (await vis('[data-testid="mirror-start-retry"]').count()) > 0, 20000), (await paneText()).slice(-120));
  const w2 = await watchEmpty(phone, 2000);
  report.check(`still no empty Chat page (${w2.seen}/${w2.samples} samples)`, w2.seen === 0);
  report.check('no second automatic start', wakes.length === wakesBefore, JSON.stringify(wakes));
  await phone.screenshot({ path: join(SHOTS, 'closed-start.png') });
  await back(phone);
  report.check('back on the drawer', await until(() => drawerShown(phone), 10000));
  await phone.screenshot({ path: join(SHOTS, 'drawer-super-closed.png') });
  await openSuper(phone);
  const w3 = await watchEmpty(phone, 2500);
  report.check(`the tap lands in the Super chat, never the empty Chat page (${w3.seen}/${w3.samples} samples)`, w3.seen === 0 && await chatShown(phone));
  await phone.screenshot({ path: join(SHOTS, 'tap-closed-super.png') });
  report.check('the tap asked the Mac to start it', await until(async () => wakes.length > wakesBefore, 25000), JSON.stringify(wakes));
  report.check('the Mac runs the Super again', await until(async () => (await wire()).supers?.[0]?.live === true, 40000));
  report.check('the mirror joins', await until(async () => (await vis('[data-testid="mirror-starting"], [data-testid="mirror-start-refused"]').count()) === 0 && (await vis('.chat-cmp-input').count()) > 0, 40000));
  const box2 = vis('.chat-cmp-input').first();
  await box2.click(); await box2.fill('back again'); await phone.waitForTimeout(150); await submit(phone);
  report.check('the woken Super answers the phone', await until(async () => (await paneText()).includes('ECHO back again'), 25000), (await paneText()).slice(-160));
  await phone.screenshot({ path: join(SHOTS, 'super-back.png') });

  report.check('no console error on the phone except the refused reconnects while the Super was away', errors.filter((e) => !/WebSocket|403|super-wake/i.test(e)).length === 0, errors.slice(0, 6).join(' | '));
} catch (err) {
  report.check('the run completed', false, String(err?.stack ?? err).slice(0, 600));
} finally {
  for (const s of sockets) { try { s.ws.close(); } catch { /* gone */ } }
  await browser?.close().catch(() => {});
  server?.kill();
}
console.log(`\n${report.pass} passed, ${report.fails.length} failed${report.fails.length ? `:\n  - ${report.fails.join('\n  - ')}` : ''}`);
console.log(`screenshots: ${SHOTS}`);
process.exit(report.fails.length ? 1 : 0);
