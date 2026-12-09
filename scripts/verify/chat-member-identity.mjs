#!/usr/bin/env node
/**
 * A GLOBAL AI Team member called from a project chat wears its own name and photo.
 *
 *   npm run build && node scripts/verify/chat-member-identity.mjs
 *
 * Owner report (2026-12-09): a chat handed work to a global member whose slug differs from its
 * name, and the Teamwork card read "Teammate is working" with a generic face. This drives the real
 * dashboard server, the real `/ws/agent-chat` route and the real React surface: a scratch HOME
 * holds a global member with a name and a photo, a scripted `claude` stand-in dispatches it
 * (`subagent_type: <slug>`), and the card, its row and its header face are read off the live DOM.
 *
 * Spends no tokens: `claude` is a stand-in in an isolated fake HOME (see chat-subagent-report.mjs).
 * `SHOTS_OUT=<dir>` writes result-1.png (390 px) and result-2.png (1440 px) of the card.
 */

import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(tmpdir(), 'dreamcontext-verify-chat-member-identity');
const HOME = join(SCRATCH, 'home');
const PROJ = join(SCRATCH, 'proj');
const PHOTO = join(SCRATCH, 'member.png');
const SHOTS = process.env.SHOTS_OUT || null;
// A fictional member by default (this file is published); `MEMBER_SLUG`, `MEMBER_TITLE` and
// `MEMBER_BRIEF` replay a real case locally without writing it into the repo.
const SLUG = process.env.MEMBER_SLUG || 'kerem';
const TITLE = process.env.MEMBER_TITLE || 'Kerem Çınar';
const BRIEF = process.env.MEMBER_BRIEF || 'acme-storefront ödeme ekranını düzenle';

const STANDIN = `#!${process.execPath}
const SLUG = ${JSON.stringify(SLUG)};
const TITLE = ${JSON.stringify(TITLE)};
const BRIEF = ${JSON.stringify(BRIEF)};
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const argv = process.argv.slice(2);
const flag = (n) => { const i = argv.indexOf(n); return i !== -1 ? argv[i + 1] : null; };
const SID = flag('--session-id') || flag('--resume') || 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
async function turn() {
  out({ type: 'system', subtype: 'init', session_id: SID, model: 'claude-opus-5', cwd: process.cwd(), permissionMode: 'bypassPermissions', slash_commands: [] });
  await sleep(150);
  const prompt = BRIEF + ": the owner's notes, applied to every screen.";
  out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_m', name: 'Agent', input: { description: BRIEF, subagent_type: SLUG, prompt, run_in_background: true } }] } });
  await sleep(120);
  out({ type: 'system', subtype: 'task_started', task_id: 'sub-member', tool_use_id: 'toolu_m', task_type: 'local_agent', subagent_type: SLUG, description: BRIEF, prompt });
  out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_m', content: [{ type: 'text', text: 'Agent started in the background with ID: sub-member' }] }] } });
  await sleep(200);
  out({ type: 'system', subtype: 'task_progress', task_id: 'sub-member', description: 'Editing the question screens', tool_name: 'Edit', usage: { total_tokens: 152000, tool_uses: 20, duration_ms: 74000 } });
  out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: "RELAY-LINE: " + TITLE + " is on it." }] } });
  out({ type: 'result', subtype: 'success', is_error: false, result: 'DONE', num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 10, output_tokens: 10 }, session_id: SID });
}
let buf = '';
process.stdin.on('data', (c) => {
  buf += c.toString('utf-8');
  let nl;
  while ((nl = buf.indexOf('\\n')) !== -1) {
    const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
    if (!line) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (o.type === 'control_request') { out({ type: 'control_response', response: { subtype: 'success', request_id: o.request_id, response: {} } }); continue; }
    if (o.type === 'user') turn();
  }
});
process.stdin.on('end', () => setTimeout(() => process.exit(0), 600000));
`;

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
  });
}

function cli(args) {
  const r = spawnSync(process.execPath, [join(REPO, 'dist', 'index.js'), ...args], { cwd: PROJ, env: { ...process.env, HOME }, encoding: 'utf-8' });
  if (r.status !== 0) throw new Error(`${args.join(' ')} failed: ${r.stderr || r.stdout}`);
  return r.stdout;
}

/** A synthetic portrait (no real person's photo leaves the owner's Mac or enters a fixture). */
async function makePhoto(chromium) {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 256, height: 256 } });
  await page.setContent(`<div style="width:256px;height:256px;background:linear-gradient(150deg,#7dd3fc,#6366f1);display:flex;align-items:center;justify-content:center;font-size:170px;margin:0">👨🏻‍💼</div>`);
  await page.addStyleTag({ content: 'body{margin:0}' });
  await page.screenshot({ path: PHOTO });
  await browser.close();
}

async function setupScratch(chromium) {
  rmSync(SCRATCH, { recursive: true, force: true });
  mkdirSync(join(HOME, '.dreamcontext'), { recursive: true });
  mkdirSync(join(HOME, '.local', 'bin'), { recursive: true });
  mkdirSync(join(PROJ, '_dream_context', 'state'), { recursive: true });
  writeFileSync(join(HOME, '.dreamcontext', '.secrets.json'), '{"github":{"token":"gho_fake_verify_token","login":"verify-user"}}');
  spawnSync('git', ['init', '-q'], { cwd: PROJ });
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, STANDIN);
  chmodSync(bin, 0o755);
  cli(['vaults', 'add', 'proj', PROJ]);
  await makePhoto(chromium);
  cli(['agents', 'create', SLUG, '--title', TITLE, '--prompt', 'Checkout designer: rebuilds checkout screens from the owner notes.', '--scope', 'global']);
  cli(['agents', 'edit', SLUG, '--photo', PHOTO]);
}

async function startServer(port) {
  const PATH = ['/usr/bin', '/bin', '/usr/sbin', '/sbin', dirname(process.execPath)].join(':');
  const srv = spawn(process.execPath, [join(REPO, 'dist', 'index.js'), 'dashboard', '--no-open', '-p', String(port)], {
    cwd: PROJ, env: { ...process.env, HOME, PATH, DREAMCONTEXT_DESKTOP: '1' }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try { if ((await fetch(`http://127.0.0.1:${port}/`)).ok) return srv; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  srv.kill();
  throw new Error('dashboard server did not come up');
}

const results = { pass: 0, fails: [] };
const ok = (label, cond, detail) => {
  if (cond) { results.pass++; console.log(`  ✓ ${label}`); }
  else { results.fails.push(label); console.log(`  ✗ ${label}${detail ? `\n      ${detail}` : ''}`); }
};

async function runAt(chromium, base, width, shotName) {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width, height: width < 600 ? 844 : 900 }, deviceScaleFactor: 2 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 200)));
  // `/api/super/first-read` answers 403 on a scratch vault whose Super was never turned on:
  // the Super's own gate, not this surface.
  page.on('response', (r) => { if (r.status() >= 400 && !r.url().includes('/api/super/first-read')) errors.push(`${r.status()} ${new URL(r.url()).pathname}`); });
  page.on('console', (m) => { if (m.type() === 'error' && !m.text().startsWith('Failed to load resource')) errors.push(m.text().slice(0, 200)); });
  const vis = (sel) => page.locator(`${sel}:visible`);
  const until = async (fn, ms = 20000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { if (await fn().catch(() => false)) return true; await page.waitForTimeout(150); }
    return false;
  };
  console.log(`\n═══ ${width} px ═══`);
  await page.goto(`${base}/?vault=proj`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(4000);
  for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(300); }
  if (!(await page.locator('.agent-surface.expanded').count())) {
    for (const sel of ['.agent-fab', '.agent-overlay-head', '.agent-surface']) {
      const el = page.locator(sel).first();
      if (await el.count()) { await el.click({ force: true }).catch(() => {}); await page.waitForTimeout(1500); }
      if (await page.locator('.agent-surface.expanded').count()) break;
    }
  }
  if (!(await vis('.chat-cmp-input').count())) await page.getByRole('button', { name: /Start chat/ }).click().catch(() => {});
  ok('a chat opens', await until(async () => (await vis('.chat-cmp-input').count()) > 0));
  await vis('.chat-cmp-input').first().click();
  await vis('.chat-cmp-input').first().fill(`Hand this to ${TITLE}`);
  await page.keyboard.press('Enter');
  ok('the hand-off reaches the card', await until(async () => (await vis('.chat-subagents').count()) > 0, 30000));
  const card = vis('.chat-subagents').first();
  ok('the card is open with its row', await until(async () => (await card.locator('.chat-subagents-row').count()) === 1, 10000));
  await page.waitForTimeout(1500);
  const head = (await card.locator('.card-header, [class*="header"]').first().innerText().catch(() => '')).replace(/\s+/g, ' ');
  const text = (await card.innerText()).replace(/\s+/g, ' ');
  ok(`the headline names ${TITLE}, not "Teammate"`, text.includes(`${TITLE} is working`) && !text.includes('Teammate'), `${head} :: ${text.slice(0, 200)}`);
  ok(`the row names ${TITLE}`, (await card.locator('.chat-subagents-row-role').innerText()) === TITLE);
  ok('the row and the header wear the member face', (await card.locator(`.chat-a-avatar[data-member="${SLUG}"]`).count()) === 2);
  ok('the face is the member photo, loaded', await until(async () => (await card.locator('.chat-subagents-row [data-photo="shown"]').count()) === 1, 10000));
  ok('the row title carries the member role line', ((await card.locator('.chat-subagents-row').getAttribute('title')) ?? '').includes('Checkout designer'));
  ok('no page errors', errors.length === 0, errors.join(' | '));
  if (SHOTS) {
    await card.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(SHOTS, shotName) });
    console.log(`  · ${join(SHOTS, shotName)}`);
  }
  await browser.close();
}

let server = null;
try {
  const { chromium } = await import('@playwright/test');
  await setupScratch(chromium);
  const port = await freePort();
  server = await startServer(port);
  const base = `http://127.0.0.1:${port}`;
  await runAt(chromium, base, 390, 'result-1.png');
  rmSync(join(PROJ, '_dream_context', 'state', '.agent-sessions.json'), { force: true });
  await runAt(chromium, base, 1440, 'result-2.png');
} catch (err) {
  results.fails.push(`harness: ${err instanceof Error ? err.message : String(err)}`);
  console.error(err);
} finally {
  if (server) server.kill();
}
console.log(`\n${results.fails.length === 0 ? '✅' : '❌'} ${results.pass} passed, ${results.fails.length} failed`);
process.exit(results.fails.length ? 1 : 0);
