#!/usr/bin/env node
/**
 * Which Super answer is to which message, on the hands-free PHONE (task super-sohbetinde-her-
 * cevabin-ustunde-…, plan r2 'Observed 2'). The phone opens the Super Agent's conversation as a
 * MIRROR in an ordinary chat mode (`superMirror`), so everything here proves the client-only flag.
 *
 *   npm run build && node scripts/verify/super-reply-phone.mjs
 *
 * The rig of handsfree-super-phone.mjs (scratch HOME, Mac mode over the loopback stand-in, an
 * iPhone 13 at 390x844 with touch). The stand-in super answers two phone messages out of order,
 * each block opening with `<!-- re:<ref> -->` from the `<owner-msg ref>` it received. Checks: the
 * strip over the out-of-order answer, none over the one right under its message, the group
 * line; strips one line, no horizontal overflow; a tap on a Super answer shows its ↩ (touch has
 * no hover), the chip stages, the reply goes through the mirror with its reference header and
 * his bubble draws the ↩ strip; no `<!-- re:` in the DOM; no console error, no 403.
 *
 * Sections (owner 2026-10-24, pick A): three phone sends, the 2nd and 3rd steered into a busy
 * turn (plain words: a typed header is plain text since the multi-reference task), answered by ONE streamed block with a section per
 * message: three heads inside one answer body, each one line, no overflow, a head tap lands on
 * its message; the same heads after a reload.
 *
 * Several references (owner 2026-10-24, task super-e-tek-mesajda-birden-cok-referans-…): ↩ on a
 * Super answer (a swipe or the long-press menu on the phone) drops a chip INTO the text at the caret;
 * two ↩ give two chips inline, they fit the phone's field (the widest possible chip, a label of
 * W, at most 60% of the field: the label limit is measured here) and never break; then a voice
 * take (a real `say` WAV as the fake microphone; the Mac's whisper stood in at the HTTP edge:
 * dictation reported on, POST /api/agent/voice/stt answered) goes in after the chip the caret is
 * at, into the box, and is NOT sent (owner 2026-12-08: a box holding anything is dictation); his
 * Send carries two parts, the typed words in the first, the spoken in the second. RESULT_DIR: light/dark shots.
 *
 * Collect, don't fail fast; exit 0 iff every check passed. Screenshots: tmp/verify-super-reply-phone
 */

import { spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import { chmodSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { chatShown, drawerShape, drawerShown, openSuper, submit } from './lib/phone-shell.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(realpathSync(tmpdir()), 'dreamcontext-verify-super-reply-phone');
const HOME = join(SCRATCH, 'home');
const PROJ = join(SCRATCH, 'proj');
const POWER_LOG = join(SCRATCH, 'power.log');
const SHOTS = join(REPO, 'tmp', 'verify-super-reply-phone');
const CLI = join(REPO, 'dist', 'index.js');
const TAKE = join(SCRATCH, 'take.wav');
const SPOKEN = 'sesli yorumum ikinci cevaba';
const TYPED = 'birinciye yazili yorumum';
/** RESULT_DIR=<dir>: the owner's result shots (result-<n>-light.png / -dark.png at 390 px). */
const RESULT = process.env.RESULT_DIR;

/** Stand-in `claude -p --input-format stream-json`: answers two messages out of order, each
 *  block opening with the reply mark built from the `<owner-msg ref>` it received. */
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
const say = (text) => { const message = { role: 'assistant', content: [{ type: 'text', text }] }; row({ type: 'assistant', message }); out({ type: 'assistant', message }); };
const received = ${JSON.stringify(join(SCRATCH, 'received.ndjson'))};
const owners = [];
/** His words without a leading agenda About header. */
const wordsOf = (t) => t.replace(/^\\[About agenda line [^\\]\\n]*\\]\\nline: "[^\\n]*"\\n\\n/, '');
const refOf = (w) => { for (let i = owners.length - 1; i >= 0; i--) if (wordsOf(owners[i].text).startsWith(w)) return owners[i].ref; return 'zzzzzz'; };
/** One block streamed in deltas, then its echo and the turn's end. */
const streamThenEnd = (pieces) => {
  out({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } });
  let i = 0;
  const next = () => {
    if (i < pieces.length) { out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: pieces[i++] } } }); setTimeout(next, 450); return; }
    out({ type: 'stream_event', event: { type: 'content_block_stop', index: 0 } });
    say(pieces.join('')); end('ok'); running = false;
  };
  next();
};
let inited = false; let buf = ''; let running = false;
const end = (said) => out({ type: 'result', subtype: 'success', is_error: false, result: said, num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1 }, session_id: sid });
process.stdin.on('data', (c) => {
  buf += c.toString('utf-8'); let nl;
  while ((nl = buf.indexOf('\\n')) !== -1) {
    const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
    if (!line) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (o.type !== 'user') continue;
    const blocks = ((o.message && o.message.content) || []).filter((b) => b.type === 'text').map((b) => b.text);
    const text = blocks[0] || '';
    for (const b of blocks) { const m = /^<owner-msg ref="([0-9a-z]{6})"\\/>$/.exec(b); if (m) owners.push({ text, ref: m[1] }); }
    fs.appendFileSync(received, JSON.stringify({ blocks, folded: running }) + '\\n');
    if (!inited) { inited = true; out({ type: 'system', subtype: 'init', session_id: sid, model: 'claude-opus-5', cwd: process.cwd(), permissionMode: 'auto', slash_commands: [] }); }
    row({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } });
    if (running) continue;
    if (text.startsWith('Bir:')) {
      running = true;
      const id = 'toolu_1';
      out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: { command: 'npm test', description: 'Run the tests' } }] } });
      out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text: '12 passing' }] }] } });
      setTimeout(() => {
        say('<!-- re:' + refOf('İki:') + ' -->\\nİkinci mesajına: kart adı Takım oldu.');
        say('<!-- re:' + refOf('Bir:') + ' -->\\nBirinci mesajına: giriş sayfası düzeldi.');
        end('ok'); running = false;
      }, 4000);
      continue;
    }
    if (text.startsWith('EKLER')) {
      // Owner 2026-12-13: four messages (a photo, a clip, a voice note, plain words) answered part
      // by part; each head must read as a quote, never a marker line, a path or a ref.
      running = true;
      setTimeout(() => streamThenEnd(['<!-- re:' + refOf('EKLER') + ' -->\\nDördü de elimde.\\n\\n',
        '<!-- re:' + refOf('[Picture 1:') + ' -->\\nBunu yukarıda yazdım.\\n\\n',
        '<!-- re:' + refOf('[Video 1:') + ' -->\\nVideoyu izledim, kaydırma takılıyor.\\n\\n',
        '<!-- re:' + refOf('[Voice 1:') + ' -->\\nTamam, başlığı tek satırda bırakıyorum.\\n\\n',
        '<!-- re:' + refOf('Ajanda kartındaki') + ' -->\\nKaldırdım, kart artık yalnız başlığı gösteriyor.']), 9000);
      continue;
    }
    if (text.startsWith('GENIS')) { const w = 'W'.repeat(40); say(w); end(w); continue; }
    if (text.startsWith('BOLUMLER')) {
      running = true;
      say('Bakıyorum.');
      const id = 'toolu_2';
      out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: { command: 'dreamcontext super state', description: 'Read the state' } }] } });
      out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text: 'ok' }] }] } });
      setTimeout(() => streamThenEnd(['<!-- re:' + refOf('BOLUMLER'), ' -->\\nBOLUMLER mesajına: üçü de elimde.\\n\\n<!-', '- re:' + refOf('Fiyat kartı bitti mi') + ' -->\\n', 'Fiyat kartı: Takım oldu.\\n\\n<!-- re:' + refOf('Dağıtım ne durumda') + ' -->\\n', 'Dağıtım: yeşil.']), 6000);
      continue;
    }
    const said = text.startsWith('[super') ? 'Nothing needs you.' : 'Not aldım.';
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
/** The phone's Reply (owner 2026-12-08: no hover bar on a finger): a long press on the message
 *  opens its menu, its Reply row stages a "Reply to…" strip above the box. */
async function replyByMenu(page, row) {
  await row.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await row.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const at = { bubbles: true, cancelable: true, pointerId: 7, pointerType: 'touch', isPrimary: true, clientX: r.left + 30, clientY: r.top + Math.min(20, r.height / 2) };
    el.dispatchEvent(new PointerEvent('pointerdown', at));
    return new Promise((res) => setTimeout(() => { el.dispatchEvent(new PointerEvent('pointerup', at)); res(); }, 650));
  });
  await page.locator('[data-testid="pg-msg-reply"]').waitFor({ timeout: 4000 });
  await page.locator('[data-testid="pg-msg-reply"]').click();
  await page.waitForTimeout(300);
}
/** A finger swipe LEFT on the message, past the arm point, then let go: the reply (owner 2026-12-08). */
async function replyBySwipe(page, row, shot) {
  await row.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await row.evaluate(async (el) => {
    const t = el.querySelector('p') || el;
    const r = t.getBoundingClientRect();
    const x = r.left + Math.min(60, r.width / 2); const y = r.top + Math.min(14, r.height / 2);
    const ev = (type, cx) => t.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, pointerType: 'touch', isPrimary: true, pointerId: 9, clientX: cx, clientY: y }));
    ev('pointerdown', x);
    for (let i = 1; i <= 10; i++) { ev('pointermove', x - 9 * i); await new Promise((d) => requestAnimationFrame(d)); }
  });
  if (shot) await shot();
  await row.evaluate((el) => el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, composed: true, pointerType: 'touch', isPrimary: true, pointerId: 9, clientX: 200, clientY: 400 })));
  await page.waitForTimeout(400);
}
const cli =(args, cwd = PROJ) => spawnSync(process.execPath, [CLI, ...args], { cwd, env: { ...process.env, HOME }, encoding: 'utf-8' });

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
  report.check('Mac mode starts for the chosen project', started.status === 200 && JSON.stringify(started.json.exposedVaults) === '["proj"]', JSON.stringify(started.json).slice(0, 200));
  const qr = (await api(port, 'POST', '/api/handsfree/mac/qr')).json.url;
  report.check('a one-time sign-in link on the phone listener', typeof qr === 'string' && /^http:\/\/127\.0\.0\.1:\d+\//.test(qr) && !qr.includes(`:${port}/`), qr);

  /** A laptop chat socket, the way the desktop opens one. */
  const laptop = (q) => {
    const ws = new NodeWs(`ws://127.0.0.1:${port}/api/agent/chat?vault=proj&bypass=0&${q}`);
    const s = { ws, frames: [], closed: null };
    ws.on('message', (d) => { try { s.frames.push(JSON.parse(String(d))); } catch { /* partial */ } });
    ws.on('close', (code) => { s.closed = code; });
    ws.on('error', () => {});
    sockets.push(s);
    return new Promise((resolve) => { ws.on('open', () => resolve(s)); ws.on('close', () => resolve(s)); });
  };

  // A chat running on the Mac, as any desktop tab: the old list shows it as a row.
  const MAC_ID = crypto.randomUUID();
  const plain = await laptop(`sessionId=${MAC_ID}`);
  await sleep(1000);
  plain.ws.send(JSON.stringify({ type: 'user', text: 'tidy the release notes' }));

  // The microphone is a fake device playing a sentence macOS \`say\` spoke (the voice section).
  spawnSync('say', ['-o', TAKE, '--data-format=LEI16@16000', 'Bu benim sesli yorumum, ikinci cevaba.']);
  browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${TAKE}`] });
  const ctx = await browser.newContext({ ...devices['iPhone 13'], viewport: { width: 390, height: 844 } });
  // The What's New popup would cover the list a few seconds in: seen already, like a returning owner.
  await markAnnouncementsSeen(ctx, `http://127.0.0.1:${port}`);
  const phone = await ctx.newPage();
  const errors = []; const forbidden = []; const phoneSockets = [];
  phone.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });
  phone.on('pageerror', (e) => errors.push(`pageerror: ${String(e).slice(0, 200)}`));
  phone.on('response', (r) => { if (r.status() === 403) forbidden.push(`${r.request().method()} ${r.url().replace(/^https?:\/\/[^/]+/, '')}`); });
  phone.on('websocket', (w) => phoneSockets.push(w.url()));
  const vis = (sel) => phone.locator(`${sel}:visible`);
  const listShape = () => drawerShape(phone, 'proj');
  const wire = () => phone.evaluate(async () => (await fetch('/api/agent/live-chats', { credentials: 'same-origin', headers: { 'X-Dreamcontext-Vault': 'proj' } })).json());

  console.log('\n── 1. Super OFF: the drawer');
  await phone.goto(qr, { waitUntil: 'domcontentloaded', timeout: 45_000 });
  report.check('signed in through the phone listener, landed in the project', await until(async () => phone.url().includes('vault=proj'), 25000), phone.url());
  report.check('the page is the Mac phone surface (its meta flag)', await until(() => phone.evaluate(() => document.querySelector('meta[name="dreamcontext-surface"]')?.getAttribute('content') === 'mac'), 10000));
  for (let i = 0; i < 3; i++) { const x = phone.locator('.announcements-modal-close'); if (!(await x.count())) break; await x.first().click().catch(() => {}); await phone.waitForTimeout(300); }
  report.check('the phone opens with the drawer open', await until(() => drawerShown(phone), 20000));
  let shape;
  report.check('super off: the Mac\'s running chat is a drawer row, no Super row', await until(async () => {
    shape = await listShape();
    return !shape.super && shape.rows.some((r) => r.id === MAC_ID);
  }, 20000), JSON.stringify(shape));
  const w0 = await wire();
  report.check('super off: the wire is today\'s (no supers field)', Array.isArray(w0.chats) && !('supers' in w0), JSON.stringify(w0).slice(0, 200));
  await phone.screenshot({ path: join(SHOTS, '390x844-super-off.png') });

  console.log('\n── 2. Super ON: one row');
  const en = await api(port, 'POST', '/api/super/enable', { adopt: [MAC_ID], titles: { [MAC_ID]: 'Release notes' } });
  const SUPER = en.json.session;
  report.check('the hand-over records a super session', en.status === 200 && typeof SUPER === 'string', JSON.stringify(en.json).slice(0, 200));
  const win = await laptop(`mode=super&sessionId=${SUPER}`);
  report.check('the window\'s Super Agent socket is open', win.closed === null);
  report.check('super on: the Super Agent row, and New chat stays (its one chat is the Super\'s child now)', await until(async () => {
    shape = await listShape();
    return shape.super && shape.rows.length === 1 && shape.rows[0].kind === 'super' && shape.newChat && !shape.overflowX;
  }, 20000), JSON.stringify(shape));
  const w1 = await wire();
  report.check('super on: the wire lists no chat of the project and one live super row', Array.isArray(w1.chats) && w1.chats.length === 0
    && w1.supers?.length === 1 && w1.supers[0].conversationId === SUPER && w1.supers[0].live === true, JSON.stringify(w1).slice(0, 240));
  const rowH = shape?.rows?.[0]?.h ?? 0;
  report.check(`the row is a touch target (${rowH}px >= 44)`, rowH >= 44);
  await phone.screenshot({ path: join(SHOTS, '390x844-super-on.png') });

  console.log('\n── 3. The mirror: two messages answered out of order');
  await openSuper(phone);
  report.check('the Super Agent\'s chat opens, the drawer closed', await until(async () => (await chatShown(phone)) && (await vis('.chat-cmp-input').count()) > 0, 15000));
  await phone.waitForTimeout(1500);
  report.check('the phone has no hover (touch)', await phone.evaluate(() => matchMedia('(hover: none)').matches));
  const box = vis('.chat-cmp-input').first();
  const sendText = async (t) => { await box.click(); await box.fill(t); await phone.waitForTimeout(150); await submit(phone); };
  await sendText('Bir: giriş sayfası açılmıyor, düzelt.');
  await phone.waitForTimeout(1200);
  await sendText('İki: kartın adını Takım yap.');
  const received = () => { try { return readFileSync(join(SCRATCH, 'received.ndjson'), 'utf-8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
  report.check('both reached the super through the mirror, each with its <owner-msg ref>', await until(async () => {
    const r = received().filter((x) => /^(Bir|İki):/.test(x.blocks[0]));
    return r.length === 2 && r.every((x) => x.blocks.some((b) => /^<owner-msg ref="[0-9a-z]{6}"\/>$/.test(b)));
  }, 15000), JSON.stringify(received().slice(-2)));
  const pane = () => vis('.chat-pane').first();
  report.check('the answers arrived', await until(async () => (await pane().innerText()).includes('Birinci mesajına'), 20000));
  await phone.waitForTimeout(800);
  const rows = await phone.evaluate(() => {
    const inner = [...document.querySelectorAll('.chat-scroll-inner')].find((e) => e.getBoundingClientRect().height > 0);
    return [...(inner?.children ?? [])].map((el) => ({ strip: el.getAttribute('data-reply-strip'), grp: el.getAttribute('data-reply-grp'), text: (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 90), h: Math.round(el.getBoundingClientRect().height), r: Math.round(el.getBoundingClientRect().right) }));
  });
  const t2 = rows.find((x) => x.text.startsWith('İkinci mesajına'));
  const t1 = rows.find((x) => x.text.startsWith('Birinci mesajına'));
  report.check('the answer right under its message draws no strip; the other names the first message', !!t2?.grp && !rows.some((x) => x.strip === t2.grp)
    && /To your message.*Bir: giriş sayfası/.test(rows.find((x) => x.strip === t1?.grp)?.text ?? ''), JSON.stringify(rows.slice(-6)));
  const stripRow = rows.find((x) => x.strip === t1?.grp);
  // Owner 2026-12-13: a quote of ONE message is the two-line quote box, never taller than 64px.
  report.check(`the strip is the quote box (${stripRow?.h}px) inside the screen`, !!stripRow && stripRow.h <= 64 && stripRow.r <= 390
    && await phone.evaluate((g) => !!document.querySelector(`[data-reply-strip="${g}"] .chat-reply-quote`), t1?.grp));
  report.check('the group line is drawn', await phone.evaluate(() => [...document.querySelectorAll('.chat-reply-line')].some((l) => l.getBoundingClientRect().height > 20)));
  report.check('no horizontal overflow', await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  report.check('no `<!-- re:` in the DOM', await phone.evaluate(() => !document.body.innerHTML.includes('&lt;!-- re:') && !document.body.innerText.includes('<!-- re:')));
  await phone.screenshot({ path: join(SHOTS, '390x844-strips.png') });

  console.log('\n── 4. Long press → Reply; the reply goes through the mirror');
  const answer = vis('.chat-msg-assistant-row').filter({ hasText: 'Birinci mesajına' }).first();
  await answer.tap();
  // Owner 2026-12-08: a tap pops no hover bar on the phone any more.
  report.check('a tap on the answer shows no hover bar', (await answer.locator('.chat-m-hoverbar').count()) === 0);
  await replyByMenu(phone, answer);
  await phone.screenshot({ path: join(SHOTS, '390x844-reply-chip.png') });
  // Owner 2026-12-08: "bizde bir yanıt şeridi diye bir şey yok": the reply is the chip IN the text.
  const chip = vis('.chat-cmp-hl mark.chat-cmp-hl-ref');
  report.check('Reply drops ONE chip into the text: "↩ Super: …"', await until(async () => (await chip.count()) === 1 && /↩ Super: Birinci/.test(await box.inputValue()), 5000), JSON.stringify(await box.inputValue()));
  report.check('…and no reply strip exists', (await phone.locator('[data-testid="chat-cmp-reply-strip"], .chat-cmp-reply-strip').count()) === 0);
  await box.click();
  await phone.keyboard.type('teşekkürler');
  await phone.waitForTimeout(150);
  await submit(phone);
  report.check('the reply reaches the super with its reference header and the quote, through the mirror', await until(async () => received().some((x) =>
    /^\[Reply to message ref=[0-9a-z]{6} from=super\]\nquote: "Birinci mesajına: giriş sayfası düzeldi\."\n\nteşekkürler$/.test(x.blocks[0])), 15000), JSON.stringify(received().slice(-1)));
  const bubble = vis('.chat-msg-user-row').last();
  // The bubble also carries its time and tick (phone): his words open it, nothing else of the message.
  report.check('his bubble: the ↩ strip and only his words', await until(async () => /^teşekkürler(\s+\d{1,2}:\d{2}.*)?$/s.test((await bubble.locator('.chat-msg-user-bubble').innerText()).trim())
    && /To Super/.test(await bubble.locator('[data-testid="chat-msg-reply"]').innerText()), 8000));
  report.check('still no horizontal overflow', await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  await phone.screenshot({ path: join(SHOTS, '390x844-reply-sent.png') });

  console.log('\n── 4b. One answer, a section per message: heads inside one body');
  // Plain words: a typed `[About agenda line …]` is neutralised in the Super view (only a chip
  // makes a header, owner 2026-10-24), and the phone has no agenda to press.
  const SEC_B = 'Fiyat kartı bitti mi?';
  const SEC_C = 'Dağıtım ne durumda?';
  await sendText('BOLUMLER: üç işi tek cevapta topla.');
  await phone.waitForTimeout(1500);
  await sendText(SEC_B);
  await phone.waitForTimeout(600);
  await sendText(SEC_C);
  report.check('the three reached the super, the 2nd and 3rd folded into its turn', await until(async () => {
    const r = received().filter((x) => /^(BOLUMLER|Fiyat kartı bitti|Dağıtım ne durumda)/.test(x.blocks[0]));
    return r.length === 3 && r[1].folded && r[2].folded && r[1].blocks[0] === SEC_B;
  }, 15000), JSON.stringify(received().slice(-3).map((x) => [x.blocks[0].slice(0, 40), x.folded])));
  const secRow = () => vis('.chat-msg-assistant-row').filter({ hasText: 'BOLUMLER mesajına' }).last();
  report.check('the sectioned answer arrived with three heads', await until(async () => (await secRow().locator('[data-testid="chat-reply-head"]').count()) === 3 && (await pane().innerText()).includes('Dağıtım: yeşil'), 30000));
  await phone.waitForTimeout(800);
  const headInfo = () => secRow().evaluate((row) => {
    const hs = [...row.querySelectorAll('[data-testid="chat-reply-head"]')];
    return {
      oneBody: new Set(hs.map((h) => h.closest('.chat-msg-assistant-body'))).size === 1,
      heads: hs.map((h) => { const r = h.getBoundingClientRect(); return { h: Math.round(r.height), right: Math.round(r.right), dot: !!h.querySelector('.chat-msg-about-dot'), text: (h.textContent || '').replace(/\s+/g, ' ').trim() }; }),
    };
  });
  const hi = await headInfo();
  report.check('three heads inside ONE answer body, each "To your message" with its words', hi.oneBody && hi.heads.length === 3
    && /To your message.*BOLUMLER/.test(hi.heads[0].text) && /To your message.*Fiyat kartı bitti mi/.test(hi.heads[1].text) && /To your message.*Dağıtım ne durumda/.test(hi.heads[2].text), JSON.stringify(hi));
  report.check('each head a quote box (two lines at most) inside the screen', hi.heads.every((h) => h.h <= 64 && h.right <= 390), JSON.stringify(hi.heads));
  report.check('no strip over it, no "To 3 messages"', !(await pane().innerText()).includes('To 3 messages')
    && await secRow().evaluate((row) => !document.querySelector(`[data-reply-strip="${row.getAttribute('data-reply-grp')}"]`)));
  report.check('no horizontal overflow with the heads', await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  await secRow().locator('[data-testid="chat-reply-head"]').first().evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await phone.waitForTimeout(400);
  await phone.screenshot({ path: join(SHOTS, '390x844-sections.png') });
  const bRow = vis('.chat-msg-user-row').filter({ hasText: 'Fiyat kartı bitti mi' }).first();
  const bId = await bRow.getAttribute('data-item-id');
  await vis('.chat-scroll').first().evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await phone.waitForTimeout(300);
  await secRow().locator('[data-testid="chat-reply-head"]').nth(1).tap();
  report.check('a tap on head 2 lands on message 2', await until(() => phone.evaluate((id) => {
    const row = [...document.querySelectorAll(`[data-item-id="${id}"]`)].find((e) => e.getBoundingClientRect().height > 0);
    const sc = row?.closest('.chat-scroll');
    if (!row || !sc) return false;
    const r = row.getBoundingClientRect(); const v = sc.getBoundingClientRect();
    return r.bottom > v.top + 8 && r.top < v.bottom - 8;
  }, bId), 4000), bId);
  await phone.screenshot({ path: join(SHOTS, '390x844-head-tap.png') });

  console.log('\n── 4d. Heads over a photo, a clip, a voice note and plain words (owner 2026-12-13)');
  // The files live in the project, the way a phone drop lands in the brain's tmp.
  const PIC = join(PROJ, 'shot.png');
  const CLIP = join(PROJ, 'rec.mp4');
  // The picture is a shot of this very screen (a phone screenshot, like his); the clip a second of it.
  await phone.setViewportSize({ width: 402, height: 874 });
  await phone.screenshot({ path: PIC });
  spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-loop', '1', '-i', PIC, '-t', '1', '-vf', 'scale=402:874,format=yuv420p', CLIP]);
  await sendText('EKLER: dört şeyi tek cevapta topla.');
  await phone.waitForTimeout(1200);
  const SAID = ['Bu ekranda başlık neye cevap verdiğini söylemiyor', 'Başlık iki satıra taşıyor, onu tek satırda tut', 'Ajanda kartındaki sayıyı da kaldıralım, kalabalık duruyor'];
  for (const t of [`[Picture 1: ${PIC}]\n${SAID[0]}`, `[Video 1: ${CLIP}]`, `[Voice 1: vt_8c41e0d2a97f4b1e9d6c3a5f0b2e7d18]\n${SAID[1]}`, SAID[2]]) {
    await sendText(t);
    await phone.waitForTimeout(700);
  }
  const ekRow = () => vis('.chat-msg-assistant-row').filter({ hasText: 'Dördü de elimde' }).last();
  report.check('the answer arrived with five heads', await until(async () => (await ekRow().locator('[data-testid="chat-reply-head"]').count()) === 5
    && (await ekRow().innerText()).includes('yalnız başlığı'), 40000));
  await phone.waitForTimeout(1500);
  const ek = await ekRow().evaluate((row) => [...row.querySelectorAll('[data-testid="chat-reply-head"]')].map((h) => {
    const r = h.getBoundingClientRect();
    const img = h.querySelector('img');
    return { media: h.getAttribute('data-media'), text: (h.textContent || '').replace(/\s+/g, ' ').trim(), h: Math.round(r.height), right: Math.round(r.right),
      img: img ? { ok: img.complete && img.naturalWidth > 0 } : null, video: !!h.querySelector('video'), wave: !!h.querySelector('.chat-reply-quote-thumb--voice') };
  }));
  report.check('the photo head: the picture itself and his words', ek[1]?.media === 'picture' && ek[1].img?.ok === true && ek[1].text === `To your message${SAID[0]}`, JSON.stringify(ek[1]));
  report.check('the clip head: a frame under a play mark, "Video"', ek[2]?.media === 'video' && ek[2].video && ek[2].text === 'To your messageVideo', JSON.stringify(ek[2]));
  report.check('the voice head: the wave and its words', ek[3]?.media === 'voice' && ek[3].wave && ek[3].text === `To your message${SAID[1]}`, JSON.stringify(ek[3]));
  report.check('the plain head: no square, his words', !ek[4]?.media && ek[4]?.text === `To your message${SAID[2]}`, JSON.stringify(ek[4]));
  report.check('no head shows a marker, a path or a ref', ek.every((h) => !/\[(Picture|Video|Voice)|\/Users|\/private|\/var\/|vt_/.test(h.text)), JSON.stringify(ek.map((h) => h.text)));
  report.check('every head inside the screen, two lines at most', ek.every((h) => h.h <= 64 && h.right <= 402), JSON.stringify(ek.map((h) => [h.h, h.right])));
  report.check('no horizontal overflow with the quote boxes', await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  // The owner's phone is dark (the reference shot): the app's own dark theme, its notice closed.
  await phone.locator('button:visible', { hasText: /^OK$/ }).first().click({ timeout: 2000 }).catch(() => {});
  await phone.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
  await ekRow().locator('[data-testid="chat-reply-head"]').nth(1).evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await phone.evaluate(() => { const sc = [...document.querySelectorAll('.chat-scroll')].find((e) => e.getBoundingClientRect().height > 0); if (sc) sc.scrollTop -= 90; });
  await phone.waitForTimeout(700);
  await phone.screenshot({ path: join(SHOTS, '402x874-quote-heads.png') });
  const picUser = vis('.chat-msg-user-row').filter({ hasText: SAID[0] }).first();
  const picId = await picUser.getAttribute('data-item-id');
  await ekRow().locator('[data-testid="chat-reply-head"]').nth(1).tap();
  report.check('a tap on the photo head lands on the photo message', await until(() => phone.evaluate((id) => {
    const row = [...document.querySelectorAll(`[data-item-id="${id}"]`)].find((e) => e.getBoundingClientRect().height > 0);
    const sc = row?.closest('.chat-scroll');
    if (!row || !sc) return false;
    const r = row.getBoundingClientRect(); const v = sc.getBoundingClientRect();
    return r.bottom > v.top + 8 && r.top < v.bottom - 8;
  }, picId), 4000), picId);
  await phone.waitForTimeout(600);
  await phone.screenshot({ path: join(SHOTS, '402x874-quote-tap.png') });
  await phone.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
  await phone.setViewportSize({ width: 390, height: 844 });

  console.log('\n── 4c. Two references, the label measured, a voice take into the second');
  // The Mac's whisper, stood in at the HTTP edge: dictation on, and the take's transcript.
  const stt = [];
  await phone.route('**/api/agent/capabilities*', async (route) => {
    const res = await route.fetch();
    const body = await res.json().catch(() => ({}));
    await route.fulfill({ response: res, json: { ...body, dictation: true } });
  });
  await phone.route('**/api/agent/voice/stt*', async (route) => {
    stt.push({ bytes: (route.request().postDataBuffer() ?? Buffer.alloc(0)).length });
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ text: SPOKEN }) });
  });
  // The glass phone STREAMS its take to the Mac (liveTake.ts, rule isme3ydlzb): its pieces land for
  // real, and the Mac's answer to finish / status is stood in with the same words.
  await phone.route('**/api/agent/voice/take/**', async (route) => {
    const req = route.request();
    const m = /\/api\/agent\/voice\/take\/([^/?]+)(\/finish)?(?:\?|$)/.exec(req.url());
    if (!m || (m[2] ? req.method() !== 'POST' : req.method() !== 'GET')) return route.continue();
    stt.push({ streamed: m[1], finish: !!m[2] });
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ref: m[1], state: 'done', bytes: 1, ms: 2600, text: SPOKEN }) });
  });
  await phone.reload({ waitUntil: 'domcontentloaded' });
  await phone.waitForTimeout(2500);
  if (await drawerShown(phone)) await openSuper(phone).catch(() => {});
  await until(async () => (await vis('.chat-cmp-input').count()) > 0, 15000);
  await phone.waitForTimeout(1200);
  const box2 = vis('.chat-cmp-input').first();
  // An answer of forty W's to reply to, asked for before any chip is staged.
  await box2.click();
  await box2.fill('GENIS bir cevap ver');
  await phone.waitForTimeout(150);
  await submit(phone);
  await until(async () => (await vis('.chat-msg-assistant-row').filter({ hasText: 'WWWWWWWWWW' }).count()) > 0, 15000);
  // The owner's result shots, light and dark (the theme follows the system: emulated here).
  const shotBoth = async (n) => {
    if (!RESULT) return;
    mkdirSync(RESULT, { recursive: true });
    for (const scheme of ['light', 'dark']) {
      await phone.emulateMedia({ colorScheme: scheme });
      await phone.waitForTimeout(250);
      await phone.screenshot({ path: join(RESULT, `result-${n}-${scheme}.png`) });
    }
    await phone.emulateMedia({ colorScheme: 'light' });
  };
  const chips2 = vis('.chat-cmp-hl mark.chat-cmp-hl-ref');
  // Owner 2026-12-08: a swipe drops the reply's chip INTO the box (no strip); he writes after it.
  await replyBySwipe(phone, vis('.chat-msg-assistant-row').filter({ hasText: 'Birinci mesajına' }).first(), () => shotBoth(1));
  report.check('a swipe left drops ONE chip into the text, at the caret', await until(async () => (await chips2.count()) === 1 && /↩ Super: Birinci/.test(await box2.inputValue()), 5000), JSON.stringify(await box2.inputValue()));
  report.check('…and no reply strip exists', (await phone.locator('[data-testid="chat-cmp-reply-strip"], .chat-cmp-reply-strip').count()) === 0);
  await shotBoth(2);
  // His typed comment on the first chip; the mic stays there beside the text.
  await box2.click();
  await box2.press('End');
  await phone.keyboard.type(` ${TYPED} `);
  await phone.waitForTimeout(250);
  const mic = vis('.chat-cmp-mic').first();
  const micShown = async () => phone.evaluate(() => {
    const m = [...document.querySelectorAll('.chat-cmp-mic')].find((e) => e.getBoundingClientRect().height > 0);
    const s = [...document.querySelectorAll('.chat-cmp-send')].find((e) => e.getBoundingClientRect().height > 0);
    return { mic: !!m && getComputedStyle(m).display !== 'none' && m.getBoundingClientRect().width >= 36, send: !!s, right: m ? Math.round(m.getBoundingClientRect().right) : 0 };
  });
  const shown = await micShown();
  report.check('with text typed the mic is still there, beside the send arrow, inside the screen', shown.mic && shown.send && shown.right <= 390, JSON.stringify(shown));
  await shotBoth(3);
  // The second reply (the menu's Reply): a second chip at the caret, after his words.
  await replyByMenu(phone, vis('.chat-msg-assistant-row').filter({ hasText: 'İkinci mesajına' }).first());
  report.check('two replies: two chips in the text, slots 1 and 2, his words between them', await until(async () => (await chips2.count()) === 2
    && JSON.stringify(await chips2.evaluateAll((ms) => ms.map((m) => m.getAttribute('data-slot')))) === '["1","2"]', 5000)
    && await (async () => { const v = await box2.inputValue(); return v.indexOf(TYPED) > v.indexOf('Birinci') && v.indexOf(TYPED) < v.indexOf('İkinci'); })(), JSON.stringify(await box2.inputValue()));
  // The voice take after chip 2: hold, speak, let go. The box holds chips and words: it is DICTATED, not sent.
  report.check('the hold-to-talk mic is drawn (dictation on)', await until(async () => (await mic.count()) === 1, 10000));
  const cdp2 = await ctx.newCDPSession(phone);
  await phone.mouse.move(1, 1);
  await phone.waitForTimeout(600);
  const mb = await mic.boundingBox();
  const pt = [{ x: mb.x + mb.width / 2, y: mb.y + mb.height / 2, id: 1 }];
  const before = received().length;
  await cdp2.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pt });
  const recording = await until(async () => (await vis('.chat-cmp-mic.is-recording').count()) === 1, 5000);
  if (!recording) console.log('DIAG mic: ' + JSON.stringify(await phone.evaluate(() => ({ mic: document.querySelector('.chat-cmp-mic')?.className, title: document.querySelector('.chat-cmp-mic')?.getAttribute('title'), toast: [...document.querySelectorAll('[role=status],[role=alert],.chat-cmp-note,.chat-cmp-voice-note')].map((e) => e.innerText.slice(0, 120)) }))), JSON.stringify(mb));
  report.check('holding it records, with two chips and text in the box', recording);
  await phone.waitForTimeout(2600);
  await cdp2.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  // The glass phone's release leaves the take paused in its preview (Delete, Record more, ↑): the
  // ↑ ends it. With chips and words in the box it ADDS to the message, and says so.
  const recUp = vis('[data-testid="pg-rec-send"]');
  if (await until(async () => (await recUp.count()) === 1, 4000)) {
    report.check('the recorder\'s ↑ says it adds to the message (the box holds something)', (await recUp.getAttribute('aria-label')) === 'Add to the message', await recUp.getAttribute('aria-label'));
    await shotBoth(6);
    await recUp.click();
  }
  // A streamed take first lands its pieces on the Mac, then closes: up to a minute on a loaded machine.
  report.check('the take went to the stood-in whisper', await until(async () => stt.length >= 1, 60000), JSON.stringify(stt));
  report.check('the spoken words land IN the box after chip 2; both chips and the typed words stay, in order', await until(async () => {
    const v = await box2.inputValue();
    return (await chips2.count()) === 2 && v.indexOf(SPOKEN) > v.indexOf('İkinci') && v.indexOf(TYPED) > v.indexOf('Birinci') && v.indexOf(TYPED) < v.indexOf('İkinci');
  }, 60000), JSON.stringify(await box2.inputValue()));
  await phone.waitForTimeout(2500);
  report.check('…and NOTHING was sent by the take', received().slice(before).length === 0, JSON.stringify(received().slice(before).map((x) => x.blocks[0].slice(0, 80))));
  report.check('no horizontal overflow with two chips and two comments', await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  await shotBoth(4);
  // His one Send: both references, each with its own comment.
  await submit(phone);
  report.check('one Send carries both blocks, the typed comment after the first, the spoken one after the second', await until(async () => {
    const f = received().slice(before).find((x) => /^\[Reply to message/.test(x.blocks[0]));
    if (!f) return false;
    const t = f.blocks[0];
    const heads = [...t.matchAll(/(^|\n\n)\[Reply to message ref=/g)].length;
    return heads === 2 && t.endsWith(SPOKEN) && t.indexOf(TYPED) < t.lastIndexOf('[Reply to message') && t.indexOf(SPOKEN) > t.lastIndexOf('[Reply to message')
      && f.blocks.some((b) => / parts="[0-9a-z]{6} [0-9a-z]{6}"\/>$/.test(b));
  }, 20000), JSON.stringify(received().slice(before).map((x) => x.blocks)));
  report.check('no chip was lost: the box is empty after the send', await until(async () => (await box2.inputValue()) === '', 8000), JSON.stringify(await box2.inputValue()));
  const vb = vis('.chat-msg-user-row').last();
  report.check('the bubble draws the two chips inline with both comments', await until(async () => (await vb.locator('[data-testid="chat-msg-parts"] .chat-ref-chip').count()) === 2
    && (await vb.innerText()).includes(SPOKEN) && (await vb.innerText()).includes(TYPED) && !(await vb.innerText()).includes('[Reply to message'), 8000));
  await vb.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await phone.waitForTimeout(300);
  await phone.screenshot({ path: join(SHOTS, '390x844-voice-two-parts.png') });
  await shotBoth(5);
  // The widest possible chip: a reply to an answer of forty W's, clipped to fit this field.
  for (const row of [vis('.chat-msg-assistant-row').filter({ hasText: 'Birinci mesajına' }).first(), vis('.chat-msg-assistant-row').filter({ hasText: 'WWWWWWWWWW' }).last()]) await replyByMenu(phone, row);
  const fit = await phone.evaluate(() => {
    const ta = [...document.querySelectorAll('.chat-cmp-input')].find((e) => e.getBoundingClientRect().height > 0);
    const field = ta.closest('.chat-cmp-field').getBoundingClientRect().width;
    const real = [...document.querySelectorAll('.chat-cmp-hl mark.chat-cmp-hl-ref')].filter((m) => m.getBoundingClientRect().height > 0)
      .map((m) => ({ w: Math.round(m.getBoundingClientRect().width), rects: m.getClientRects().length, label: (m.textContent || '').replace(/[⁡-⁩]/g, '') }));
    return { field: Math.round(field), real };
  });
  console.log(`      measured: ${JSON.stringify(fit)}`);
  const widest = Math.max(...fit.real.map((m) => m.w));
  report.check(`two chips, the widest (forty W's, clipped) at most 60% of the ${fit.field}px field: ${widest}px`, fit.real.length === 2 && widest <= 0.6 * fit.field, JSON.stringify(fit));
  report.check('the chips in the box never break across lines', fit.real.every((m) => m.rects === 1), JSON.stringify(fit.real));
  await box2.fill('');

  console.log('\n── 5. A reload: the phone still knows the Super conversation');
  await phone.reload({ waitUntil: 'domcontentloaded' });
  await phone.waitForTimeout(3000);
  report.check('the Super conversation id is kept across the reload', await phone.evaluate((id) => (localStorage.getItem('dreamcontext-super-mirror-ids') ?? '').includes(id), SUPER));
  if (await drawerShown(phone)) await openSuper(phone).catch(() => {});
  report.check('after the reload the strip and the reply strip draw again from the replay', await until(async () => {
    const t = (await pane().innerText().catch(() => '')).replace(/\s+/g, ' ');
    return /To your message Bir: giriş sayfası/.test(t) && (await vis('[data-testid="chat-msg-reply"]').count()) >= 1 && !t.includes('<!--');
  }, 20000), (await pane().innerText().catch(() => '')).replace(/\s+/g, ' ').slice(-300));
  report.check('…and the sectioned answer draws its three heads again', await until(async () => (await secRow().locator('[data-testid="chat-reply-head"]').count()) === 3, 15000));
  await phone.screenshot({ path: join(SHOTS, '390x844-after-reload.png') });

  report.check('no console error on the phone', errors.length === 0, errors.slice(0, 5).join(' | '));
  report.check('no 403 on any request the phone made', forbidden.length === 0, forbidden.slice(0, 8).join(' | '));
} catch (err) {
  report.check('the run completed', false, String(err?.stack ?? err).slice(0, 600));
} finally {
  for (const s of sockets) { try { s.ws.close(); } catch { /* gone */ } }
  await browser?.close().catch(() => {});
  server?.kill();
}
console.log(`\n${report.pass} passed, ${report.fails.length} failed${report.fails.length ? `:\n  - ${report.fails.join('\n  - ')}` : ''}`);
console.log(`screenshots: ${SHOTS}`);
process.exit(report.fails.length ? 1 : 0);
