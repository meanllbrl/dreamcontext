#!/usr/bin/env node
/**
 * The phone opens a member's chat while the Mac crawls (owner 2026-12-24: "Reconnecting'e
 * düşüyorum, bağlantı neden kopuyor?").
 *
 *   npm run build && node scripts/verify/phone-loaded-mac.mjs [shots-dir] [cli]
 *
 * `cli`: another build's dist/index.js, to measure the same thing on it.
 *
 * The real server over Mac mode's loopback tunnel stand-in, a signed-in phone (402x874 @3x, the
 * owner's screenshot) and a stand-in `claude`. The member talks, its process is reaped as idle, and
 * then the machine turns slow on purpose: the process table (`ps`) hangs 25 s and ignores its
 * timeout's signal, and every async file call takes 150 ms more.
 *   1. The phone taps the member: how long until its chat takes words.
 *   2. The list reads the phone asks for: how long each takes.
 *   3. The app opened from nothing while it is slow: how long until the chat takes words.
 *   4. The member's idle process ends under the open chat: it comes back by itself.
 *   5. The chat socket cannot open while the Mac answers: the chat says so.
 *   6. Every chat socket left its line in window-open.log.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { back, drawerShown, expand, submit } from './lib/phone-shell.mjs';
import { cleanEnv, freePort, readNd, startServer } from './lib/super-scratch.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SHOTS = process.argv[2] ? resolve(process.argv[2]) : join(REPO, 'tmp', 'verify-phone-loaded-mac');
const CLI = process.argv[3] ? resolve(process.argv[3]) : join(REPO, 'dist', 'index.js');
const SCRATCH = mkdtempSync(join(realpathSync(tmpdir()), 'dreamcontext-verify-phone-loaded-mac-'));
const HOME = join(SCRATCH, 'home');
const PROJ = join(SCRATCH, 'proj');
const SLOW = join(SCRATCH, 'slow');
const OPEN_LOG = join(HOME, '.dreamcontext', 'logs', 'window-open.log');
const MEMBER = 'rota';
/** The longest this check watches a chat that does not open. */
const GIVE_UP_MS = 60_000;
/** The same for the app opened from nothing. */
const COLD_GIVE_UP_MS = 40_000;
/** An unwatched process ends after this long: past what a phone needs to join a member just started. */
const IDLE_MS = '20000';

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
let inited = false; let buf = '';
process.stdin.on('data', (c) => {
  buf += c.toString('utf-8'); let nl;
  while ((nl = buf.indexOf('\\n')) !== -1) {
    const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (o.type !== 'user') continue;
    const text = ((o.message && o.message.content) || []).filter((b) => b.type === 'text').map((b) => b.text)[0] || '';
    if (!inited) { inited = true; out({ type: 'system', subtype: 'init', session_id: sid, model: 'claude-opus-5', cwd: process.cwd(), permissionMode: 'auto', slash_commands: [] }); }
    row({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } });
    const said = text.startsWith('[super') ? 'Nothing needs you.' : 'ECHO ' + text;
    const message = { role: 'assistant', content: [{ type: 'text', text: said }] };
    row({ type: 'assistant', message }); out({ type: 'assistant', message });
    out({ type: 'result', subtype: 'success', is_error: false, result: said, num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1 }, session_id: sid });
  }
});
process.stdin.on('end', () => process.exit(0));
`;
/** `ps` as the overloaded Mac gave it: the full table hangs, and a signal does not end it. A look at
 *  one pid stays quick, as in the field (51 headless starts at loads up to 200, none past 5 s). */
const SLOW_PS = `#!/bin/sh
case "$*" in *-ax*lstart*) if [ -e "${SLOW}" ]; then trap '' TERM; sleep 25; fi;; esac
exec /bin/ps "$@"
`;
/** Every async file call waits 150 ms more while the flag file is there. */
const SLOW_FS = `import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
for (const k of ['lstat', 'stat', 'realpath', 'open', 'readFile', 'readdir']) {
  const real = fs.promises[k];
  fs.promises[k] = async (...a) => { if (fs.existsSync(${JSON.stringify(SLOW)})) await new Promise((r) => setTimeout(r, 150)); return real.apply(fs.promises, a); };
}
syncBuiltinESMExports();
`;

let pass = 0;
const fails = [];
const check = (label, ok, detail) => { if (ok) { pass += 1; console.log(`  ✓ ${label}`); } else { fails.push(label); console.log(`  ✗ ${label}${detail ? `\n      ${detail}` : ''}`); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000, step = 100) {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { if (await fn()) return true; } catch { /* retry */ } await sleep(step); }
  return false;
}
const must = (args) => {
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd: PROJ, env: cleanEnv(HOME), encoding: 'utf-8' });
  if (r.status !== 0) throw new Error(`${args.join(' ')}: ${r.stderr || r.stdout}`);
};

let server = null;
let browser = null;
const timings = {};
try {
  const { chromium, devices } = await import('@playwright/test');
  for (const d of [join(HOME, '.dreamcontext'), join(HOME, '.local', 'bin'), PROJ, SHOTS]) mkdirSync(d, { recursive: true });
  spawnSync('git', ['init', '-q'], { cwd: PROJ });
  // The project's own folder comes with the first turn, as Claude makes it: one that stood empty
  // under a temp path is only looked into once a minute, and the member would read as never spoken to.
  mkdirSync(join(HOME, '.claude', 'projects'), { recursive: true });
  for (const [name, text] of [['claude', STANDIN], ['ps', SLOW_PS]]) { const f = join(HOME, '.local', 'bin', name); writeFileSync(f, text); chmodSync(f, 0o755); }
  const shim = join(SCRATCH, 'slow-fs.mjs');
  writeFileSync(shim, SLOW_FS);
  must(['init', '-y', '--name', 'proj', '--description', 'A scratch project for the loaded Mac check']);
  must(['vaults', 'add', 'proj', PROJ]);
  must(['agents', 'create', MEMBER, '--title', 'Rota', '--prompt', 'Plans the routes and answers the owner.']);
  must(['automations', 'approve', MEMBER, '-y']);

  const port = await freePort();
  server = await startServer({
    cli: CLI, cwd: PROJ, home: HOME, port, logFile: join(SCRATCH, 'server.log'), nodeArgs: ['--import', pathToFileURL(shim).href],
    extraEnv: { DREAMCONTEXT_MAC_VERIFY_POWER_LOG: join(SCRATCH, 'power.log'), DREAMCONTEXT_MAC_VERIFY_FAKE_TUNNEL: '1', DREAMCONTEXT_CHAT_DETACH_IDLE_MS: IDLE_MS },
  });
  const api = async (method, path, body) => (await fetch(`http://127.0.0.1:${port}${path}`, {
    method, headers: { 'X-Dreamcontext-Vault': 'proj', ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined,
  })).json();
  await api('POST', '/api/handsfree/mac/setup', {});
  await api('POST', '/api/handsfree/mac/start', { vaults: ['proj'] });
  const qr = (await api('POST', '/api/handsfree/mac/qr')).url;
  await api('POST', '/api/super/enable', {});

  browser = await chromium.launch();
  const ctx = await browser.newContext({ ...devices['iPhone 13'], viewport: { width: 402, height: 874 }, deviceScaleFactor: 3 });
  await markAnnouncementsSeen(ctx, `http://127.0.0.1:${port}`);
  const phone = await ctx.newPage();
  const shot = (name) => phone.screenshot({ path: join(SHOTS, name) });
  const pane = async () => (await phone.locator('.chat-pane:visible').first().innerText().catch(() => '')).replace(/\s+/g, ' ');
  const said = async () => (await phone.locator('.chat-banner-reconnecting:visible').first().innerText({ timeout: 200 }).catch(() => '')).trim();
  const memberRow = () => phone.locator(`[data-testid="pg-row-member:proj:${MEMBER}"] .pg-chat-row`).first();
  // No composer on screen (the list of chats) reads as not yet, never as an error.
  // A connected member's composer asks for words by its name; until the socket is open it says "Connecting…".
  const takesWords = async () => /^(Message|What should) rota\b/i.test(await phone.locator('.chat-cmp-input:visible').first().getAttribute('placeholder', { timeout: 300 }).catch(() => '') ?? '');

  await phone.goto(qr, { waitUntil: 'domcontentloaded', timeout: 45_000 });
  check('the phone is signed in, its chats list open', await until(() => drawerShown(phone), 25_000));
  await expand(phone, 'proj');
  await memberRow().click();
  const quietAt = Date.now();
  const quiet = await until(takesWords, 30_000);
  timings.quietOpenMs = quiet ? Date.now() - quietAt : null;
  await shot('quiet-open.png');
  check(`the member opens while the Mac is quiet (${timings.quietOpenMs ?? '>30000'} ms)`, quiet, await pane());
  // Without this nothing below measures the load.
  if (!quiet) throw new Error('no chat on a quiet Mac: the slow numbers would mean nothing');
  const box = phone.locator('.chat-cmp-input:visible').first();
  await box.click(); await box.fill('merhaba Rota');
  await submit(phone);
  check('it answers', await until(async () => (await pane()).includes('ECHO merhaba Rota'), 15_000));
  // The empty past is asked again in these seconds, and by now it holds the words just written.
  await sleep(2_500);
  const echoes = await phone.locator('.chat-pane:visible').getByText('ECHO merhaba Rota').count();
  check(`the answer shows once (${echoes})`, echoes === 1);
  await back(phone);
  await until(() => drawerShown(phone), 10_000);
  const exits = () => readNd(OPEN_LOG).filter((l) => l.event === 'chat_exit').length;
  check('its idle process is reaped', await until(() => exits() > 0, 45_000));

  writeFileSync(SLOW, '');
  console.log('· the Mac is slow from here');
  const lists = phone.evaluate(async () => {
    const one = async (path) => { const t = performance.now(); const r = await fetch(path, { cache: 'no-store', headers: { 'X-Dreamcontext-Vault': 'proj' } }); await r.text(); return [path, r.status, Math.round(performance.now() - t)]; };
    const paths = ['/api/agent/sessions', '/api/agent/sessions?summary=1', '/api/agent/live-chats', '/api/agents'];
    return Promise.all([...paths, ...paths, ...paths].map(one));
  });
  const t0 = Date.now();
  await memberRow().click();
  const words = new Set();
  let at6 = false;
  const opened = await until(async () => {
    const w = await said();
    if (w) words.add(w);
    if (!at6 && Date.now() - t0 > 6_000) { at6 = true; await shot('slow-after-6s.png'); }
    return takesWords();
  }, GIVE_UP_MS);
  timings.openMs = opened ? Date.now() - t0 : null;
  timings.said = [...words];
  await shot('slow-open.png');
  check(`the member's chat takes words on the slow Mac (${timings.openMs ?? `>${GIVE_UP_MS}`} ms from the tap)`, opened && timings.openMs < 10_000, await pane());
  check('it never says Reconnecting on the way', ![...words].some((w) => /Reconnecting/.test(w)), JSON.stringify(timings.said));
  timings.lists = await lists;
  // The full roster decides which tabs start, so it waits for the real record; the others may answer with the last known.
  const slowest = (full) => Math.max(...timings.lists.filter((l) => (l[0] === '/api/agent/sessions') === full).map((l) => l[2]));
  timings.slowestListMs = slowest(false);
  timings.fullRosterMs = slowest(true);
  check(`the lists answer (${timings.slowestListMs} ms at the slowest, the full roster ${timings.fullRosterMs} ms)`, timings.lists.every((l) => l[1] === 200) && timings.slowestListMs < 5_000 && timings.fullRosterMs < 10_000, JSON.stringify(timings.lists));

  // The app opened from nothing on the slow Mac: its boot waits for the full tab roster. The member's
  // idle process is gone again first, so both opens start from the same place.
  const before = exits();
  timings.reapedBeforeCold = opened && await until(() => exits() > before, 45_000);
  await phone.reload({ waitUntil: 'domcontentloaded' });
  const t1 = Date.now();
  const coldWords = new Set();
  let tapped = false;
  const cold = await until(async () => {
    const w = await said();
    if (w) coldWords.add(w);
    if (await takesWords()) return true;
    if (!tapped && await drawerShown(phone)) { // the owner's tap: without it no chat opens
      if (!await memberRow().isVisible().catch(() => false)) await expand(phone, 'proj').catch(() => {});
      tapped = await memberRow().click({ timeout: 1_000 }).then(() => true, () => false);
    }
    return false;
  }, COLD_GIVE_UP_MS);
  timings.coldOpenMs = cold ? Date.now() - t1 : null;
  timings.coldSaid = [...coldWords];
  await shot('slow-cold-open.png');
  check(`the app opened fresh on the slow Mac reaches the chat (${timings.coldOpenMs ?? `>${COLD_GIVE_UP_MS}`} ms)`, cold && timings.coldOpenMs < 15_000, await pane());
  check('a fresh open never says Reconnecting', ![...coldWords].some((w) => /Reconnecting/.test(w)), JSON.stringify(timings.coldSaid));
  rmSync(SLOW, { force: true });

  // Its idle process ends while the owner looks at the chat: the phone starts it again by itself.
  if (cold) {
    const ended = exits();
    check('its process ends under the open chat', await until(() => exits() > ended, 45_000));
    const down = Date.now();
    await until(async () => !(await takesWords()), 5_000);
    const back = await until(takesWords, 30_000);
    timings.selfHealMs = back ? Date.now() - down : null;
    check(`the open chat comes back by itself (${timings.selfHealMs ?? '>30000'} ms)`, back, await said() || await pane());
    await shot('self-heal.png');
  }

  // The socket cannot open, the Mac answers everything else.
  await phone.routeWebSocket(/\/api\/agent\/chat/, (ws) => { ws.close(); });
  await phone.reload({ waitUntil: 'domcontentloaded' });
  if (await until(() => drawerShown(phone), 8_000)) { await expand(phone, 'proj').catch(() => {}); await memberRow().click({ timeout: 5_000 }).catch(() => {}); }
  check('a chat that cannot open on a Mac that answers says so, not Reconnecting', await until(async () => /Mac is reachable/.test(await said()), 15_000), await said() || await pane());
  await shot('mac-busy.png');

  const sockets = readNd(OPEN_LOG).filter((l) => l.event === 'chat_socket');
  timings.socketLines = sockets.slice(-4);
  check('every chat socket left its line, with a code or a status and the load', sockets.length > 0 && sockets.every((l) => (l.opened ? typeof l.code === 'number' : 'status' in l) && typeof l.load1 === 'number'), JSON.stringify(sockets.slice(-3)));
} catch (err) {
  check('the run completed', false, String(err?.stack ?? err).slice(0, 600));
} finally {
  await browser?.close().catch(() => {});
  server?.kill();
  await sleep(500);
  for (const f of [OPEN_LOG, join(SCRATCH, 'server.log')]) { try { copyFileSync(f, join(SHOTS, basename(f))); } catch { /* never written */ } }
  rmSync(SCRATCH, { recursive: true, force: true });
}
writeFileSync(join(SHOTS, 'timings.json'), `${JSON.stringify({ ...timings, pass, fails }, null, 2)}\n`);
console.log(`timings: ${JSON.stringify(timings)}\n${pass} passed ${fails.length} failed\nscreenshots: ${SHOTS}`);
process.exit(fails.length ? 1 : 0);
