#!/usr/bin/env node
/**
 * "Import logins" ("Girişleri al", plan chrome-cookie-aktar), looked at in the real app: the built
 * dashboard server on a scratch HOME, the page as the Mac app's main window (owner key), a
 * stand-in `claude` as the Super, the Super panel's real headless Chrome, and a scratch "Chrome"
 * under the scratch HOME (`Local State` with two profiles, a real SQLite `Cookies` file). The
 * shell's Keychain part is stood in: its answer comes back after a pause, so the wait is drawn.
 *
 *   npm run build && dreamcontext builder heavy -- node scripts/verify/browser-import-look.mjs [outDir]
 *
 * Shots at 1440 and 390: the Browser tab with the key button, the sheet picking (the open tab's
 * site on top and ticked), the macOS wait, done with Remove, and a denied answer.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { cleanEnv, freePort, reporter, startServer, superStandin, toMainStage, until, watchPage, sayOnStage } from './lib/super-scratch.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(tmpdir(), `dreamcontext-verify-browser-import-look-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const VAULT = 'lumen';
const PROJ = join(SCRATCH, VAULT);
const CLI = join(REPO, 'dist', 'index.js');
const OUT = resolve(process.argv[2] || join(REPO, 'tmp', 'shots', 'browser-import'));
const REPORTS = join(SCRATCH, 'reports.ndjson');
const KEY = 'verifyOwnerKey_browserImport_0123456789abcdef';
const { ok, summary } = reporter();

// The app's shell: the owner key, and `browser_import` answering after a pause (the Keychain
// prompt), with what `window.__importAnswer` holds (the done answer unless a step changes it).
const SHELL = `
window.__importAnswer = { ok: true, imported: [{ site: 'stripe.com', count: 14 }], skipped: 0, reloaded: true };
window.__TAURI_INTERNALS__ = {
  invoke: async (cmd, args) => {
    if (cmd === 'owner_key') return ${JSON.stringify(KEY)};
    if (cmd === 'confirm_dialog') return true;
    if (cmd === 'browser_import') { window.__importArgs = args; await new Promise((r) => setTimeout(r, 3000)); return window.__importAnswer; }
    return null;
  },
  transformCallback: () => 0,
  metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
};
window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };`;

/** A scratch "Chrome": Local State with two profiles, each a real SQLite Cookies file (names only). */
function fakeChrome() {
  const data = join(HOME, 'Library', 'Application Support', 'Google', 'Chrome');
  const now = BigInt(Date.now()) * 1000n + 11_644_473_600_000_000n;
  const day = 86_400_000_000n;
  const sites = {
    'Profile 1': [['localhost', 1n], ['.stripe.com', 2n], ['dashboard.stripe.com', 2n], ['.payrails.com', 5n], ['console.payrails.com', 5n], ['.github.com', 9n], ['.notion.so', 30n], ['.linear.app', 50n]],
    Default: [['.google.com', 1n], ['.youtube.com', 3n]],
  };
  for (const [dir, rows] of Object.entries(sites)) {
    mkdirSync(join(data, dir, 'Network'), { recursive: true });
    let sql = 'create table meta(key text primary key, value text); insert into meta values(\'version\',\'24\');'
      + 'create table cookies(host_key text, top_frame_site_key text, name text, value text, encrypted_value blob, path text, expires_utc integer, has_expires integer, last_access_utc integer);';
    for (const [host, ago] of rows) {
      for (const name of ['sid', 'pref', 'csrf']) {
        sql += `insert into cookies values('${host}','','${name}','',x'763130','/',${now + 30n * day},1,${now - ago * 3_600_000_000n});`;
      }
    }
    const r = spawnSync('/usr/bin/sqlite3', [join(data, dir, 'Network', 'Cookies'), sql], { encoding: 'utf-8' });
    if (r.status !== 0) throw new Error(`sqlite3: ${r.stderr}`);
  }
  writeFileSync(join(data, 'Local State'), JSON.stringify({ profile: { last_used: 'Profile 1', info_cache: { Default: { name: 'Kişisel' }, 'Profile 1': { name: 'İş', user_name: 'owner@example.test' } } } }));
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
  const r = spawnSync(process.execPath, [CLI, 'vaults', 'add', VAULT, PROJ], { env: cleanEnv(HOME), encoding: 'utf-8' });
  if (r.status !== 0) throw new Error(`vaults add failed: ${r.stderr || r.stdout}`);
  fakeChrome();
}

async function main() {
  let srv = null;
  let pages = null;
  let browser = null;
  try {
    setup();
    // The page the Super panel's Chrome shows: a "login" page on localhost.
    pages = createServer((_q, res) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end('<!doctype html><title>Sign in</title><body style="font-family:-apple-system,sans-serif;display:grid;place-items:center;height:90vh"><div><h2>Sign in to your account</h2><input placeholder="Email" style="display:block;width:280px;padding:8px;margin:8px 0"><input placeholder="Password" type="password" style="display:block;width:280px;padding:8px"></div></body>'); });
    const tp = await freePort();
    await new Promise((r) => pages.listen(tp, '127.0.0.1', r));
    const port = await freePort();
    srv = await startServer({ cli: CLI, cwd: PROJ, home: HOME, port, logFile: join(SCRATCH, 'server.log'), ownerKey: KEY });
    const base = `http://127.0.0.1:${port}`;
    const pw = await import('playwright');
    browser = await pw.chromium.launch();

    for (const [w, width, height] of [['desktop', 1440, 900], ['phone', 390, 844]]) {
      const context = await browser.newContext({ viewport: { width, height } });
      await markAnnouncementsSeen(context, base);
      await context.addInitScript(SHELL);
      const page = await context.newPage();
      const watch = watchPage(page, `import-${w}`, { expected: [/first-read/] });
      const shot = async (name) => { await page.mouse.move(5, 5); await page.waitForTimeout(400); await page.screenshot({ path: join(OUT, `${name}-${w}.png`) }); console.log(`  shot ${name}-${w}.png`); };
      await page.goto(`${base}/?vault=${VAULT}`, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(2500);
      for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(100); }
      ok(`${w}: the main Super opens`, await toMainStage(page));
      if (w === 'desktop') {
        await sayOnStage(page, 'main', 'Merhaba');
        ok('the Super answered', await until(page, async () => (await page.getByText('Tamam.').count()) > 0, 60000));
      }
      if (w === 'phone') {
        // At phone width the page draws no Browser tab (the panel browser is Mac-wide only): no globe, no key button.
        await page.waitForTimeout(1500);
        ok('phone: no Browser tab, so no Import logins', (await page.locator('[data-testid="super-page-tabs-browser"], [data-testid="panel-browser-import"]').count()) === 0);
        await shot('1-no-browser');
        ok(`${w}: no console error or failed request`, watch.errors.length === 0 && watch.failed.length === 0, [...watch.errors, ...watch.failed].join('\n'));
        await context.close();
        continue;
      }
      const globe = page.locator('[data-testid="super-page-tabs-browser"]').first();
      ok(`${w}: the globe is there`, await until(page, async () => (await globe.count()) > 0, 20000));
      await globe.click();
      await page.waitForTimeout(800);
      const button = page.locator('[data-testid="panel-browser-import"]').first();
      ok(`${w}: the key button is in the address bar`, await until(page, async () => (await button.count()) > 0, 10000));
      if (w === 'desktop') {
        ok('the Super\'s empty state links to the sheet', (await page.locator('[data-testid="panel-browser-import-link"]').count()) > 0);
        await shot('1-browser-tab');
        // Open the login page in the panel's real Chrome: its site comes first and ticked.
        await page.locator('[data-testid="panel-browser-address"]').fill(`localhost:${tp}`);
        await page.keyboard.press('Enter');
        ok('the page shows in the panel', await until(page, async () => (await page.locator('.panel-browser-picture').count()) === 1, 60000));
        await page.waitForTimeout(1500);
      }
      await button.click();
      const sheet = page.locator('[data-testid="bimport-sheet"]');
      ok(`${w}: the sheet opens`, await until(page, async () => (await sheet.count()) === 1, 5000));
      const list = sheet.locator('[data-testid="bimport-sites"] li label');
      const listed = await until(page, async () => (await list.count()) >= 5, 20000);
      ok(`${w}: the profile's sites are listed`, listed, `${await list.count()} | phase=${await sheet.locator('[role=dialog]').getAttribute('data-phase')} | ${(await sheet.innerText()).slice(0, 400)}`);
      if (!listed) { await shot('x-stuck'); throw new Error('no list'); }
      const names = await sheet.locator('.bimport-site-name').allInnerTexts();
      ok(`${w}: sites grouped by name (stripe.com once, payrails.com once)`, names.filter((n) => n === 'stripe.com').length === 1 && names.filter((n) => n === 'payrails.com').length === 1, JSON.stringify(names));
      if (w === 'desktop') {
        ok('the open tab\'s site is first and ticked', names[0] === 'localhost' && await list.first().locator('input').isChecked(), JSON.stringify(names));
      }
      ok(`${w}: the header names the Super's browser`, (await sheet.getByText('Into the Super Agent\'s browser').count()) === 1);
      ok(`${w}: the warning box is there`, (await sheet.locator('[data-testid="bimport-warning"]').count()) === 1);
      ok(`${w}: no "select all"`, (await sheet.getByText(/select all/i).count()) === 0);
      await sheet.locator('label.bimport-site').filter({ hasText: 'stripe.com' }).locator('input').check();
      await sheet.locator('label.bimport-site').filter({ hasText: 'payrails.com' }).locator('input').check();
      if (w === 'desktop') await sheet.locator('label.bimport-site').filter({ hasText: 'localhost' }).locator('input').uncheck();
      await shot('2-picking');
      await sheet.locator('[data-testid="bimport-go"]').click();
      ok(`${w}: the macOS wait is drawn`, await until(page, async () => (await sheet.locator('[data-testid="bimport-wait"]').count()) === 1, 3000));
      await shot('3-wait');
      const args = await page.evaluate(() => window.__importArgs);
      ok(`${w}: the shell got names only (source, profile, sites, target), no value`, args && args.source === 'chrome' && args.profile === 'Profile 1' && args.target?.kind === 'super' && args.sites.includes('stripe.com') && !JSON.stringify(args).includes('value'), JSON.stringify(args));
      ok(`${w}: done`, await until(page, async () => (await sheet.locator('[data-testid="bimport-done"]').count()) === 1, 8000));
      await shot('4-done');
      // A denied answer, from the picker again.
      await page.evaluate(() => { window.__importAnswer = { ok: false, reason: 'keychain_denied' }; });
      await sheet.getByRole('button', { name: 'Done' }).click();
      await button.click();
      ok(`${w}: the sheet opens again`, await until(page, async () => (await sheet.locator('[data-testid="bimport-sites"] li label').count()) >= 5, 20000));
      await sheet.locator('label.bimport-site').filter({ hasText: 'github.com' }).locator('input').check();
      await sheet.locator('[data-testid="bimport-go"]').click();
      ok(`${w}: denied says so`, await until(page, async () => (await sheet.locator('[data-testid="bimport-fail"][data-reason="keychain_denied"]').count()) === 1, 8000));
      await shot('5-denied');
      await page.keyboard.press('Escape');
      ok(`${w}: Escape closes the sheet`, await until(page, async () => (await sheet.count()) === 0, 3000));
      ok(`${w}: no console error or failed request`, watch.errors.length === 0 && watch.failed.length === 0, [...watch.errors, ...watch.failed].join('\n'));
      await context.close();
    }
  } catch (e) {
    ok('the look finished', false, e?.stack ?? String(e));
  } finally {
    await browser?.close().catch(() => {});
    try { srv?.kill(); } catch { /* gone */ }
    pages?.close();
    // The Super panel's Chrome is a detached child of the server: end its process group.
    spawnSync('pkill', ['-f', `--user-data-dir=${HOME}`]);
    await new Promise((r) => setTimeout(r, 1500));
    try { rmSync(SCRATCH, { recursive: true, force: true, maxRetries: 5, retryDelay: 400 }); } catch { /* Chrome still closing: tmp is cleaned by the OS */ }
  }
  console.log(`shots: ${OUT}`);
  const s = summary();
  console.log(`\n${s}`);
  process.exit(/ 0 failed$/.test(s) ? 0 : 1);
}
await main();
