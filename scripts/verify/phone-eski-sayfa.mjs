#!/usr/bin/env node
/**
 * The phone after a Mac update (telefon-eski-sayfa, owner 2026-12-17): an older page reloads itself
 * instead of telling a phone to press Cmd+R, and the chat rows read markdown replies as words
 * (no `**…**`, no bare ```).
 *
 *   npm run build && node scripts/verify/phone-eski-sayfa.mjs [outDir]
 *
 * WHAT IT DRIVES: the real dashboard server (scratch HOME, a `claude` stand-in that answers in
 * markdown) with Mac mode on over the loopback stand-in tunnel; Chromium as an iPhone at 390x844.
 *   rows    the Super's and two running chats' lines carry no `**` and no ```
 *   current no older-page banner when the page matches the server
 *   touch   reorder the live list between touchStart and touchEnd on a cached row
 *   reload  a server that reports a newer version (its /api/health answer rewritten) makes the page
 *           reload itself once, with no tap; that reload cannot help here (the server is not really
 *           newer), so the banner then shows the PHONE words, never Cmd+R
 * Screenshots: <outDir>/result-1.png (list), result-2.png (the fallback banner).
 */
import { spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(realpathSync(tmpdir()), 'dreamcontext-verify-phone-eski-sayfa-' + process.pid);
const HOME = join(SCRATCH, 'home');
const PROJ = join(SCRATCH, 'proj');
const SPAWNS = join(HOME, 'spawns.log');
const OUT = process.argv[2] ? resolve(process.argv[2]) : join(REPO, 'tmp', 'verify', 'phone-eski-sayfa');
const CLI = process.env.DC_CLI || join(REPO, 'dist', 'index.js');

const STANDIN = `#!${process.execPath}
const fs = require('node:fs'); const path = require('node:path'); const crypto = require('node:crypto');
const argv = process.argv.slice(2);
if (!argv.includes('stream-json')) { process.stdout.write('{}\\n'); process.exit(0); }
const at = (f) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : ''; };
const sid = at('--session-id') || at('--resume') || crypto.randomUUID();
fs.appendFileSync(path.join(process.env.HOME, 'spawns.log'), JSON.stringify({ pid: process.pid, sid }) + '\\n');
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
let inited = false; let buf = '';
process.stdin.on('data', (c) => {
  buf += c.toString('utf-8'); let nl;
  while ((nl = buf.indexOf('\\n')) !== -1) {
    const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
    if (!line) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (o.type !== 'user') continue;
    if (!inited) { inited = true; out({ type: 'system', subtype: 'init', session_id: sid, model: 'claude-opus-5', cwd: process.cwd(), permissionMode: 'auto', slash_commands: [] }); }
    let text = 'ok'; try { text = JSON.parse(fs.readFileSync(path.join(process.env.HOME, 'replies.json'), 'utf-8'))[sid] || 'ok'; } catch {}
    const message = { role: 'assistant', content: [{ type: 'text', text }] };
    out({ type: 'assistant', message });
    out({ type: 'result', subtype: 'success', is_error: false, result: 'ok', num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1 }, session_id: sid });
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
async function until(fn, ms = 15000, step = 200) {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { if (await fn()) return true; } catch { /* retry */ } await sleep(step); }
  return false;
}
const cli = (args, cwd = PROJ) => spawnSync(process.execPath, [CLI, ...args], { cwd, env: { ...process.env, HOME }, encoding: 'utf-8' });
const spawns = () => (existsSync(SPAWNS) ? readFileSync(SPAWNS, 'utf-8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

const SUPER = crypto.randomUUID();
const FORMER_TAB = crypto.randomUUID();
const FORMER_LIVE = crypto.randomUUID();
const OWNER_LIVE = crypto.randomUUID();
const OWNER_TAB = crypto.randomUUID();
const REPLY = {
  super: 'Kurdum.\n\nYeni sürümün başlaması için uygulamayı **⌘Q ile kapatıp yeniden açman** yeterli.',
  fence: 'Düzelttim, şu komutla dene:\n```\nnpm run build\n```',
  onlyCode: '```bash\ncodex login --device-auth\n```',
};
const T = {
  formerTab: 'Design sekmesi',
  formerLive: 'Release notes',
  ownerLive: 'Invoice export',
  ownerTab: 'Sabah notları',
};

function transcript(id, title) {
  const dir = join(HOME, '.claude', 'projects', PROJ.replace(/[^a-zA-Z0-9]/g, '-'));
  mkdirSync(dir, { recursive: true });
  const ts = new Date(Date.now() - 600_000).toISOString();
  const rows = [
    { type: 'user', message: { role: 'user', content: [{ type: 'text', text: title }] } },
    { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: id === SUPER ? REPLY.super : `Working on: ${title}` }] } },
  ].map((o) => JSON.stringify({ ...o, cwd: PROJ, uuid: crypto.randomUUID(), timestamp: ts, sessionId: id }));
  writeFileSync(join(dir, `${id}.jsonl`), `${rows.join('\n')}\n`);
}

function setupScratch() {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(HOME, '.local', 'bin'), PROJ, OUT]) mkdirSync(d, { recursive: true });
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, STANDIN);
  chmodSync(bin, 0o755);
  writeFileSync(join(HOME, 'replies.json'), JSON.stringify({ [FORMER_LIVE]: REPLY.fence, [OWNER_LIVE]: REPLY.onlyCode }));
  spawnSync('git', ['init', '-q'], { cwd: PROJ });
  cli(['init', '-y', '--name', 'proj', '--description', 'A scratch project for the phone list check'], PROJ);
  const r = cli(['vaults', 'add', 'proj', PROJ], PROJ);
  if (r.status !== 0) throw new Error(`vaults add: ${r.stderr || r.stdout}`);
  for (const [id, title] of [[SUPER, 'Super'], [FORMER_TAB, T.formerTab], [FORMER_LIVE, T.formerLive], [OWNER_LIVE, T.ownerLive], [OWNER_TAB, T.ownerTab]]) transcript(id, title);
  const state = join(PROJ, '_dream_context', 'state');
  // The Super, handed over; both children ended and pruned into `formerChildren` (the record's
  // shape after a hand-over prunes them, as on the owner's Mac).
  writeFileSync(join(state, '.super-agent.json'), JSON.stringify({
    v: 1, session: SUPER, enabled: true, containers: [], groups: [], view: { mode: 'float' }, children: {},
    queue: [], notes: [], formerChildren: [FORMER_TAB],
  }));
  const tab = (sessionId, title, active) => ({ title, kind: 'chat', sessionId, pane: 0, active, window: 'main', size: 1, bypass: false, minimized: false });
  // The Mac's window holds the two running chats.
  writeFileSync(join(state, '.agent-sessions.json'), JSON.stringify({
    sessions: [tab(OWNER_LIVE, T.ownerLive, true), tab(FORMER_LIVE, T.formerLive, false)],
    activePane: 0, chatPermissionMode: 'auto', windows: [{ id: 'main', name: 'Chat', activePane: 0 }], generation: 1,
  }));
}

function freePort() {
  return new Promise((res, rej) => {
    const srv = net.createServer();
    srv.on('error', rej);
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => res(port)); });
  });
}

async function startServer(port) {
  const PATH = ['/usr/bin', '/bin', '/usr/sbin', '/sbin', dirname(process.execPath), join(HOME, '.local', 'bin')].join(':');
  const srv = spawn(process.execPath, [CLI, 'dashboard', '--no-open', '-p', String(port)], {
    cwd: PROJ,
    env: { ...process.env, HOME, PATH, DREAMCONTEXT_DESKTOP: '1', DREAMCONTEXT_MAC_VERIFY_POWER_LOG: join(SCRATCH, 'power.log'), DREAMCONTEXT_MAC_VERIFY_FAKE_TUNNEL: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  srv.stderr.on('data', (d) => { const s = String(d); if (/error/i.test(s)) process.stderr.write(`[server] ${s}`); });
  if (await until(async () => (await fetch(`http://127.0.0.1:${port}/`)).ok, 30000, 300)) return srv;
  srv.kill();
  throw new Error('dashboard server did not come up');
}

const mac = async (port, method, path, body) => {
  const res = await fetch(`http://127.0.0.1:${port}/api/handsfree/mac/${path}`, {
    method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
};

/** Width and height of a PNG from its IHDR. */
const pngSize = (b) => (b.length > 24 && b.readUInt32BE(0) === 0x89504e47 ? [b.readUInt32BE(16), b.readUInt32BE(20)] : null);

let server = null;
let browser = null;
const errors = [];
try {
  const { chromium, devices } = await import('@playwright/test');
  console.log(`· build: ${CLI}`);
  setupScratch();
  const port = await freePort();
  server = await startServer(port);

  // Both running chats run on the Mac (the owner's, and the Super's former child).
  const { WebSocket: NodeWs } = await import('ws');
  for (const id of [OWNER_LIVE, FORMER_LIVE]) {
    const ws = new NodeWs(`ws://127.0.0.1:${port}/api/agent/chat?vault=proj&bypass=0&resume=${id}`);
    ws.on('error', () => {});
    await new Promise((r) => ws.on('open', r));
    ws.send(JSON.stringify({ type: 'user', text: 'go on' }));
    await until(() => spawns().some((s) => s.sid === id), 15000);
    await sleep(600);
    ws.terminate();
  }
  report.check('the Mac runs both chats', spawns().length >= 2, JSON.stringify(spawns()));

  report.check('Mac mode is set up', (await mac(port, 'POST', 'setup', {})).status === 200);
  const started = await mac(port, 'POST', 'start', { vaults: ['proj'] });
  report.check('Mac mode starts (loopback stand-in tunnel)', started.status === 200 && !!started.json.url, JSON.stringify(started.json).slice(0, 200));
  const phoneOrigin = new URL(started.json.url).origin;

  browser = await chromium.launch();
  const look = async (name, newer, touch = false) => {
    const qr = (await mac(port, 'POST', 'qr')).json.url;
    console.log(`\n· ${name}`);
    const ctx = await browser.newContext({ ...devices['iPhone 13'], viewport: { width: 390, height: 844 }, colorScheme: 'dark' });
    const page = await ctx.newPage();
    let flip = false, release;
    const gate = new Promise(resolve => { release = resolve; });
    if (touch) await page.route('**/api/agent/live-chats*', async route => {
      const response = await route.fetch();
      const json = await response.json();
      for (const chat of json.chats) {
        const invoice = chat.conversationId === OWNER_LIVE;
        chat.updatedAt = Date.now() + (invoice !== flip ? 300000 : 120000);
        chat.lastLine = invoice ? (flip ? 'Invoice sent.' : 'Invoice ready.') : 'Release ready.';
      }
      if (flip) await gate;
      await route.fulfill({ response, json });
    });
    let loads = 0;
    page.on('load', () => { loads++; });
    page.on('console', (m) => { if (m.type() === 'error') errors.push(`${name}: ${m.text().slice(0, 200)}`); });
    page.on('pageerror', (e) => errors.push(`${name} pageerror: ${String(e).slice(0, 200)}`));
    await page.goto(qr, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    report.check(`${name}: signed in`, await until(async () => page.url().includes('vault='), 25000), page.url());
    if (newer) {
      // From here on the server says it is newer than this page (as after the owner's update).
      await page.route('**/api/health', async (route) => {
        const res = await route.fetch();
        const j = await res.json().catch(() => ({}));
        await route.fulfill({ response: res, json: { ...j, version: '0.99.0' } });
      });
      loads = 0;
      await page.reload({ waitUntil: 'domcontentloaded' });
    }
    for (let i = 0; i < 3; i++) { const x = page.locator('.announcements-modal-close'); if (!(await x.count())) break; await x.first().click().catch(() => {}); await page.waitForTimeout(300); }
    await until(async () => (await page.getByTestId('pg-home').count()) > 0, 15000);
    const back = page.locator('[data-testid="pg-nav-back"], [aria-label="Back to chats"]');
    if (await back.count()) await back.first().click().catch(() => {});
    const list = page.locator('.pg-page:not([aria-hidden]) [data-testid="pg-list"]');
    await until(async () => (await list.locator('.pg-chat-row', { hasText: T.ownerLive }).count()) === 1, 20000);
    if (touch) {
      const first = list.locator('.pg-chat-row').first();
      const latest = page.getByTestId('pg-latest');
      await page.waitForTimeout(750);
      flip = true;
      await page.reload({ waitUntil: 'domcontentloaded' });
      await first.waitFor({ state: 'visible', timeout: 12000 });
      report.check('cached first row is the invoice', (await first.innerText()).includes(T.ownerLive));
      await page.screenshot({ path: join(OUT, 'cached.png') });
      const { x, y, width, height } = await first.boundingBox();
      const finger = await ctx.newCDPSession(page);
      await finger.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x + width / 2, y: y + height / 2 }] });
      release();
      const updated = await until(() => latest.isVisible(), 1000, 15);
      const row = await first.innerText();
      await finger.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      report.check('new preview and old position during touch', updated && row.includes(T.ownerLive) && row.includes('Invoice sent.'), row);
      const header = page.getByTestId('pg-nav-header');
      report.check('release opens the invoice', await until(async () => (await header.allTextContents()).join('').includes(T.ownerLive), 6000));
      await page.waitForTimeout(450);
      await page.screenshot({ path: join(OUT, 'tap.png') });
      const note = page.getByTestId('phone-bag-note').filter({ visible: true }).first();
      const details = note.locator('[aria-expanded]');
      const compact = (await note.boundingBox())?.height;
      await details.tap({ timeout: 4000 });
      report.check('bag details expand on request', compact <= 52 && (await note.boundingBox()).height > compact, String(compact));
      await note.getByRole('button', { name: 'OK' }).tap();
      report.check('OK dismisses the note', await until(() => note.isHidden(), 2000));
      await back.first().tap();
      await page.locator('.pg-home-host[data-shown="true"]').waitFor({ timeout: 4000 });
      await page.waitForTimeout(600);
      report.check('return to the list accepts the new sort', await until(async () => (await first.innerText()).includes(T.formerLive), 5000));
      // Simulate a warm foreground change with the order reversed again.
      const visibility = state => page.evaluate(value => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, value });
        document.dispatchEvent(new Event('visibilitychange'));
      }, state);
      const foregroundFetch = page.waitForResponse(r => r.url().includes('/api/agent/live-chats'), { timeout: 8000 }).catch(() => null);
      await visibility('hidden');
      flip = false;
      await page.waitForTimeout(150);
      await visibility('visible');
      report.check('foreground refresh reaches the Mac', !!await foregroundFetch);
      const pending = await until(() => latest.isVisible(), 4000);
      await page.screenshot({ path: join(OUT, 'resume.png') });
      report.check('Show latest offered for changed order', pending, (await list.allTextContents()).join(' ').slice(0, 240));
      report.check('warm resume preserves the top row', (await first.innerText()).includes(T.formerLive));
      if (pending) await latest.tap();
      report.check('Show latest applies the new sort', (await first.innerText()).includes(T.ownerLive) && await latest.isHidden());
      await ctx.close();
      return;
    }
    const banner = page.getByTestId('stale-page-banner');
    if (newer) {
      report.check(`${name}: the page reloaded itself with no tap`, await until(async () => loads >= 2, 20000), `loads=${loads}`);
      report.check(`${name}: after a reload that could not help, the banner gives the phone's words`,
        await until(async () => /Close the app and open it again/.test((await banner.textContent().catch(() => '')) ?? ''), 20000),
        (await banner.textContent().catch(() => '')) ?? '');
      report.check(`${name}: it reloaded once, never a loop`, (await sleep(5000), loads === 2), `loads=${loads}`);
      report.check(`${name}: no Cmd+R on a phone`, !/Cmd\+R/.test(await page.locator('body').innerText()));
    } else {
      await page.waitForTimeout(2500);
      report.check(`${name}: no older-page banner`, (await banner.count()) === 0);
    }
    const text = (await list.allTextContents()).join(' | ');
    report.check(`${name}: the Super's line reads as words`, text.includes('⌘Q ile kapatıp yeniden açman yeterli') && !text.includes('**'), text.slice(0, 500));
    report.check(`${name}: a reply that ends in code shows its words, never a bare fence`, text.includes('Düzelttim, şu komutla dene') && !text.includes('```'), text.slice(0, 500));
    report.check(`${name}: a code-only reply shows its code line`, text.includes('codex login --device-auth'), text.slice(0, 500));
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    report.check(`${name}: no horizontal overflow`, overflow <= 1, String(overflow));
    await page.screenshot({ path: join(OUT, newer ? 'result-2.png' : 'result-1.png') });
    await ctx.close();
  };
  await look('touch', false, true);
  await look('current', false);
  await look('newer server', true);
  report.check('no console error', errors.length === 0, errors.join('\n      '));
} catch (e) {
  report.check('the run completed', false, String(e?.stack ?? e));
} finally {
  await browser?.close().catch(() => {});
  server?.kill();
}
console.log(`\n${report.pass} passed, ${report.fails.length} failed${report.fails.length ? `: ${report.fails.join('; ')}` : ''}`);
console.log(`screenshots: ${OUT}`);
process.exit(report.fails.length ? 1 : 0);
