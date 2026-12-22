#!/usr/bin/env node
/**
 * A chat the Mac is running, opened on the hands-free PHONE mid-turn: a Codex chat must show the
 * same as a Claude chat (owner 2026-12-20: "Codex sohbetinin çalışırken yazdıkları telefona
 * gelmiyor").
 *
 *   npm run build && node scripts/verify/phone-codex-live.mjs
 *
 * THE RIG — the real dashboard server (scratch HOME, DREAMCONTEXT_DESKTOP=1), Mac mode over the
 * loopback stand-in for cloudflared (DREAMCONTEXT_MAC_VERIFY_FAKE_TUNNEL=1), a phone (Chromium,
 * iPhone 13, 390x844, touch) signed in with the one-time QR link. Two laptop chat sockets, opened
 * the way the desktop opens a chat, each start a SLOW turn: a Claude stand-in and the Codex
 * stand-in (scripts/verify/fake-codex.mjs, T3's recorded frames). Both write their transcript as
 * they go (a Claude jsonl, a Codex rollout), as the real CLIs do.
 *
 * CHECKS, for each chat, opened on the phone while its turn still runs: the owner's message and the
 * agent's first words are on screen, its live steps keep arriving, and its final answer lands.
 * Screenshots: tmp/verify-phone-codex-live/*.png
 */
import { spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import { chmodSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { back, chatShown, drawerShown, expand, projRow } from './lib/phone-shell.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(realpathSync(tmpdir()), 'dreamcontext-verify-phone-codex-live');
const HOME = join(SCRATCH, 'home');
const PROJ = join(SCRATCH, 'proj');
const SHOTS = process.env.SHOTS_DIR || join(REPO, 'tmp', 'verify-phone-codex-live');
const CLI = join(REPO, 'dist', 'index.js');
const FIXTURES = join(REPO, 'src/vendor/t3/apps/server/src/orchestration-v2/testkit/fixtures');

/** `claude -p --input-format stream-json`, slowly: words, two steps, the answer, ~2 s apart, each
 *  written to its transcript as it happens. */
const CLAUDE = `#!${process.execPath}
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let inited = false; let buf = '';
async function turn(text) {
  if (!inited) { inited = true; out({ type: 'system', subtype: 'init', session_id: sid, model: 'claude-opus-5', cwd: process.cwd(), permissionMode: 'auto', slash_commands: [] }); }
  row({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } });
  const say = (t) => { const message = { id: 'm' + crypto.randomUUID(), role: 'assistant', content: [{ type: 'text', text: t }] }; row({ type: 'assistant', message }); out({ type: 'assistant', message, session_id: sid }); };
  const step = (n) => {
    const id = 'toolu_' + crypto.randomUUID().slice(0, 8);
    const message = { id: 'm' + crypto.randomUUID(), role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: { command: 'echo step ' + n } }] };
    row({ type: 'assistant', message }); out({ type: 'assistant', message, session_id: sid });
    const res = { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'step ' + n }] };
    row({ type: 'user', message: res }); out({ type: 'user', message: res, session_id: sid });
  };
  say('CLAUDE FIRST WORDS: looking into it.');
  for (let n = 1; n <= 6; n++) { await sleep(2000); step(n); }
  await sleep(1500);
  say('CLAUDE FINAL ANSWER done.');
  out({ type: 'result', subtype: 'success', is_error: false, result: 'done', num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1 }, session_id: sid });
}
let chain = Promise.resolve();
process.stdin.on('data', (c) => {
  buf += c.toString('utf-8'); let nl;
  while ((nl = buf.indexOf('\\n')) !== -1) {
    const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
    if (!line) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (o.type !== 'user') continue;
    const text = ((o.message && o.message.content) || []).filter((b) => b.type === 'text').map((b) => b.text)[0] || '';
    chain = chain.then(() => turn(text));
  }
});
process.stdin.on('end', () => { chain.then(() => process.exit(0)); });
`;

/** The running chat's row: the drawer's, or the glass home's (`pg-row-<vault>:mac:<id>` / `:tab:`). */
const liveRow = (p, id) => projRow(p, 'proj').locator(`[data-testid="drawer-chat-row"][data-chat-id="${id}"]`)
  .or(p.locator(`[data-testid="pg-row-proj:mac:${id}"] .pg-chat-row, [data-testid="pg-row-proj:tab:${id}"] .pg-chat-row`));

const report = {
  pass: 0, fails: [],
  check(label, cond, detail) {
    if (cond) { this.pass++; console.log(`  ✓ ${label}`); }
    else { this.fails.push(label); console.log(`  ✗ ${label}${detail ? `\n      ${String(detail).slice(0, 400)}` : ''}`); }
  },
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000, step = 200) {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { if (await fn()) return true; } catch { /* retry */ } await sleep(step); }
  return false;
}
const cli = (args, cwd = PROJ) => spawnSync(process.execPath, [CLI, ...args], { cwd, env: { ...process.env, HOME }, encoding: 'utf-8' });

function setupScratch() {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(HOME, '.local', 'bin'), join(HOME, '.codex'), PROJ, SHOTS]) mkdirSync(d, { recursive: true });
  spawnSync('git', ['init', '-q'], { cwd: PROJ });
  mkdirSync(join(HOME, '.claude', 'projects', PROJ.replace(/[^a-zA-Z0-9]/g, '-')), { recursive: true });
  writeFileSync(join(HOME, '.local', 'bin', 'claude'), CLAUDE);
  chmodSync(join(HOME, '.local', 'bin', 'claude'), 0o755);
  writeFileSync(join(HOME, '.local', 'bin', 'codex'), `#!/bin/sh\nexec "${process.execPath}" "${join(REPO, 'scripts/verify/fake-codex.mjs')}" "$@"\n`);
  chmodSync(join(HOME, '.local', 'bin', 'codex'), 0o755);
  writeFileSync(join(HOME, '.codex', 'auth.json'), '{"note":"verify placeholder, not a credential"}');
  writeFileSync(join(HOME, '.codex', 'config.toml'), 'model = "gpt-6-luna"\n');
  writeFileSync(join(HOME, '.codex', 'models_cache.json'), JSON.stringify({ models: [
    { slug: 'gpt-6-luna', display_name: 'GPT-6 Luna', default_reasoning_level: 'medium', supported_reasoning_levels: [{ effort: 'low' }, { effort: 'medium' }, { effort: 'high' }] },
  ] }));
  cli(['init', '-y', '--name', 'proj', '--description', 'A scratch project for the phone Codex check']);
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
  // The stand-ins first: Node's own folder (Homebrew's) may hold a real `codex`, which would win.
  const PATH = [join(HOME, '.local', 'bin'), '/usr/bin', '/bin', '/usr/sbin', '/sbin', dirname(process.execPath)].join(':');
  const srv = spawn(process.execPath, [CLI, 'dashboard', '--no-open', '-p', String(port)], {
    cwd: PROJ,
    env: {
      ...process.env, HOME, PATH, DREAMCONTEXT_DESKTOP: '1', DREAMCONTEXT_MAC_VERIFY_POWER_LOG: join(SCRATCH, 'power.log'), DREAMCONTEXT_MAC_VERIFY_FAKE_TUNNEL: '1',
      FAKE_CODEX_FIXTURES: FIXTURES, FAKE_CODEX_LOG: join(SCRATCH, 'fake-codex.log'), DREAMCONTEXT_T3_DEBUG: join(SCRATCH, 'bridge.log'), DREAMCONTEXT_CLI: CLI,
    },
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
  await api(port, 'POST', '/api/handsfree/mac/setup', {});
  const started = await api(port, 'POST', '/api/handsfree/mac/start', { vaults: ['proj'] });
  report.check('Mac mode starts for the project', started.status === 200, JSON.stringify(started.json).slice(0, 200));
  const qr = (await api(port, 'POST', '/api/handsfree/mac/qr')).json.url;

  /** A laptop chat socket, the way the desktop opens one: it stays open (the Mac window holds it). */
  const laptop = (q) => {
    const ws = new NodeWs(`ws://127.0.0.1:${port}/api/agent/chat?vault=proj&bypass=1&${q}`);
    const s = { ws, frames: [], closed: null };
    ws.on('message', (d) => { try { s.frames.push(JSON.parse(String(d))); } catch { /* partial */ } });
    ws.on('close', (code) => { s.closed = code; });
    ws.on('error', () => {});
    sockets.push(s);
    return new Promise((resolve) => { ws.on('open', () => resolve(s)); ws.on('close', () => resolve(s)); });
  };

  browser = await chromium.launch();
  const ctx = await browser.newContext({ ...devices['iPhone 13'], viewport: { width: 390, height: 844 } });
  await markAnnouncementsSeen(ctx, `http://127.0.0.1:${port}`);
  const phone = await ctx.newPage();
  const errors = [];
  phone.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });
  phone.on('pageerror', (e) => errors.push(`pageerror: ${String(e).slice(0, 200)}`));
  const history = [];
  phone.on('response', async (r) => {
    if (!r.url().includes('/api/agent/chat-history')) return;
    const body = await r.text().catch(() => '');
    history.push(`${r.status()} ${r.url().replace(/^https?:\/\/[^/]+/, '')} ${body.length}b`);
  });
  await phone.goto(qr, { waitUntil: 'domcontentloaded', timeout: 45_000 });
  report.check('signed in through the phone listener', await until(async () => phone.url().includes('vault=proj'), 25000), phone.url());
  for (let i = 0; i < 3; i++) { const x = phone.locator('.announcements-modal-close'); if (!(await x.count())) break; await x.first().click().catch(() => {}); await phone.waitForTimeout(300); }
  await until(() => drawerShown(phone), 20000);

  const paneText = async () => ((await phone.locator('.chat-pane:visible').first().innerText().catch(() => '')) ?? '').replace(/\s+/g, ' ');

  for (const c of [
    { name: 'claude', q: '', ask: 'SLOW please look into the claude thing', first: 'CLAUDE FIRST WORDS', final: 'CLAUDE FINAL ANSWER' },
    { name: 'codex', q: '&tool=codex&model=gpt-6-luna', ask: 'STREAM SLOW please look into the codex thing', first: 'I’ll run the command', final: 'command output fixture complete' },
  ]) {
    console.log(`\n── ${c.name}: a turn running on the Mac, opened on the phone`);
    history.length = 0;
    const id = crypto.randomUUID();
    const mac = await laptop(`sessionId=${id}${c.q}`);
    await sleep(1200);
    mac.ws.send(JSON.stringify({ type: 'user', text: c.ask }));
    // The Mac's own socket: the agent's first words arrive there.
    const macFirst = await until(() => JSON.stringify(mac.frames).includes(c.first.slice(0, 12)), 30000);
    report.check(`${c.name}: the Mac window gets the agent's first words`, macFirst, JSON.stringify(mac.frames.filter((f) => f.type === 'assistant' || f.type === 'result')).slice(0, 600));
    await expand(phone, 'proj');
    const row = liveRow(phone, id);
    report.check(`${c.name}: the running chat is a drawer row`, await until(async () => (await row.count()) > 0, 20000));
    await row.first().click();
    report.check(`${c.name}: the chat opens on the phone`, await until(() => chatShown(phone), 15000));
    await sleep(2500);
    let t = await paneText();
    await phone.screenshot({ path: join(SHOTS, `${c.name}-mid-turn.png`) });
    report.check(`${c.name}: mid-turn, the owner's message is on the phone`, t.includes(c.ask.split(' ').slice(-3).join(' ')), t.slice(0, 400));
    report.check(`${c.name}: mid-turn, the agent's first words are on the phone`, t.includes(c.first), t.slice(0, 400));
    const done = await until(async () => (await paneText()).includes(c.final), 45000);
    t = await paneText();
    await phone.screenshot({ path: join(SHOTS, `${c.name}-landed.png`) });
    report.check(`${c.name}: the final answer lands on the phone`, done, t.slice(0, 400));
    console.log(`      chat-history on the phone: ${history.join(' | ') || 'none'}`);
    // THE OWNER'S CASE (ref-2): the Mac window holds the chat again and runs a new turn; the phone
    // comes back to it (a reload restores its tab PASSIVELY: "This chat is open on your Mac").
    history.length = 0;
    const mac2 = await laptop(`resume=${id}&reattach=1${c.q}`);
    await sleep(1200);
    mac2.ws.send(JSON.stringify({ type: 'user', text: `${c.ask} again` }));
    await until(() => JSON.stringify(mac2.frames).includes(c.first.slice(0, 12)), 30000);
    await phone.reload({ waitUntil: 'domcontentloaded' });
    await sleep(4000);
    for (let i = 0; i < 3; i++) { const x = phone.locator('.announcements-modal-close'); if (!(await x.count())) break; await x.first().click().catch(() => {}); await phone.waitForTimeout(300); }
    if (!(await chatShown(phone).catch(() => false))) {
      await expand(phone, 'proj').catch(() => {});
      const row2 = liveRow(phone, id);
      if (await until(async () => (await row2.count()) > 0, 20000)) await row2.first().click({ timeout: 8000, force: true }).catch(() => {});
      await until(() => chatShown(phone), 15000);
    }
    await sleep(3000);
    t = await paneText();
    await phone.screenshot({ path: join(SHOTS, `${c.name}-restored.png`) });
    report.check(`${c.name}: restored on the phone, the earlier answer is there`, t.includes(c.final), t.slice(0, 400));
    report.check(`${c.name}: restored on the phone, no Super steps line`, (await phone.locator('.chat-pane:visible [data-testid="super-steps"]').count()) === 0);
    console.log(`      chat-history after the restore: ${history.join(' | ') || 'none'}`);
    await back(phone);
  }
  report.check('no console error on the phone', errors.length === 0, errors.join(' | '));
} catch (err) {
  console.error(err);
  report.fails.push(`crashed: ${err?.message ?? err}`);
} finally {
  for (const s of sockets) { try { s.ws.close(); } catch { /* gone */ } }
  await browser?.close().catch(() => {});
  server?.kill('SIGTERM');
}
console.log(`\n${report.pass} passed, ${report.fails.length} failed · screenshots in ${SHOTS}`);
process.exit(report.fails.length ? 1 : 0);
