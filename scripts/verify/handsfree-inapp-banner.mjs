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
 *   face      a notice shows who it is from: a member's photo, the project's logo (owner
 *             2026-12-23), in the banner and as the pushed notification's icon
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
import { crc32, deflateSync } from 'node:zlib';
import { setTheme } from './lib/measure.mjs';
import { drawerShown } from './lib/phone-shell.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(realpathSync(tmpdir()), 'dreamcontext-verify-inapp-banner');
const HOME = join(SCRATCH, 'home');
const PROJ = join(SCRATCH, 'lantern');
const SPAWNS = join(HOME, 'spawns.log');
const SHOTS = process.env.DC_SHOTS || '/tmp/hf-inapp-shots';
const CLI = process.env.DC_CLI || join(REPO, 'dist', 'index.js');
// The phone's width (the owner's iPhone by default; DC_PHONE_W=390 for the narrow proof).
const W = Number(process.env.DC_PHONE_W) || 402;
// A chat whose first message is a picture (owner 2026-12-14: its notice read `[Picture 1: /Users/…`).
const PICTURE_MSG = '[Picture 1: /Users/tester/projects/lantern/_dream_context/tmp/agent-drops/phone-1796476651104-6c904ca9.png]';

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
  // The faces: the project's logo, and a member with a photo.
  mkdirSync(join(PROJ, '_dream_context', 'assets'), { recursive: true });
  writeFileSync(join(PROJ, '_dream_context', 'assets', 'logo.png'), disc([255, 176, 32], [40, 28, 8]));
  writeFileSync(join(SCRATCH, 'pam.png'), disc([245, 214, 190], [46, 125, 110]));
  for (const args of [['agents', 'create', 'pam', '--title', 'Pam', '--prompt', 'You write the release notes.'], ['agents', 'edit', 'pam', '--photo', join(SCRATCH, 'pam.png')]]) {
    const a = cli(args, PROJ);
    if (a.status !== 0) throw new Error(`${args.slice(0, 3).join(' ')}: ${a.stderr || a.stdout}`);
  }
}

/** A made-up 128 px picture: a disc of one colour on another. */
function disc(fg, bg) {
  const N = 128;
  const rows = [];
  for (let y = 0; y < N; y++) {
    const row = [0];
    for (let x = 0; x < N; x++) row.push(...(Math.hypot(x - N / 2, y - N / 2) < N / 3 ? fg : bg));
    rows.push(Buffer.from(row));
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(N, 0); head.writeUInt32BE(N, 4); head[8] = 8; head[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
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
  // Pinned like the Mac window's tab (`sessionId`): a pinned chat is a live chat the phone can
  // adopt; an unpinned one is not listed anywhere.
  const { randomUUID } = await import('node:crypto');
  const pin = randomUUID();
  const ws = new NodeWs(`ws://127.0.0.1:${port}/api/agent/chat?vault=lantern&bypass=0&sessionId=${pin}`);
  ws.on('error', () => {});
  await new Promise((r) => ws.on('open', r));
  ws.sid = pin;
  // The conversation id this laptop chat runs (the stand-in's init), so a tap can be checked by id.
  ws.send(JSON.stringify({ type: 'user', text }));
  return ws;
}

/** Who a notice is from: a member's photo, the project's logo, in the banner and in the push. */
async function faces(page, ctx, banner) {
  for (const [who, body, face] of [
    ['member', { title: 'Pam', body: 'The release notes are ready.', member: 'pam' }, '/api/agents/pam/photo'],
    ['project', { title: 'lantern', body: 'Two jobs finished.' }, '/api/project-logo'],
  ]) {
    await until(async () => (await banner.count()) === 0, 8000);
    const r = await mac(port, 'POST', 'notify', { vault: 'lantern', ...body });
    const src = () => banner.locator('img.pg-avatar-img').last().evaluate((el) => (el.naturalWidth > 0 ? new URL(el.src).pathname + new URL(el.src).search : ''), null, { timeout: 1000 });
    const drawn = await until(async () => (await src()).startsWith(face), 12000, 100);
    report.check(`the ${who}'s notice draws ${face}`, drawn, JSON.stringify(r.json));
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(SHOTS, `result-face-${who}.png`), clip: { x: 0, y: 0, width: W, height: 260 } });
    if (!drawn) continue;
    // The same picture as the notification's icon: the real push handler, a push handed to it.
    const icon = await src();
    // Headless Chromium shows no notification: the worker's own call is read instead.
    const sw = ctx.serviceWorkers()[0];
    await sw.evaluate(() => { self.registration.showNotification = async (title, o) => { self.__shown = { title, icon: o.icon }; }; });
    const cdp = await ctx.newCDPSession(page);
    const regs = new Promise((res) => cdp.on('ServiceWorker.workerRegistrationUpdated', (e) => { if (e.registrations.length) res(e.registrations[0]); }));
    await cdp.send('ServiceWorker.enable');
    const reg = await regs;
    await cdp.send('ServiceWorker.deliverPushMessage', { origin: new URL(page.url()).origin, registrationId: reg.registrationId, data: JSON.stringify({ kind: 'notice', vault: 'lantern', conversationId: null, title: body.title, body: body.body, url: '/?vault=lantern', icon }) });
    const shown = () => sw.evaluate(() => self.__shown ?? null);
    report.check(`the ${who}'s push shows a notification with that icon`, await until(async () => { const x = await shown(); return x?.title === body.title && x.icon === icon; }, 5000), JSON.stringify(await shown()));
    await cdp.detach();
  }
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
    const ctx = await browser.newContext({ ...devices['iPhone 13'], viewport: { width: W, height: 874 }, deviceScaleFactor: 3, colorScheme: theme });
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

    const titles = theme === 'light' ? ['Release notes for the lantern app', 'Tidy the onboarding copy'] : ['Why does the sync badge flicker?', PICTURE_MSG];
    for (const t of titles) sockets.push(await laptopTurn(port, t));
    const banner = page.locator('[data-testid="pg-inapp"]');
    const shown = await until(async () => (await banner.count()) === 1 && /\+1/.test(await banner.innerText()), 20000, 50);
    report.check(`${theme}: two finished turns arrive as ONE in-app banner with "+1"`, shown, shown ? '' : await banner.innerText().catch(() => '(none)'));
    if (shown) {
      await page.waitForTimeout(350);
      await page.screenshot({ path: join(SHOTS, `result-${n + 2}.png`) });
      const box = await banner.boundingBox();
      // The Mac notch's pill (owner 2026-12-11: "uygulamada notch gibi gelsin"): compact, centred
      // under the Dynamic Island, the housing black in BOTH themes.
      report.check(`${theme}: the banner is a compact pill centred at the top (${JSON.stringify(box)})`,
        !!box && box.y < 60 && box.width < 382 && Math.abs(box.x + box.width / 2 - W / 2) <= 2);
      const bg = await banner.locator('button').evaluate((el) => getComputedStyle(el).backgroundColor);
      report.check(`${theme}: it is the notch's black (${bg})`, bg === 'rgb(0, 0, 0)');
      const text = await banner.innerText();
      report.check(`${theme}: it names who and one line ("${text.replace(/\n/g, ' | ')}")`, text.length > 4);
      if (theme === 'dark') report.check(`dark: a picture-first chat reads as a photo, never its marker or path ("${text.replace(/\n/g, ' | ')}")`, text.includes('📷 Photo') && !text.includes('[Picture') && !text.includes('/Users/'));
      const latestTitle = titles[titles.length - 1];
      await banner.locator('button').click();
      report.check(`${theme}: a tap opens that chat on the phone`, await until(async () => (await page.locator('[data-testid="pg-nav-header"]').isVisible().catch(() => false)), 10000));
      report.check(`${theme}: the banner is gone after the tap`, await until(async () => (await banner.count()) === 0, 3000));
      // An iOS notification's tap for the SAME chat (the service worker hands it to the open app):
      // it lands on that chat in place, answers the worker (no reload), and opens no second copy.
      const spawnsBefore = existsSync(SPAWNS) ? readFileSync(SPAWNS, 'utf-8').trim().split('\n').length : 0;
      const nav0 = await page.evaluate(() => performance.getEntriesByType('navigation').length + ':' + performance.timeOrigin);
      const latestId = sockets[sockets.length - 1].sid;
      const landed = await page.evaluate(async (id) => {
        if (!id) return { ok: false, why: 'no laptop conversation id' };
        const url = `/?vault=lantern&open=${encodeURIComponent(`dreamcontext://project/lantern/session/${id}`)}`;
        const ch = new MessageChannel();
        const ack = new Promise((res) => { ch.port1.onmessage = (e) => res(e.data); setTimeout(() => res(null), 2000); });
        navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { type: 'dc-land', url, kind: 'turn' }, ports: [ch.port2] }));
        return { ok: true, ack: await ack, id };
      }, latestId);
      report.check(`${theme}: the app takes a notification tap itself (${JSON.stringify(landed).slice(0, 160)})`, landed.ok && landed.ack?.landed === true);
      // That conversation's own reply is on screen (the stand-in answers "Done: <its text>").
      report.check(`${theme}: the tap lands on that chat`, await until(async () => (await page.locator(`:text("${latestTitle === PICTURE_MSG ? "Done:" : `Done: ${latestTitle}`}"):visible`).count()) > 0, 10000));
      await page.waitForTimeout(1500);
      if (n === 2) await page.screenshot({ path: join(SHOTS, 'result-5.png') });
      const nav1 = await page.evaluate(() => performance.getEntriesByType('navigation').length + ':' + performance.timeOrigin);
      const spawnsAfter = existsSync(SPAWNS) ? readFileSync(SPAWNS, 'utf-8').trim().split('\n').length : 0;
      report.check(`${theme}: no reload and no second session (spawns ${spawnsBefore} → ${spawnsAfter})`, nav0 === nav1 && spawnsAfter === spawnsBefore);
      const back = page.locator('[data-testid="pg-nav-back"]:visible').first();
      if (await back.count()) await back.click();
      await until(() => drawerShown(page), 5000);
      // One row per live conversation: the two taps added no copy of the chat they opened.
      const liveN = await page.evaluate(async () => ((await fetch('/api/agent/live-chats?vault=lantern', { credentials: 'same-origin' }).then((x) => x.json()))?.chats ?? []).length);
      await page.waitForTimeout(700); // the home's slide-in ends
      // The rows on screen (the home keeps its All and per-project pages mounted side by side).
      const rows = await page.locator('[data-testid="pg-list"] [data-testid^="pg-row-"]:not([data-testid^="pg-row-member:"]) .pg-chat-row').evaluateAll((els) => els.filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.left >= -1 && r.right <= window.innerWidth + 1;
      }).length);
      report.check(`${theme}: the list holds that chat ONCE after both taps (${rows} rows, ${liveN} live chats)`, rows === liveN && liveN > 0);
      if (n === 2) await page.screenshot({ path: join(SHOTS, 'result-6.png') });
    }
    if (n === 1) await faces(page, ctx, banner);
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
