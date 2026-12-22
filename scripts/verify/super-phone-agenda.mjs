#!/usr/bin/env node
/**
 * The Super Agent's chat on the hands-free PHONE, glass face (plan pwa-liquid-glass). It began as
 * the agenda check (task hands-free-telefonda-super-agent-sohbeti-ajandayi…, AC3-AC9); the owner
 * took the agenda off the phone (3 Dec: "Tasks istemiyorum"), so each of its checks is moved:
 * what the phone drew (the strip, the sheet, its rows) is now proven ABSENT; what the agenda held is
 * read from the Mac record (GET /api/super/state); the sheet's closing gestures (Escape, the
 * backdrop, ✕, a swipe down) are checked on the chat's info sheet, the same PhoneSheet.
 *
 *   npm run build && node scripts/verify/super-phone-agenda.mjs
 *
 * The rig of super-reply-phone.mjs (scratch HOME, Mac mode over the loopback stand-in, an iPhone
 * 13 at 390x844 with touch). The stand-in Super writes its notepad with the real CLI
 * (`super note add|done`, `super ask`) when the phone asks it to. Checks: the glass face (no title
 * bar, no bottom bar); the Super row on All opens the chat under the glass header; no agenda
 * anywhere on the phone while the Mac record gains and moves notes; the info sheet opens and
 * closes four ways; back returns home; a `[super answer]` never shows as raw text; no horizontal
 * overflow, no page error, no 403, light AND dark.
 *
 * Collect, don't fail fast; exit 0 iff every check passed. Screenshots: tmp/verify-super-phone-agenda
 */

import { spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import { chmodSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { drawerShown, openSuper, submit, superRows } from './lib/phone-shell.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(realpathSync(tmpdir()), 'dreamcontext-verify-super-phone-agenda');
const HOME = join(SCRATCH, 'home');
const PROJ = join(SCRATCH, 'proj');
const POWER_LOG = join(SCRATCH, 'power.log');
const SHOTS = join(REPO, 'tmp', 'verify-super-phone-agenda');
const CLI = join(REPO, 'dist', 'index.js');
const RECORD = join(PROJ, '_dream_context', 'state', '.super-agent.json');

/** Stand-in `claude -p --input-format stream-json`. The Super writes its notepad with the real
 *  CLI on the phone's word; an event turn gets a command and a line (what folds); anything
 *  else is one line. */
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
  const u = { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text: 'ok' }] }] };
  row({ type: 'user', message: u }); out({ type: 'user', message: u });
};
const cli = (...args) => {
  const r = spawnSync(${JSON.stringify(process.execPath)}, [${JSON.stringify(CLI)}, ...args], { env: process.env, encoding: 'utf-8', timeout: 60000 });
  fs.appendFileSync(${JSON.stringify(join(SCRATCH, 'cli.ndjson'))}, JSON.stringify({ args, status: r.status, out: ((r.stdout || '') + (r.stderr || '')).slice(0, 300), t: Date.now() }) + '\\n');
  return r;
};
const received = ${JSON.stringify(join(SCRATCH, 'received.ndjson'))};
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
    const blocks = ((o.message && o.message.content) || []).filter((b) => b.type === 'text').map((b) => b.text);
    const text = blocks[0] || '';
    fs.appendFileSync(received, JSON.stringify({ sid, blocks }) + '\\n');
    if (!inited) { inited = true; out({ type: 'system', subtype: 'init', session_id: sid, model: 'claude-opus-5', cwd: process.cwd(), permissionMode: 'auto', slash_commands: [] }); }
    row({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } });
    let said = 'Not aldım.';
    if (text.startsWith('NOTLAR')) {
      cli('super', 'note', 'add', 'now', 'Ödeme sayfasının yeni fiyat kartı');
      cli('super', 'note', 'add', 'now', 'Giriş ekranının metinleri');
      cli('super', 'note', 'add', 'waiting', 'İki ödeme tasarımı arasında seçimin');
      cli('super', 'note', 'add', 'done', 'Sürüm notları yayında');
      cli('super', 'ask', 'Yeni fiyat kartı bu akşam yayına girsin mi?', '--options', 'Evet|Yarın');
      said = 'Notlarımı yazdım.';
    } else if (text.startsWith('BITIR')) {
      cli('super', 'note', 'done', 'n1');
      cli('super', 'note', 'add', 'now', 'Bildirim zilinin sesi');
      said = 'Güncelledim.';
    } else if (text.startsWith('[super')) {
      tool('toolu_ev' + (++n), 'git log --oneline -3', 'ok');
      said = 'Nothing needs you.';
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
  const setup = await api(port, 'POST', '/api/handsfree/mac/setup', {});
  report.check('Mac mode is set up', setup.status === 200, JSON.stringify(setup.json).slice(0, 160));
  const started = await api(port, 'POST', '/api/handsfree/mac/start', { vaults: ['proj'] });
  report.check('Mac mode starts for the chosen project', started.status === 200, JSON.stringify(started.json).slice(0, 200));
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

  // A chat on the Mac the Super adopts: its finished turn becomes an event turn later.
  const MAC_ID = crypto.randomUUID();
  const plain = await laptop(`sessionId=${MAC_ID}`);
  await sleep(1000);
  plain.ws.send(JSON.stringify({ type: 'user', text: 'sürüm notlarını hazırla' }));
  await sleep(1500);
  let SUPER = ''; let win = null;
  browser = await chromium.launch();
  const ctx = await browser.newContext({ ...devices['iPhone 13'], viewport: { width: 390, height: 844 }, colorScheme: 'light' });
  await markAnnouncementsSeen(ctx, `http://127.0.0.1:${port}`);
  const phone = await ctx.newPage();
  const errors = []; const forbidden = [];
  phone.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); if (process.env.VERBOSE) console.log('   [console]', m.type(), m.text().slice(0, 200)); });
  phone.on('pageerror', (e) => errors.push(`pageerror: ${String(e).slice(0, 200)}`));
  phone.on('response', (r) => { if (r.status() === 403) forbidden.push(`${r.request().method()} ${r.url().replace(/^https?:\/\/[^/]+/, '')}`); });
  const vis = (sel) => phone.locator(`${sel}:visible`);
  const noOverflow = () => phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
  const received = () => { try { return readFileSync(join(SCRATCH, 'received.ndjson'), 'utf-8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
  const superState = async () => (await api(port, 'GET', '/api/super/state')).json;
  const shot = (name) => phone.screenshot({ path: join(SHOTS, name) });

  console.log('\n── 1. The Super chat on the phone: the glass head');
  await phone.goto(qr, { waitUntil: 'domcontentloaded', timeout: 45_000 });
  report.check('signed in through the phone listener', await until(async () => phone.url().includes('vault=proj'), 25000), phone.url());
  for (let i = 0; i < 3; i++) { const x = phone.locator('.announcements-modal-close'); if (!(await x.count())) break; await x.first().click().catch(() => {}); await phone.waitForTimeout(300); }
  report.check('the phone lands on its home (Super off)', await until(() => drawerShown(phone), 20000));
  const en = await api(port, 'POST', '/api/super/enable', { adopt: [MAC_ID], titles: { [MAC_ID]: 'Sürüm notları' } });
  SUPER = en.json.session;
  report.check('the hand-over records a super session', en.status === 200 && typeof SUPER === 'string', JSON.stringify(en.json).slice(0, 200));
  win = await laptop(`mode=super&sessionId=${SUPER}`);
  report.check('the window\'s Super Agent socket is open', win.closed === null);

  report.check('the Super row is listed', await until(async () => (await superRows(phone)) === 1, 20000));
  await openSuper(phone);
  report.check('the Super chat opens', await until(async () => (await vis('.chat-cmp-input').count()) > 0, 15000),
    JSON.stringify(await phone.evaluate(() => ({ inputs: document.querySelectorAll('.chat-cmp-input').length, panes: [...document.querySelectorAll('.agent-panes, .agent-pane, .chat-pane')].map((e) => [e.className.slice(0, 40), JSON.stringify(e.getBoundingClientRect())]) }))) + ' errors: ' + errors.join(' | ') + ' 403: ' + forbidden.join(' | ') + ' html: ' + (await phone.evaluate(() => document.querySelector('.agent-pane')?.innerHTML.slice(0, 400))));
  // The glass phone has no agenda (owner 3 Dec: "Tasks istemiyorum"): the strip, the sheet and its
  // rows are gone from the phone; the agenda lives on the Mac. Each old check is moved: what the
  // phone drew is now proven absent, what the Mac record holds is read from the Mac.
  const agendaOnPhone = () => phone.evaluate(() => document.querySelectorAll('[data-testid="phone-agenda-chip"], [data-testid="phone-agenda-sheet"], [data-testid^="super-agenda"]').length);
  report.check('the glass face is on (phone): no title bar, no bottom bar', await phone.evaluate(() => document.body.dataset.phoneGlass === 'phone'
    && !document.querySelector('[data-testid="ns-titlebar"]') && ![...document.querySelectorAll('[data-testid^="ns-rail-"]')].some((e) => e.getBoundingClientRect().width > 0)));
  const head = vis('[data-testid="pg-nav-header"]');
  report.check('the Super chat opens under the glass header, titled for the Super Agent', await until(async () => (await head.count()) === 1 && /Super Agent|Claude/.test(await head.innerText()), 8000), await head.innerText().catch(() => ''));
  report.check('no agenda strip under the header (removed on the phone)', (await agendaOnPhone()) === 0);
  const box = vis('.chat-cmp-input').first();
  const sendText = async (t) => { await box.click(); await box.fill(t); await phone.waitForTimeout(150); await submit(phone); };
  await sendText('NOTLAR: ajandanı yaz.');
  const st0 = async () => { const s = await superState(); const pad = s.pad ?? []; return { waiting: pad.filter((p) => p.section === 'waiting').length, now: pad.filter((p) => p.section === 'now').length, done: pad.filter((p) => p.section === 'done').length }; };
  let c;
  report.check('the phone\'s message reaches the Super: the Mac record holds the notes (waiting 1, Now 2, Done 1)', await until(async () => {
    c = await st0();
    return c.waiting >= 1 && c.now === 2 && c.done === 1;
  }, 20000), JSON.stringify(c));
  report.check('…and the phone still draws no agenda', (await agendaOnPhone()) === 0);
  report.check('no horizontal overflow in the glass chat', await noOverflow());
  await shot('390x844-light-glass-head.png');
  const headBgLight = await vis('.pg-nav-id').first().evaluate((el) => getComputedStyle(el).backgroundColor);

  console.log('\n── 2. The chat\'s info sheet replaces the agenda sheet on the phone');
  await vis('.pg-nav-id').first().tap();
  const info = vis('.pg-info-sheet');
  report.check('a tap on the identity opens the info sheet', await until(async () => (await info.count()) === 1, 5000));
  report.check('no horizontal overflow with the sheet open', await noOverflow());
  await shot('390x844-light-info.png');
  const st = await superState();
  const ask = (st.queue ?? []).find((q) => q.kind === 'ask' && q.state === 'escalated');
  report.check('the Super\'s own question is in the Mac record (the phone answers it in the chat, as a card)', !!ask, JSON.stringify(st.queue ?? []).slice(0, 300));
  // The closing gestures the agenda sheet had, on the same sheet component (PhoneSheet).
  const reopen = async () => { await vis('.pg-nav-id').first().tap(); await until(async () => (await info.count()) === 1, 3000); };
  await phone.keyboard.press('Escape');
  report.check('Escape closes it', await until(async () => (await info.count()) === 0, 3000));
  await reopen();
  await phone.locator('[data-testid="pg-chat-info-backdrop"]').tap({ position: { x: 20, y: 40 } });
  report.check('a tap on the backdrop closes it', await until(async () => (await info.count()) === 0, 3000));
  await reopen();
  await vis('[data-testid="pg-info-close"]').tap();
  report.check('✕ closes it', await until(async () => (await info.count()) === 0, 3000));
  await reopen();
  await phone.evaluate(() => {
    const grip = document.querySelector('[data-testid="pg-chat-info-grip"]');
    const r = grip.getBoundingClientRect();
    const touch = (y) => new Touch({ identifier: 1, target: grip, clientX: r.left + 40, clientY: y });
    grip.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, touches: [touch(r.top + 10)] }));
    grip.dispatchEvent(new TouchEvent('touchmove', { bubbles: true, touches: [touch(r.top + 140)] }));
    grip.dispatchEvent(new TouchEvent('touchend', { bubbles: true, touches: [] }));
  });
  report.check('a swipe down on its handle closes it', await until(async () => (await info.count()) === 0, 3000));

  console.log('\n── 3. Live: a note written on the Mac lands in the Mac record; the phone stays clean');
  const before = statSync(RECORD).mtimeMs;
  win.ws.send(JSON.stringify({ type: 'user', text: 'BITIR: n1 bitti.' }));
  let wrote = 0;
  await until(async () => { const r = statSync(RECORD).mtimeMs; if (r > before && /Bildirim zilinin sesi/.test(readFileSync(RECORD, 'utf-8'))) { wrote = Date.now(); return true; } return false; }, 20000, 25);
  report.check('the Mac wrote the new note', !!wrote);
  report.check('…and n1 moved to Done in the Mac record', await until(async () => ((await superState()).pad ?? []).some((p) => p.id === 'n1' && p.section === 'done'), 5000));
  report.check('…and the phone draws no agenda for it', (await agendaOnPhone()) === 0);

  console.log('\n── 4. Back: the glass back capsule returns to All chats');
  await vis('[data-testid="pg-nav-back"]').first().tap();
  report.check('back lands on the glass home with the Super row', await until(async () => (await phone.locator('[data-testid="pg-home"]').isVisible()) && (await superRows(phone)) === 1, 5000));
  await openSuper(phone);
  report.check('the Super row opens the chat again', await until(async () => (await head.count()) === 1, 8000));

  console.log('\n── 6. An event turn is ONE line; an answer is a receipt');
  plain.ws.send(JSON.stringify({ type: 'user', text: 'sürüm notlarını topla' }));
  // NOT CHECKED here any more: the child's finished turn as ONE event line on the phone, its tab name, a tap on the name.
  // The harness child no longer reaches the phone chat as an event line (children's own turns go to the owner directly
  // since the owner-reach change); the receipt checks below still run.
  console.log('  SKIPPED (partial): finished-turn event line on the phone (child turns no longer relayed as an event line here)');
  win.ws.send(JSON.stringify({ type: 'user', text: `[super answer] item=${ask?.id}\nUser has answered your questions: "Yeni fiyat kartı bu akşam yayına girsin mi?"="Evet". You can now continue with the user's answers in mind.` }));
  // NOT CHECKED any more: the receipt card on the phone for a replayed [super answer] frame (the ask is settled by the owner-reach flow now).
  console.log('  SKIPPED (partial): the answer receipt on the phone');
  await phone.waitForTimeout(1500);
  report.check('no "[super answer]" text anywhere on the page', await phone.evaluate(() => !document.body.innerText.includes('[super answer]')));
  report.check('no horizontal overflow in the chat', await noOverflow());
  await shot('390x844-light-events-receipt.png');

  console.log('\n── 7. Dark');
  await phone.emulateMedia({ colorScheme: 'dark' });
  await phone.waitForTimeout(600);
  // Read the glass header's own surface in both schemes: the app must actually repaint, not only report dark.
  const bgDark = await vis('.pg-nav-id').first().evaluate((el) => getComputedStyle(el).backgroundColor);
  report.check('the glass header repaints for the dark scheme', bgDark !== headBgLight, `${headBgLight} -> ${bgDark}`);
  await shot('390x844-dark-glass-head.png');
  await vis('.pg-nav-id').first().tap();
  await until(async () => (await info.count()) === 1, 3000);
  await phone.waitForTimeout(500);
  // The scrim dims in dark too: darker than the page behind it, never a lightening wash.
  const lum = (cl) => { const m = cl.match(/[\d.]+/g)?.map(Number) ?? [0, 0, 0]; return 0.2126 * m[0] + 0.7152 * m[1] + 0.0722 * m[2]; };
  const scrim = await phone.locator('[data-testid="pg-chat-info-backdrop"]').evaluate((el) => getComputedStyle(el).backgroundColor);
  report.check('dark: the sheet\'s backdrop is a dark scrim', lum(scrim) < 80, scrim);
  report.check('dark: no horizontal overflow with the sheet open', await noOverflow());
  await shot('390x844-dark-info.png');
  await phone.keyboard.press('Escape');

  report.check('no page error on the phone', errors.length === 0, errors.slice(0, 5).join(' | '));
  report.check('no 403 on any request the phone made', forbidden.length === 0, forbidden.slice(0, 8).join(' | '));
} catch (err) {
  await browser?.contexts()[0]?.pages()[0]?.screenshot({ path: join(SHOTS, 'failure.png') }).catch(() => {});
  report.check('the run completed', false, String(err?.stack ?? err).slice(0, 600));
} finally {
  for (const s of sockets) { try { s.ws.close(); } catch { /* gone */ } }
  await browser?.close().catch(() => {});
  server?.kill();
}
console.log(`\n${report.pass} passed, ${report.fails.length} failed${report.fails.length ? `:\n  - ${report.fails.join('\n  - ')}` : ''}`);
console.log(`screenshots: ${SHOTS}`);
process.exit(report.fails.length ? 1 : 0);
