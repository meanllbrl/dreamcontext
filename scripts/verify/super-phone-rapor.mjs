#!/usr/bin/env node
/**
 * A report a Super answer opened, on the glass phone (owner 13 Dec, Tilki: "Bu rapor onizlemeleri
 * gozuksun telefon appinde"): under the answer the report is its first screen, drawn by the server
 * (`thumb=`, page-preview.ts), never an empty tile with a page glyph; a tap opens it full screen.
 * Phone in dark and light at 390 px, and the Mac's Super stage (unchanged: a chip).
 * Over the loopback stand-in for the tunnel, with a stand-in Super that runs the REAL
 * `dreamcontext super open web <file>` (its JSON is what the chat reads).
 *
 *   npm run build && node scripts/verify/super-phone-rapor.mjs --report <dir with rapor.html> [--shots <dir>] [--cli <dist/index.js>] [--before] [--prefix <name>]
 *
 * --before: only the screenshots (an older build has none of the checks to pass).
 * Exit 0 iff every check passed.
 */

import { spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import { chmodSync, cpSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import crypto from 'node:crypto';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { drawerShown, openSuper, submit, superRows } from './lib/phone-shell.mjs';

const { values: args } = parseArgs({ options: { shots: { type: 'string' }, cli: { type: 'string' }, report: { type: 'string' }, prefix: { type: 'string' }, before: { type: 'boolean', default: false } } });
const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(realpathSync(tmpdir()), `dreamcontext-verify-super-phone-rapor${args.before ? '-before' : ''}`);
const HOME = join(SCRATCH, 'home');
const PROJ = join(SCRATCH, 'proj');
const SHOTS = args.shots ?? join(REPO, 'tmp', 'verify-super-phone-rapor');
const CLI = args.cli ?? join(REPO, 'dist', 'index.js');
const REPORT_DIR = args.report;
const PREFIX = args.prefix ?? (args.before ? 'before' : 'after');
const ANSWER = 'Bugünkü ve yeni ekranı yan yana gösteren rapor cevabın altında, dokununca açılıyor.';

/** Stand-in `claude -p --input-format stream-json`. RESIMLER opens four pictures with the real
 *  CLI and answers; anything else is one line. */
const STANDIN = `#!${process.execPath}
const fs = require('node:fs'); const path = require('node:path'); const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const argv = process.argv.slice(2);
if (!argv.includes('stream-json')) { process.stdout.write('{}\\n'); process.exit(0); }
const at = (f) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : ''; };
const sid = at('--session-id') || at('--resume') || crypto.randomUUID();
const dir = path.join(process.env.HOME, '.claude', 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'));
fs.mkdirSync(dir, { recursive: true });
const transcript = path.join(dir, sid + '.jsonl');
const row = (o) => fs.appendFileSync(transcript, JSON.stringify({ ...o, cwd: process.cwd(), uuid: crypto.randomUUID(), timestamp: new Date().toISOString(), sessionId: sid }) + '\\n');
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
const say = (text) => { const message = { role: 'assistant', content: [{ type: 'text', text }] }; row({ type: 'assistant', message }); out({ type: 'assistant', message }); };
const tool = (id, command, result) => {
  const a = { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: { command, description: 'Run it' } }] };
  row({ type: 'assistant', message: a }); out({ type: 'assistant', message: a });
  const u = { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text: result }] }] };
  row({ type: 'user', message: u }); out({ type: 'user', message: u });
};
const cli = (...a) => spawnSync(${JSON.stringify(process.execPath)}, [${JSON.stringify(CLI)}, ...a], { env: process.env, encoding: 'utf-8', timeout: 60000 });
let inited = false; let buf = ''; let n = 0;
const end = (said) => out({ type: 'result', subtype: 'success', is_error: false, result: said, num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1 }, session_id: sid });
process.stdin.on('data', (c) => {
  buf += c.toString('utf-8'); let nl;
  while ((nl = buf.indexOf('\\n')) !== -1) {
    const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
    if (!line) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (o.type === 'control_request') { out({ type: 'control_response', response: { subtype: 'success', request_id: o.request_id, response: {} } }); continue; }
    if (o.type !== 'user') continue;
    const text = ((o.message && o.message.content) || []).filter((b) => b.type === 'text').map((b) => b.text)[0] || '';
    if (!inited) { inited = true; out({ type: 'system', subtype: 'init', session_id: sid, model: 'claude-opus-5', cwd: process.cwd(), permissionMode: 'auto', slash_commands: [] }); }
    row({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } });
    let said = 'Tamam.';
    if (text.startsWith('RAPOR')) {
      const r = cli('super', 'open', 'web', '--as-is', 'tmp/paket-detay/rapor.html', '--card');
      tool('toolu_open' + (++n), 'dreamcontext super open web tmp/paket-detay/rapor.html --card', (r.stdout || '') + (r.stderr || ''));
      said = ${JSON.stringify(ANSWER)};
    }
    say(said); end(said);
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
const cli = (a, cwd = PROJ) => spawnSync(process.execPath, [CLI, ...a], { cwd, env: { ...process.env, HOME }, encoding: 'utf-8' });

function setupScratch() {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(HOME, '.local', 'bin'), join(PROJ, 'tmp'), SHOTS]) mkdirSync(d, { recursive: true });
  spawnSync('git', ['init', '-q'], { cwd: PROJ });
  mkdirSync(join(HOME, '.claude', 'projects', PROJ.replace(/[^a-zA-Z0-9]/g, '-')), { recursive: true });
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, STANDIN);
  chmodSync(bin, 0o755);
  cli(['init', '-y', '--name', 'proj', '--description', 'A scratch project for the Super phone presentation check']);
  const r = cli(['vaults', 'add', 'proj', PROJ]);
  if (r.status !== 0) throw new Error(`vaults add: ${r.stderr || r.stdout}`);
}

/** The Tilki report and its pictures, into the scratch project. */
function copyReport() {
  if (!REPORT_DIR || !existsSync(join(REPORT_DIR, 'rapor.html'))) throw new Error('--report <dir with rapor.html> is required');
  cpSync(REPORT_DIR, join(PROJ, 'tmp', 'paket-detay'), { recursive: true });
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
  if (!existsSync(CLI)) throw new Error(`no build at ${CLI}`);
  const { chromium, devices } = await import('@playwright/test');
  const { WebSocket: NodeWs } = await import('ws');
  console.log('· scratch vault, server, Mac mode over the loopback stand-in…');
  setupScratch();
  browser = await chromium.launch();
  copyReport();
  const port = await freePort();
  server = await startServer(port);
  report.check('Mac mode is set up', (await api(port, 'POST', '/api/handsfree/mac/setup', {})).status === 200);
  report.check('Mac mode starts', (await api(port, 'POST', '/api/handsfree/mac/start', { vaults: ['proj'] })).status === 200);

  const laptop = (q) => {
    const ws = new NodeWs(`ws://127.0.0.1:${port}/api/agent/chat?vault=proj&bypass=0&${q}`);
    const s = { ws, frames: [] };
    ws.on('message', (d) => { try { s.frames.push(JSON.parse(String(d))); } catch { /* partial */ } });
    ws.on('error', () => {});
    sockets.push(s);
    return new Promise((resolve) => { ws.on('open', () => resolve(s)); ws.on('close', () => resolve(s)); });
  };

  const KID = crypto.randomUUID();
  const kid = await laptop(`sessionId=${KID}`); await sleep(1000);
  kid.ws.send(JSON.stringify({ type: 'user', text: 'uyku' })); await sleep(1500);
  const en = await api(port, 'POST', '/api/super/enable', { adopt: [KID], titles: { [KID]: 'Uyku: durum ve görev bitti · ürün uzmanı sürüyor' } });
  const SUPER = en.json.session;
  report.check('the Super is on with one child', en.status === 200 && !!SUPER, JSON.stringify(en.json).slice(0, 200));
  await laptop(`mode=super&sessionId=${SUPER}`); await sleep(1000);

  const qr = (await api(port, 'POST', '/api/handsfree/mac/qr')).json.url;
  const errors = [];
  const ctx = await browser.newContext({ ...devices['iPhone 13'], viewport: { width: 390, height: 844 }, colorScheme: 'dark' });
  await markAnnouncementsSeen(ctx, `http://127.0.0.1:${port}`);
  const phone = await ctx.newPage();
  phone.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });
  phone.on('pageerror', (e) => errors.push(`pageerror: ${String(e).slice(0, 200)}`));
  const shot = (n) => phone.screenshot({ path: join(SHOTS, `${PREFIX}-${n}.png`) });
  await phone.goto(qr, { waitUntil: 'domcontentloaded', timeout: 45_000 });
  await until(() => phone.url().includes('vault=proj'), 25000);
  for (let i = 0; i < 3; i++) { const x = phone.locator('.announcements-modal-close'); if (!(await x.count())) break; await x.first().click().catch(() => {}); await sleep(300); }
  await until(() => drawerShown(phone), 20000);
  await until(async () => (await superRows(phone)) === 1, 20000);
  await openSuper(phone);
  await phone.getByRole('button', { name: 'OK', exact: true }).first().click({ timeout: 3000 }).catch(() => {});
  const box = phone.locator('.chat-cmp-input:visible').first();
  await until(async () => (await box.count()) > 0, 15000);
  await box.click(); await box.fill('RAPOR: paket detayı raporunu göster'); await sleep(150); await submit(phone);
  for (const scheme of ['dark', 'light']) {
    await phone.emulateMedia({ colorScheme: scheme });
    await until(() => phone.evaluate((t) => document.documentElement.getAttribute('data-theme') === t, scheme), 3000);
    report.check(`${scheme}: the answer lands`, await until(async () => /dokununca açılıyor/.test(await phone.locator('.chat-scroll:visible').first().innerText()), 25000));
    report.check(`${scheme}: the report's card is under it`, await until(async () => (await phone.locator('[data-testid="super-turn-cards"]:visible').count()) > 0, 20000));
    await phone.evaluate(() => {
      const cards = [...document.querySelectorAll('[data-testid="super-turn-cards"]')].find((e) => e.getBoundingClientRect().height > 0);
      cards?.scrollIntoView({ block: 'center' });
    });
    // The first draw of the page (a second or two, once) before the picture is taken.
    await until(() => phone.evaluate(() => {
      const imgs = [...document.querySelectorAll('[data-testid="super-turn-cards"] img')];
      return imgs.length > 0 && imgs.every((i) => i.complete);
    }), args.before ? 4000 : 30000);
    await sleep(800);
    await phone.evaluate(() => {
      const cards = [...document.querySelectorAll('[data-testid="super-turn-cards"]')].find((e) => e.getBoundingClientRect().height > 0);
      cards?.scrollIntoView({ block: 'center' });
    });
    await sleep(400);
    await shot(`phone-${scheme}`);
    if (!args.before) {
      const tile = await phone.evaluate(() => {
        const g = document.querySelector('[data-testid="super-turn-cards"] [data-testid="chat-present-preview"]');
        if (!g) return null;
        const img = g.querySelector('img');
        return { kind: g.querySelector('.pg-present-preview-cell')?.getAttribute('data-kind'), w: Math.round(g.getBoundingClientRect().width), natural: img ? img.naturalWidth : 0, state: img?.getAttribute('data-state') ?? null, glyph: !!g.querySelector('.pg-present-preview-glyph'), src: img?.getAttribute('src') ?? '' };
      });
      report.check(`${scheme}: the report tile is its first screen (a drawn picture, no glyph), wide as the answer`, !!tile && tile.kind === 'html' && tile.natural >= 600 && tile.state === 'ready' && !tile.glyph && tile.w >= 300, JSON.stringify(tile));
      report.check(`${scheme}: the picture is drawn in the theme on screen`, !!tile && tile.src.includes(`scheme=${scheme}`), tile?.src);
      await phone.locator('[data-testid="super-turn-cards"] .pg-present-preview-cell').first().tap();
      report.check(`${scheme}: a tap opens the report full screen`, await until(async () => (await phone.locator('[data-testid="phone-present"]').count()) === 1, 5000));
      await sleep(1500);
      await shot(`phone-${scheme}-open`);
      await phone.getByTestId('present-close').tap().catch(() => {});
      await sleep(600);
    }
  }
  await ctx.close();
  // The Mac: the same answer on the Super stage, its report card as it always was.
  const mac = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: 'dark' });
  await markAnnouncementsSeen(mac, `http://127.0.0.1:${port}`);
  const desk = await mac.newPage();
  await desk.goto(`http://127.0.0.1:${port}/?vault=proj`, { waitUntil: 'domcontentloaded' });
  await sleep(2500);
  for (let i = 0; i < 3; i++) { await desk.keyboard.press('Escape'); await sleep(100); }
  await desk.locator('aside, nav').getByText('Super Agent', { exact: true }).first().click().catch(() => {});
  await until(async () => (await desk.locator('[data-testid="super-turn-cards"]:visible').count()) > 0, 20000);
  await sleep(2500);
  await desk.mouse.move(5, 5);
  await desk.screenshot({ path: join(SHOTS, `${PREFIX}-mac.png`) });
  if (!args.before) {
    const macTile = await desk.evaluate(() => ({ chips: document.querySelectorAll('[data-testid="super-turn-cards"] [data-testid="super-turn-chip"]').length, grid: document.querySelectorAll('[data-testid="super-turn-cards"] [data-testid="chat-present-preview"]').length }));
    report.check('Mac: the answer keeps its report chip, no phone grid', macTile.chips >= 1 && macTile.grid === 0, JSON.stringify(macTile));
    report.check('no console error', errors.length === 0, errors.join(' | '));
  }
  await mac.close();
} catch (e) {
  report.fails.push(`crash: ${e?.stack ?? e}`);
  console.log(e);
} finally {
  await browser?.close().catch(() => {});
  for (const s of sockets) { try { s.ws.close(); } catch { /* gone */ } }
  server?.kill();
}
console.log(`\n${report.pass} passed, ${report.fails.length} failed`);
for (const f of report.fails) console.log(`  ✗ ${f}`);
process.exit(report.fails.length ? 1 : 0);
