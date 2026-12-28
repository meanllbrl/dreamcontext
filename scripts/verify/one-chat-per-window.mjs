#!/usr/bin/env node
/**
 * One chat per window (owner, 2026-12-26): the drawer's rows are the tabs.
 *
 *   npm run build && node scripts/verify/one-chat-per-window.mjs
 *   VERIFY_SHOTS=<dir> also writes the screenshots; VERIFY_VIDEO=<dir> films it, paced for a person.
 *
 * WHAT IT PROVES, in the real app (real server, real React surface, real `present` CLI; only
 * `claude` is a stand-in):
 *   1. No tab row on top; a new chat (Cmd+T) is a new left row, and one chat is on screen.
 *   2. A row's click shows its chat; right click > "Open beside" puts it next to the shown one.
 *   3. Both present: ONE right panel, of the chat in use; the two chats stay readable. Clicking the
 *      other chat swaps the panel without moving the columns.
 *   4. "Stop side by side" gives the chat its own row's window back; nothing ends.
 *   5. Cmd+D opens a new chat beside. A terminal opens from the project's menu, as its own row.
 *   6. Rename names the chat; the row's close ends that chat only; Cmd+W shows the neighbour.
 *   7. A reload brings the same rows back; a terminal's left-over window never comes up empty.
 * FAILURE POLICY: collect, don't fail fast. Exit 0 iff all checks pass.
 */

import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(tmpdir(), 'dc-verify-one-chat-' + process.pid);
const HOME = join(SCRATCH, 'home');
const PROJ = join(SCRATCH, 'proj');
const CLI = join(REPO, 'dist', 'index.js');
const OWNER_KEY = 'verify-owner-key-0123456789abcdef0123456789abcdef';
// The desktop shell as the app's main window sees it: only the owner key (app-onay.mjs).
const SHELL = `window.__TAURI_INTERNALS__ = { invoke: async (cmd) => (cmd === 'owner_key' ? ${JSON.stringify(OWNER_KEY)} : null), transformCallback: () => 0, metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } } }; window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };`;

// ─── the scripted `claude` ────────────────────────────────────────────────────────────
const STANDIN = `#!${process.execPath}
const { readFileSync } = require('node:fs');
const { spawnSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ARGV = process.argv.slice(2);
const flagValue = (name) => { const i = ARGV.indexOf(name); return i < 0 ? null : ARGV[i + 1]; };
const SID = flagValue('--resume') || flagValue('--session-id') || randomUUID();

let seq = 0, busy = false;
const inbox = [];

async function tool(name, input, run) {
  const id = 'toolu_' + (++seq);
  out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } });
  const text = await run();
  out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text }] }] } });
}
function present(args) {
  const r = spawnSync(process.execPath, [${JSON.stringify(CLI)}, 'present', ...args], { cwd: process.cwd(), env: process.env, encoding: 'utf-8' });
  const text = (r.stdout || '') + (r.stderr || '');
  require('node:fs').appendFileSync(${JSON.stringify(join(SCRATCH, 'present.log'))}, JSON.stringify({ args, status: r.status, text, url: process.env.DREAMCONTEXT_WINDOW_URL || null, token: !!process.env.DREAMCONTEXT_WINDOW_TOKEN }) + '\\n');
  return text;
}
const say = (text) => out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } });

async function runTurn(prompt) {
  busy = true;
  out({ type: 'system', subtype: 'init', session_id: SID, model: 'claude-opus-5', cwd: process.cwd(), permissionMode: 'bypassPermissions', slash_commands: [] });
  const asked = { 'Show me the launch plan': ['plan.md', 'Launch plan'], 'Show me the checkout draft': ['checkout-draft.html', 'Checkout draft'] }[prompt];
  if (asked) {
    const [f, t] = asked;
    await tool('Bash', { command: 'dreamcontext present ' + f }, async () => present([f, '--title', t, '--as-is']));
    say('The ' + t.toLowerCase() + ' is open on the right.');
  } else {
    say('ANSWER:' + prompt);
  }
  out({ type: 'result', subtype: 'success', is_error: false, result: 'DONE', num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 10, output_tokens: 10 }, session_id: SID });
  busy = false;
  pump();
}

let buf = '';
process.stdin.on('data', (c) => {
  buf += c.toString('utf-8');
  let nl;
  while ((nl = buf.indexOf('\\n')) !== -1) {
    const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
    if (!line) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (o.type === 'control_request' && o.request && o.request.subtype === 'interrupt') {
      out({ type: 'control_response', response: { subtype: 'success', request_id: o.request_id, response: {} } });
      continue;
    }
    if (o.type !== 'user') continue;
    const content = (o.message && o.message.content) || [];
    const texts = (typeof content === 'string' ? [content] : content.filter((b) => b.type === 'text').map((b) => b.text));
    if (!texts.length) continue;
    inbox.push(texts[0].trim()); pump();
  }
});
let pumping = false;
async function pump() {
  if (pumping || busy) return;
  const next = inbox.shift();
  if (next === undefined) return;
  pumping = true;
  try { await runTurn(next); } finally { pumping = false; }
}
process.stdin.on('end', async () => { process.exit(0); });
`;

const CHECKOUT = `<!doctype html><html><head><meta charset="utf-8"><title>Checkout</title>
<style>body{margin:0;font:14px -apple-system,sans-serif;color:#111;background:#fff}header{display:flex;justify-content:space-between;padding:16px 22px;border-bottom:1px solid #eee;font-weight:700}
main{display:flex;gap:22px;padding:22px}.plans{flex:1}.plan{border:1px solid #ddd;border-radius:10px;padding:14px;margin:10px 0;display:flex;justify-content:space-between}.plan.on{border-color:#6d5cf6;background:#f5f3ff}
.card{width:220px;border:1px solid #eee;border-radius:10px;padding:14px;background:#fafafa}.in{border:1px solid #ddd;border-radius:6px;padding:8px;margin:6px 0 12px;color:#999}.btn{background:#6d5cf6;color:#fff;border-radius:8px;padding:10px;text-align:center;font-weight:700}</style></head>
<body><header><span>kitUP</span><span style="font-weight:400">Plans · Help</span></header><main><div class="plans"><h2 style="margin:0">Choose your plan</h2><div style="color:#666">Cancel any time. 7-day free trial.</div>
<div class="plan on"><b>Yearly</b><b>₺74.99/mo</b></div><div class="plan"><b>Monthly</b><b>₺149.99/mo</b></div></div>
<div class="card">Card number<div class="in">1234 5678 9012 3456</div>Name on card<div class="in">Full name</div><div class="btn">Start free trial</div></div></main></body></html>`;

const PLAN = '# Launch plan\n\nThe launch goes out in two steps.\n\n## This week\n\n- Finish the checkout page\n- Send the draft to three teachers\n- Collect their notes\n\n## Next week\n\n- Open it to everyone\n- Watch the first day together\n';

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
  });
}

function setupScratch() {
  rmSync(SCRATCH, { recursive: true, force: true });
  mkdirSync(join(HOME, '.dreamcontext'), { recursive: true });
  mkdirSync(join(HOME, '.local', 'bin'), { recursive: true });
  mkdirSync(join(PROJ, '_dream_context', 'state'), { recursive: true });
  writeFileSync(join(HOME, '.dreamcontext', '.secrets.json'), '{"github":{"token":"gho_fake_verify_token","login":"verify-user"}}');
  spawnSync('git', ['init', '-q'], { cwd: PROJ });
  writeFileSync(join(PROJ, '.mcp.json'), JSON.stringify({ mcpServers: { playwright: { type: 'stdio', command: 'npx', args: ['-y', '@playwright/mcp@latest'] } } }));
  writeFileSync(join(PROJ, 'checkout-draft.html'), CHECKOUT);
  writeFileSync(join(PROJ, 'plan.md'), PLAN);
  // The terminal draws as text: a headless Chromium paints its GPU canvas blank, and the check reads words.
  writeFileSync(join(HOME, '.dreamcontext', 'agent-ui.json'), JSON.stringify({ enabled: true, renderer: 'dom', chatView: true, screenMigrated: true }));

  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, STANDIN);
  chmodSync(bin, 0o755);
  const add = spawnSync(process.execPath, [CLI, 'vaults', 'add', 'proj', PROJ], { env: { ...process.env, HOME }, encoding: 'utf-8' });
  if (add.status !== 0) throw new Error(`vaults add failed: ${add.stderr || add.stdout}`);
}

async function startServer(port) {
  const PATH = ['/usr/bin', '/bin', '/usr/sbin', '/sbin', dirname(process.execPath)].join(':');
  const srv = spawn(process.execPath, [CLI, 'dashboard', '--no-open', '-p', String(port)], {
    cwd: PROJ, env: { ...process.env, HOME, PATH, DREAMCONTEXT_DESKTOP: '1', DREAMCONTEXT_OWNER_KEY_STDIN: '1' }, stdio: ['pipe', 'ignore', 'ignore'],
  });
  // The owner key, as the desktop shell hands it: the Browser tab's calls are the owner's own.
  srv.stdin.write(`${OWNER_KEY}\n`);
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try { const res = await fetch(`http://127.0.0.1:${port}/`); if (res.ok) return srv; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  srv.kill();
  throw new Error('dashboard server did not come up');
}



const { chromium } = await import(join(REPO, 'node_modules', 'playwright', 'index.mjs'));
const SHOTS = process.env.VERIFY_SHOTS;
const VIDEO = process.env.VERIFY_VIDEO;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
let failed = 0;
const check = (name, ok, seen = '') => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || seen === '' ? '' : `  saw ${JSON.stringify(seen)}`}`); };

setupScratch();
const port = await freePort();
const srv = await startServer(port);
const browser = await chromium.launch();
try {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: 'dark', ...(VIDEO ? { recordVideo: { dir: VIDEO, size: { width: 1440, height: 900 } } } : {}) });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(SHELL);
  if (VIDEO) await page.addInitScript(() => addEventListener('DOMContentLoaded', () => {
    const c = document.createElement('div');
    c.style.cssText = 'position:fixed;z-index:2147483647;width:18px;height:18px;margin:-9px;border-radius:50%;background:#fffa;border:2px solid #6d5cf6;pointer-events:none;left:-40px;top:0;transition:left .25s,top .25s';
    document.documentElement.append(c);
    addEventListener('mousemove', (e) => { c.style.left = `${e.clientX}px`; c.style.top = `${e.clientY}px`; }, true);
  }));
  const vis = (q) => page.locator(`${q}:visible`);
  const until = async (fn, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn().catch(() => false)) return true; await page.waitForTimeout(100); } return false; };
  const input = () => vis('.chat-cmp-input');
  const rows = () => page.evaluate(() => [...document.querySelectorAll('[data-testid="drawer-window-row"]')].filter((e) => e.offsetWidth)
    .map((e) => ({ name: e.querySelector('.ns-dr-t').textContent, sel: e.classList.contains('is-sel'), beside: !!e.dataset.beside, win: e.dataset.windowId, shell: !!e.querySelector('.ns-dr-shell') })));
  const row = (n) => vis('[data-testid="drawer-window-row"]').nth(n);
  const shown = () => input().count();
  const shot = async (n) => { if (VIDEO) await page.waitForTimeout(1800); if (!SHOTS) return; await page.mouse.move(720, 896); await page.waitForTimeout(500); await page.screenshot({ path: join(SHOTS, `${n}.png`) }); };
  const send = async (k, text) => { const i = input().nth(k); await i.click(); await i.fill(text); await page.keyboard.press('Enter'); };
  const panels = () => page.evaluate(() => [...document.querySelectorAll('[data-testid="super-page-panel"]')].filter((e) => e.offsetWidth && getComputedStyle(e).visibility !== 'hidden').map((e) => { const r = e.getBoundingClientRect(); return { x: Math.round(r.x), w: Math.round(r.width), text: e.innerText.slice(0, 80) }; }));
  const composers = () => page.evaluate(() => [...document.querySelectorAll('.chat-cmp-input')].filter((e) => e.offsetWidth).map((e) => { const r = e.getBoundingClientRect(); return { x: Math.round(r.x), w: Math.round(r.width) }; }));
  const focused = () => page.evaluate(() => { const ps = [...document.querySelectorAll('.agent-pane')].filter((e) => e.offsetWidth); return ps.map((p) => ({ on: p.className, x: Math.round(p.getBoundingClientRect().x), focus: p.contains(document.activeElement) })); });
  const rename = async (n, name) => { await row(n).focus(); await page.keyboard.press('F2'); await page.locator('[data-testid="drawer-window-rename"]').fill(name); await page.keyboard.press('Enter'); };

  await page.goto(`http://127.0.0.1:${port}/?vault=proj`, { waitUntil: 'domcontentloaded' });
  await page.evaluate(() => { document.documentElement.setAttribute('data-theme', 'dark'); });
  await page.waitForTimeout(2500);
  for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(150); }
  if (!(await page.locator('.agent-surface.expanded').count())) for (const q of ['.agent-fab', '.agent-overlay-head', '.agent-surface']) {
    const el = page.locator(q).first();
    if (await el.count()) { await el.click({ force: true }).catch(() => {}); await page.waitForTimeout(1000); }
    if (await page.locator('.agent-surface.expanded').count()) break;
  }
  if (!(await shown())) await page.getByRole('button', { name: /Start chat/ }).click().catch(() => {});
  check('a chat is open', await until(async () => (await shown()) === 1));
  // The start screen is not a chat yet: its row comes with the first message.
  check('the start screen has no row', (await rows()).length === 0, await rows());
  const bar = await page.evaluate(() => ({ tabs: [...document.querySelectorAll('.agent-overlay-tabs [role="tab"], .agent-tab')].filter((e) => e.offsetWidth).length, plus: [...document.querySelectorAll('.agent-new-split')].filter((e) => e.offsetWidth).length }));
  check('no tab row on top', bar.tabs <= 1 && bar.plus === 0, bar);

  const t0 = Date.now();
  await send(0, 'Show me the launch plan');
  check('the first message brings its row', await until(async () => (await rows()).length === 1), await rows());
  console.log(`      (row on screen ${Date.now() - t0} ms after the send began)`);
  check('the first chat presents', await until(async () => (await panels()).length === 1));
  await rename(0, 'Launch plan');
  check('rename names the chat', await until(async () => (await rows())[0]?.name === 'Launch plan'), await rows());
  await shot('1-one');

  await input().first().click();
  await page.keyboard.press('Meta+t');
  check('Cmd+T: a second row, one chat on screen', await until(async () => (await rows()).length === 2 && (await shown()) === 1), await rows());
  const r2 = await rows();
  check('the new chat is the selected row, in its own window', r2[1]?.sel && !r2[0]?.sel && r2[0]?.win !== r2[1]?.win, r2);
  check('and ready to type', await until(async () => (await focused())[0]?.focus, 4000), await focused());
  await rename(1, 'Checkout page');
  await send(0, 'Show me the checkout draft');
  check('the second chat presents', await until(async () => (await panels()).some((p) => /Checkout/.test(p.text))), await panels());

  await row(0).click();
  check('a row click shows its chat', await until(async () => { const r = await rows(); return r[0].sel && !r[1].sel && (await shown()) === 1; }), await rows());

  await row(1).click({ button: 'right' });
  await shot('2-menu');
  await page.locator('[data-testid="drawer-window-beside-item"]').click();
  check('Open beside: two chats on screen, both rows lit', await until(async () => (await shown()) === 2 && (await rows()).every((r) => r.sel && r.beside)), await rows());
  await page.waitForTimeout(800);
  const c0 = await composers(); const p0 = await panels();
  check('ONE right panel', p0.length === 1, p0);
  check('both chats keep a readable width', c0.length === 2 && c0.every((c) => c.w >= 230), c0);
  check('the panel stands right of both chats', p0[0] && c0.every((c) => c.x + c.w <= p0[0].x + 1), { c0, p0 });
  const bars = await page.evaluate(() => [...document.querySelectorAll('.chat-cmp-toolbar')].filter((e) => e.offsetWidth).map((bar) => {
    const b = [...bar.querySelectorAll('button')].filter((e) => e.offsetWidth).map((e) => ({ n: e.getAttribute('aria-label') || e.title || e.textContent, r: e.getBoundingClientRect() })).sort((x, y) => x.r.x - y.r.x);
    return b.flatMap((x, i) => (i && b[i - 1].r.right > x.r.x + 1 ? [`${b[i - 1].n} over ${x.n}`] : []));
  }));
  check('no button of the message box stands over another', bars.length === 2 && bars.flat().length === 0, bars);
  await shot('3-beside');
  const was = p0[0]?.text;
  await input().nth(/Checkout/.test(was ?? '') ? 0 : 1).click();
  check('the panel follows the chat in use', await until(async () => { const p = await panels(); return p.length === 1 && p[0].text !== was; }, 6000), await panels());
  check('the columns did not move', JSON.stringify(await composers()) === JSON.stringify(c0), await composers());

  await vis('[data-testid="pane-stand-alone"]').last().click();
  check('Stop side by side: one chat, both rows still there', await until(async () => (await shown()) === 1 && (await rows()).length === 2 && !(await rows()).some((r) => r.beside)), await rows());

  await input().first().click();
  await page.keyboard.press('Meta+d');
  check('Cmd+D opens a new chat beside', await until(async () => (await shown()) === 2 && (await rows()).length === 3), await rows());
  check('the new chat beside is the one in use, ready to type', await until(async () => { const f = await focused(); return f.length === 2 && / active/.test(f[1].on) && f[1].focus; }, 4000), await focused());
  await rename((await rows()).findIndex((x) => /^Chat \d/.test(x.name)), 'Third');
  await until(async () => (await rows()).some((x) => x.name === 'Third'));
  await shot('5-new-beside');
  await input().last().click();
  const f0 = await focused();
  await page.keyboard.press('Meta+w');
  check('Cmd+W ends that one only', await until(async () => (await shown()) === 1 && (await rows()).map((x) => x.name).join() === 'Launch plan,Checkout page'), { rows: await rows(), f0 });

  await vis('[data-testid="drawer-project-row"]').first().click({ button: 'right' });
  await page.locator('[data-testid="drawer-project-terminal"]').click();
  check('New terminal: its own row, marked', await until(async () => (await rows()).some((r) => r.shell && r.sel)), await rows());
  await page.waitForTimeout(1200);
  await page.keyboard.type('echo hello');
  await page.keyboard.press('Enter');
  check('the terminal takes what he types', await until(async () => (await page.evaluate(() => [...document.querySelectorAll('.xterm-rows')].filter((e) => e.offsetWidth).map((e) => e.innerText).join())).split('hello').length > 2, 5000), await page.evaluate(() => [...document.querySelectorAll('.xterm')].map((e) => [e.offsetWidth, e.className, (e.innerText || '').slice(0, 200), document.activeElement?.className])));
  await shot('4-terminal');
  // Output still counts as work for a moment, and closing a row at work asks first.
  await page.waitForTimeout(6000);
  const at = (await rows()).findIndex((r) => r.shell);
  await row(at).hover();
  await vis('[data-testid="drawer-window-close"]').nth(at).click();
  check('the row\'s close ends it, a neighbour is shown', await until(async () => { const r = await rows(); return r.length === 2 && r.filter((x) => x.sel).length === 1 && (await shown()) === 1; }), await rows());

  const before = (await rows()).map((r) => r.name);
  await page.waitForTimeout(1500);
  await page.reload({ waitUntil: 'domcontentloaded' });
  check('a reload brings the same rows back', await until(async () => JSON.stringify((await rows()).map((r) => r.name)) === JSON.stringify(before), 20000), { before, after: await rows() });

  // A terminal is never kept: its window comes back empty between the two chats, and must not come up.
  await row(0).click();
  await until(async () => (await rows())[0].sel);
  await vis('[data-testid="drawer-project-row"]').first().click({ button: 'right' });
  await page.locator('[data-testid="drawer-project-terminal"]').click();
  check('a terminal between the two chats', await until(async () => (await rows()).map((r) => r.shell).join() === 'false,true,false'), await rows());
  await row(0).click();
  await page.waitForTimeout(1500);
  await page.reload({ waitUntil: 'domcontentloaded' });
  check('after a restart the two chats are there, one on screen', await until(async () => (await rows()).length === 2 && (await rows()).filter((r) => r.sel).length === 1 && (await vis('.agent-pane').count()) === 1, 20000), await rows());
  await row(0).click();
  await until(async () => (await rows())[0].sel);
  await page.waitForTimeout(1500);
  await page.keyboard.press('Meta+w');
  check('Cmd+W on the first shows the other chat, not an empty window', await until(async () => { const r = await rows(); return r.length === 1 && r[0].name === 'Checkout page' && r[0].sel && (await vis('.agent-pane').count()) === 1; }), { rows: await rows(), panes: await vis('.agent-pane').count() });
  check('no page error', errors.length === 0, errors);
} catch (e) {
  check('the run reached its end', false, String(e.message).slice(0, 400));
  if (SHOTS) await browser.contexts()[0]?.pages()[0]?.screenshot({ path: join(SHOTS, 'stopped.png') }).catch(() => {});
} finally {
  for (const c of browser.contexts()) await c.close(); // the film is whole only then
  await browser.close();
  srv.kill();
  rmSync(SCRATCH, { recursive: true, force: true });
}
console.log(failed ? `${failed} FAILED` : 'ALL PASS');
process.exit(failed ? 1 : 0);
