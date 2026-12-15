#!/usr/bin/env node
/**
 * The project's main agent is named and drawn as the PROJECT on the phone and in every notice
 * (owner 2026-12-13: "Super agent'ın ismi projenin kendisi ve profil fotoğrafı da projenin ikonu
 * olmalı", "mobil uygulamada da, bildirimlerde Super gibi bir başlık kullanma").
 *
 *   npm run build && node scripts/verify/agent-name-phone.mjs
 *
 * WHAT IT DRIVES: the real dashboard server (scratch HOME, a `claude` stand-in, the loopback
 * tunnel stand-in), a fictional project in the folder `lantern-brain` registered as `lantern`, with
 * a logo, its Super Agent handed over. The phone (390 x 844, touch) signs in and shows:
 *
 *   list      the chat list's row for the project's main agent: titled "lantern", never "Super Agent"
 *   header    its chat's header: "lantern" with the project's logo
 *   banner    the in-app notice (the notch pill) for the main agent's reply: titled "lantern",
 *             drawn with the project's logo; the notice's wire payload (the very payload an iOS
 *             push carries) is logged: title and `who`
 *
 * Screenshots: DC_SHOTS (default /tmp/agent-name-shots), `<tag>-list.png`, `<tag>-header.png`,
 * `<tag>-banner.png` (DC_TAG, default `result`). Checks pass only on the new naming; with an old
 * build (DC_CLI) it still shoots, for the before pictures.
 */
import { spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import { chmodSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { markAnnouncementsSeen, setTheme } from './lib/measure.mjs';
import { back, chatShown, drawerShown, openSuper } from './lib/phone-shell.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(realpathSync(tmpdir()), 'dreamcontext-verify-agent-name');
const HOME = join(SCRATCH, 'home');
const PROJ = join(SCRATCH, 'lantern-brain');
const SHOTS = process.env.DC_SHOTS || '/tmp/agent-name-shots';
const TAG = process.env.DC_TAG || 'result';
const CLI = process.env.DC_CLI || join(REPO, 'dist', 'index.js');
const NAME = 'lantern';

/** Inert stand-in for `claude -p --input-format stream-json`: it answers every user turn. */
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
    const said = text.startsWith('[super') ? 'Two chats are running; nothing needs you.' : 'The release notes are ready for your read.';
    setTimeout(() => {
      const message = { role: 'assistant', content: [{ type: 'text', text: said }] };
      row({ type: 'assistant', message }); out({ type: 'assistant', message });
      out({ type: 'result', subtype: 'success', is_error: false, result: said, num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1 }, session_id: sid });
    }, 1200);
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

/** A project logo for the fictional project (synthetic-fixtures-for-published-artifacts). */
async function drawLogo(browser, file) {
  const page = await browser.newPage({ viewport: { width: 256, height: 256 } });
  await page.setContent('<body style="margin:0"><div style="width:256px;height:256px;display:grid;place-items:center;background:linear-gradient(140deg,#f59e0b,#ea580c);font:700 132px -apple-system,system-ui,sans-serif;color:#fff">L</div></body>');
  await page.screenshot({ path: file });
  await page.close();
}

async function setupScratch(browser) {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(HOME, '.local', 'bin'), PROJ, SHOTS]) mkdirSync(d, { recursive: true });
  spawnSync('git', ['init', '-q'], { cwd: PROJ });
  mkdirSync(join(HOME, '.claude', 'projects', PROJ.replace(/[^a-zA-Z0-9]/g, '-')), { recursive: true });
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, STANDIN);
  chmodSync(bin, 0o755);
  cli(['init', '-y', '--name', NAME, '--description', 'A scratch project for the agent name check']);
  const r = cli(['vaults', 'add', NAME, PROJ]);
  if (r.status !== 0) throw new Error(`vaults add: ${r.stderr || r.stdout}`);
  mkdirSync(join(PROJ, '_dream_context', 'assets'), { recursive: true });
  await drawLogo(browser, join(PROJ, '_dream_context', 'assets', 'logo.png'));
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

async function api(port, method, path, body) {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    method, headers: { 'X-Dreamcontext-Vault': NAME, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

let server = null;
let browser = null;
const sockets = [];
try {
  const { chromium, devices } = await import('@playwright/test');
  const { WebSocket: NodeWs } = await import('ws');
  console.log(`· build: ${CLI}\n· shots: ${SHOTS} (${TAG})`);
  browser = await chromium.launch();
  await setupScratch(browser);
  const port = await freePort();
  server = await startServer(port);
  report.check('Mac mode is set up', (await api(port, 'POST', '/api/handsfree/mac/setup', {})).status === 200);
  const started = await api(port, 'POST', '/api/handsfree/mac/start', { vaults: [NAME] });
  report.check('Mac mode starts for the project', started.status === 200, JSON.stringify(started.json).slice(0, 200));
  const qr = (await api(port, 'POST', '/api/handsfree/mac/qr')).json.url;

  const en = await api(port, 'POST', '/api/super/enable', {});
  const SUPER = en.json.session;
  report.check('the Super Agent is handed over', en.status === 200 && typeof SUPER === 'string', JSON.stringify(en.json).slice(0, 200));
  const win = new NodeWs(`ws://127.0.0.1:${port}/api/agent/chat?vault=${NAME}&bypass=0&mode=super&sessionId=${SUPER}`);
  win.on('error', () => {});
  sockets.push(win);
  await new Promise((r) => { win.on('open', r); win.on('close', r); });

  const ctx = await browser.newContext({ ...devices['iPhone 13'], viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, colorScheme: 'dark' });
  await setTheme(ctx, 'dark');
  await markAnnouncementsSeen(ctx, `http://127.0.0.1:${port}`);
  const phone = await ctx.newPage();
  // Every in-app notice the server hands the phone (the push payload, `inapp` on /api/changes).
  const notices = [];
  phone.on('response', async (r) => {
    if (!r.url().includes('/api/changes')) return;
    try { const j = await r.json(); for (const e of j?.inapp ?? []) notices.push(e); } catch { /* not json */ }
  });
  await phone.goto(qr, { waitUntil: 'domcontentloaded', timeout: 45_000 });
  for (let i = 0; i < 3; i++) { const x = phone.locator('.announcements-modal-close'); if (!(await x.count())) break; await x.first().click().catch(() => {}); await phone.waitForTimeout(300); }
  report.check('the phone is signed in, its home on screen', await until(() => drawerShown(phone), 25000));

  console.log('\n── the chat list');
  const row = phone.locator(`[data-testid="pg-row-super:${NAME}"]:visible`).first();
  report.check('the main agent\'s row is listed', await until(async () => (await row.count()) > 0, 20000));
  await until(async () => (await row.locator('img').count()) > 0, 5000);
  await phone.waitForTimeout(800);
  const rowText = (await row.innerText().catch(() => '')).replace(/\s+/g, ' ');
  report.check(`the row is titled with the project's name, never "Super" ("${rowText.slice(0, 80)}")`, rowText.startsWith(NAME) && !/super/i.test(rowText));
  report.check('the row draws the project\'s logo', (await row.locator('img').count()) > 0);
  await phone.screenshot({ path: join(SHOTS, `${TAG}-list.png`) });

  console.log('\n── its chat\'s header');
  await openSuper(phone, NAME);
  report.check('its chat opens', await until(() => chatShown(phone), 15000));
  const head = phone.locator('[data-testid="pg-nav-header"]:visible').first();
  await until(async () => (await head.locator('img').count()) > 0, 5000);
  await phone.waitForTimeout(1200);
  const headText = (await head.innerText().catch(() => '')).replace(/\s+/g, ' ');
  report.check(`the header names the project, never "Super" ("${headText.slice(0, 80)}")`, headText.includes(NAME) && !/super/i.test(headText));
  await phone.screenshot({ path: join(SHOTS, `${TAG}-header.png`) });

  console.log('\n── the in-app notice for its reply');
  await back(phone);
  await until(() => drawerShown(phone), 8000);
  await phone.waitForTimeout(1500);
  win.send(JSON.stringify({ type: 'user', text: 'tidy the release notes' }));
  const banner = phone.locator('[data-testid="pg-inapp"]');
  const shown = await until(async () => (await banner.count()) === 1, 25000, 50);
  report.check('the reply arrives as the in-app notice', shown);
  if (shown) {
    await until(async () => (await banner.locator('img').count()) > 0, 3000);
    await phone.waitForTimeout(400);
    const text = (await banner.innerText()).replace(/\s+/g, ' ');
    report.check(`the notice is titled with the project's name, never "Super" ("${text.slice(0, 80)}")`, text.startsWith(NAME) && !/super/i.test(text));
    report.check('the notice draws the project\'s logo', (await banner.locator('img').count()) > 0);
    await phone.screenshot({ path: join(SHOTS, `${TAG}-banner.png`) });
  }
  const last = notices[notices.length - 1];
  console.log(`  · the notice's payload (what an iOS push carries): ${JSON.stringify(last ? { kind: last.kind, title: last.title, body: last.body, who: last.who } : null)}`);
  writeFileSync(join(SHOTS, `${TAG}-push-payload.json`), JSON.stringify(notices.map((e) => ({ kind: e.kind, title: e.title, body: e.body, who: e.who })), null, 2));
  report.check('the push payload is titled with the project and says who speaks', !!last && last.title === NAME && last.who === 'super', JSON.stringify(last));
  await ctx.close();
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
