#!/usr/bin/env node
/**
 * No phone row is a name alone, and the older-server banner pushes the page down (owner 2026-12-23).
 *
 *   npm run build && node scripts/verify/phone-bos-satirlar.mjs [outDir] [width] [height]
 *
 * Mac mode over the loopback stand-in tunnel, Chromium as an iPhone, scratch HOME. The list holds
 * an open tab whose chat the Mac stopped running, a member never talked to, and a member that is
 * only a morning routine. Checks: each row has its line and time; the tab sits by its time; the
 * banner covers neither the header nor the project strip and names no terminal command.
 * DC_CLI=<another build> takes the before pictures (its checks then fail, as they should).
 * Approving a member is the owner's step, so none is approved here: the page's copy of the live
 * read has `approval` cleared (the row of an approved member); every other field is the server's.
 * Screenshots: <outDir>/liste.png, serit.png.
 */
import { spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(realpathSync(tmpdir()), 'dreamcontext-verify-phone-bos-' + process.pid);
const HOME = join(SCRATCH, 'home');
const PROJ = join(SCRATCH, 'proj');
const SPAWNS = join(HOME, 'spawns.log');
const OUT = process.argv[2] ? resolve(process.argv[2]) : join(REPO, 'tmp', 'verify', 'phone-bos-satirlar');
const [W, H] = [Number(process.argv[3]) || 390, Number(process.argv[4]) || 844];
const CLI = process.env.DC_CLI || join(REPO, 'dist', 'index.js');

const STANDIN = `#!${process.execPath}
const fs = require('node:fs'); const path = require('node:path'); const crypto = require('node:crypto');
const argv = process.argv.slice(2);
if (!argv.includes('stream-json')) { process.stdout.write('{}\\n'); process.exit(0); }
const at = (f) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : ''; };
const sid = at('--session-id') || at('--resume') || crypto.randomUUID();
fs.appendFileSync(path.join(process.env.HOME, 'spawns.log'), JSON.stringify({ pid: process.pid, sid }) + '\\n');
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
let inited = false; let buf = '';
process.stdin.on('data', (c) => {
  buf += c.toString('utf-8'); let nl;
  while ((nl = buf.indexOf('\\n')) !== -1) {
    const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
    if (!line) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (o.type !== 'user') continue;
    if (!inited) { inited = true; out({ type: 'system', subtype: 'init', session_id: sid, model: 'claude-opus-5', cwd: process.cwd(), permissionMode: 'auto', slash_commands: [] }); }
    let text = 'ok'; try { text = JSON.parse(fs.readFileSync(path.join(process.env.HOME, 'replies.json'), 'utf-8'))[sid] || 'ok'; } catch {}
    const message = { role: 'assistant', content: [{ type: 'text', text }] };
    out({ type: 'assistant', message });
    out({ type: 'result', subtype: 'success', is_error: false, result: 'ok', num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1 }, session_id: sid });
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
async function until(fn, ms = 15000, step = 200) {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { if (await fn()) return true; } catch { /* retry */ } await sleep(step); }
  return false;
}
const cli = (args, cwd = PROJ) => spawnSync(process.execPath, [CLI, ...args], { cwd, env: { ...process.env, HOME }, encoding: 'utf-8' });
const spawns = () => (existsSync(SPAWNS) ? readFileSync(SPAWNS, 'utf-8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

const SUPER = crypto.randomUUID();
const TAB = crypto.randomUUID();
const PAM = crypto.randomUUID();
const at = (h, m, day = 0) => { const d = new Date(); d.setHours(h, m, 0, 0); d.setDate(d.getDate() - day); return d; };
// Never in the future, whatever hour this runs at: yesterday's times then.
const DAY = at(10, 11) > new Date() ? 1 : 0;

function transcript(id, prompt, reply, when) {
  const dir = join(HOME, '.claude', 'projects', PROJ.replace(/[^a-zA-Z0-9]/g, '-'));
  mkdirSync(dir, { recursive: true });
  const rows = [
    { type: 'user', message: { role: 'user', content: [{ type: 'text', text: prompt }] } },
    { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: reply }] } },
  ].map((o) => JSON.stringify({ ...o, cwd: PROJ, uuid: crypto.randomUUID(), timestamp: when.toISOString(), sessionId: id }));
  writeFileSync(join(dir, `${id}.jsonl`), `${rows.join('\n')}\n`);
}

function setupScratch() {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(HOME, '.local', 'bin'), PROJ, OUT]) mkdirSync(d, { recursive: true });
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, STANDIN);
  chmodSync(bin, 0o755);
  spawnSync('git', ['init', '-q'], { cwd: PROJ });
  cli(['init', '-y', '--name', 'proj', '--description', 'A scratch project for the phone list check'], PROJ);
  const r = cli(['vaults', 'add', 'Acme', PROJ], PROJ);
  if (r.status !== 0) throw new Error(`vaults add: ${r.stderr || r.stdout}`);
  transcript(SUPER, 'Super', 'The release notes are ready.', at(10, 40, DAY));
  transcript(TAB, 'Adding a lesson fails', 'Fixed.\n\nAdding a lesson works again, the date was read in the wrong time zone.', at(10, 11, DAY));
  transcript(PAM, 'Hello', 'If the text is fine, writing "send" is enough.', at(16, 5, DAY + 1));
  const ctx = join(PROJ, '_dream_context');
  const members = join(ctx, 'state', '.super', 'members');
  mkdirSync(members, { recursive: true });
  mkdirSync(join(ctx, 'automations', 'cache'), { recursive: true });
  const record = (session) => JSON.stringify({ v: 1, session, enabled: true, containers: [], groups: [], view: { mode: 'float' }, children: {}, queue: [], notes: [], formerChildren: [] });
  writeFileSync(join(ctx, 'state', '.super-agent.json'), record(SUPER));
  writeFileSync(join(members, 'pam.json'), record(PAM));
  const manifest = (title, call) => `---\ntitle: ${title}\nenabled: true\n${call ? 'mode: call\n' : "schedule:\n  days: daily\n  at: '06:30'\n"}model: haiku\neffort: low\n---\n## Prompt\n\nOne small job for a scratch project.\n`;
  for (const [slug, title, call] of [['pam', 'Pam', true], ['trial', 'Trial', true], ['refresh-figures', 'Refresh the figures', false]]) {
    writeFileSync(join(ctx, 'automations', `${slug}.md`), manifest(title, call));
  }
  const ran = { firedAt: at(6, 30, DAY).toISOString(), startedAt: at(6, 30, DAY).toISOString(), finishedAt: at(6, 31, DAY).toISOString(), status: 'ok', durationMs: 40000, outputPath: null, error: null, exitCode: 0, sessionId: null, costUsd: 0, numTurns: 1, permissionDenials: 0 };
  writeFileSync(join(ctx, 'automations', 'cache', 'refresh-figures.json'), JSON.stringify({ slug: 'refresh-figures', lastRunAt: ran.startedAt, lastFireAt: new Date().toISOString(), status: 'ok', durationMs: 40000, outputPath: null, error: null, exitCode: 0, history: [ran] }));
  const tab = { title: 'Lesson adding bug', kind: 'chat', sessionId: TAB, pane: 0, active: true, size: 1, bypass: false, minimized: false };
  writeFileSync(join(ctx, 'state', '.agent-sessions.phone.json'), JSON.stringify({ sessions: [tab], activePane: 0, chatPermissionMode: 'auto', generation: 0 }));
}

function freePort() {
  return new Promise((res, rej) => {
    const srv = net.createServer();
    srv.on('error', rej);
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => res(port)); });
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
  if (await until(async () => (await fetch(`http://127.0.0.1:${port}/`)).ok, 30000, 300)) return srv;
  srv.kill();
  throw new Error('dashboard server did not come up');
}

const mac = async (port, method, path, body) => {
  const res = await fetch(`http://127.0.0.1:${port}/api/handsfree/mac/${path}`, {
    method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
};

let server = null;
let browser = null;
const errors = [];
try {
  const { chromium, devices } = await import('@playwright/test');
  console.log(`· build: ${CLI}`);
  setupScratch();
  const port = await freePort();
  server = await startServer(port);

  // The tab's chat runs on the Mac when the phone opens, and stops afterwards.
  const { WebSocket: NodeWs } = await import('ws');
  const ws = new NodeWs(`ws://127.0.0.1:${port}/api/agent/chat?vault=Acme&bypass=0&resume=${TAB}`);
  ws.on('error', () => {});
  await new Promise((r) => ws.on('open', r));
  await until(() => spawns().some((x) => x.sid === TAB) || (ws.send(JSON.stringify({ type: 'user', text: 'go on' })), false), 15000, 1000);
  ws.terminate();
  report.check('Mac mode is set up', (await mac(port, 'POST', 'setup', {})).status === 200);
  const started = await mac(port, 'POST', 'start', { vaults: ['Acme'] });
  report.check('Mac mode starts (loopback stand-in tunnel)', started.status === 200 && !!started.json.url, JSON.stringify(started.json).slice(0, 200));

  browser = await chromium.launch();
  const ctx = await browser.newContext({ ...devices['iPhone 13'], viewport: { width: W, height: H }, deviceScaleFactor: 3, colorScheme: 'dark' });
  await ctx.route('**/api/agent/live-chats*', async (route) => {
    const res = await route.fetch();
    const body = await res.json().catch(() => null);
    if (!body) { await route.fulfill({ response: res }); return; }
    for (const p of body.members ?? []) for (const m of p.members) m.approval = false;
    await route.fulfill({ response: res, json: body });
  });
  const page = await ctx.newPage();
  // The phone tries to rejoin a chat this script stopped, or a Super nothing runs, and is refused:
  // the browser logs that one socket. Any other error still fails the run.
  const refusedRejoin = (text) => text.startsWith('WebSocket connection to') && text.includes('reattach=passive') && [TAB, SUPER].some((id) => text.includes(`resume=${id}`));
  page.on('console', (m) => { if (m.type() === 'error' && !refusedRejoin(m.text())) errors.push(m.text().slice(0, 300)); });
  page.on('pageerror', (e) => errors.push(`pageerror: ${String(e).slice(0, 200)}`));
  await page.goto((await mac(port, 'POST', 'qr')).json.url, { waitUntil: 'domcontentloaded', timeout: 45_000 });
  report.check('signed in', await until(async () => page.url().includes('vault='), 25000), page.url());
  const settle = async () => {
    for (let i = 0; i < 3; i++) { const x = page.locator('.announcements-modal-close'); if (!(await x.count())) break; await x.first().click().catch(() => {}); await page.waitForTimeout(300); }
    await until(async () => (await page.getByTestId('pg-home').count()) > 0, 15000);
    if (await page.locator('.pg-home-host[data-shown="false"]').count()) await page.locator('[data-testid="pg-nav-back"], [aria-label="Back to chats"]').first().click().catch(() => {});
    await page.waitForTimeout(700);
  };
  await settle();
  const list = page.locator('.pg-page:not([aria-hidden]) [data-testid="pg-list"]');
  const row = (name) => list.locator('.pg-chat-row', { hasText: name });
  report.check('the open tab is a row', await until(async () => (await row('Lesson adding bug').count()) === 1, 20000), (await list.allTextContents()).join(' | '));
  // He opens it on the phone and goes back: from here on it is the phone's own open tab.
  await row('Lesson adding bug').first().click();
  await page.getByTestId('pg-nav-header').filter({ visible: true }).first().waitFor({ timeout: 10000 }).catch(() => {});
  await page.waitForTimeout(2000);
  await settle();
  // The Mac stops running it (an idle chat reaped, the app restarted).
  for (const x of spawns()) { try { process.kill(x.pid); } catch { /* gone */ } }
  await page.waitForTimeout(1500);
  await page.locator('.pg-strip .pg-filter-chip', { hasText: 'Acme' }).first().click().catch(() => {});
  const has = (name, line, time) => until(async () => { const x = (await row(name).first().innerText()).replace(/\s+/g, ' '); return x.includes(line) && (!time || /\d\d:\d\d|Yesterday/.test(x)); }, 12000);
  report.check('a tab the Mac does not run shows its last line and time', await has('Lesson adding bug', 'Adding a lesson works again', true), (await row('Lesson adding bug').allTextContents()).join(' '));
  report.check('a member never talked to says so', await has('Trial', 'No messages yet', false), (await row('Trial').allTextContents()).join(' '));
  report.check('a routine says its last run and time', await has('Refresh the figures', 'Last run finished', true), (await row('Refresh the figures').allTextContents()).join(' '));
  report.check('every row is as tall as the others', new Set((await list.locator('.pg-chat-row').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().height))))).size === 1);
  const names = await list.locator('.pg-chat-row-n').allTextContents();
  report.check('rows sit by their time', names.some((n) => n.includes('Lesson')) && names.findIndex((n) => n.includes('Lesson')) < names.findIndex((n) => n.includes('Refresh')) && names.at(-1).includes('Trial'), names.join(' | '));
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(OUT, 'liste.png') });

  // The Mac runs an older build than this page: the banner.
  await page.route('**/api/health', async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: { ...(await res.json().catch(() => ({}))), version: '0.50.6' } });
  });
  const ran = spawns().length;
  await page.reload({ waitUntil: 'domcontentloaded' });
  await settle();
  report.check('the stopped chat is still a row after a reload', await has('Lesson adding bug', 'Adding a lesson works again', true), (await list.allTextContents()).join(' | '));
  report.check('the reload started nothing for it', spawns().length === ran, JSON.stringify(spawns().slice(ran)));
  const banner = page.locator('.stale-server-banner');
  report.check('the banner shows', await until(async () => banner.isVisible(), 15000));
  await page.waitForTimeout(800);
  const box = async (sel) => page.locator(sel).first().boundingBox();
  const b = await banner.boundingBox();
  const head = await box('.pg-home > .pg-app-header');
  const strip = await box('.pg-strip');
  const bar = await box('.pg-tab-bar');
  report.check('it covers neither the header nor the strip', !!b && head.y >= b.y + b.height - 1 && strip.y >= b.y + b.height, JSON.stringify({ b, head, strip }));
  report.check('the tab bar stays on screen', bar.y + bar.height <= H + 1, JSON.stringify(bar));
  report.check('it names no terminal command', !/dreamcontext dashboard|0\.50\.6/.test(await banner.innerText()), await banner.innerText());
  report.check('no horizontal overflow', (await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 1);
  await page.screenshot({ path: join(OUT, 'serit.png') });
  // An open chat makes room for it too (the project's own: an unapproved member opens nothing).
  await row('Acme').first().click().catch(() => {});
  const nav = page.getByTestId('pg-nav-header').filter({ visible: true }).first();
  await nav.waitFor({ timeout: 10000 }).catch(() => {});
  await page.waitForTimeout(900);
  const n = await nav.boundingBox().catch(() => null);
  report.check('an open chat keeps its header under the banner', !!n && n.y >= b.y + b.height - 1, JSON.stringify(n));
  await page.screenshot({ path: join(OUT, 'serit-sohbet.png') });
  // The save after a restore keeps it: a second reload still lists it, and a tap opens it.
  await page.reload({ waitUntil: 'domcontentloaded' });
  await settle();
  report.check('and after a second reload', await has('Lesson adding bug', 'Adding a lesson works again', true), (await list.allTextContents()).join(' | '));
  await row('Lesson adding bug').first().click().catch(() => {});
  report.check('a tap opens it: one start, for that chat', await until(() => spawns().slice(ran).filter((x) => x.sid === TAB).length === 1, 15000), JSON.stringify(spawns().slice(ran)));
  report.check('its words are on screen', await until(async () => page.getByText('the date was read in the wrong time zone').last().isVisible(), 10000));
  await page.screenshot({ path: join(OUT, 'dokununca.png') });
  report.check('no console error', errors.length === 0, errors.join('\n      '));
} catch (e) {
  report.check('the run completed', false, String(e?.stack ?? e));
} finally {
  await browser?.close().catch(() => {});
  server?.kill();
}
console.log(`\n${report.pass} passed, ${report.fails.length} failed${report.fails.length ? `: ${report.fails.join('; ')}` : ''}`);
console.log(`screenshots: ${OUT}`);
process.exit(report.fails.length ? 1 : 0);
