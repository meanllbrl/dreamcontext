#!/usr/bin/env node
/**
 * The phone's screen edges (owner, 2026-12-05): the composer and the tab bar sit on the real
 * bottom safe area, the find bar fits the column under the header, and a tap on the transcript
 * puts the keyboard away.
 *
 *   npm run build && node scripts/verify/phone-chat-edges.mjs
 *
 * Real dashboard server (scratch HOME, a scripted `claude`), Chromium as a 390x844 touch phone
 * with a 34px bottom safe area. It CANNOT reproduce the iOS Home Screen shortfall; `DC_SHORT=62`
 * only draws it for a "before" picture of an older build (`DC_CLI`, `DC_SHOTS`).
 */

import { spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import { chmodSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { drawerShown, newChat, openDrawer, submit } from './lib/phone-shell.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(realpathSync(tmpdir()), 'dreamcontext-verify-phone-chat-edges');
const HOME = join(SCRATCH, 'home');
const PROJ = join(SCRATCH, 'proj');
const SHOTS = process.env.DC_SHOTS || join(REPO, 'tmp', 'verify-phone-chat-edges');
const CLI = process.env.DC_CLI || join(REPO, 'dist', 'index.js');
const SHORT = Number(process.env.DC_SHORT || 0);

const STANDIN = `#!${process.execPath}
const crypto = require('node:crypto');
const argv = process.argv.slice(2);
if (!argv.includes('stream-json')) { process.stdout.write('{}\\n'); process.exit(0); }
const at = (f) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : ''; };
const sid = at('--session-id') || at('--resume') || crypto.randomUUID();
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
    const text = Array.from({ length: 14 }, (_, i) => 'Paragraph ' + (i + 1) + ' of a long answer about the invoice export.').join('\\n\\n') + '\\n\\n[Docs](https://example.com) All tests pass.';
    out({ type: 'assistant', message: { id: 'msg_' + crypto.randomUUID(), role: 'assistant', content: [{ type: 'text', text }] } });
    out({ type: 'result', subtype: 'success', is_error: false, result: 'done', num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1 }, session_id: sid });
  }
});
process.stdin.on('end', () => process.exit(0));
`;

const fails = [];
let passed = 0;
const check = (label, cond, detail = '') => {
  if (cond) { passed++; console.log(`  ✓ ${label}`); }
  else { fails.push(label); console.log(`  ✗ ${label} ${detail}`); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { if (await fn()) return true; } catch { /* retry */ } await sleep(150); }
  return false;
}
const cli = (args) => spawnSync(process.execPath, [CLI, ...args], { cwd: PROJ, env: { ...process.env, HOME }, encoding: 'utf-8' });

function setupScratch() {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(HOME, '.local', 'bin'), PROJ, SHOTS]) mkdirSync(d, { recursive: true });
  spawnSync('git', ['init', '-q'], { cwd: PROJ });
  mkdirSync(join(HOME, '.claude', 'projects', PROJ.replace(/[^a-zA-Z0-9]/g, '-')), { recursive: true });
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, STANDIN);
  chmodSync(bin, 0o755);
  cli(['init', '-y', '--name', 'proj', '--description', 'A scratch project for the phone edges check']);
  const r = cli(['vaults', 'add', 'proj', PROJ]);
  if (r.status !== 0) throw new Error(`vaults add: ${r.stderr || r.stdout}`);
}

const freePort = () => new Promise((resolve, reject) => {
  const srv = net.createServer();
  srv.on('error', reject);
  srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
});

async function startServer(port) {
  const PATH = ['/usr/bin', '/bin', '/usr/sbin', '/sbin', dirname(process.execPath), join(HOME, '.local', 'bin')].join(':');
  const srv = spawn(process.execPath, [CLI, 'dashboard', '--no-open', '-p', String(port)], {
    cwd: PROJ, env: { ...process.env, HOME, PATH, DREAMCONTEXT_DESKTOP: '1' }, stdio: 'ignore',
  });
  if (await until(async () => (await fetch(`http://127.0.0.1:${port}/`)).ok, 30000)) return srv;
  srv.kill();
  throw new Error('dashboard server did not come up');
}

/** How far the lowest edge of `selector`'s visible match sits above the screen's bottom. */
const gapUnder = (page, selector) => page.evaluate((s) => {
  const e = [...document.querySelectorAll(s)].find((x) => x.getBoundingClientRect().height > 0);
  return e ? Math.round(innerHeight - e.getBoundingClientRect().bottom) : null;
}, selector);

async function shoot(page, name) {
  for (const theme of ['dark', 'light']) {
    await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
    await page.waitForTimeout(250);
    await page.screenshot({ path: join(SHOTS, `${name}-${theme}.png`) });
  }
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
}

let server = null;
let browser = null;
try {
  const { chromium, devices } = await import('@playwright/test');
  setupScratch();
  const port = await freePort();
  server = await startServer(port);
  browser = await chromium.launch();
  const ctx = await browser.newContext({ ...devices['iPhone 13'], viewport: { width: 390, height: 844 }, deviceScaleFactor: 3 });
  await ctx.addInitScript((short) => {
    document.addEventListener('readystatechange', () => {
      if (document.readyState !== 'interactive' || document.querySelector('meta[name="dreamcontext-surface"]')) return;
      const m = document.createElement('meta'); m.name = 'dreamcontext-surface'; m.content = 'mac'; document.head.appendChild(m);
      if (!short) return;
      const st = document.createElement('style');
      st.textContent = `body[data-phone] .window-chrome{height:calc(100vh - ${short}px)!important}body[data-phone-glass] .pg-home-host{bottom:${short}px!important}`;
      document.head.appendChild(st);
    });
  }, SHORT);
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { bottom: 34, bottomMax: 34 } });
  await page.goto(`http://127.0.0.1:${port}/?vault=proj`, { waitUntil: 'domcontentloaded' });
  await until(() => drawerShown(page), 25000);
  await page.waitForTimeout(3000);
  for (let i = 0; i < 3; i++) { const x = page.locator('.announcements-modal-close'); if (!(await x.count())) break; await x.first().click().catch(() => {}); await page.waitForTimeout(300); }

  await newChat(page, 'proj');
  const input = page.locator('.chat-cmp-input:visible').first();
  check('a chat opens', await until(async () => (await input.count()) > 0));
  await input.tap(); await input.fill('Where is the invoice export?'); await submit(page);
  check('the answer arrived', await until(async () => (await page.locator('.chat-scroll:visible').innerText()).includes('All tests pass'), 30000));
  await page.evaluate(() => document.activeElement?.blur?.());
  await page.waitForTimeout(1500);
  const cmpGap = await gapUnder(page, '.chat-cmp-card');
  check(`composer sits on the safe area (${cmpGap}px under it, 34 + 8)`, cmpGap !== null && Math.abs(cmpGap - 42) <= 2);
  await shoot(page, 'chat');

  const focused = () => page.evaluate(() => document.activeElement?.classList?.contains('chat-cmp-input') ?? false);
  await input.tap();
  await input.fill('half a thought');
  check('the field holds the focus', await focused());
  await page.locator('.chat-scroll:visible .chat-msg-assistant-body p').last().tap();
  await page.waitForTimeout(400);
  check('a tap on the transcript puts the keyboard away', !(await focused()));
  check('the draft stays', (await input.inputValue()) === 'half a thought');
  await input.fill('');

  await page.locator('[data-testid="pg-nav-header"] .pg-glass-btn:visible').last().click();
  const find = page.locator('.chat-find:visible');
  check('the search button opens the find bar', await until(async () => (await find.count()) > 0));
  await page.locator('.chat-find-input').fill('invoice');
  await page.waitForTimeout(600);
  const fit = () => page.evaluate(() => {
    const r = (s) => document.querySelector(s)?.getBoundingClientRect();
    const bar = r('.chat-find'); const head = r('[data-testid="pg-nav-header"]'); const field = r('.chat-find-input'); const sc = r('.chat-scroll');
    return { left: bar.left, right: bar.right, top: bar.top, bottom: bar.bottom, field: field.width, head: head.bottom, scroll: sc.top };
  });
  let f = await fit();
  check('the find bar fits the width, its field usable', f.left >= 0 && f.right <= 390 && f.field >= 96, JSON.stringify(f));
  check('it sits under the header and above the transcript', f.top >= f.head - 1 && f.bottom <= f.scroll + 1, JSON.stringify(f));
  await shoot(page, 'search');
  // The "earlier messages" button needs hundreds of rows: its layout is measured with a stand-in.
  await page.evaluate(() => {
    const b = document.createElement('button'); b.className = 'chat-find-more'; b.textContent = 'Also search 394 earlier';
    document.querySelector('.chat-find').appendChild(b);
  });
  f = await fit();
  check('with "Also search earlier" it still fits', f.left >= 0 && f.right <= 390 && f.bottom <= f.scroll + 1, JSON.stringify(f));
  await shoot(page, 'search-earlier');
  await page.locator('.chat-find-btn[aria-label="Close find"]').click();

  await openDrawer(page);
  await page.waitForTimeout(1200);
  const barGap = await gapUnder(page, '.pg-tab-bar-cap');
  check(`chats list: tab bar on the safe area (${barGap}px under it, 34 + 8)`, barGap !== null && Math.abs(barGap - 42) <= 2);
  await shoot(page, 'list');
  await page.getByTestId('pg-tab-apps').click();
  await page.waitForTimeout(1200);
  const appsGap = await gapUnder(page, '.pg-tab-bar-cap');
  check(`apps: tab bar on the safe area (${appsGap}px under it)`, appsGap !== null && Math.abs(appsGap - 42) <= 2);
  await shoot(page, 'apps');
} catch (e) {
  check(`the run finished: ${e?.message ?? e}`, false);
} finally {
  await browser?.close().catch(() => {});
  server?.kill();
}
console.log(`\n${passed} passed, ${fails.length} failed`);
process.exit(fails.length ? 1 : 0);
