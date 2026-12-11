#!/usr/bin/env node
/**
 * The phone's in-app notice, observed end to end (owner 2026-12-11: "Ben uygulama içindeyken
 * bildirim dışardan gelmemeli, in-app şeklinde gelmeli").
 *
 *   npm run build && node scripts/verify/handsfree-inapp-banner.mjs
 *
 * WHAT IT DRIVES: the real dashboard server (scratch HOME, a `claude` stand-in,
 * `DREAMCONTEXT_MAC_VERIFY_FAKE_TUNNEL=1`), Mac mode on for one project, the phone signed in at
 * 402 x 874 @3x (the owner's iPhone) and on its home screen. Two laptop chats then finish a turn
 * each, the very edge that pushes an iOS notification. With the phone app in front:
 *
 *   banner    the in-app banner drops from the top, under the status bar, within a few change asks
 *   merge     the two notices read as ONE banner with a "+1" count
 *   tap       tapping it opens that chat on the phone (no reload)
 *   away      `POST /api/handsfree/phone/away` answers for the signed-in phone
 *
 * Screenshots (light, dark): DC_SHOTS (default /tmp/hf-inapp-shots).
 */
import { spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTheme } from './lib/measure.mjs';
import { drawerShown } from './lib/phone-shell.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(realpathSync(tmpdir()), 'dreamcontext-verify-inapp-banner');
const HOME = join(SCRATCH, 'home');
const PROJ = join(SCRATCH, 'lantern');
const SPAWNS = join(HOME, 'spawns.log');
const SHOTS = process.env.DC_SHOTS || '/tmp/hf-inapp-shots';
const CLI = process.env.DC_CLI || join(REPO, 'dist', 'index.js');

const STANDIN = `#!${process.execPath}
const fs = require('node:fs'); const path = require('node:path'); const crypto = require('node:crypto');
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

function setupScratch() {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(HOME, '.local', 'bin'), PROJ, SHOTS]) mkdirSync(d, { recursive: true });
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, STANDIN);
  chmodSync(bin, 0o755);
  // A fictional project (synthetic-fixtures-for-published-artifacts): these screenshots are shown.
  spawnSync('git', ['init', '-q'], { cwd: PROJ });
  cli(['init', '-y', '--name', 'lantern', '--description', 'A scratch project for the in-app notice check'], PROJ);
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

async function startServer(port) {
  const PATH = ['/usr/bin', '/bin', '/usr/sbin', '/sbin', dirname(process.execPath), join(HOME, '.local', 'bin')].join(':');
  const srv = spawn(process.execPath, [CLI, 'dashboard', '--no-open', '-p', String(port)], {
    cwd: PROJ,
    env: { ...process.env, HOME, PATH, DREAMCONTEXT_DESKTOP: '1', DREAMCONTEXT_MAC_VERIFY_POWER_LOG: join(SCRATCH, 'power.log'), DREAMCONTEXT_MAC_VERIFY_FAKE_TUNNEL: '1' },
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
  const ws = new NodeWs(`ws://127.0.0.1:${port}/api/agent/chat?vault=lantern&bypass=0`);
  ws.on('error', () => {});
  await new Promise((r) => ws.on('open', r));
  ws.send(JSON.stringify({ type: 'user', text }));
  return ws;
}

let server = null;
let browser = null;
let port = 0;
const errors = [];
const sockets = [];

try {
  const { chromium, devices } = await import('@playwright/test');
  console.log(`· build: ${CLI}\n· shots: ${SHOTS}`);
  setupScratch();
  browser = await chromium.launch();
  port = await freePort();
  server = await startServer(port);
  report.check('Mac mode is set up', (await mac(port, 'POST', 'setup', {})).status === 200);
  const started = await mac(port, 'POST', 'start', { vaults: ['lantern'] });
  report.check('Mac mode starts (loopback stand-in tunnel)', started.status === 200 && !!started.json.url, JSON.stringify(started.json).slice(0, 200));

  let n = 0;
  for (const theme of ['light', 'dark']) {
    n += 1;
    console.log(`\n· the phone (${theme})`);
    const ctx = await browser.newContext({ ...devices['iPhone 13'], viewport: { width: 402, height: 874 }, deviceScaleFactor: 3, colorScheme: theme });
    await setTheme(ctx, theme);
    const page = await ctx.newPage();
    page.on('console', (m) => { if (m.type() === 'error') errors.push(`${theme}: ${m.text().slice(0, 200)}`); });
    page.on('pageerror', (e) => errors.push(`${theme} pageerror: ${String(e).slice(0, 200)}`));
    const qr = (await mac(port, 'POST', 'qr')).json.url;
    await page.goto(qr, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    report.check(`${theme}: signed in, the home is on screen`, await until(() => drawerShown(page), 25000));
    // Let the change hub beat at least once (the phone is in front).
    await until(async () => (await page.evaluate(() => performance.getEntriesByType('resource').some((e) => e.name.includes('/api/changes')))), 15000);
    await page.waitForTimeout(1500);

    const titles = theme === 'light' ? ['Release notes for the lantern app', 'Tidy the onboarding copy'] : ['Why does the sync badge flicker?', 'Draft the pricing page'];
    for (const t of titles) sockets.push(await laptopTurn(port, t));
    const banner = page.locator('[data-testid="pg-inapp"]');
    const shown = await until(async () => (await banner.count()) === 1 && /\+1/.test(await banner.innerText()), 20000, 50);
    report.check(`${theme}: two finished turns arrive as ONE in-app banner with "+1"`, shown, shown ? '' : await banner.innerText().catch(() => '(none)'));
    if (shown) {
      await page.waitForTimeout(350);
      await page.screenshot({ path: join(SHOTS, `result-${n}.png`) });
      const box = await banner.boundingBox();
      report.check(`${theme}: the banner sits at the top, full width less 10 px margins (${JSON.stringify(box)})`, !!box && box.y < 40 && Math.abs(box.width - 382) <= 2);
      const text = await banner.innerText();
      report.check(`${theme}: it names who and one line ("${text.replace(/\n/g, ' | ')}")`, text.length > 4);
      await banner.locator('button').click();
      report.check(`${theme}: a tap opens that chat on the phone`, await until(async () => (await page.locator('[data-testid="pg-nav-header"]').isVisible().catch(() => false)), 10000));
      report.check(`${theme}: the banner is gone after the tap`, await until(async () => (await banner.count()) === 0, 3000));
    }
    const away = await page.evaluate(async () => (await fetch('/api/handsfree/phone/away', { method: 'POST', credentials: 'same-origin' })).status);
    report.check(`${theme}: the away beacon answers for the signed-in phone (${away})`, away === 200);
    await ctx.close();
  }
  const errs = errors.filter((e) => !/__TAURI|status of 401|status of 404/i.test(e));
  report.check('no console errors', errs.length === 0, errs.slice(0, 8).join('\n      '));
} catch (err) {
  report.check('the run completed', false, String(err?.stack ?? err));
} finally {
  for (const s of sockets) { try { s.terminate(); } catch { /* gone */ } }
  try { await browser?.close(); } catch { /* gone */ }
  if (port) { try { await fetch(`http://127.0.0.1:${port}/api/handsfree/mac/stop`, { method: 'POST' }); } catch { /* gone */ } }
  try { server?.kill('SIGTERM'); } catch { /* gone */ }
}
console.log(`\n${report.pass} passed, ${report.fails.length} failed`);
if (existsSync(SPAWNS)) console.log(`· stand-in spawns: ${readFileSync(SPAWNS, 'utf-8').trim().split('\n').length}`);
if (report.fails.length) { for (const f of report.fails) console.log(`  ✗ ${f}`); process.exit(1); }
process.exit(0);
