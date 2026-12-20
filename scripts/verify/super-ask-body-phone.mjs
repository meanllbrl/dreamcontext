#!/usr/bin/env node
/**
 * A decision card on the phone always shows what it asks about (owner 2026-12-15: "Taslak bu
 * kartın hemen üstünde" with nothing above it, 4 times in one day). The real server over the
 * loopback stand-in for the tunnel, a scripted Super, the phone at 390 touch, dark:
 *
 *   1. the Super writes a NARRATION (words to him the CLI keeps as a `thinking` block on disk);
 *   2. a card that points "above" without a body is refused, naming --body;
 *   3. the card with `--body` (the 3-message draft) is drawn on the phone WITH the draft in it;
 *   4. after a reload (history replayed from disk) the narration is still on screen as text.
 *
 *   npm run build && node scripts/verify/super-ask-body-phone.mjs [outDir]
 *
 * Screenshots: <outDir or tmp/verify-super-ask-body-phone>/result-*.png. Exit 0 iff all pass.
 */

import { spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import { chmodSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { drawerShown, openSuper, submit, superRows } from './lib/phone-shell.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(realpathSync(tmpdir()), 'dreamcontext-verify-super-ask-body');
const HOME = join(SCRATCH, 'home');
const PROJ = join(SCRATCH, 'proj');
const POWER_LOG = join(SCRATCH, 'power.log');
const SHOTS = process.argv[2] ?? join(REPO, 'tmp', 'verify-super-ask-body-phone');
const CLI = join(REPO, 'dist', 'index.js');
const CLI_LOG = join(SCRATCH, 'cli.ndjson');

/** A narration's signature head as the CLI writes it (`B\x09narration`), filler after. */
const NARRATION_SIG = Buffer.concat([Buffer.from([0x08, 0x04, 0x12, 0xaf, 0x0c, 0x0a, 0x11, 0x08, 0x14, 0x18, 0x02, 0x38, 0x01, 0x42, 0x09]), Buffer.from('narration'), Buffer.alloc(120, 7)]).toString('base64');

const DRAFT = [
  '**Mesaj 1**',
  'Hocam öğrenciye ayrıca bir şey yazmanıza gerek yok, rehberlik derslerinden önce de aynı saatte öğrenciye ve veliye otomatik mesaj gidiyor. Şöyle görünüyor:',
  '',
  '**Mesaj 2** (öğrencinin göreceği örnek)',
  '```',
  'Dersimizi Planladım!',
  'Merhaba Ayla,',
  'Bir sonraki dersimizi planladım!',
  '📅 Tarih: 18 Aralık 18:00-19:00 (Rehberlik)',
  'Deniz Hocan',
  'Görüşmek üzere 👋',
  '```',
  '',
  '**Mesaj 3**',
  'Tarihin yanında Rehberlik yazıyor, ücret yazmıyor. Ücret de bakiyede rehberlik ücretiyle hesaplanıyor 🙂',
].join('\n');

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
// A narration: on disk a thinking block naming the kind 'narration'; live, the same block.
const narrate = (text) => { const message = { role: 'assistant', content: [{ type: 'thinking', thinking: text, signature: ${JSON.stringify(NARRATION_SIG)} }] }; row({ type: 'assistant', thinkingDisplay: 'updates', message }); out({ type: 'assistant', message }); };
const cli = (...args) => {
  const r = spawnSync(${JSON.stringify(process.execPath)}, [${JSON.stringify(CLI)}, ...args], { env: process.env, encoding: 'utf-8', timeout: 60000 });
  fs.appendFileSync(${JSON.stringify(CLI_LOG)}, JSON.stringify({ args: args.slice(0, 2), status: r.status, out: ((r.stdout || '') + (r.stderr || '')).slice(0, 600), t: Date.now() }) + '\\n');
  return r;
};
let inited = false; let buf = '';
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
    if (!inited) { inited = true; out({ type: 'system', subtype: 'init', session_id: sid, model: 'claude-opus-5', cwd: process.cwd(), permissionMode: 'auto', slash_commands: [] }); }
    row({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } });
    if (text.startsWith('CEVAP')) {
      narrate('Rehberlik dersinin mesajı matematikteki gibi aynı saatte öğrenciye ve veliye gidiyor; hocaya bunu anlatan 3 mesajlık cevap hazır.');
      cli('super', 'ask', 'Deniz Hoca\\'ya 3 mesajlık cevap gönderilsin mi?', '--title', 'Deniz Hoca → öğrenciye giden mesaj', '--description', 'Taslak bu kartın hemen üstünde.', '--option', 'Şimdi gönder::3 mesaj şu an gider');
      cli('super', 'ask', 'Deniz Hoca\\'ya 3 mesajlık cevap gönderilsin mi?', '--title', 'Deniz Hoca → öğrenciye giden mesaj', '--description', 'Gönderilince gerçek hocaya gider.',
        '--body', ${JSON.stringify(DRAFT)}, '--option', 'Şimdi gönder::3 mesaj şu an gider', '--option', 'Yarın sabah gönder::Sabah 09:30\\'da gider', '--option', 'Gönderme::Taslak bekler');
      end('');
      continue;
    }
    say('Not aldım.'); end('Not aldım.');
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
  cli(['init', '-y', '--name', 'proj', '--description', 'A scratch project for the phone question card check']);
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
  setupScratch();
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
  const CHILD = crypto.randomUUID();
  const child = await laptop(`sessionId=${CHILD}`); await sleep(800);
  child.ws.send(JSON.stringify({ type: 'user', text: 'hoca mesajlarına bak' })); await sleep(1200);
  const en = await api(port, 'POST', '/api/super/enable', { adopt: [CHILD], titles: { [CHILD]: 'Hoca mesajları' } });
  const SUPER = en.json.session;
  report.check('hand-over', en.status === 200 && !!SUPER, JSON.stringify(en.json).slice(0, 200));
  await laptop(`mode=super&sessionId=${SUPER}`);

  browser = await chromium.launch();
  const qr = (await api(port, 'POST', '/api/handsfree/mac/qr')).json.url;
  const ctx = await browser.newContext({ ...devices['iPhone 13'], viewport: { width: 390, height: 844 }, colorScheme: 'dark' });
  await markAnnouncementsSeen(ctx, `http://127.0.0.1:${port}`);
  const phone = await ctx.newPage();
  const errors = [];
  phone.on('pageerror', (e) => errors.push(`pageerror: ${String(e).slice(0, 200)}`));
  const vis = (sel) => phone.locator(`${sel}:visible`);
  const enterSuper = async () => {
    for (let i = 0; i < 3; i++) { const x = phone.locator('.announcements-modal-close'); if (!(await x.count())) break; await x.first().click().catch(() => {}); await sleep(300); }
    await until(() => drawerShown(phone), 20000);
    await until(async () => (await superRows(phone)) === 1, 20000);
    await openSuper(phone);
    await phone.getByRole('button', { name: 'OK', exact: true }).first().click({ timeout: 2500 }).catch(() => {});
    return until(async () => (await vis('.chat-cmp-input').count()) > 0, 15000);
  };
  await phone.goto(qr, { waitUntil: 'domcontentloaded', timeout: 45_000 });
  await until(() => phone.url().includes('vault=proj'), 25000);
  report.check('the Super chat opens on the phone', await enterSuper());
  const box = vis('.chat-cmp-input').first();
  await box.click(); await box.fill('CEVAP: Deniz Hoca ne sordu, cevap hazırla.'); await sleep(150); await submit(phone);

  const log = () => { try { return readFileSync(CLI_LOG, 'utf-8').trim().split('\n').map((l) => JSON.parse(l)); } catch { return []; } };
  await until(() => log().length >= 2, 20000);
  const [refused, asked] = log();
  report.check('a card that points "above" without a body is refused, naming --body', !!refused && refused.status !== 0 && /--body/.test(refused.out), refused?.out);
  report.check('the card with --body is taken', !!asked && asked.status === 0, asked?.out);

  const card = vis('[data-testid="super-question-card"]');
  report.check('the card reaches the phone', await until(async () => (await card.count()) === 1, 20000));
  const body = card.locator('[data-testid="survey-body"]');
  report.check('the card shows the draft inside it, all three messages', await until(async () => /Mesaj 1[\s\S]*Dersimizi Planladım![\s\S]*Mesaj 3/.test(await body.innerText()), 8000), await body.innerText().catch(() => ''));
  report.check('Turkish survives', /öğrenciye ve veliye/.test(await body.innerText().catch(() => '')));
  report.check('the narration is on screen as text', await until(async () => /3 mesajlık cevap hazır/.test(await vis('.chat-scroll').first().innerText()), 8000));
  report.check('nothing scrolls sideways', await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));

  // The card, scrolled into view from its top, then its options.
  await card.evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await sleep(500);
  await phone.screenshot({ path: join(SHOTS, 'result-1.png') });
  await card.locator('.chat-surveycard-opt, [role="radio"], button').last().scrollIntoViewIfNeeded().catch(() => {});
  await sleep(400);
  await phone.screenshot({ path: join(SHOTS, 'result-2.png') });

  // A reload replays the transcript from disk: the narration (a thinking block there) stays text.
  await phone.reload({ waitUntil: 'domcontentloaded' });
  await enterSuper();
  report.check('after a reload the narration replays as text', await until(async () => /3 mesajlık cevap hazır/.test(await vis('.chat-scroll').first().innerText()), 15000));
  report.check('after a reload the card still carries the draft', await until(async () => /Dersimizi Planladım!/.test(await vis('[data-testid="survey-body"]').first().innerText()), 15000));
  await vis('[data-testid="super-question-card"]').first().evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await sleep(400);
  await phone.screenshot({ path: join(SHOTS, 'result-3.png') });
  report.check('no page error', errors.length === 0, errors.join(' | '));
  await ctx.close();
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
