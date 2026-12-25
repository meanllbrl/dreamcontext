#!/usr/bin/env node
/**
 * Panel browser: tabs and the Smooth switch, pictured (task panel-tarayici-akici).
 *
 *   node scripts/verify/panel-browser-tabs-shot.mjs [--cli <dist/index.js>] [--out <dir>] [--prefix result] [--url <video page>]
 *
 * Real dashboard server from a built dist (scratch HOME, stand-in `claude` as the Super), the
 * main Super's panel Browser tab opened with the globe, a video page loaded. With a build that
 * has tabs: a second tab is opened, the first shown again and Smooth turned on. Screenshots at
 * 1280x832 (the owner's screen): <prefix>-<n>.png. `--cli` of an older build gives the before
 * pictures (its checks of tabs and Smooth are skipped). Needs Google Chrome and the network.
 */
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, createWriteStream, mkdirSync, rmSync, writeFileSync } from 'node:fs';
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
    out: { type: 'string', default: join(REPO, 'tmp', 'panel-browser-tabs') },
    prefix: { type: 'string', default: 'result' },
    url: { type: 'string', default: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ' },
  },
});
const CLI = resolve(values.cli);
const OUT = resolve(values.out);
const SCRATCH = join(tmpdir(), `dreamcontext-verify-panel-tabs-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const VAULT = 'lumen';
const PROJ = join(SCRATCH, VAULT);
const REPORTS = join(SCRATCH, 'reports.ndjson');
const env = () => cleanEnv(HOME);
const { ok, summary, result } = reporter();
const KEY = 'verifyOwnerKey_0123456789abcdefghijklmnopqrstuv';
const SHELL = `window.__TAURI_INTERNALS__ = { invoke: async (cmd) => (cmd === 'owner_key' ? ${JSON.stringify(KEY)} : cmd === 'confirm_dialog' ? true : null), transformCallback: () => 0, metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } } }; window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };`;

async function startServer(port) {
  const PATH = [join(HOME, '.local', 'bin'), '/usr/bin', '/bin', '/usr/sbin', '/sbin', dirname(process.execPath)].join(':');
  const srv = spawn(process.execPath, [CLI, 'dashboard', '--no-open', '-p', String(port)], { cwd: PROJ, env: { ...env(), PATH, DREAMCONTEXT_OWNER_KEY_STDIN: '1' }, stdio: ['pipe', 'pipe', 'pipe'] });
  srv.stdin.write(`${KEY}\n`);
  const log = createWriteStream(join(SCRATCH, 'server.log'));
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
  writeFileSync(join(HOME, '.dreamcontext', 'agent-ui.json'), `${JSON.stringify({
    enabled: true, restoreTabs: true, defaultAgent: 'claude', autoTitle: false, hotkey: 'Ctrl+A', renderer: 'dom',
    chatView: true, screenMigrated: true, chatPermissionMode: 'auto', chatDefaultModel: '', chatDefaultEffort: '', lightMode: 'off', superAgent: true,
  }, null, 2)}\n`);
  spawnSync('git', ['-C', PROJ, 'init', '-q'], { encoding: 'utf-8' });
  mkdirSync(join(HOME, '.local', 'bin'), { recursive: true });
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, superStandin({ reports: REPORTS, cli: CLI, main: "return 'Tamam.';" }));
  chmodSync(bin, 0o755);
  const r = spawnSync(process.execPath, [CLI, 'vaults', 'add', VAULT, PROJ], { env: env(), encoding: 'utf-8' });
  if (r.status !== 0) throw new Error(`vaults add failed: ${r.stderr || r.stdout}`);
}

let n = 0;
async function shot(page, label) {
  n += 1;
  await page.mouse.move(5, 5);
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(OUT, `${values.prefix}-${n}.png`) });
  console.log(`  shot ${values.prefix}-${n}.png ${label}`);
}

async function main() {
  let srv = null;
  let browser = null;
  try {
    setup();
    const port = await freePort();
    srv = await startServer(port);
    const base = `http://127.0.0.1:${port}`;
    const pw = await import('playwright');
    browser = await pw.chromium.launch();
    const context = await browser.newContext({ viewport: { width: 1280, height: 832 } });
    await markAnnouncementsSeen(context, base);
    await context.addInitScript(SHELL);
    const page = await context.newPage();
    await page.goto(`${base}/?vault=${VAULT}`, { waitUntil: 'domcontentloaded' });
    await applyTheme(page, 'light');
    await page.waitForTimeout(2500);
    for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(100); }
    ok('main Super opens', await toMainStage(page));

    await page.locator('[data-testid="super-page-tabs-browser"]').click();
    await page.waitForTimeout(600);
    ok('the globe opens the Browser tab', (await page.locator('[data-testid="super-page-tab-browser"]').count()) === 1);
    await page.locator('[data-testid="panel-browser-address"]').fill(values.url);
    await page.keyboard.press('Enter');
    const picture = page.locator('.panel-browser-picture');
    ok('the video page picture appears', await until(page, async () => (await picture.count()) === 1 && (await picture.evaluate((i) => !!i.dataset.frame)), 60000));
    await page.waitForTimeout(6000); // the page settles (thumbnails, player)
    await shot(page, '1280 light: a video page in the panel browser');

    const hasTabs = (await page.locator('[data-testid="panel-browser-tabs"]').count()) === 1;
    if (!hasTabs) { console.log('  (this build has no tab strip: before pictures only)'); return; }
    const fluid = page.locator('[data-testid="panel-browser-fluid"]');
    ok('the Smooth switch is in the toolbar, off', (await fluid.count()) === 1 && (await fluid.getAttribute('aria-checked')) === 'false');
    await page.locator('[data-testid="panel-browser-tab-add"]').click();
    ok('+ opens a second tab', await until(page, async () => (await page.locator('[data-testid="panel-browser-tab"]').count()) === 2, 20000));
    await page.locator('[data-testid="panel-browser-address"]').fill('https://en.wikipedia.org/wiki/Big_Buck_Bunny');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(5000);
    await shot(page, '1280 light: second tab');
    // What is drawn, as 16x16 averaged pixels: the drawn count moves on any repaint of the old tab.
    const look = () => picture.evaluate((c) => {
      const s = document.createElement('canvas'); s.width = 16; s.height = 16;
      const g = s.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(c, 0, 0, 16, 16);
      return [...g.getImageData(0, 0, 16, 16).data];
    });
    const before = await look();
    const differs = (a, b) => a.reduce((n, v, i) => n + Math.abs(v - b[i]), 0) / a.length > 8;
    await page.locator('[data-testid="panel-browser-tab"]').first().locator('button').first().click();
    ok('the first tab shows again', await until(page, async () => (await page.locator('[data-testid="panel-browser-tab"]').first().getAttribute('data-on')) === 'true', 20000));
    // The view must change to the picked tab's page, never keep the last tab's picture.
    ok('the view shows the picked tab\'s page', await until(page, async () => differs(await look(), before), 15000));
    await fluid.click();
    ok('Smooth turns on', await until(page, async () => (await fluid.getAttribute('aria-checked')) === 'true', 10000));
    await page.waitForTimeout(3000);
    await shot(page, '1280 light: first tab, Smooth on');
    await applyTheme(page, 'dark');
    await page.waitForTimeout(800);
    await shot(page, '1280 dark: first tab, Smooth on');
  } finally {
    await browser?.close().catch(() => {});
    srv?.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 1500));
    spawnSync('pkill', ['-f', `--user-data-dir=${SCRATCH}`]);
    rmSync(SCRATCH, { recursive: true, force: true });
  }
}

main().then(() => { console.log(summary()); process.exit(result.fails.length ? 1 : 0); }, (err) => { console.error(err); process.exit(1); });
