#!/usr/bin/env node
/**
 * The phone brings back only the chats the Mac runs, over the real phone listener (loopback
 * stand-in tunnel, no internet). A laptop opens one chat and leaves; two more are only in the
 * phone's stored tabs. Opening the phone starts nothing (an unsaved helper call is not a chat),
 * the list holds all three once each, a tap on a stopped one resumes exactly that one, and the
 * stored tabs are kept. Then the Mac does not answer live-chats: nothing starts, tabs are kept.
 *
 * `DC_CLI=<dist/index.js>` runs another build.
 * FAILURE POLICY: collect, don't fail fast; exit 0 iff every check passed.
 * Screenshots: tmp/verify-handsfree-phone-restore/*.png
 */

import { spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(realpathSync(tmpdir()), 'dreamcontext-verify-handsfree-phone-restore');
const HOME = join(SCRATCH, 'home');
const PROJ = join(SCRATCH, 'proj');
const POWER_LOG = join(SCRATCH, 'power.log');
const SPAWNS = join(HOME, 'spawns.log');
const SHOTS = join(REPO, 'tmp', 'verify-handsfree-phone-restore');
const CLI = process.env.DC_CLI || join(REPO, 'dist', 'index.js');

const STANDIN = `#!${process.execPath}
/** Inert stand-in for \`claude -p --input-format stream-json\` that logs every spawn. */
const fs = require('node:fs'); const path = require('node:path'); const crypto = require('node:crypto');
const argv = process.argv.slice(2);
if (!argv.includes('stream-json')) { process.stdout.write('{}\\n'); process.exit(0); }
const at = (f) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : ''; };
const sid = at('--session-id') || at('--resume') || crypto.randomUUID();
fs.appendFileSync(path.join(process.env.HOME, 'spawns.log'), JSON.stringify({ pid: process.pid, sid, resume: !!at('--resume'), helper: argv.includes('--no-session-persistence') }) + '\\n');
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
    else { this.fails.push(label); console.log(`  ✗ ${label}${detail ? `\n      ${detail}` : ''}`); }
  },
  note(msg) { console.log(`  ${msg}`); },
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000, step = 150) {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { if (await fn()) return true; } catch { /* retry */ } await sleep(step); }
  return false;
}
const cli = (args, cwd = PROJ) => spawnSync(process.execPath, [CLI, ...args], { cwd, env: { ...process.env, HOME }, encoding: 'utf-8' });
const spawns = () => (existsSync(SPAWNS) ? readFileSync(SPAWNS, 'utf-8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((s) => !s.helper) : []);

/** The three stored chats: two that run nowhere, one the laptop starts and drops. */
const OLD1 = crypto.randomUUID();
const OLD2 = crypto.randomUUID();
const LIVE = crypto.randomUUID();
const TITLES = { [OLD1]: 'Yesterday webhooks cleanup', [OLD2]: 'Yesterday invoice export', [LIVE]: 'Running release notes' };

function setupScratch() {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(HOME, '.local', 'bin'), PROJ, SHOTS]) mkdirSync(d, { recursive: true });
  spawnSync('git', ['init', '-q'], { cwd: PROJ });
  const tdir = join(HOME, '.claude', 'projects', PROJ.replace(/[^a-zA-Z0-9]/g, '-'));
  mkdirSync(tdir, { recursive: true });
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, STANDIN);
  chmodSync(bin, 0o755);
  cli(['init', '-y', '--name', 'proj', '--description', 'A scratch project for the phone restore check']);
  const r = cli(['vaults', 'add', 'proj', PROJ]);
  if (r.status !== 0) throw new Error(`vaults add: ${r.stderr || r.stdout}`);
  // Each stored chat has a transcript (the old ones from yesterday), so History can list it.
  const yesterday = Date.now() - 22 * 3600_000;
  for (const [i, id] of [OLD1, OLD2, LIVE].entries()) {
    const ts = new Date(yesterday + i * 60_000).toISOString();
    const rows = [
      { type: 'user', message: { role: 'user', content: [{ type: 'text', text: TITLES[id] }] } },
      { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: `Done: ${TITLES[id]}` }] } },
    ].map((o) => JSON.stringify({ ...o, cwd: PROJ, uuid: crypto.randomUUID(), timestamp: ts, sessionId: id }));
    writeFileSync(join(tdir, `${id}.jsonl`), `${rows.join('\n')}\n`);
  }
  // The roster both screens would read: the phone's own and the desktop's.
  const roster = {
    sessions: [OLD1, OLD2, LIVE].map((id) => ({ title: TITLES[id], bypass: false, minimized: false, size: 1, sessionId: id, kind: 'chat', pane: 0, ...(id === LIVE ? { active: true } : {}) })),
    activePane: 0,
  };
  for (const f of ['.agent-sessions.json', '.agent-sessions.phone.json']) writeFileSync(join(PROJ, '_dream_context', 'state', f), JSON.stringify(roster, null, 2));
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

let server = null;
let browser = null;
let port = 0;
const errors = [];
try {
  const { chromium, devices } = await import('@playwright/test');
  console.log(`· build: ${CLI}`);
  console.log(`· scratch vault, server, Mac mode over a loopback stand-in tunnel…`);
  setupScratch();
  port = await freePort();
  server = await startServer(port);
  const setup = await mac(port, 'POST', 'setup', {});
  report.check('Mac mode is set up', setup.status === 200, JSON.stringify(setup.json).slice(0, 160));

  // The one chat the Mac runs: a laptop socket opens it, then drops (no close frame), so the
  // child keeps running detached, the way a chat outlives a phone that left.
  const { WebSocket: NodeWs } = await import('ws');
  const laptop = new NodeWs(`ws://127.0.0.1:${port}/api/agent/chat?vault=proj&bypass=0&resume=${LIVE}`);
  laptop.on('error', () => {});
  await new Promise((r) => laptop.on('open', r));
  laptop.send(JSON.stringify({ type: 'user', text: 'draft the notes' }));
  report.check('the laptop started the one running chat', await until(() => spawns().length === 1, 15000), JSON.stringify(spawns()));
  await sleep(800);
  laptop.terminate();
  report.check('it keeps running detached on the Mac (live-chats lists it alone)', await until(async () => JSON.stringify(await liveIds(port)) === JSON.stringify([LIVE]), 10000), JSON.stringify(await liveIds(port).catch(() => [])));
  const before = spawns().length;

  browser = await chromium.launch();
  const started = await mac(port, 'POST', 'start', { vaults: ['proj'] });
  report.check('Mac mode starts (loopback stand-in tunnel)', started.status === 200 && !!started.json.url, JSON.stringify(started.json).slice(0, 200));
  const entry = (await mac(port, 'POST', 'qr')).json.url;
  const ctx = await browser.newContext({ ...devices['iPhone 13'], viewport: { width: 390, height: 844 } });
  const phone = await ctx.newPage();
  phone.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });
  phone.on('pageerror', (e) => errors.push(`pageerror: ${String(e).slice(0, 200)}`));
  await phone.goto(entry, { waitUntil: 'domcontentloaded', timeout: 45_000 });
  report.check('signed in, landed in the project', await until(async () => phone.url().includes('vault=proj'), 25000), phone.url());
  report.check('the phone opens on its chat list', await until(async () => (await phone.getByTestId('pg-home').count()) > 0, 25000));
  // The restore runs once the roster arrives; give it ample time to spawn, if it were going to.
  await phone.waitForTimeout(6000);
  for (let i = 0; i < 3; i++) { const x = phone.locator('.announcements-modal-close'); if (!(await x.count())) break; await x.first().click().catch(() => {}); await phone.waitForTimeout(300); }

  const after = spawns().slice(before);
  report.check('opening the phone started NO claude on the Mac', after.length === 0, JSON.stringify(after.map((s) => TITLES[s.sid] ?? s.sid)));
  report.check('the Mac still runs exactly the one chat', JSON.stringify(await liveIds(port)) === JSON.stringify([LIVE]), JSON.stringify(await liveIds(port)));

  const rows = (p) => p.locator('.pg-page:not([aria-hidden]) [data-testid="pg-list"] .pg-chat-row');
  let v = [];
  report.check('the list holds the running chat and the stopped ones, once each', await until(async () => {
    v = await rows(phone).allTextContents();
    return v.length === 3 && [LIVE, OLD1, OLD2].every((id) => v.filter((x) => x.includes(TITLES[id])).length === 1);
  }, 15000), JSON.stringify(v));
  await phone.screenshot({ path: join(SHOTS, '390x844-list.png') });
  const rosterFile = join(PROJ, '_dream_context', 'state', '.agent-sessions.phone.json');
  await rows(phone).filter({ hasText: TITLES[OLD1] }).first().click();
  report.check('a tap on a stopped chat resumes it: exactly one spawn, for it', await until(() => {
    const s = spawns().slice(before);
    return s.length === 1 && s[0].sid === OLD1 && s[0].resume;
  }, 15000), JSON.stringify(spawns().slice(before)));
  await phone.waitForTimeout(2500);
  await phone.screenshot({ path: join(SHOTS, '390x844-resumed.png') });
  const stored = (() => { try { return JSON.parse(readFileSync(rosterFile, 'utf-8')).sessions.map((m) => m.sessionId); } catch { return null; } })();
  report.check('the stored roster holds all three', !!stored && [LIVE, OLD1, OLD2].every((id) => stored.includes(id)), JSON.stringify(stored));

  const errs = errors.filter((e) => !/__TAURI|status of 401/.test(e));
  report.check('no console errors on the phone', errs.length === 0, errs.slice(0, 8).join('\n      '));

  // Review r1 (edge-cases): the Mac does not answer live-chats (a tunnel 502). The phone restores
  // nothing and starts nothing, and its next save still keeps the stored tabs it could not judge.
  // The fetch is failed inside the page: the app's service worker hides requests from routes.
  const home = phone.url();
  await phone.close();
  await ctx.addInitScript(() => {
    const real = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      return url.includes('/api/agent/live-chats') ? Promise.resolve(new Response('bad gateway', { status: 502 })) : real(input, init);
    };
  });
  const before2 = spawns().length;
  const phone2 = await ctx.newPage();
  await phone2.goto(home, { waitUntil: 'domcontentloaded', timeout: 45_000 });
  report.check('Mac unreachable: the phone opens on its chat list', await until(async () => (await phone2.getByTestId('pg-home').count()) > 0, 25000));
  await phone2.waitForTimeout(5000);
  for (let i = 0; i < 3; i++) { const x = phone2.locator('.announcements-modal-close'); if (!(await x.count())) break; await x.first().click().catch(() => {}); await phone2.waitForTimeout(300); }
  report.check('Mac unreachable: opening the phone started NO claude', spawns().length === before2, JSON.stringify(spawns().slice(before2)));
  let stored2 = null;
  try { stored2 = JSON.parse(readFileSync(rosterFile, 'utf-8')).sessions.map((m) => m.sessionId); } catch { stored2 = null; }
  report.check('Mac unreachable: the stored tabs it could not judge are kept', !!stored2 && stored2.includes(LIVE) && stored2.includes(OLD1), JSON.stringify(stored2));
  await phone2.screenshot({ path: join(SHOTS, '390x844-mac-unreachable.png') });
  console.log(`\n  screenshots: ${SHOTS}`);
} catch (err) {
  report.check('the run completed', false, String(err?.stack ?? err));
} finally {
  try { await browser?.close(); } catch { /* gone */ }
  if (port) { try { await fetch(`http://127.0.0.1:${port}/api/handsfree/mac/stop`, { method: 'POST' }); } catch { /* gone */ } }
  try { server?.kill('SIGTERM'); } catch { /* gone */ }
}
console.log(`\n${report.pass} passed, ${report.fails.length} failed`);
if (report.fails.length) { for (const f of report.fails) console.log(`  ✗ ${f}`); process.exit(1); }
process.exit(0);
