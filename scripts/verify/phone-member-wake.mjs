#!/usr/bin/env node
/**
 * The phone writes to an AI Team member the Mac is NOT running (owner 2026-12-07: "AI team üyesine
 * yazmaya çalıştığımda çok geç yükleniyor ve uyanmıyor").
 *
 *   npm run build && node scripts/verify/phone-member-wake.mjs [shots-dir]
 *
 * The real server over Mac mode's loopback tunnel stand-in (as phone-super-restart.mjs), a
 * signed-in phone at 390x844, a stand-in `claude` that echoes, and an approved member `rota` whose
 * Super the Mac does not run (never opened on the Mac, so never born either).
 *   1. The phone taps the member's row: it asks the Mac to wake it
 *      (POST /api/agent/super-wake?superId=m:rota), the Mac starts its Super with no window, and
 *      the member's chat opens with its composer (time measured from the tap).
 *   2. The owner writes; the member answers (time measured from the send).
 *   3. Back and in again: the live member opens at once.
 * Screenshots: <shots-dir> (default tmp/verify-phone-member-wake/), timings in timings.json there.
 */

import { spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import { chmodSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { back, chatShown, drawerShown, expand, submit } from './lib/phone-shell.mjs';
import { cleanEnv } from './lib/super-scratch.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(realpathSync(tmpdir()), 'dreamcontext-verify-phone-member-wake');
const HOME = join(SCRATCH, 'home');
const PROJ = join(SCRATCH, 'proj');
const POWER_LOG = join(SCRATCH, 'power.log');
const SHOTS = process.argv[2] ? resolve(process.argv[2]) : join(REPO, 'tmp', 'verify-phone-member-wake');
const CLI = join(REPO, 'dist', 'index.js');
const MEMBER = 'rota';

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
    const said = text.startsWith('[super') ? 'Nothing needs you.' : 'ECHO ' + text;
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
async function until(fn, ms = 15000, step = 100) {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { if (await fn()) return true; } catch { /* retry */ } await sleep(step); }
  return false;
}
const cli = (args, cwd = PROJ) => spawnSync(process.execPath, [CLI, ...args], { cwd, env: cleanEnv(HOME), encoding: 'utf-8' });
const must = (label, r) => { if (r.status !== 0) throw new Error(`${label}: ${r.stderr || r.stdout}`); };

function setupScratch() {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(HOME, '.local', 'bin'), PROJ, SHOTS]) mkdirSync(d, { recursive: true });
  spawnSync('git', ['init', '-q'], { cwd: PROJ });
  mkdirSync(join(HOME, '.claude', 'projects', PROJ.replace(/[^a-zA-Z0-9]/g, '-')), { recursive: true });
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, STANDIN);
  chmodSync(bin, 0o755);
  must('init', cli(['init', '-y', '--name', 'proj', '--description', 'A scratch project for the phone member check']));
  must('vaults add', cli(['vaults', 'add', 'proj', PROJ]));
  must('agents create', cli(['agents', 'create', MEMBER, '--title', 'Rota', '--prompt', 'Plans the routes and answers the owner.']));
  must('approve', cli(['automations', 'approve', MEMBER, '-y']));
}

function freePort() {
  return new Promise((done, reject) => {
    const srv = net.createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => done(port)); });
  });
}

async function startServer(port) {
  const PATH = ['/usr/bin', '/bin', '/usr/sbin', '/sbin', dirname(process.execPath), join(HOME, '.local', 'bin')].join(':');
  const srv = spawn(process.execPath, [CLI, 'dashboard', '--no-open', '-p', String(port)], {
    cwd: PROJ,
    env: { ...cleanEnv(HOME), PATH, DREAMCONTEXT_MAC_VERIFY_POWER_LOG: POWER_LOG, DREAMCONTEXT_MAC_VERIFY_FAKE_TUNNEL: '1' },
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

let server = null;
let browser = null;
const timings = {};
try {
  const { chromium, devices } = await import('@playwright/test');
  console.log('· scratch vault with an approved member, server, Mac mode over the loopback stand-in…');
  setupScratch();
  const port = await freePort();
  server = await startServer(port);
  report.check('Mac mode is set up', (await api(port, 'POST', '/api/handsfree/mac/setup', {})).status === 200);
  report.check('Mac mode starts for the project', (await api(port, 'POST', '/api/handsfree/mac/start', { vaults: ['proj'] })).status === 200);
  const qr = (await api(port, 'POST', '/api/handsfree/mac/qr')).json.url;
  const en = await api(port, 'POST', '/api/super/enable', {});
  report.check('the project is handed over (main Super on)', en.status === 200, JSON.stringify(en.json).slice(0, 200));

  browser = await chromium.launch();
  const ctx = await browser.newContext({ ...devices['iPhone 13'], viewport: { width: 390, height: 844 } });
  await markAnnouncementsSeen(ctx, `http://127.0.0.1:${port}`);
  const phone = await ctx.newPage();
  const errors = []; const wakes = [];
  phone.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });
  phone.on('pageerror', (e) => errors.push(`pageerror: ${String(e).slice(0, 200)}`));
  phone.on('response', (r) => { if (r.url().includes('/api/agent/super-wake')) wakes.push(`${r.status()} ${new URL(r.url()).search}`); });
  const vis = (sel) => phone.locator(`${sel}:visible`);
  const paneText = async () => (await vis('.chat-pane').first().innerText().catch(() => '')).replace(/\s+/g, ' ');
  const memberRow = () => phone.locator(`[data-testid="pg-row-member:proj:${MEMBER}"] .pg-chat-row`);
  const composerUp = async () => (await chatShown(phone)) && (await vis('.chat-cmp-input').count()) > 0;

  await phone.goto(qr, { waitUntil: 'domcontentloaded', timeout: 45_000 });
  report.check('signed in, landed in the project', await until(async () => phone.url().includes('vault=proj'), 25000), phone.url());
  for (let i = 0; i < 3; i++) { const x = phone.locator('.announcements-modal-close'); if (!(await x.count())) break; await x.first().click().catch(() => {}); await phone.waitForTimeout(300); }
  report.check('the chats list is open', await until(() => drawerShown(phone), 20000));
  await expand(phone, 'proj');
  report.check('the member\'s row is listed', await until(async () => (await memberRow().count()) > 0, 20000));
  await phone.screenshot({ path: join(SHOTS, '1-home-member-row.png') });

  console.log('\n── 1. The phone taps a member the Mac does not run');
  const t0 = Date.now();
  await memberRow().first().click();
  const opened = await until(composerUp, 30000);
  timings.openMs = opened ? Date.now() - t0 : null;
  report.check(`the member's chat opens with its composer (${timings.openMs ?? '>30000'} ms from the tap)`, opened, (await paneText()).slice(-200));
  report.check('the phone asked the Mac to wake THIS member', wakes.some((w) => w.startsWith('200') && w.includes(`superId=m%3A${MEMBER}`)), JSON.stringify(wakes));
  await phone.screenshot({ path: join(SHOTS, '2-member-open.png') });

  console.log('\n── 2. The owner writes; the member answers');
  if (opened) {
    const box = vis('.chat-cmp-input').first();
    await box.click(); await box.fill('merhaba Rota'); await phone.waitForTimeout(150);
    const t1 = Date.now();
    await submit(phone);
    const answered = await until(async () => (await paneText()).includes('ECHO merhaba Rota'), 30000);
    timings.answerMs = answered ? Date.now() - t1 : null;
    timings.tapToAnswerMs = answered ? Date.now() - t0 : null;
    report.check(`the member answers (${timings.answerMs ?? '>30000'} ms from the send; ${timings.tapToAnswerMs ?? '-'} ms from the tap)`, answered, (await paneText()).slice(-200));
  } else {
    // What the owner saw: the chat never took his words.
    await phone.waitForTimeout(9000);
    timings.answerMs = null;
    report.check('the member answers', false, `no composer; the pane says: ${(await paneText()).slice(-200)}`);
  }
  await phone.screenshot({ path: join(SHOTS, '3-member-answered.png') });

  console.log('\n── 3. Back and in again: the live member opens at once');
  const before = wakes.length;
  await back(phone);
  report.check('back on the chats list', await until(() => drawerShown(phone), 10000));
  const t2 = Date.now();
  await memberRow().first().click();
  const again = await until(composerUp, 15000);
  timings.reopenMs = again ? Date.now() - t2 : null;
  report.check(`it opens again (${timings.reopenMs ?? '>15000'} ms)`, again);
  report.check('the second open asks the Mac again and is answered live (200)', await until(async () => wakes.length > before, 5000) && wakes.slice(before).every((w) => w.startsWith('200')), JSON.stringify(wakes));
  report.check('its earlier answer is still there', (await paneText()).includes('ECHO merhaba Rota'), (await paneText()).slice(-200));
  await phone.screenshot({ path: join(SHOTS, '4-member-reopen.png') });

  report.check('no console error on the phone', errors.filter((e) => !/WebSocket|403/i.test(e)).length === 0, errors.slice(0, 6).join(' | '));
} catch (err) {
  report.check('the run completed', false, String(err?.stack ?? err).slice(0, 600));
} finally {
  await browser?.close().catch(() => {});
  server?.kill();
}
writeFileSync(join(SHOTS, 'timings.json'), `${JSON.stringify({ ...timings, pass: report.pass, fails: report.fails }, null, 2)}\n`);
console.log(`\ntimings: ${JSON.stringify(timings)}`);
console.log(`${report.pass} passed, ${report.fails.length} failed${report.fails.length ? `:\n  - ${report.fails.join('\n  - ')}` : ''}`);
console.log(`screenshots: ${SHOTS}`);
process.exit(report.fails.length ? 1 : 0);
