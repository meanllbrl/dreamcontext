#!/usr/bin/env node
/**
 * The Terminal button opens a TAB in the right panel, never a window (owner 3 Dec, task
 * terminal-sekme).
 *
 *   node scripts/verify/panel-terminal-tab.mjs [--cli <dist/index.js>] [--out <dir>] [--prefix result]
 *
 * Real dashboard server from a built dist as the desktop app (DREAMCONTEXT_DESKTOP=1, so the PTY
 * is real), scratch HOME, a stand-in `claude`. Two runs on one scratch project:
 *   1. The main Super: the terminal button beside the globe opens a Terminal tab in the panel, a
 *      real shell answers in it, the Super page stays (no panes, no stored "Window"); the globe
 *      and back switch to the SAME tab; the button again opens no second one.
 *   2. A normal chat: the terminal button in the composer opens the panel with a Terminal tab.
 * Screenshots at 1440 wide, dark, 2.5x (the owner's screen): <prefix>-<n>.png.
 */
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, createWriteStream, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { applyTheme, cleanEnv, freePort, reporter, superStandin, toMainStage, until } from './lib/super-scratch.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const { values } = parseArgs({
  options: {
    cli: { type: 'string', default: join(REPO, 'dist', 'index.js') },
    out: { type: 'string', default: join(REPO, 'tmp', 'panel-terminal-tab') },
    prefix: { type: 'string', default: 'result' },
  },
});
const CLI = resolve(values.cli);
const OUT = resolve(values.out);
const SCRATCH = join(tmpdir(), `dreamcontext-verify-panel-terminal-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const VAULT = 'lumen';
const PROJ = join(SCRATCH, VAULT);
const REPORTS = join(SCRATCH, 'reports.ndjson');
const env = () => cleanEnv(HOME);
const { ok, summary, result } = reporter();
const KEY = 'verifyOwnerKey_0123456789abcdefghijklmnopqrstuv';
const SHELL = `window.__TAURI_INTERNALS__ = { invoke: async (cmd) => (cmd === 'owner_key' ? ${JSON.stringify(KEY)} : cmd === 'confirm_dialog' ? true : null), transformCallback: () => 0, metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } } }; window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };`;
const VIEW = { width: 1440, height: 935 };

function writeSettings(superAgent) {
  writeFileSync(join(HOME, '.dreamcontext', 'agent-ui.json'), `${JSON.stringify({
    enabled: true, restoreTabs: false, defaultAgent: 'claude', autoTitle: false, hotkey: 'Ctrl+A', renderer: 'dom',
    chatView: true, screenMigrated: true, chatPermissionMode: 'auto', chatDefaultModel: '', chatDefaultEffort: '', lightMode: 'off', superAgent,
  }, null, 2)}\n`);
}

async function startServer(port, tag) {
  const PATH = [join(HOME, '.local', 'bin'), '/usr/bin', '/bin', '/usr/sbin', '/sbin', dirname(process.execPath)].join(':');
  const srv = spawn(process.execPath, [CLI, 'dashboard', '--no-open', '-p', String(port)], {
    cwd: PROJ, env: { ...env(), PATH, SHELL: '/bin/zsh', DREAMCONTEXT_DESKTOP: '1', DREAMCONTEXT_OWNER_KEY_STDIN: '1' }, stdio: ['pipe', 'pipe', 'pipe'],
  });
  srv.stdin.write(`${KEY}\n`);
  const log = createWriteStream(join(SCRATCH, `server-${tag}.log`));
  srv.stdout.pipe(log); srv.stderr.pipe(log);
  for (const end = Date.now() + 30_000; Date.now() < end;) {
    try { if ((await fetch(`http://127.0.0.1:${port}/`)).ok) return srv; } catch { /* not up */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  srv.kill();
  throw new Error('dashboard server did not come up');
}

function setup() {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(PROJ, '_dream_context', 'state'), OUT]) mkdirSync(d, { recursive: true });
  writeSettings(true);
  spawnSync('git', ['-C', PROJ, 'init', '-q'], { encoding: 'utf-8' });
  mkdirSync(join(HOME, '.local', 'bin'), { recursive: true });
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, superStandin({ reports: REPORTS, cli: CLI, main: "return 'Tamam.';" }));
  chmodSync(bin, 0o755);
  const r = spawnSync(process.execPath, [CLI, 'vaults', 'add', VAULT, PROJ], { env: env(), encoding: 'utf-8' });
  if (r.status !== 0) throw new Error(`vaults add failed: ${r.stderr || r.stdout}`);
}

let n = 0;
async function shot(page, label, clip) {
  n += 1;
  await page.mouse.move(5, 5);
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(OUT, `${values.prefix}-${n}.png`), ...(clip ? { clip } : {}) });
  console.log(`  shot ${values.prefix}-${n}.png ${label}`);
}

const termText = (page) => page.locator('[data-testid="super-page-terminal-body"]:visible .xterm-rows').first().innerText().catch(() => '');

async function openPage(browser, port) {
  const base = `http://127.0.0.1:${port}`;
  const context = await browser.newContext({ viewport: VIEW, deviceScaleFactor: 2.5 });
  await markAnnouncementsSeen(context, base);
  await context.addInitScript(SHELL);
  const page = await context.newPage();
  page.on('pageerror', (e) => console.log(`  [page error] ${String(e).slice(0, 200)}`));
  page.on('console', (m) => { if (m.type() === 'error') console.log(`  [console error] ${m.text().slice(0, 200)}`); });
  await page.goto(`${base}/?vault=${VAULT}`, { waitUntil: 'domcontentloaded' });
  await applyTheme(page, 'dark');
  await page.waitForTimeout(2500);
  for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(100); }
  return { context, page };
}

async function typeInTerminal(page, line) {
  await page.locator('[data-testid="super-page-terminal-body"]:visible').first().click(); await page.waitForTimeout(6000);
  await page.keyboard.type(line);
  await page.keyboard.press('Enter');
}

async function superRun(browser) {
  console.log('── 1. the main Super');
  const port = await freePort();
  const srv = await startServer(port, 'super');
  try {
    const { context, page } = await openPage(browser, port);
    ok('main Super opens', await toMainStage(page));
    const btn = page.locator('[data-testid="super-page-tabs-terminal"]:visible');
    ok('a Terminal button sits beside the globe', (await btn.count()) === 1);
    await btn.click();
    const tab = page.locator('[data-testid="super-page-tab-terminal"]:visible');
    ok('the button opens a Terminal TAB in the panel', await until(page, async () => (await tab.count()) === 1 && (await tab.getAttribute('aria-selected')) === 'true', 10000));
    ok('…with a live shell in the panel body', await until(page, async () => (await page.locator('[data-testid="super-page-terminal-body"]:visible .xterm').count()) === 1, 15000));
    await page.waitForTimeout(1500);
    await typeInTerminal(page, 'echo "terminal-sekme $((40+2))"');
    ok('…and the shell answers in it', await until(page, async () => /terminal-sekme 42/.test(await termText(page)), 15000), await termText(page));
    ok('the Super page stays: no panes view, no chat window', (await page.locator('[data-testid="super-surface"]:visible').count()) === 1 && (await page.locator('.agent-pane-term:visible').count()) === 1);
    // The old path put the shell in a pane of the project's chat window: the sidebar then drew a
    // "Window" row under the project. None now.
    await page.waitForTimeout(800);
    ok('no "Window" row appears in the sidebar', (await page.locator('.ns-dr-win:visible').count()) === 0,
      await page.locator('.ns-dr-win:visible').allInnerTexts().then((x) => x.join(' | ')).catch(() => ''));
    await shot(page, '1440 dark: Super, Terminal tab in the panel');
    const row = await page.locator('[data-testid="super-page-tabs"]:visible').boundingBox();
    if (row) await shot(page, '1440 dark: the panel tab row (ref-2 crop)', { x: row.x, y: Math.max(0, row.y - 4), width: row.width, height: row.height + 60 });

    await page.locator('[data-testid="super-page-tabs-browser"]:visible').click();
    ok('the globe shows the Browser tab (the terminal steps back, stays in the row)', await until(page, async () => (await page.locator('[data-testid="super-page-tab-browser"]:visible').getAttribute('aria-selected')) === 'true' && (await tab.getAttribute('aria-selected')) === 'false', 8000));
    await btn.click();
    ok('the button again switches to the SAME Terminal tab (one tab, never two)', await until(page, async () => (await tab.count()) === 1 && (await tab.getAttribute('aria-selected')) === 'true', 8000));
    ok('…with its shell kept (the earlier output is still there)', await until(page, async () => /terminal-sekme 42/.test(await termText(page)), 8000));
    // ⌘W in the shown terminal closes the Terminal tab (review r1), nothing behind it.
    await page.locator('[data-testid="super-page-terminal-body"]:visible').first().click();
    await page.keyboard.press('Meta+w');
    ok('⌘W in the Terminal tab closes that tab', await until(page, async () => (await tab.count()) === 0, 8000));
    await btn.click();
    ok('the button opens a fresh one after', await until(page, async () => (await tab.count()) === 1, 10000));
    await page.locator('[data-testid="super-page-tab-today"]:visible').click();
    await page.waitForTimeout(400);
    // In a crowded row an unselected tab is its glyph with no ✕ (Chrome tabs): select it first.
    if (!(await page.locator('[data-testid="super-page-tab-terminal-close"]:visible').count())) await tab.click();
    await page.locator('[data-testid="super-page-tab-terminal-close"]:visible').click();
    ok('its ✕ closes the tab, Today shows', await until(page, async () => (await tab.count()) === 0 && (await page.locator('[data-testid="super-page-tab-today"]:visible').getAttribute('aria-selected')) === 'true', 8000));
    await context.close();
  } finally {
    srv.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 1200));
  }
}

async function chatRun(browser) {
  console.log('── 2. a normal chat');
  const port = await freePort();
  const srv = await startServer(port, 'chat');
  try {
    const { context, page } = await openPage(browser, port);
    const vis = (sel) => page.locator(`${sel}:visible`);
    // The project's "+" in the sidebar: a new Claude window with a normal chat (not the Super).
    await page.locator('[data-testid="drawer-project-add"]').first().click({ force: true });
    ok('a normal chat opens (the Super page is gone)', await until(page, async () => (await vis('.chat-cmp-input').count()) > 0 && (await vis('[data-testid="super-surface"]').count()) === 0, 20000));
    await page.waitForTimeout(1500);
    ok('no panel before the button', (await vis('[data-testid="super-page-panel"]').count()) === 0);
    const btn = vis('[data-testid="chat-cmp-terminal"]');
    ok('the composer has a Terminal button beside the globe', (await btn.count()) === 1);
    await btn.first().click();
    ok('it opens the panel with a Terminal TAB', await until(page, async () => (await vis('[data-testid="super-page-tab-terminal"]').count()) === 1 && (await vis('[data-testid="super-page-tab-terminal"]').getAttribute('aria-selected')) === 'true', 10000));
    ok('…with a live shell in it', await until(page, async () => (await vis('[data-testid="super-page-terminal-body"] .xterm').count()) === 1, 15000));
    await page.waitForTimeout(1500);
    await typeInTerminal(page, 'echo "sohbet $((40+2))"');
    ok('…and the shell answers', await until(page, async () => /sohbet 42/.test(await termText(page)), 15000), await termText(page));
    ok('no second pane opened (the chat stays the only pane)', (await vis('.chat-pane').count()) === 1, String(await vis('.chat-pane').count()));
    await shot(page, '1440 dark: normal chat, Terminal tab in the panel');
    await btn.first().click();
    await page.waitForTimeout(500);
    ok('the button again keeps one Terminal tab', (await vis('[data-testid="super-page-tab-terminal"]').count()) === 1);
    await context.close();
  } finally {
    srv.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 1200));
  }
}

async function main() {
  if (!existsSync(CLI)) throw new Error('run `npm run build` first');
  let browser = null;
  try {
    setup();
    const pw = await import('playwright');
    browser = await pw.chromium.launch();
    await superRun(browser);
    await chatRun(browser);
  } finally {
    await browser?.close().catch(() => {});
    rmSync(SCRATCH, { recursive: true, force: true });
  }
}

main().then(() => { console.log(summary()); process.exit(result.fails.length ? 1 : 0); }, (err) => { console.error(err); process.exit(1); });
