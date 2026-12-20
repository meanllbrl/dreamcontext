#!/usr/bin/env node
/**
 * The phone's Super chat reopened while a turn runs (owner 2026-12-11: "Sürekli earlier
 * conversation kısmını görüyorum"): no "earlier conversation ↑ · resumed" divider between his
 * message and the reply to it, and no "Starting Claude…" while Claude is already working.
 *
 *   npm run build && node scripts/verify/phone-resume-divider.mjs [shot-prefix]
 *
 * The real server over Mac mode's loopback tunnel stand-in (as phone-super-restart.mjs), a
 * signed-in phone at 390x844, and a stand-in `claude` that echoes; a message starting "slow"
 * is written to the transcript at once and answered 25 s later.
 *   1. The phone is in the live Super chat; a first exchange.
 *   2. He sends "slow …": while it runs, the phone app is reopened (page reload).
 *      Shot `<prefix>1.png`: the reopened chat during the live turn.
 *   3. The answer lands. Shot `<prefix>2.png`: the reopened chat after the reply.
 * Shots: tmp/verify-phone-resume-divider/
 */

import { spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import { chmodSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { chatShown, drawerShape, drawerShown, openSuper, submit } from './lib/phone-shell.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(realpathSync(tmpdir()), 'dreamcontext-verify-phone-resume-divider');
const HOME = join(SCRATCH, 'home');
const PROJ = join(SCRATCH, 'proj');
const POWER_LOG = join(SCRATCH, 'power.log');
const SHOTS = join(REPO, 'tmp', 'verify-phone-resume-divider');
const PREFIX = process.argv[2] || 'result-';
const CLI = join(REPO, 'dist', 'index.js');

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
    const answer = () => {
      const message = { role: 'assistant', content: [{ type: 'text', text: said }] };
      row({ type: 'assistant', message }); out({ type: 'assistant', message });
      out({ type: 'result', subtype: 'success', is_error: false, result: said, num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1 }, session_id: sid });
    };
    if (text.startsWith('slow')) setTimeout(answer, 25000); else answer();
  }
});
process.stdin.on('end', () => setTimeout(() => process.exit(0), 26000));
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

let server = null;
let browser = null;
const sockets = [];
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
  const en = await api(port, 'POST', '/api/super/enable', {});
  const SUPER = en.json.session;
  report.check('the hand-over records a super session', en.status === 200 && typeof SUPER === 'string');
  const ws = new NodeWs(`ws://127.0.0.1:${port}/api/agent/chat?vault=proj&bypass=0&mode=super&sessionId=${SUPER}`);
  ws.on('error', () => {});
  sockets.push(ws);
  await new Promise((r) => { ws.on('open', r); ws.on('close', r); });

  browser = await chromium.launch();
  const ctx = await browser.newContext({ ...devices['iPhone 13'], viewport: { width: 390, height: 844 } });
  await markAnnouncementsSeen(ctx, `http://127.0.0.1:${port}`);
  const phone = await ctx.newPage();
  const vis = (sel) => phone.locator(`${sel}:visible`);
  const paneText = async () => (await vis('.chat-pane').first().innerText().catch(() => '')).replace(/\s+/g, ' ');
  const intoSuper = async () => {
    for (let i = 0; i < 3; i++) { const x = phone.locator('.announcements-modal-close'); if (!(await x.count())) break; await x.first().click().catch(() => {}); await phone.waitForTimeout(300); }
    await until(async () => (await chatShown(phone)) || (await drawerShown(phone)), 20000);
    if (!(await chatShown(phone)) && await drawerShown(phone)) {
      await until(async () => (await drawerShape(phone, 'proj')).super, 20000);
      await openSuper(phone);
    }
    return until(async () => (await chatShown(phone)) && (await vis('.chat-cmp-input').count()) > 0, 15000);
  };
  const dividerShown = async () => (await vis('.chat-history-divider:not(.chat-feed-boundary):not([data-feed-live])').count()) > 0;

  console.log('\n── 1. The phone in the live Super chat');
  await phone.goto(qr, { waitUntil: 'domcontentloaded', timeout: 45_000 });
  report.check('signed in, landed in the project', await until(async () => phone.url().includes('vault=proj'), 25000), phone.url());
  report.check('the Super chat opens', await intoSuper());
  const send = async (text) => { const box = vis('.chat-cmp-input').first(); await box.click(); await box.fill(text); await phone.waitForTimeout(150); await submit(phone); };
  await send('Logolar gelmiyor');
  report.check('its answer comes back', await until(async () => (await paneText()).includes('ECHO Logolar gelmiyor'), 20000), (await paneText()).slice(-160));
  // A scratch project's transcript folder is cold: the server's index takes it in within one sweep
  // (≤ 60 s, transcript-locate.ts). A real Super's folder is hot; wait for the read here.
  report.check('the Mac reads the conversation back', await until(async () => ((await api(port, 'GET', `/api/agent/chat-history?claudeId=${SUPER}`)).json.items ?? []).length > 0, 75000, 1000));

  console.log('\n── 2. A long turn runs; the phone app is reopened under it');
  await send('slow: Sen tam neyi çözdün?');
  await sleep(1500);
  await phone.reload({ waitUntil: 'domcontentloaded' });
  report.check('the reopened phone is back in the Super chat', await intoSuper());
  report.check('his message is on screen', await until(async () => (await paneText()).includes('Sen tam neyi çözdün'), 15000));
  await sleep(3000);
  const t1 = await paneText();
  await phone.screenshot({ path: join(SHOTS, `${PREFIX}1.png`) });
  report.check('no "earlier conversation" divider during the live turn', !(await dividerShown()));
  report.check('no "Starting Claude…" while the turn already runs', !/Starting Claude/.test(t1), t1.slice(-200));

  console.log('\n── 3. The answer lands in the reopened chat');
  report.check('the answer arrives', await until(async () => (await paneText()).includes('ECHO slow'), 40000), (await paneText()).slice(-160));
  await sleep(800);
  await phone.screenshot({ path: join(SHOTS, `${PREFIX}2.png`) });
  report.check('still no divider between his message and the reply', !(await dividerShown()));
} catch (err) {
  report.check('the run completed', false, String(err?.stack ?? err).slice(0, 600));
} finally {
  for (const s of sockets) { try { s.close(); } catch { /* gone */ } }
  await browser?.close().catch(() => {});
  server?.kill();
}
console.log(`\n${report.pass} passed, ${report.fails.length} failed${report.fails.length ? `:\n  - ${report.fails.join('\n  - ')}` : ''}`);
console.log(`screenshots: ${SHOTS}`);
process.exit(report.fails.length ? 1 : 0);
