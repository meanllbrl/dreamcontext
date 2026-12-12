#!/usr/bin/env node
/**
 * The Super's handoff prompt is never the owner's bubble (owner 2026-12-12, phone screenshot: the
 * English "Handoff: you are the Super Agent's fresh session…" sat at the top of his Super chat).
 *
 *   npm run build && node scripts/verify/devir-notu-gizli.mjs <outDir> <prefix>
 *
 * Scratch HOME, the real dashboard server from dist, a scripted `claude` (no tokens). The Mac's
 * Super stage gets, in order: one message of his, the real handoff prompt a rotation sends
 * (context-watch.ts `handoffContinuePrompt` + the resume digest line), then his reply with a Reply
 * header; each answered. Then:
 *   mac    live at 1440x900 (<prefix>-mac-live.png), and after a reload, the transcript replay
 *          (<prefix>-mac.png)
 *   phone  Mac mode over the loopback stand-in; an iPhone 13 (390x844) opens the Super chat
 *          (<prefix>-phone.png)
 * Checks (exit 1 on a miss): the handoff text is on no screen, one quiet "New session" line is,
 * and his two messages are.
 */

import { spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import { chmodSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { chatShown, drawerShown, openSuper } from './lib/phone-shell.mjs';
import { applyTheme, sayOnStage, toMainStage, stage } from './lib/super-scratch.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(realpathSync(tmpdir()), `dreamcontext-verify-devir-notu-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const PROJ = join(SCRATCH, 'proj');
const CLI = join(REPO, 'dist', 'index.js');
const OUT = resolve(process.argv[2] || join(REPO, 'tmp', 'verify-devir-notu'));
const PREFIX = process.argv[3] || 'after';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The prompt a rotated Super pane gets (handoffContinuePrompt + withResumeDigest), verbatim. */
const HANDOFF = "Handoff: you are the Super Agent's fresh session, on the same stage with the same children, pool and cards. "
  + 'Read _dream_context/state/.super/handoff.md first (its top entry is the handoff), run `dreamcontext super state`, '
  + 'then tell the owner in one short sentence that you are back and what runs. '
  + 'Start with `dreamcontext super state --brief` (children, open queue, agenda; the plain `super state` adds cards and machine facts, only when you need them).';
const OWN_1 = 'Gece durum ne, neler sürüyor?';
const OWN_2 = '[Reply to Super: "Döndüm."]\nTamam, ses modelini öne al.';

const STANDIN = `#!${process.execPath}
const fs = require('node:fs'); const path = require('node:path'); const crypto = require('node:crypto');
const argv = process.argv.slice(2);
if (!argv.includes('stream-json')) { process.stdout.write('{}\\n'); process.exit(0); }
const at = (f) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : ''; };
const sid = at('--session-id') || at('--resume') || crypto.randomUUID();
const dir = path.join(process.env.HOME, '.claude', 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'));
fs.mkdirSync(dir, { recursive: true });
const row = (o) => fs.appendFileSync(path.join(dir, sid + '.jsonl'), JSON.stringify({ ...o, cwd: process.cwd(), uuid: crypto.randomUUID(), timestamp: new Date().toISOString(), sessionId: sid }) + '\\n');
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
const say = (text) => { const message = { role: 'assistant', content: [{ type: 'text', text }] }; row({ type: 'assistant', message }); out({ type: 'assistant', message }); };
let inited = false; let buf = '';
process.stdin.on('data', (c) => {
  buf += c.toString('utf-8'); let nl;
  while ((nl = buf.indexOf('\\n')) !== -1) {
    const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
    if (!line) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (o.type === 'control_request') { out({ type: 'control_response', response: { subtype: 'success', request_id: o.request_id, response: {} } }); continue; }
    if (o.type !== 'user') continue;
    const content = (o.message && o.message.content) || [];
    const blocks = typeof content === 'string' ? [content] : content.filter((b) => b.type === 'text').map((b) => b.text);
    const text = blocks[0] || '';
    if (!inited) { inited = true; out({ type: 'system', subtype: 'init', session_id: sid, model: 'claude-opus-5-5', cwd: process.cwd(), permissionMode: 'auto', slash_commands: [] }); }
    row({ type: 'user', message: { role: 'user', content } });
    say(text.startsWith('Handoff: ') ? 'Döndüm. İki iş sürüyor: ses modeli ve telefon widget\\'ları.'
      : text.startsWith('Gece') ? 'Üç iş sürüyor, biri incelemede.'
        : text.startsWith('[Reply') ? 'Tamam, ses modeli öne alındı.' : 'Not aldım.');
    out({ type: 'result', subtype: 'success', is_error: false, result: 'ok', num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1 }, session_id: sid });
  }
});
`;

const cli = (args) => spawnSync(process.execPath, [CLI, ...args], { cwd: PROJ, env: { ...process.env, HOME }, encoding: 'utf-8' });
function setupScratch() {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(HOME, '.local', 'bin'), PROJ, OUT]) mkdirSync(d, { recursive: true });
  writeFileSync(join(HOME, '.dreamcontext', 'agent-ui.json'), `${JSON.stringify({
    enabled: true, restoreTabs: true, defaultAgent: 'claude', autoTitle: false, hotkey: 'Ctrl+A', renderer: 'dom',
    chatView: true, screenMigrated: true, chatPermissionMode: 'auto', chatDefaultModel: '', chatDefaultEffort: '', lightMode: 'off', superAgent: true,
  }, null, 2)}\n`);
  spawnSync('git', ['init', '-q'], { cwd: PROJ });
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, STANDIN);
  chmodSync(bin, 0o755);
  cli(['init', '-y', '--name', 'proj', '--description', 'A scratch project for the handoff check']);
  const r = cli(['vaults', 'add', 'proj', PROJ]);
  if (r.status !== 0) throw new Error(`vaults add: ${r.stderr || r.stdout}`);
}
const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.on('error', rej); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); });
async function startServer(port) {
  const PATH = ['/usr/bin', '/bin', '/usr/sbin', '/sbin', dirname(process.execPath), join(HOME, '.local', 'bin')].join(':');
  const srv = spawn(process.execPath, [CLI, 'dashboard', '--no-open', '-p', String(port)], {
    cwd: PROJ, env: { ...process.env, HOME, PATH, DREAMCONTEXT_DESKTOP: '1', DREAMCONTEXT_MAC_VERIFY_POWER_LOG: join(SCRATCH, 'power.log'), DREAMCONTEXT_MAC_VERIFY_FAKE_TUNNEL: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) { try { if ((await fetch(`http://127.0.0.1:${port}/`)).ok) return srv; } catch { /* not up */ } await sleep(300); }
  srv.kill(); throw new Error('dashboard server did not come up');
}
async function api(port, method, path, body) {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { 'X-Dreamcontext-Vault': 'proj', ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}
const fails = [];
const check = (name, pass, detail = '') => { console.log(`${pass ? 'PASS' : 'FAIL'} ${name}${pass ? '' : ` ${detail}`}`); if (!pass) fails.push(name); };
const until = async (fn, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { try { if (await fn()) return true; } catch { /* retry */ } await sleep(250); } return false; };

/** What the chat draws: the handoff's words, his two messages, the quiet "New session" line. */
const readChat = (root) => root.evaluate((el, marks) => {
  const t = el.textContent || '';
  return { handoff: t.includes(marks[0]), own1: t.includes(marks[1]), own2: t.includes(marks[2]), chip: el.querySelectorAll('[data-testid="super-event-chip"][data-kind="fresh"]').length };
}, ['fresh session', OWN_1, 'ses modelini öne al']);

let server = null; let browser = null;
try {
  const { chromium, devices } = await import('@playwright/test');
  setupScratch();
  const port = await freePort();
  server = await startServer(port);
  browser = await chromium.launch();

  // The Mac: his message, the rotation's handoff prompt, his reply; each answered.
  const mctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' });
  await markAnnouncementsSeen(mctx, `http://127.0.0.1:${port}`);
  const mac = await mctx.newPage();
  await mac.goto(`http://127.0.0.1:${port}/?vault=proj`, { waitUntil: 'domcontentloaded' });
  await applyTheme(mac, 'dark');
  await mac.waitForTimeout(2500);
  for (let i = 0; i < 3; i++) { await mac.keyboard.press('Escape'); await mac.waitForTimeout(100); }
  check('mac: the Super stage opens', await toMainStage(mac));
  const s = stage(mac, 'main');
  const answers = ['Üç iş sürüyor', 'Döndüm. İki iş', 'ses modeli öne alındı'];
  for (const [i, text] of [OWN_1, HANDOFF, OWN_2].entries()) {
    await sayOnStage(mac, 'main', text);
    check(`mac: turn ${i + 1} answered`, await until(async () => (await s.textContent()).includes(answers[i]), 20000));
    await mac.waitForTimeout(800);
  }
  await mac.mouse.move(5, 5);
  await mac.waitForTimeout(1000);
  const live = await readChat(s);
  await mac.screenshot({ path: join(OUT, `${PREFIX}-mac-live.png`) });
  check('mac live: no handoff text', !live.handoff, JSON.stringify(live));
  check('mac live: his two messages show', live.own1 && live.own2, JSON.stringify(live));
  // A reload: the transcript replay, the path a reopened chat (Mac or phone) draws from.
  await mac.reload({ waitUntil: 'domcontentloaded' });
  await mac.waitForTimeout(2500);
  for (let i = 0; i < 3; i++) { await mac.keyboard.press('Escape'); await mac.waitForTimeout(100); }
  await toMainStage(mac);
  await until(async () => (await readChat(stage(mac, 'main'))).own2, 20000);
  await mac.waitForTimeout(1200);
  const m = await readChat(stage(mac, 'main'));
  await mac.screenshot({ path: join(OUT, `${PREFIX}-mac.png`) });
  check('mac: no handoff text', !m.handoff, JSON.stringify(m));
  check('mac: his two messages show', m.own1 && m.own2, JSON.stringify(m));
  check('mac: one quiet New session line', m.chip === 1, JSON.stringify(m));

  // The phone, through Mac mode.
  await api(port, 'POST', '/api/handsfree/mac/setup', {});
  await api(port, 'POST', '/api/handsfree/mac/start', { vaults: ['proj'] });
  const qr = (await api(port, 'POST', '/api/handsfree/mac/qr')).json.url;
  const pctx = await browser.newContext({ ...devices['iPhone 13'], viewport: { width: 390, height: 844 }, colorScheme: 'dark' });
  await markAnnouncementsSeen(pctx, `http://127.0.0.1:${port}`);
  const phone = await pctx.newPage();
  await phone.goto(qr, { waitUntil: 'domcontentloaded', timeout: 45_000 });
  await until(() => phone.url().includes('vault=proj'), 25000);
  for (let i = 0; i < 3; i++) { const x = phone.locator('.announcements-modal-close'); if (!(await x.count())) break; await x.first().click().catch(() => {}); await phone.waitForTimeout(300); }
  await until(() => drawerShown(phone), 20000);
  await openSuper(phone);
  check('phone: the Super chat opens', await until(async () => (await chatShown(phone)) && (await readChat(phone.locator('body'))).own2, 20000));
  await phone.waitForTimeout(1500);
  const p = await readChat(phone.locator('body'));
  await phone.screenshot({ path: join(OUT, `${PREFIX}-phone.png`) });
  check('phone: no handoff text', !p.handoff, JSON.stringify(p));
  check('phone: his two messages show', p.own1 && p.own2, JSON.stringify(p));
  check('phone: one quiet New session line', p.chip === 1, JSON.stringify(p));
} catch (e) {
  check('ran to the end', false, e?.stack ?? String(e));
} finally {
  await browser?.close().catch(() => {});
  server?.kill();
  if (process.env.KEEP) console.log(`scratch kept: ${SCRATCH}`); else { await sleep(1500); try { rmSync(SCRATCH, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch { /* the server wrote on its way out: a temp folder, left */ } }
}
console.log(`\nscreenshots: ${OUT}\n${fails.length ? `${fails.length} FAILED` : 'all passed'}`);
process.exit(fails.length ? 1 : 0);
