#!/usr/bin/env node
/**
 * Phone chat, one conversation one row (owner 7 Dec 23:19-23:20, iPhone):
 *   "bir supere mesaj attığımda duplike mesaj oluşuyor ve ... bir supere tıkladığımda mesaj
 *    geçmişinin yüklenmesi çok uzun sürüyor" · "ses kaydı direkt gidiyor ama composer'da bekliyoruz"
 *
 *   npm run build && node scripts/verify/phone-chat-one-row.mjs [shots-dir]
 *
 * The REAL server over Mac mode's loopback tunnel stand-in (as phone-member-wake.mjs), a signed-in
 * phone (Chromium, iPhone size), a stand-in `claude` that takes STANDIN_START_MS to answer its
 * first turn (a real claude's cold start) and then echoes, an approved member `rota`.
 *   1. The phone taps the member and writes to it: back on the list, the member is ONE row (no
 *      second "#" row for the tab that holds its conversation).
 *   2. Its conversation gets a long history; the server restarts (the member is asleep again). A
 *      tap on the member: the history is on screen before the wake answers. Timed from the tap:
 *      the history visible, the wake's answer, the history request (size and time).
 *   3. A voice note (Chromium's fake mic; the Mac's transcription held 6 s by a route stub so the
 *      wait is visible): once its bubble is in the chat the composer is idle at once (no recorder,
 *      no frozen meter, the mic enabled); the words then arrive as the message.
 *   4. The same screens in light, and both themes at 390 px.
 * Screenshots and timings.json in <shots-dir> (default tmp/verify-phone-chat-one-row/).
 * HONEST LIMIT: Chromium, a fake mic and a stubbed transcription, not an iPhone over the internet.
 */

import { spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import { chmodSync, existsSync, mkdirSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { back, chatShown, drawerShown, expand, submit } from './lib/phone-shell.mjs';
import { cleanEnv } from './lib/super-scratch.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(realpathSync(tmpdir()), 'dreamcontext-verify-phone-chat-one-row');
const HOME = join(SCRATCH, 'home');
const PROJ = join(SCRATCH, 'proj');
const SHOTS = process.argv[2] ? resolve(process.argv[2]) : join(REPO, 'tmp', 'verify-phone-chat-one-row');
// DC_VERIFY_CLI: another build (an installed one) for a before/after timing on the same steps.
const CLI = process.env.DC_VERIFY_CLI ? resolve(process.env.DC_VERIFY_CLI) : join(REPO, 'dist', 'index.js');
const MEMBER = 'rota';
const START_MS = 6000;
const HISTORY_TURNS = 150;
const TRANSCRIPTS = join(HOME, '.claude', 'projects', PROJ.replace(/[^a-zA-Z0-9]/g, '-'));

/** Stand-in for `claude -p --input-format stream-json`: its first turn waits STANDIN_START_MS. */
const STANDIN = `#!${process.execPath}
const fs = require('node:fs'); const path = require('node:path'); const crypto = require('node:crypto');
const argv = process.argv.slice(2);
if (!argv.includes('stream-json')) { process.stdout.write('{}\\n'); process.exit(0); }
const born = Date.now(); const startMs = Number(process.env.STANDIN_START_MS || 0);
const at = (f) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : ''; };
const sid = at('--session-id') || at('--resume') || crypto.randomUUID();
const dir = path.join(process.env.HOME, '.claude', 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'));
fs.mkdirSync(dir, { recursive: true });
const transcript = path.join(dir, sid + '.jsonl');
const row = (o) => fs.appendFileSync(transcript, JSON.stringify({ ...o, cwd: process.cwd(), uuid: crypto.randomUUID(), timestamp: new Date().toISOString(), sessionId: sid }) + '\\n');
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
let inited = false; let buf = '';
const handle = (o) => {
  const text = ((o.message && o.message.content) || []).filter((b) => b.type === 'text').map((b) => b.text)[0] || '';
  if (!inited) { inited = true; out({ type: 'system', subtype: 'init', session_id: sid, model: 'claude-opus-5', cwd: process.cwd(), permissionMode: 'auto', slash_commands: [] }); }
  row({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } });
  const said = text.startsWith('[super') ? 'Nothing needs you.' : 'ECHO ' + text;
  const message = { role: 'assistant', content: [{ type: 'text', text: said }] };
  row({ type: 'assistant', message }); out({ type: 'assistant', message });
  out({ type: 'result', subtype: 'success', is_error: false, result: said, num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1 }, session_id: sid });
};
process.stdin.on('data', (c) => {
  buf += c.toString('utf-8'); let nl;
  while ((nl = buf.indexOf('\\n')) !== -1) {
    const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
    if (!line) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (o.type !== 'user') continue;
    const wait = Math.max(0, born + startMs - Date.now());
    if (wait) setTimeout(() => handle(o), wait); else handle(o);
  }
});
process.stdin.on('end', () => setTimeout(() => process.exit(0), Math.max(0, born + startMs - Date.now()) + 50));
`;

const report = {
  pass: 0, fails: [],
  check(label, cond, detail) {
    if (cond) { this.pass++; console.log(`  ✓ ${label}`); }
    else { this.fails.push(label); console.log(`  ✗ ${label}${detail ? `\n      ${detail}` : ''}`); }
  },
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000, step = 50) {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { if (await fn()) return true; } catch { /* retry */ } await sleep(step); }
  return false;
}
const cli = (args, cwd = PROJ) => spawnSync(process.execPath, [CLI, ...args], { cwd, env: cleanEnv(HOME), encoding: 'utf-8' });
const must = (label, r) => { if (r.status !== 0) throw new Error(`${label}: ${r.stderr || r.stdout}`); };

/** A 4 s 440 Hz tone (16 kHz mono PCM16): Chromium's fake microphone plays it on a loop. */
function toneWav(file) {
  const rate = 16000; const n = rate * 4;
  const data = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) data.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * 9000), i * 2);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8); h.write('fmt ', 12);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(data.length, 40);
  writeFileSync(file, Buffer.concat([h, data]));
}

function setupScratch() {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(HOME, '.local', 'bin'), PROJ, SHOTS, TRANSCRIPTS]) mkdirSync(d, { recursive: true });
  spawnSync('git', ['init', '-q'], { cwd: PROJ });
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, STANDIN);
  chmodSync(bin, 0o755);
  must('init', cli(['init', '-y', '--name', 'proj', '--description', 'A scratch project for the phone chat check']));
  must('vaults add', cli(['vaults', 'add', 'proj', PROJ]));
  must('agents create', cli(['agents', 'create', MEMBER, '--title', 'Rota', '--prompt', 'Plans the routes and answers the owner.']));
  must('approve', cli(['automations', 'approve', MEMBER, '-y']));
  toneWav(join(SCRATCH, 'tone.wav'));
}

function freePort() {
  return new Promise((done, reject) => {
    const srv = net.createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => done(port)); });
  });
}

async function startServer(port) {
  const PATH = ['/usr/bin', '/bin', '/usr/sbin', '/sbin', dirname(process.execPath), join(HOME, '.local', 'bin')].join(':');
  const srv = spawn(process.execPath, [CLI, 'dashboard', '--no-open', '-p', String(port)], {
    cwd: PROJ,
    env: { ...cleanEnv(HOME), PATH, STANDIN_START_MS: String(START_MS), DREAMCONTEXT_MAC_VERIFY_POWER_LOG: join(SCRATCH, 'power.log'), DREAMCONTEXT_MAC_VERIFY_FAKE_TUNNEL: '1' },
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
const stopServer = (srv) => new Promise((done) => { if (!srv || srv.exitCode !== null) { done(); return; } srv.once('exit', () => done()); srv.kill(); setTimeout(done, 5000); });

async function api(port, method, path, body) {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    method, headers: { 'X-Dreamcontext-Vault': 'proj', ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

/** The member's conversation: the transcript that holds the owner's words to it. */
function memberTranscript() {
  const files = existsSync(TRANSCRIPTS) ? readdirSync(TRANSCRIPTS).filter((f) => f.endsWith('.jsonl')) : [];
  const hit = files.map((f) => join(TRANSCRIPTS, f)).filter((p) => spawnSync('grep', ['-q', 'merhaba Rota', p]).status === 0);
  return hit.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0] ?? null;
}

/** HISTORY_TURNS earlier turns, each a long paragraph, written BEFORE the existing rows' time. */
function seedHistory(file) {
  const sid = file.split('/').pop().replace('.jsonl', '');
  const t0 = Date.now() - HISTORY_TURNS * 120_000;
  const lines = [];
  const body = 'Kampanya özeti: kayıtlar, aktif öğretmenler ve bekleyen onaylar tek tek yazıldı. '.repeat(6);
  for (let i = 1; i <= HISTORY_TURNS; i++) {
    const ts = (k) => new Date(t0 + i * 120_000 + k).toISOString();
    lines.push(JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: `Soru ${i}: durum nedir?` }] }, cwd: PROJ, uuid: randomUUID(), timestamp: ts(0), sessionId: sid }));
    lines.push(JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: `Geçmiş mesaj ${i}. ${body}` }] }, cwd: PROJ, uuid: randomUUID(), timestamp: ts(1000), sessionId: sid }));
  }
  // Prepended: the seeded turns come first, the real exchange last.
  const now = spawnSync('cat', [file], { encoding: 'utf-8' }).stdout;
  writeFileSync(file, `${lines.join('\n')}\n${now}`);
  return statSync(file).size;
}

let server = null;
let browser = null;
const timings = {};
try {
  const { chromium } = await import('@playwright/test');
  console.log('· scratch vault with an approved member, server, Mac mode over the loopback stand-in…');
  setupScratch();
  const port = await freePort();
  server = await startServer(port);
  report.check('Mac mode is set up', (await api(port, 'POST', '/api/handsfree/mac/setup', {})).status === 200);
  report.check('Mac mode starts for the project', (await api(port, 'POST', '/api/handsfree/mac/start', { vaults: ['proj'] })).status === 200);
  const qr = (await api(port, 'POST', '/api/handsfree/mac/qr')).json.url;
  const en = await api(port, 'POST', '/api/super/enable', {});
  report.check('the project is handed over (main Super on)', en.status === 200, JSON.stringify(en.json).slice(0, 200));

  browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${join(SCRATCH, 'tone.wav')}`] });
  // The owner's phone width at 3x (his screenshots are 1206 px wide); the 390 px proof follows.
  const ctx = await browser.newContext({ viewport: { width: 402, height: 874 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, permissions: ['microphone'], userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' });
  await ctx.addInitScript(() => { if (!localStorage.getItem('dreamcontext-theme')) localStorage.setItem('dreamcontext-theme', 'dark'); });
  await markAnnouncementsSeen(ctx, `http://127.0.0.1:${port}`);
  // This scratch Mac has no dictation installed: the phone is told it has (the transcription is
  // stubbed below anyway), so its composer draws the hold-to-talk mic.
  await ctx.route('**/api/agent/capabilities*', async (route) => {
    const r = await route.fetch();
    const body = await r.json().catch(() => ({}));
    await route.fulfill({ response: r, json: { ...body, dictation: true } });
  });
  const phone = await ctx.newPage();
  const errors = []; const seen = [];
  phone.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });
  phone.on('pageerror', (e) => errors.push(`pageerror: ${String(e).slice(0, 200)}`));
  phone.on('response', async (r) => {
    const u = r.url();
    if (u.includes('/api/agent/super-wake') || u.includes('/api/agent/chat-history')) {
      const len = Number(r.headers()['content-length'] ?? 0) || (await r.body().catch(() => Buffer.alloc(0))).length;
      seen.push({ at: Date.now(), what: u.includes('super-wake') ? 'wake' : 'history', status: r.status(), bytes: len, url: new URL(u).search.slice(0, 80), timing: r.request().timing() });
    }
  });
  const vis = (sel) => phone.locator(`${sel}:visible`);
  const paneText = async () => (await vis('.chat-pane').first().innerText().catch(() => '')).replace(/\s+/g, ' ');
  const memberRow = () => phone.locator(`[data-testid="pg-row-member:proj:${MEMBER}"] .pg-chat-row`);
  const rotaRows = () => phone.locator('[data-testid="pg-list"]:visible [data-testid^="pg-row-"]', { hasText: 'Rota' });
  const composerUp = async () => (await chatShown(phone)) && (await vis('.chat-cmp-input').count()) > 0;
  const signIn = async (url) => {
    await phone.goto(url, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    await until(async () => phone.url().includes('vault=proj'), 25000);
    for (let i = 0; i < 3; i++) { const x = phone.locator('.announcements-modal-close'); if (!(await x.count())) break; await x.first().click().catch(() => {}); await phone.waitForTimeout(300); }
    await until(() => drawerShown(phone), 20000);
    await expand(phone, 'proj');
  };

  await signIn(qr);
  report.check('signed in, the member\'s row is listed', await until(async () => (await memberRow().count()) > 0, 20000));

  console.log('\n── 1. Writing to a member leaves it ONE row');
  await memberRow().first().click();
  report.check('the member\'s chat opens', await until(composerUp, 40000), (await paneText()).slice(-200));
  const box = vis('.chat-cmp-input').first();
  await box.click(); await box.fill('merhaba Rota'); await phone.waitForTimeout(150);
  await submit(phone);
  report.check('the member answers', await until(async () => (await paneText()).includes('ECHO merhaba Rota'), 40000), (await paneText()).slice(-200));
  await back(phone);
  report.check('back on the chats list', await until(() => drawerShown(phone), 10000));
  await phone.waitForTimeout(4000); // two live reads: a tab row would be drawn by now
  const rowKeys = await rotaRows().evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')));
  // Each strip page (All, proj) draws the list: one row per page, and only the member's.
  report.check('the member is ONE row (no "#" row for the tab holding its conversation)', rowKeys.length > 0 && rowKeys.every((k) => k === `pg-row-member:proj:${MEMBER}`), JSON.stringify(rowKeys));
  await phone.screenshot({ path: join(SHOTS, 'list-dark.png') });

  console.log('\n── 2. A long history, the member asleep again: the history shows before the wake answers');
  const file = memberTranscript();
  report.check('the member\'s conversation is on disk', !!file, TRANSCRIPTS);
  const bytes = file ? seedHistory(file) : 0;
  timings.transcriptKB = Math.round(bytes / 1024);
  await stopServer(server);
  server = await startServer(port);
  // Mac mode comes back with the server; the phone signs in again on a fresh code.
  await api(port, 'POST', '/api/handsfree/mac/start', { vaults: ['proj'] });
  await signIn((await api(port, 'POST', '/api/handsfree/mac/qr')).json.url);
  await until(async () => (await memberRow().count()) > 0, 30000);
  await phone.waitForTimeout(1500);
  seen.length = 0;
  const t0 = Date.now();
  await memberRow().first().click();
  const shown = await until(async () => (await paneText()).includes(`Geçmiş mesaj ${HISTORY_TURNS}`), 40000, 25);
  timings.tapToHistoryMs = shown ? Date.now() - t0 : null;
  // Which view drew it: the member's own chat (the mirror, writable) or the read-only stage over it.
  timings.historyShownIn = (await phone.locator('[data-testid="phone-member-stage"]:visible').count()) > 0 ? 'read-only stage' : 'member chat';
  // The member's own chat on screen: its history, its composer, no read-only stage over it (owner 2026-12-08).
  const chatUp = await until(async () => (await phone.locator('[data-testid="phone-member-stage"]:visible').count()) === 0
    && (await composerUp()) && (await paneText()).includes(`Geçmiş mesaj ${HISTORY_TURNS}`), 40000, 25);
  timings.tapToMemberChatMs = chatUp ? Date.now() - t0 : null;
  await phone.screenshot({ path: join(SHOTS, 'member-history-dark.png') });
  await until(() => seen.some((n) => n.what === 'wake'), 40000);
  const wake = seen.find((n) => n.what === 'wake');
  const hist = seen.find((n) => n.what === 'history');
  timings.tapToWakeAnswerMs = wake ? wake.at - t0 : null;
  timings.historyRequest = hist ? { bytes: hist.bytes, ms: Math.round(hist.timing.responseEnd), status: hist.status } : null;
  timings.historyReadsUntilWake = seen.filter((n) => n.what === 'history' && (!wake || n.at <= wake.at)).length;
  // The order before the fix: the history was asked for only once the wake had answered.
  timings.beforeFixTapToHistoryMs = wake && hist ? (wake.at - t0) + Math.round(hist.timing.responseEnd) : null;
  report.check(`the history is on screen ${timings.tapToHistoryMs ?? '>40000'} ms after the tap`, shown, (await paneText()).slice(0, 200));
  report.check(`…before the wake answered (${timings.tapToWakeAnswerMs ?? '-'} ms)`, shown && !!wake && timings.tapToHistoryMs < timings.tapToWakeAnswerMs, JSON.stringify(seen.map((n) => [n.what, n.status, n.at - t0])));
  report.check(`…in the member's own chat, not the read-only stage (${timings.historyShownIn})`, timings.historyShownIn === 'member chat');
  // Bounded by time, not by the wake: this scratch member wakes in ~0.4 s, a sleeping one on the
  // owner's Mac in 8 s and more (his recording, 2026-12-08), so "before the wake" proves nothing here.
  report.check(`the member's chat (history + composer, no read-only stage) is up ${timings.tapToMemberChatMs ?? '>40000'} ms after the tap`, timings.tapToMemberChatMs !== null && timings.tapToMemberChatMs < 2000);
  report.check(`the transcript is read once before the wake (${timings.historyReadsUntilWake})`, timings.historyReadsUntilWake <= 1);
  report.check('the woken member still takes the owner\'s words', await until(composerUp, 40000) && await (async () => {
    const b = vis('.chat-cmp-input').first(); await b.click(); await b.fill('ikinci mesaj'); await submit(phone);
    return until(async () => (await paneText()).includes('ECHO ikinci mesaj'), 40000);
  })(), (await paneText()).slice(-200));

  console.log('\n── 3. A voice note: the composer is idle as soon as its bubble is sent');
  let releaseAt = 0;
  await phone.route('**/api/agent/voice/take/*/finish', async (route) => {
    if (!releaseAt) releaseAt = Date.now() + 6000;
    const ref = route.request().url().split('/take/')[1].split('/')[0];
    if (Date.now() < releaseAt) { await route.fulfill({ json: { ref, state: 'transcribing', bytes: 1, ms: 4000, running: true } }); return; }
    await route.fulfill({ json: { ref, state: 'done', bytes: 1, ms: 4000, text: 'sesli not geldi' } });
  });
  await phone.route(/\/api\/agent\/voice\/take\/[^/]+$/, async (route) => {
    if (route.request().method() !== 'GET') { await route.continue(); return; }
    const ref = route.request().url().split('/take/')[1].split('?')[0];
    if (!releaseAt || Date.now() < releaseAt) { await route.fulfill({ json: { ref, state: 'transcribing', bytes: 1, ms: 4000, running: true } }); return; }
    await route.fulfill({ json: { ref, state: 'done', bytes: 1, ms: 4000, text: 'sesli not geldi' } });
  });
  const mic = vis('.chat-cmp-mic').first();
  const mb = await mic.boundingBox();
  const c = { x: mb.x + mb.width / 2, y: mb.y + mb.height / 2 };
  const ptr = (type, x, y) => mic.dispatchEvent(type, { pointerId: 1, pointerType: 'touch', isPrimary: true, button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX: x, clientY: y });
  await ptr('pointerdown', c.x, c.y);
  await until(async () => (await phone.locator('[data-testid="pg-rec"]').count()) > 0, 10000);
  await sleep(700);
  await ptr('pointermove', c.x, c.y - 80); await sleep(100); await ptr('pointerup', c.x, c.y - 80);
  const locked = await until(async () => (await phone.locator('[data-testid="pg-rec"][data-face="locked"]').count()) > 0, 10000);
  report.check('the take records hands free', locked);
  await sleep(3500);
  await phone.locator('[data-testid="pg-rec-send"]').click();
  const sentAt = Date.now();
  const bubbled = await until(async () => (await phone.locator('[data-testid="pending-voice"][data-status="transcribing"]').count()) > 0, 10000, 25);
  timings.sendToBubbleMs = bubbled ? Date.now() - sentAt : null;
  const idle = await until(async () => {
    const rec = await phone.locator('[data-testid="pg-rec"]').count();
    const card = await phone.locator('.chat-cmp-card:visible').first().getAttribute('data-voice');
    const micOk = await vis('.chat-cmp-mic').first().isEnabled().catch(() => false);
    return rec === 0 && card === 'idle' && micOk;
  }, 3000, 25);
  timings.sendToIdleComposerMs = idle ? Date.now() - sentAt : null;
  await sleep(400);
  await phone.screenshot({ path: join(SHOTS, 'voice-dark.png') });
  report.check(`the voice bubble is in the chat (${timings.sendToBubbleMs ?? '-'} ms after Send)`, bubbled);
  report.check(`the composer is idle at once: no recorder, no meter, the mic ready (${timings.sendToIdleComposerMs ?? '-'} ms)`, idle);
  report.check('…while the bubble alone still says it is being written out', bubbled && idle && (await phone.locator('[data-testid="pending-voice"][data-status="transcribing"]').count()) === 1);
  const sent = await until(async () => (await paneText()).includes('ECHO sesli not geldi'), 30000);
  report.check('the words then arrive as the message and the member answers; the bubble goes', sent && (await phone.locator('[data-testid="pending-voice"]').count()) === 0, (await paneText()).slice(-200));
  await phone.unrouteAll({ behavior: 'ignoreErrors' });

  console.log('\n── 4. Light, and both themes at 390 px');
  const shotsAt = async (theme, width, tag) => {
    await phone.setViewportSize({ width, height: width === 402 ? 874 : 844 });
    await phone.evaluate((t) => localStorage.setItem('dreamcontext-theme', t), theme);
    await phone.reload({ waitUntil: 'domcontentloaded' }).catch(() => {});
    await until(() => drawerShown(phone), 30000);
    await expand(phone, 'proj');
    await until(async () => (await memberRow().count()) > 0, 20000);
    await phone.waitForTimeout(2500);
    const keys = await rotaRows().evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')));
    report.check(`${tag}: the member is one row`, keys.length > 0 && keys.every((k) => k === `pg-row-member:proj:${MEMBER}`), JSON.stringify(keys));
    await phone.screenshot({ path: join(SHOTS, `list-${tag}.png`) });
    await memberRow().first().click();
    report.check(`${tag}: its history is on screen`, await until(async () => (await paneText()).includes('ECHO sesli not geldi'), 30000));
    await phone.waitForTimeout(800);
    await phone.screenshot({ path: join(SHOTS, `member-${tag}.png`) });
    await back(phone);
  };
  await shotsAt('light', 402, 'light');
  await shotsAt('dark', 390, 'dark-390');
  await shotsAt('light', 390, 'light-390');

  // The server restart in step 2 resets the open connections: those lines are the script's own.
  report.check('no console error on the phone', errors.filter((e) => !/WebSocket|403|409|ERR_CONNECTION_(RESET|REFUSED)/i.test(e)).length === 0, errors.slice(0, 6).join(' | '));
} catch (err) {
  report.check('the run completed', false, String(err?.stack ?? err).slice(0, 600));
} finally {
  await browser?.close().catch(() => {});
  await stopServer(server);
}
writeFileSync(join(SHOTS, 'timings.json'), `${JSON.stringify({ ...timings, pass: report.pass, fails: report.fails }, null, 2)}\n`);
console.log(`\ntimings: ${JSON.stringify(timings)}`);
console.log(`${report.pass} passed, ${report.fails.length} failed${report.fails.length ? `:\n  - ${report.fails.join('\n  - ')}` : ''}`);
console.log(`screenshots: ${SHOTS}`);
process.exit(report.fails.length ? 1 : 0);
