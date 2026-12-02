#!/usr/bin/env node
/**
 * An App's phone widget sheet, end to end on this Mac (telefon-widget W2). A scratch HOME holds
 * one project with one fictional app (Hava Notu) whose manifest declares a widget tool answering
 * a WidgetDoc. The API runs from source with the desktop flag and an owner key; the page gets the
 * key from a stand-in shell, so "Show on my phone" and the QR go through the real owner routes.
 *
 *   app page → Phone widget: off (toggle only)
 *   Show on my phone → the address opens (starting) → on: preview of the App's doc, steps, QR button
 *   Show QR for the phone → a one-time QR; the phone page behind it answers with the script
 *   toggle off → the sheet folds back, `apps widget status` says off
 *
 *   dreamcontext builder heavy -- node scripts/verify/apps-widget.mjs [--out <dir>]
 */
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync, chmodSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { scratchDir, shotsDir, markAnnouncementsSeen } from './lib/measure.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const outArg = process.argv.indexOf('--out');
const SHOTS = outArg > 0 ? process.argv[outArg + 1] : join(shotsDir(REPO, 'apps-widget'), String(process.pid));
mkdirSync(SHOTS, { recursive: true });
const scratch = scratchDir(`dc-verify-apps-widget-${process.pid}`);
rmSync(scratch, { recursive: true, force: true });
const home = join(scratch, 'home');
const proj = join(scratch, 'proj');
for (const d of [join(home, '.dreamcontext', 'bin'), join(proj, '_dream_context', 'state')]) mkdirSync(d, { recursive: true });
const bin = join(home, '.local', 'bin');
mkdirSync(bin, { recursive: true });
writeFileSync(join(bin, 'claude'), '#!/bin/sh\nexit 0\n');
chmodSync(join(bin, 'claude'), 0o755);
// The real cloudflared this Mac already has, so the quick tunnel opens without a download.
const realBin = join(homedir(), '.dreamcontext', 'bin');
const cf = existsSync(realBin) ? readdirSync(realBin).find((f) => f.startsWith('cloudflared')) : undefined;
if (cf) symlinkSync(join(realBin, cf), join(home, '.dreamcontext', 'bin', cf));

const KEY = randomBytes(32).toString('base64url');
const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(?:CLAUDE|DREAMCONTEXT_)/.test(k)));
const baseEnv = { ...clean, HOME: home, PATH: `${bin}:${process.env.PATH}`, npm_config_cache: join(process.env.HOME ?? home, '.npm'), DREAMCONTEXT_DESKTOP: '1', DREAMCONTEXT_AUTO_DASHBOARD: '0', GIT_CONFIG_GLOBAL: '/dev/null' };
const TSX = ['npx', ['--yes', 'tsx', join(REPO, 'src', 'cli', 'index.ts')]];
const dc = (...args) => spawnSync(TSX[0], [...TSX[1], ...args], { cwd: proj, env: baseEnv, encoding: 'utf-8' });

const findings = [];
const check = (ok, what) => { if (!ok) findings.push(what); return ok; };
const step = (s) => process.stdout.write(`step: ${s}\n`);
const freePort = () => new Promise((done, fail) => { const s = createServer(); s.once('error', fail); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => done(port)); }); });
async function waitFor(url, proc, ms = 90_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (proc && proc.exitCode != null) throw new Error(`exited ${proc.exitCode}`);
    try { const r = await fetch(url); if (r.status < 500) return; } catch { /* not yet */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`no answer from ${url}`);
}

dc('vaults', 'add', 'proj', proj);
const made = dc('apps', 'new', 'hava-notu', '--name', 'Hava Notu');
if (made.status !== 0) throw new Error(`apps new: ${made.stdout}${made.stderr}`);
const appRoot = join(`${proj}-apps`, 'hava-notu');
const m = JSON.parse(readFileSync(join(appRoot, 'dreamcontext-app.json'), 'utf-8'));
m.actions.push({ id: 'widget', title: 'Phone widget summary', method: 'GET', path: '/api/widget', does: 'The short summary the phone widget shows.' });
m.widget = { tool: 'widget', every: 15 };
writeFileSync(join(appRoot, 'dreamcontext-app.json'), JSON.stringify(m, null, 2));
const DOC = { v: 1, title: 'Hava Notu', big: { value: '18°', label: 'İzmir', sub: 'parçalı bulutlu', tone: 'accent' }, status: { text: 'Yağmur yok', tone: 'ok' }, rows: [{ label: 'Yarın', value: '21° güneşli' }, { label: 'Rüzgâr', value: '12 km/s', tone: 'muted' }, { label: 'Nem', value: '%64' }] };
const server = readFileSync(join(appRoot, 'server.mjs'), 'utf-8').replace("dc.actions(['hello']);", "dc.actions(['hello', 'widget']);").replace("  'GET /api/hello': async (_req, res) => {", `  'GET /api/widget': async (_req, res) => {\n    res.writeHead(200, { 'content-type': 'application/json' });\n    res.end(${JSON.stringify(JSON.stringify(DOC))});\n  },\n  'GET /api/hello': async (_req, res) => {`);
check(server.includes('/api/widget') && server.includes("'widget']"), 'the scaffold server changed: no GET /api/hello or dc.actions to extend');
writeFileSync(join(appRoot, 'server.mjs'), server);
const valid = dc('apps', 'validate', 'hava-notu');
check(valid.status === 0, `apps validate: ${valid.stdout}${valid.stderr}`.slice(0, 300));

const apiPort = await freePort();
const procs = [];
const killAll = () => { for (const p of procs) { try { process.kill(-p.pid, 'SIGTERM'); } catch { /* gone */ } } };
for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, () => { killAll(); process.exit(1); });
const api = spawn(TSX[0], [...TSX[1], 'dashboard', '--no-open', '-p', String(apiPort)], { cwd: proj, env: { ...baseEnv, DREAMCONTEXT_OWNER_KEY_STDIN: '1' }, stdio: ['pipe', 'ignore', 'ignore'], detached: true });
procs.push(api);
api.stdin.write(`${KEY}\n`);
const SHELL = `window.__TAURI_INTERNALS__ = { invoke: async (cmd) => (cmd === 'owner_key' ? ${JSON.stringify(KEY)} : cmd === 'confirm_dialog' ? true : null), transformCallback: () => 0, metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } } }; window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };`;
const NOISE = /\/@vite\/|\/__vite_ping|favicon\.ico|\/api\/.*\/ws\b|\/api\/apps\/[^/]+\/icon/;
const status = () => fetch(`http://127.0.0.1:${apiPort}/api/apps/hava-notu/widget?vault=proj`).then((r) => r.json()).catch(() => null);

let browser;
let tunnelUp = false;
try {
  await waitFor(`http://127.0.0.1:${apiPort}/api/health`, api);
  const vitePort = await freePort();
  const vite = spawn(join(REPO, 'dashboard', 'node_modules', '.bin', 'vite'), ['--port', String(vitePort), '--strictPort', '--host', '127.0.0.1'], { cwd: join(REPO, 'dashboard'), env: { ...clean, DC_API_TARGET: `http://localhost:${apiPort}` }, stdio: 'ignore', detached: true });
  procs.push(vite);
  const base = `http://127.0.0.1:${vitePort}`;
  await waitFor(base, vite);
  browser = await chromium.launch();

  for (const width of [1440, 390]) {
    const w = width > 600 ? 'desktop' : 'phone';
    const context = await browser.newContext({ viewport: { width, height: width > 600 ? 900 : 844 } });
    await markAnnouncementsSeen(context, base);
    await context.addInitScript(SHELL);
    const page = await context.newPage();
    page.on('console', (msg) => { if (msg.type() === 'error' && !NOISE.test(msg.text()) && !/status of 4\d\d/.test(msg.text())) findings.push(`${w} console: ${msg.text().slice(0, 200)}`); });
    page.on('pageerror', (e) => findings.push(`${w} crash: ${String(e.message).slice(0, 200)}`));
    page.on('requestfailed', (r) => { if (!NOISE.test(r.url())) findings.push(`${w} request failed: ${r.url()}`); });
    await page.goto(`${base}/?vault=proj`, { waitUntil: 'domcontentloaded' });
    await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});
    // The page tabs (newshell PageTabs): Apps is a tab, or under More on a narrow window.
    const tab = page.getByTestId('ns-tab-apps');
    if (await tab.isVisible().catch(() => false)) await tab.click();
    else {
      await page.getByTestId('ns-tab-more').click({ timeout: 10_000 });
      await page.getByRole('menuitem', { name: /^(Apps|Uygulamalar)/ }).first().click({ timeout: 10_000 });
    }
    await page.waitForTimeout(800);
    // The chat surface opens expanded over the page in a fresh project: Escape folds it, as the owner would.
    for (let i = 0; i < 3 && (await page.locator('.agent-surface.expanded').count()); i++) {
      await page.keyboard.press('Escape');
      await page.waitForTimeout(400);
    }
    await page.locator('.app-tile').first().waitFor({ state: 'visible', timeout: 10_000 });
    const appPage = page.locator('.share-sheet--page').last();
    await page.locator('.app-tile').filter({ hasText: 'Hava Notu' }).first().locator('.app-tile__open').click();
    await appPage.waitFor({ state: 'visible', timeout: 10_000 });
    const shot = async (name) => { await page.screenshot({ path: join(SHOTS, `${name}-${w}.png`) }); };

    step(`${w}: open the Phone widget sheet (off)`);
    await appPage.getByRole('button', { name: 'Phone widget', exact: true }).click();
    const sheet = page.locator('.share-sheet').last();
    const toggle = sheet.locator('.share-check input[type=checkbox]');
    await toggle.waitFor({ state: 'visible', timeout: 10_000 });
    check(!(await toggle.isChecked()), `${w}: the widget starts on`);
    check(!(await appPage.getByText('the app does not serve them all').isVisible()), `${w}: the app page says the widget tool is not served`);
    await page.waitForTimeout(400); // the sheet's open motion
    check(await sheet.getByText('Show on my phone').isVisible(), `${w}: no "Show on my phone"`);
    check(await sheet.getByText('Refreshes every 15 minutes', { exact: false }).isVisible(), `${w}: no refresh cadence line`);
    await shot('1-off');

    step(`${w}: turn it on`);
    const onDone = page.waitForResponse((r) => /\/apps\/hava-notu\/widget(\?|$)/.test(r.url()) && r.request().method() === 'POST', { timeout: 20_000 });
    await toggle.click();
    const onRes = await onDone.catch(() => null);
    check(onRes?.ok(), `${w}: turning on answered ${onRes?.status()}`);
    await page.waitForTimeout(700);
    await shot('2-starting');
    // The address and the first App read: up to 60 s for a fresh quick tunnel.
    const end = Date.now() + 60_000;
    let st = null;
    while (Date.now() < end) { st = await status(); if (st?.address?.state === 'on' && st?.doc) break; if (st?.address?.state === 'error') break; await page.waitForTimeout(1000); }
    step(`${w}: address ${st?.address?.state} ${st?.address?.error ?? ''}, doc ${st?.doc ? 'yes' : 'no'}, error ${st?.error?.code ?? 'none'}`);
    await page.waitForTimeout(5500); // the sheet's own poll catches up
    check(!!st?.doc, `${w}: the App's widget doc never arrived (${JSON.stringify(st?.error ?? null)})`);
    if (st?.doc) {
      check(await sheet.locator('.widget-sheet__preview').getByText('18°').isVisible(), `${w}: the preview does not show the big value`);
      check(await sheet.locator('.widget-sheet__preview').getByText('İzmir · parçalı bulutlu').isVisible(), `${w}: the preview loses Turkish in label · sub`);
    }
    tunnelUp = st?.address?.state === 'on';
    // With cloudflared on this Mac a closed address means the phone path went untested: red.
    check(tunnelUp || !cf, `${w}: the phone address did not open (${st?.address?.state} ${st?.address?.error ?? ''}), the phone path is untested`);
    await shot('3-on');

    if (tunnelUp) {
      step(`${w}: show the QR`);
      const mint = page.waitForResponse((r) => r.url().includes('/widget/install') && r.request().method() === 'POST', { timeout: 20_000 });
      await sheet.getByRole('button', { name: 'Show QR for the phone' }).click();
      const mr = await mint.catch(() => null);
      check(mr?.ok(), `${w}: QR mint answered ${mr?.status()}`);
      const link = mr ? await mr.json().catch(() => null) : null;
      await page.waitForTimeout(800);
      check(await sheet.locator('.widget-sheet__qr').isVisible(), `${w}: no QR after the mint`);
      check(await sheet.getByRole('button', { name: 'New QR' }).isVisible(), `${w}: no "New QR" beside the live QR`);
      await sheet.locator('.widget-sheet__qr').scrollIntoViewIfNeeded().catch(() => {});
      await shot('4-qr');
      if (w === 'phone' && link?.url) {
        step('the phone opens the one-time page over the tunnel');
        const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' });
        const pp = await phone.newPage();
        let opened = false;
        for (let i = 0; i < 10 && !opened; i++) {
          const r = await pp.goto(link.url, { waitUntil: 'domcontentloaded', timeout: 20_000 }).catch(() => null);
          opened = !!r && r.ok();
          if (!opened) await pp.waitForTimeout(3000);
        }
        check(opened, 'the one-time page did not open over the tunnel');
        if (opened) {
          const body = await pp.content();
          check(/Widget\.|ListWidget|Script\.setWidget/.test(body), 'the one-time page carries no Scriptable script');
          await pp.screenshot({ path: join(SHOTS, '5-phone-install-page.png'), fullPage: true });
          const again = await fetch(link.url).catch(() => null);
          check(!again || !again.ok, `the one-time page opened twice (${again?.status})`);
          await page.waitForTimeout(6000);
          check(!(await sheet.locator('.widget-sheet__qr').isVisible()), 'the used QR is still on the Mac screen');
          await shot('6-after-phone');
        }
        await phone.close();
      }
    }

    step(`${w}: turn it off`);
    await sheet.locator('.share-check input[type=checkbox]').click();
    await page.waitForTimeout(1500);
    check(!(await sheet.locator('.widget-sheet__status').isVisible()), `${w}: the status line stays after off`);
    const after = await status();
    check(after && after.on === false, `${w}: the server still says on`);
    await shot('7-off-again');
    await context.close();
  }
  const cli = dc('apps', 'widget', 'hava-notu', 'status');
  step(`apps widget status: ${(cli.stdout || cli.stderr).trim().split('\n')[0]}`);
} catch (err) {
  findings.push(`could not finish: ${err instanceof Error ? err.message : err}`);
} finally {
  await browser?.close().catch(() => {});
  killAll();
  rmSync(scratch, { recursive: true, force: true });
}
process.stdout.write(`tunnel: ${tunnelUp ? 'opened' : 'did not open'}${cf ? '' : ' (no cloudflared on this Mac)'}\n`);
process.stdout.write(`shots: ${SHOTS}\n`);
if (findings.length) { process.stdout.write(`FINDINGS:\n${findings.map((f) => `  - ${f}`).join('\n')}\n`); process.exit(1); }
process.stdout.write('apps-widget: clean\n');
