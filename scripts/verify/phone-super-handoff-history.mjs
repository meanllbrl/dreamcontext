#!/usr/bin/env node
/**
 * The phone's Super chat after a context handoff (owner 2026-12-11: "Mesaj geçmişi kayboluyor
 * !!!"): the conversation before the handoff stays on screen above the fresh session's reply, and
 * the server's English handoff note is never drawn as his message.
 *
 *   npm run build && node scripts/verify/phone-super-handoff-history.mjs [out-dir] [shot-prefix]
 *
 * The real server over Mac mode's loopback tunnel stand-in (as phone-resume-divider.mjs), a
 * signed-in phone at 390x844 (the iPhone 13 profile; PHONE_ENGINE=webkit for WebKit), and a
 * stand-in `claude`.
 *   1. The phone is in the live Super chat; two exchanges.
 *   2. A handoff, simulated where the server keeps it: the fresh conversation's transcript (the
 *      handoff note, then the fresh session's first reply), the handoff log line, and the pane's
 *      session map now pointing at the fresh conversation.
 *   3. The phone app is reopened. Shots `<prefix>1-dark.png`, `<prefix>1-light.png`.
 *   4. A notification is pressed that names a CONVERSATION of the Super, not its chat (owner
 *      2026-12-23, "Chat 3"): with the app closed (an earlier conversation) and with it open (the
 *      current one). It lands in the live Super chat, never in a second one. Shot `<prefix>2.png`.
 *      VERIFY_CLI=<path> runs another build (a "before").
 */

import { spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import { appendFileSync, chmodSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { loadavg, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { applyTheme } from './lib/super-scratch.mjs';
import { chatShown, drawerShape, drawerShown, openSuper, submit } from './lib/phone-shell.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(realpathSync(tmpdir()), 'dreamcontext-verify-phone-handoff-history');
const HOME = join(SCRATCH, 'home');
const PROJ = join(SCRATCH, 'proj');
const POWER_LOG = join(SCRATCH, 'power.log');
const SHOTS = process.argv[2] || join(REPO, 'tmp', 'verify-phone-handoff-history');
const PREFIX = process.argv[3] || 'result-';
const CLI = process.env.VERIFY_CLI || join(REPO, 'dist', 'index.js');
const TRANSCRIPTS = join(HOME, '.claude', 'projects', PROJ.replace(/[^a-zA-Z0-9]/g, '-'));

// The note the server writes after `/clear` (context-watch.ts handoffContinuePrompt, kind super).
const HANDOFF_NOTE = "Handoff: you are the Super Agent's fresh session, on the same stage with the same children, pool and cards. "
  + 'Read _dream_context/state/.super/handoff.md first (its top entry is the handoff), run `dreamcontext super state`, then tell the owner in one short sentence that you are back and what runs.'
  + '\n[owner language] The owner writes Turkish: any text you write him in this turn is Turkish, whatever language this note or your earlier replies are in.';
const FRESH_REPLY = 'Döndüm. Şu an iki iş sürüyor: geçmiş düzeltmesi ve logo kontrolü; senden bekleyen bir şey yok.';

const REPLIES = {
  Selam: 'Selam! Şu an çalışan bir iş yok, sıra bekleyen de yok.',
  'Logolar gelmiyor': 'Logolara bakıyorum: liste yeniden yüklenince gelecek, düzeltmeyi bir işe verdim.',
};
const STANDIN = `#!${process.execPath}
const fs = require('node:fs'); const path = require('node:path'); const crypto = require('node:crypto');
const argv = process.argv.slice(2);
if (!argv.includes('stream-json')) { process.stdout.write('{}\\n'); process.exit(0); }
const at = (f) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : ''; };
const sid = at('--session-id') || at('--resume') || crypto.randomUUID();
const dir = path.join(process.env.HOME, '.claude', 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'));
fs.mkdirSync(dir, { recursive: true });
const transcript = path.join(dir, sid + '.jsonl');
const REPLIES = ${JSON.stringify(REPLIES)};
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
    const text = ((o.message && o.message.content) || []).filter((b) => b.type === 'text').map((b) => b.text)[0] || '';
    if (!inited) { inited = true; out({ type: 'system', subtype: 'init', session_id: sid, model: 'claude-opus-5', cwd: process.cwd(), permissionMode: 'auto', slash_commands: [] }); }
    row({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } });
    const said = text.startsWith('[super') ? 'İki iş sürüyor; senden bekleyen bir şey yok.' : (REPLIES[text] || 'Anladım: ' + text);
    const message = { role: 'assistant', content: [{ type: 'text', text: said }] };
    row({ type: 'assistant', message }); out({ type: 'assistant', message });
    out({ type: 'result', subtype: 'success', is_error: false, result: said, num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1 }, session_id: sid });
  }
});
process.stdin.on('end', () => setTimeout(() => process.exit(0), 1000));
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
  for (const d of [join(HOME, '.dreamcontext'), join(HOME, '.local', 'bin'), PROJ, SHOTS, TRANSCRIPTS]) mkdirSync(d, { recursive: true });
  spawnSync('git', ['init', '-q'], { cwd: PROJ });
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
  // Gone before the run ended it: whatever fails after this is the harness, not the phone.
  srv.on('exit', (code, signal) => { if (!ending) console.log(`  ! the scratch server ended by itself at ${new Date().toISOString()} (code ${code}, signal ${signal})`); });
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

/** A handoff, written where the server keeps it (handoff-rotation.ts + the SessionStart hook). */
function simulateHandoff(pane, from) {
  const fresh = randomUUID();
  const t0 = Date.now();
  const row = (o, dt) => JSON.stringify({ ...o, cwd: PROJ, uuid: randomUUID(), timestamp: new Date(t0 + dt).toISOString(), sessionId: fresh });
  writeFileSync(join(TRANSCRIPTS, `${fresh}.jsonl`), [
    row({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: HANDOFF_NOTE }] } }, 0),
    row({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: FRESH_REPLY }] } }, 4000),
  ].join('\n') + '\n');
  const state = join(PROJ, '_dream_context', 'state');
  mkdirSync(join(state, '.agent-session-map'), { recursive: true });
  appendFileSync(join(state, '.handoff-log.jsonl'), JSON.stringify({
    title: 'Super Agent', at: new Date(t0 - 2000).toISOString(), contextTokens: 258000, fromSession: from, toSession: fresh,
    actedAt: new Date(t0 - 1000).toISOString(), consumedAt: new Date(t0).toISOString(),
  }) + '\n');
  writeFileSync(join(state, '.agent-session-map', `${pane}.json`), JSON.stringify({ current: fresh, updated: new Date(t0).toISOString() }));
  return fresh;
}

let server = null;
let ending = false;
let browser = null;
let failShot = null;
const sockets = [];
try {
  const pw = await import('@playwright/test');
  const { WebSocket: NodeWs } = await import('ws');
  console.log('· scratch vault, server, Mac mode over the loopback stand-in…');
  setupScratch();
  const port = await freePort();
  server = await startServer(port);
  report.check('Mac mode is set up', (await api(port, 'POST', '/api/handsfree/mac/setup', {})).status === 200);
  report.check('Mac mode starts for the project', (await api(port, 'POST', '/api/handsfree/mac/start', { vaults: ['proj'] })).status === 200);
  const qr = (await api(port, 'POST', '/api/handsfree/mac/qr')).json.url;
  const en = await api(port, 'POST', '/api/super/enable', {});
  const SUPER = en.json.session;
  report.check('the hand-over records a super session', en.status === 200 && typeof SUPER === 'string');
  const ws = new NodeWs(`ws://127.0.0.1:${port}/api/agent/chat?vault=proj&bypass=0&mode=super&sessionId=${SUPER}`);
  ws.on('error', () => {});
  sockets.push(ws);
  await new Promise((r) => { ws.on('open', r); ws.on('close', r); });

  // The iPhone 13 profile (touch, iPhone UA, 390 px): the phone app's own layout. Chromium by
  // default, as the other phone checks: WebKit does not keep the sign-in cookie on the plain-http
  // loopback. PHONE_ENGINE=webkit tries it anyway.
  const engine = process.env.PHONE_ENGINE === 'webkit' ? 'webkit' : 'chromium';
  browser = await pw[engine].launch();
  console.log(`· phone: ${engine}, 390x844`);
  const { defaultBrowserType: _b, ...iphone } = pw.devices['iPhone 13'];
  const ctx = await browser.newContext({ ...iphone, viewport: { width: 390, height: 844 }, colorScheme: 'dark' });
  await markAnnouncementsSeen(ctx, `http://127.0.0.1:${port}`);
  const phone = await ctx.newPage();
  failShot = () => phone.screenshot({ path: join(SCRATCH, 'fail.png') });
  const asked = new Set();
  phone.on('request', (r) => { const m = /chat-history\?claudeId=([0-9a-f-]+)/.exec(r.url()); if (m) asked.add(m[1]); });
  const answers = [];
  phone.on('response', async (r) => {
    if (!r.url().includes('chat-history')) return;
    const j = await r.json().catch(() => null);
    answers.push(`${r.status()} ${r.url().split('?')[1]} -> session=${j?.session} older=${j?.older} items=${j?.items?.length}`);
  });
  const vis = (sel) => phone.locator(`${sel}:visible`);
  const paneText = async () => (await vis('.chat-pane').first().innerText().catch(() => '')).replace(/\s+/g, ' ');
  const intoSuper = async () => {
    for (let i = 0; i < 3; i++) { const x = phone.locator('.announcements-modal-close'); if (!(await x.count())) break; await x.first().click().catch(() => {}); await phone.waitForTimeout(300); }
    await until(async () => (await chatShown(phone)) || (await drawerShown(phone)), 20000);
    if (!(await chatShown(phone)) && await drawerShown(phone)) {
      await until(async () => (await drawerShape(phone, 'proj')).super, 20000);
      await openSuper(phone);
    }
    return until(async () => (await chatShown(phone)) && (await vis('.chat-cmp-input').count()) > 0, 15000);
  };

  console.log('\n── 1. The phone in the live Super chat, two exchanges');
  await phone.goto(qr, { waitUntil: 'domcontentloaded', timeout: 45_000 });
  report.check('signed in, landed in the project', await until(async () => phone.url().includes('vault=proj'), 25000), phone.url());
  report.check('the Super chat opens', await intoSuper());
  const send = async (text) => { const box = vis('.chat-cmp-input').first(); await box.click(); await box.fill(text); await phone.waitForTimeout(150); await submit(phone); };
  await send('Selam');
  report.check('the first answer comes back', await until(async () => (await paneText()).includes(REPLIES.Selam), 20000), (await paneText()).slice(-160));
  await send('Logolar gelmiyor');
  report.check('the second answer comes back', await until(async () => (await paneText()).includes(REPLIES['Logolar gelmiyor']), 20000), (await paneText()).slice(-160));
  // A scratch project's transcript folder is cold: the server's index takes it in within one sweep.
  report.check('the Mac reads the conversation back', await until(async () => ((await api(port, 'GET', `/api/agent/chat-history?claudeId=${SUPER}`)).json.items ?? []).length >= 4, 75000, 1000));
  const before = (await api(port, 'GET', `/api/agent/chat-history?claudeId=${SUPER}`)).json.session;
  console.log(`  · super ${SUPER}, conversation ${before}, the phone asked for ${[...asked].join(', ')}`);
  console.log(`  · session map: ${spawnSync('sh', ['-c', `ls ${join(PROJ, '_dream_context', 'state', '.agent-session-map')} 2>/dev/null; cat ${join(PROJ, '_dream_context', 'state', '.agent-session-map')}/*.json 2>/dev/null`], { encoding: 'utf-8' }).stdout}`);

  console.log('\n── 2. The Super hands over to a fresh session');
  const fresh = simulateHandoff(SUPER, before || SUPER);
  report.check('the Mac now reads the fresh conversation, naming the one before it', await until(async () => {
    const r = (await api(port, 'GET', `/api/agent/chat-history?claudeId=${SUPER}`)).json;
    return r.session === fresh && r.older === (before || SUPER);
  }, 75000, 1000));

  console.log('\n── 3. The phone app is reopened after the handoff');
  await phone.reload({ waitUntil: 'domcontentloaded' });
  report.check('the reopened phone is back in the Super chat', await intoSuper());
  report.check('the fresh session\'s reply is on screen', await until(async () => (await paneText()).includes(FRESH_REPLY.slice(0, 30)), 20000), (await paneText()).slice(-200));
  const t = await paneText();
  if (process.env.VERIFY_DEBUG) console.log(`  · phone reads:\n    ${answers.join('\n    ')}`);
  report.check('the conversation before the handoff is still there, above it', t.includes('Selam') && t.includes(REPLIES['Logolar gelmiyor']) && t.indexOf(REPLIES['Logolar gelmiyor']) < t.indexOf(FRESH_REPLY.slice(0, 30)), t.slice(0, 400));
  report.check('the handoff note is not drawn', !t.includes('Handoff:') && !t.includes('fresh session'), t.slice(0, 400));
  report.check('no "earlier conversation" divider', (await vis('.chat-history-divider:not(.chat-feed-boundary):not([data-feed-live])').count()) === 0);
  // The shot shows the seam: the notice above is put away, and the view goes to the latest (the
  // chat opens on its unread line by design), so the conversation before the handoff and the
  // fresh session's reply are in one frame. The jump also proves "jump to latest" over the chain.
  await phone.getByRole('button', { name: 'OK', exact: true }).first().click({ timeout: 3000 }).catch(() => {});
  await sleep(400);
  const jump = vis('.chat-jump').first();
  if (await jump.count()) await jump.click().catch(() => {});
  report.check('"jump to latest" lands on the fresh reply', await until(async () => phone.evaluate((needle) => {
    const el = [...document.querySelectorAll('.chat-pane *')].find((n) => n.childElementCount === 0 && (n.textContent || '').includes(needle));
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.top >= 0 && r.bottom <= window.innerHeight;
  }, FRESH_REPLY.slice(0, 20)), 5000));
  await sleep(600);
  await applyTheme(phone, 'dark');
  await sleep(400);
  await phone.screenshot({ path: join(SHOTS, `${PREFIX}1-dark.png`) });
  await applyTheme(phone, 'light');
  await sleep(600);
  await phone.screenshot({ path: join(SHOTS, `${PREFIX}1-light.png`) });

  console.log('\n── 4. A notification that names a conversation of the Super, pressed after another handoff');
  await applyTheme(phone, 'dark');
  const latest = simulateHandoff(SUPER, fresh);
  await until(async () => (await api(port, 'GET', `/api/agent/chat-history?claudeId=${SUPER}`)).json.session === latest, 30000, 500);
  const noticeUrl = (id) => `/?vault=proj&open=${encodeURIComponent(`dreamcontext://project/proj/session/${id}`)}`;
  const phoneTabs = async () => phone.evaluate(async () => {
    const r = await fetch('/api/agent/sessions', { headers: { 'X-Dreamcontext-Vault': 'proj' } });
    return ((await r.json()).sessions ?? []).map((m) => m.sessionId);
  });
  const landed = async (how) => {
    // The live chat: a composer to write in, and nothing that says the session ended.
    const t0 = Date.now();
    const live = await until(async () => (await vis('.chat-cmp-input').count()) > 0 && !(await paneText()).includes('Resume session'), 45000);
    console.log(`  · ${how}: ${live ? 'live' : 'not live'} after ${Date.now() - t0} ms (load ${loadavg()[0].toFixed(0)})`);
    if (!live) await phone.screenshot({ path: join(SHOTS, `${PREFIX}fail.png`) });
    await sleep(2500); // the tab list is saved a moment after a tab opens
    const text = await paneText();
    report.check(`${how}: the live Super chat, ready to write in`, live && (await vis('.chat-cmp-input').count()) > 0 && !/Session ended|Resume session/.test(text), text.slice(-200) || `nothing in the chat pane, at ${phone.url()}`);
    const tabs = await phoneTabs();
    report.check(`${how}: no second tab of the same conversation`, tabs.every((id) => id === SUPER), JSON.stringify(tabs));
  };
  await phone.goto(new URL(noticeUrl(fresh), phone.url()).href, { waitUntil: 'domcontentloaded' });
  await landed('app closed, an earlier conversation');
  await phone.evaluate((url) => {
    navigator.serviceWorker?.dispatchEvent(new MessageEvent('message', { data: { type: 'dc-land', url, vault: 'proj', kind: 'turn' } }));
  }, noticeUrl(latest));
  await landed('app open, the current conversation');
  await phone.getByRole('button', { name: 'OK', exact: true }).first().click({ timeout: 1000 }).catch(() => {});
  await phone.screenshot({ path: join(SHOTS, `${PREFIX}2.png`) });
  await send('Selam');
  report.check('what he writes there reaches the Super', await until(async () => ((await paneText()).match(new RegExp(REPLIES.Selam, 'g')) ?? []).length >= 2, 20000), (await paneText()).slice(-200));
} catch (err) {
  await failShot?.().catch(() => {});
  report.check('the run completed', false, String(err?.stack ?? err).slice(0, 600));
} finally {
  ending = true;
  for (const s of sockets) { try { s.close(); } catch { /* gone */ } }
  await browser?.close().catch(() => {});
  server?.kill();
}
console.log(`\n${report.pass} passed, ${report.fails.length} failed${report.fails.length ? `:\n  - ${report.fails.join('\n  - ')}` : ''}`);
console.log(`screenshots: ${SHOTS}`);
process.exit(report.fails.length ? 1 : 0);
