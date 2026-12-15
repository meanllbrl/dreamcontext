#!/usr/bin/env node
/**
 * The phone's Super chat bar, glass face (plan pwa-liquid-glass), at 390 and 360 touch over the
 * loopback stand-in for the tunnel, with fake children. It began as the chips check (task
 * telefon-super-cipler-ust-cubukta…); the owner took the chips off the phone (3 Dec), so each
 * check is moved: the Agenda and agents chips, their sheets and the agent chat are proven ABSENT
 * (the Mac record keeps the agenda); the bar's one-line shape is the glass header's; the sheets'
 * ways out (backdrop, swipe, Escape, back) keep the scroll spot on the chat's info sheet; the
 * drawer foot's Send log is in the Mac disc's sheet.
 *
 *   npm run build && node scripts/verify/super-phone-chips.mjs
 *
 * Screenshots: tmp/verify-super-phone-chips/*.png. Exit 0 iff every check passed.
 */

import { spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import { chmodSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { closeDrawer, drawerShown, openSuper, submit, superRows } from './lib/phone-shell.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(realpathSync(tmpdir()), 'dreamcontext-verify-super-phone-chips');
const HOME = join(SCRATCH, 'home');
const PROJ = join(SCRATCH, 'proj');
const POWER_LOG = join(SCRATCH, 'power.log');
const SHOTS = join(REPO, 'tmp', 'verify-super-phone-chips');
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


  const MAC_ID = crypto.randomUUID(); const GONE_ID = crypto.randomUUID();
  const plain = await laptop(`sessionId=${MAC_ID}`); await sleep(1000);
  plain.ws.send(JSON.stringify({ type: 'user', text: `sürüm notlarını hazırla https://example.com/${'uzun-yol-'.repeat(40)}` })); await sleep(1500);
  const gone = await laptop(`sessionId=${GONE_ID}`); await sleep(1000);
  gone.ws.send(JSON.stringify({ type: 'user', text: 'eski temizlik' })); await sleep(1500);
  const en = await api(port, 'POST', '/api/super/enable', { adopt: [MAC_ID, GONE_ID], titles: { [MAC_ID]: 'Sürüm notları', [GONE_ID]: 'Eski temizlik' } });
  const SUPER = en.json.session;
  report.check('hand-over with two children', en.status === 200 && !!SUPER, JSON.stringify(en.json).slice(0, 200));
  await laptop(`mode=super&sessionId=${SUPER}`);
  gone.ws.close(); await sleep(300);
  const rec = join(PROJ, '_dream_context', 'state', '.super-agent.json');
  const st = JSON.parse(readFileSync(rec, 'utf-8')); st.children[GONE_ID].endedAt = Date.now(); writeFileSync(rec, JSON.stringify(st));

  browser = await chromium.launch();
  let notesWritten = false;
  for (const width of [390, 360]) {
    console.log(`\n── Phone, ${width} touch`);
    const qr = (await api(port, 'POST', '/api/handsfree/mac/qr')).json.url;
    const ctx = await browser.newContext({ ...devices['iPhone 13'], viewport: { width, height: 844 }, colorScheme: 'light' });
    await markAnnouncementsSeen(ctx, `http://127.0.0.1:${port}`);
    const phone = await ctx.newPage();
    const errors = [];
    phone.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });
    phone.on('pageerror', (e) => errors.push(`pageerror: ${String(e).slice(0, 200)}`));
    const vis = (sel) => phone.locator(`${sel}:visible`);
    const shot = (n) => phone.screenshot({ path: join(SHOTS, `${width}-${n}.png`) });
    await phone.goto(qr, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    await until(() => phone.url().includes('vault=proj'), 25000);
    for (let i = 0; i < 3; i++) { const x = phone.locator('.announcements-modal-close'); if (!(await x.count())) break; await x.first().click().catch(() => {}); await sleep(300); }
    await until(() => drawerShown(phone), 20000);
    await until(async () => (await superRows(phone)) === 1, 20000);
    await openSuper(phone);
    report.check('the Super chat opens', await until(async () => (await vis('.chat-cmp-input').count()) > 0, 15000));
    const box = vis('.chat-cmp-input').first();
    const sendText = async (t) => { await box.click(); await box.fill(t); await sleep(150); await submit(phone); await sleep(500); };
    if (!notesWritten) {
      notesWritten = true;
      await sendText('NOTLAR: ajandanı yaz.');
      for (let i = 0; i < 8; i++) await sendText(`Uzun bir mesaj ${i}: ${'çağrı şeması öğleden sonra güncellendi, '.repeat(8)}`);
      await sleep(6000); // every answer in: the chat has stopped growing
    }
    // The Mac-in-a-bag note is a one-time notice with its own OK; the bar's check is what is left.
    await phone.getByRole('button', { name: 'OK', exact: true }).first().click({ timeout: 3000 }).catch(() => {});
    await sleep(300);
    // The glass phone took the chips off (owner 3 Dec: no Tasks, no other screens): the Agenda and
    // agents chips, their sheets and the agent's read-only chat are gone. Each old check is moved:
    // the chips and sheets are proven ABSENT, the header's one-line shape is checked on the glass
    // header, the sheets' ways out (outside, back, swipe, Escape) keep the scroll spot on the chat's
    // info sheet, and the drawer foot's parts (Send log) live in the Mac disc's sheet.
    const removed = () => phone.evaluate(() => document.querySelectorAll('[data-testid="phone-agenda-chip"], [data-testid="phone-agents-chip"], [data-testid="phone-agenda-sheet"], [data-testid="phone-agents-sheet"], [data-testid="phone-job-chat"], [data-testid^="super-agenda"], .phone-agenda-strip, .phone-jobs').length);
    report.check('no Agenda or agents chip in the bar (removed on the phone)', (await removed()) === 0);
    report.check('the Mac record still holds the agenda (waiting, Now 2, Done 1)', await until(async () => {
      const s = (await api(port, 'GET', '/api/super/state')).json;
      const pad = s.pad ?? [];
      return pad.some((p) => p.section === 'waiting') && pad.filter((p) => p.section === 'now').length === 2 && pad.filter((p) => p.section === 'done').length === 1;
    }, 20000));
    const shape = await phone.evaluate(() => {
      const head = [...document.querySelectorAll('[data-testid="pg-nav-header"]')].find((e) => e.getBoundingClientRect().height > 0);
      const row = head.querySelector('.pg-nav-header-row');
      const b = row.getBoundingClientRect();
      const rects = [...row.children].map((c) => c.getBoundingClientRect());
      const name = head.querySelector('.pg-nav-id-tx b');
      const pane = [...document.querySelectorAll('.chat-pane')].find((e) => e.getBoundingClientRect().height > 0);
      return {
        height: b.height, right: Math.max(...rects.map((r) => r.right)), sameLine: rects.every((r) => r.top >= b.top - 7 && r.bottom <= b.bottom + 7),
        title: !!name && name.getBoundingClientRect().right <= window.innerWidth,
        gap: pane ? Math.round(pane.getBoundingClientRect().top - head.getBoundingClientRect().bottom) : null,
        strips: document.querySelectorAll('.phone-agenda-strip, .phone-jobs').length,
        overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
      };
    });
    report.check('the glass header is one line, back, name and search on screen, no sideways overflow', shape.height <= 49 && shape.sameLine && shape.right <= width && shape.title && !shape.overflow, JSON.stringify(shape));
    report.check('nothing between the header and the chat', shape.strips === 0 && shape.gap !== null && shape.gap <= 1, JSON.stringify(shape));

    const scroller = () => phone.evaluate(() => { const e = [...document.querySelectorAll('.chat-scroll')].find((x) => x.getBoundingClientRect().height > 0); return e ? Math.round(e.scrollTop) : -1; });
    // The long answers are still landing on the first pass: wait for the chat to be tall and settled.
    let lastH = -1;
    await until(() => phone.evaluate(() => { const e = [...document.querySelectorAll('.chat-scroll')].find((x) => x.getBoundingClientRect().height > 0); return e ? e.scrollHeight - e.clientHeight : 0; }).then((h) => { const ok = h > 400 && h === lastH; lastH = h; return ok; }), 20000, 700);
    await phone.evaluate(() => { const e = [...document.querySelectorAll('.chat-scroll')].find((x) => x.getBoundingClientRect().height > 0); e.scrollTop = Math.round((e.scrollHeight - e.clientHeight) / 2); });
    await sleep(500);
    const spot = await scroller();
    report.check('the chat is scrolled to a middle spot', spot > 100, String(spot));
    await shot('1-chat');
    const same = async (how) => { await sleep(500); const at = await scroller(); report.check(`${how}: same scroll spot`, Math.abs(at - spot) <= 1, `${spot} -> ${at}`); };
    const closed = (t) => until(async () => (await phone.locator(`[data-testid="${t}"]`).count()) === 0, 3000);

    // The chat's info sheet: the ways out the agenda sheet had, and the scroll spot after each.
    const idBtn = vis('.pg-nav-id').first();
    const sheet = vis('[data-testid="pg-chat-info"]');
    const openInfo = async () => { await idBtn.tap(); return until(async () => (await sheet.count()) === 1, 3000); };
    report.check('the identity opens the info sheet', await openInfo());
    report.check('the sheet covers the glass header', await phone.evaluate(() => { const e = document.querySelector('[data-testid="pg-nav-header"] .pg-nav-id'); const r = e.getBoundingClientRect(); return !!document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest('.phone-agenda-layer'); }));
    report.check('Turkish survives (the Super\'s chat in the sheet\'s title row)', /Super|Claude/.test(await sheet.innerText()));
    await sleep(350); await shot('2-info-sheet');
    await phone.locator('[data-testid="pg-chat-info-backdrop"]').tap({ position: { x: 20, y: 40 } });
    report.check('tapping outside closes it', await closed('pg-chat-info'));
    await same('outside');
    await openInfo();
    await sleep(100);
    await phone.goBack().catch(() => {});
    report.check('back closes it', await closed('pg-chat-info'));
    report.check('back did not leave the chat', !(await drawerShown(phone)));
    await same('back');
    await openInfo();
    await phone.evaluate(() => {
      const grip = document.querySelector('[data-testid="pg-chat-info-grip"]');
      const r = grip.getBoundingClientRect();
      const touch = (y) => new Touch({ identifier: 1, target: grip, clientX: r.left + 40, clientY: y });
      grip.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, touches: [touch(r.top + 10)] }));
      grip.dispatchEvent(new TouchEvent('touchmove', { bubbles: true, touches: [touch(r.top + 140)] }));
      grip.dispatchEvent(new TouchEvent('touchend', { bubbles: true, touches: [] }));
    });
    report.check('a swipe down closes it', await closed('pg-chat-info'));
    await same('swipe');
    await openInfo();
    await phone.keyboard.press('Escape');
    report.check('Escape closes it', await closed('pg-chat-info'));
    await same('Escape');
    report.check('no agents sheet, no agent chat, no ↩ to stage (removed on the phone)', (await removed()) === 0);

    // The chat's own back capsule returns home; the drawer foot's parts are in the Mac disc's sheet.
    await vis('[data-testid="pg-nav-back"]').first().tap();
    report.check('with no sheet up, back goes to the home as before', await until(() => drawerShown(phone), 4000));
    await phone.getByTestId('pg-mac-disc').tap();
    const disc = vis('[data-testid="pg-disc-sheet"]');
    report.check('the Mac disc opens its sheet (the old drawer foot)', await until(async () => (await disc.count()) === 1, 4000));
    report.check('the disc sheet stays inside the width', await phone.evaluate(() => { const r = document.querySelector('[data-testid="pg-disc-sheet"]'); return !!r && r.getBoundingClientRect().right <= window.innerWidth + 1 && document.documentElement.scrollWidth <= window.innerWidth + 1; }));
    report.check('the log action is short and there', /Send log/.test(await phone.getByTestId('phone-log-send').innerText().catch(() => '')) || /Send log/.test(await phone.getByTestId('phone-log-send').getAttribute('aria-label').catch(() => '') ?? ''));
    await sleep(350); await shot('8-disc-sheet');
    await phone.getByTestId('phone-log-send').tap();
    report.check('Send log still sends', await until(async () => /Log sent to the Mac/.test(await phone.getByTestId('phone-log-note').innerText()), 6000), await phone.getByTestId('phone-log-note').innerText().catch(() => ''));
    report.check('the Mac\'s state is a line in the sheet', ((await vis('[data-testid="pg-disc-state"]').innerText().catch(() => '')) ?? '').trim().length > 0);
    await sleep(300); await shot('8b-log-sent');
    await phone.goBack().catch(() => {});
    report.check('back closes it and the home stays', await closed('pg-disc-sheet') && await drawerShown(phone));
    report.check('no console error', errors.length === 0, errors.join(' | '));
    await ctx.close();
  }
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
