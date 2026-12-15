#!/usr/bin/env node
/**
 * An App's phone widgets sheet, end to end on this Mac (widget-coklu-gorsel AC8). A scratch HOME
 * holds one project with one fictional app (Gün Defteri) declaring three widgets on one tool with
 * a `gorunum` input: bugun (ring, bar, spark), kilo (spark, big, rows) and notlar (a too-long
 * label and a 50-point spark: two warnings). The API runs from source with the desktop flag and an
 * owner key; the page gets the key from a stand-in shell, so "Send to phone" and the QR go
 * through the real owner routes.
 *
 *   1440: three cards, all off → bugun on: its preview (ring, bar, spark) + Send to phone → on
 *         → notlar on (warnings line) → kilo on → kilo's declaration changes (changed note)
 *         → QR → the phone's one-time page lists the widgets
 *   390:  the same sheet; kilo's changed note → preview → Send → on; bugun off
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

const SLUG = 'gun-defteri';
dc('vaults', 'add', 'proj', proj);
const made = dc('apps', 'new', SLUG, '--name', 'Gün Defteri');
if (made.status !== 0) throw new Error(`apps new: ${made.stdout}${made.stderr}`);
const appRoot = join(`${proj}-apps`, SLUG);
const manifestFile = join(appRoot, 'dreamcontext-app.json');
const m = JSON.parse(readFileSync(manifestFile, 'utf-8'));
m.actions.push({ id: 'widget', title: 'Phone widget summary', method: 'GET', path: '/api/widget', does: 'The short summary each phone widget shows.', params: { gorunum: { type: 'enum', choices: ['bugun', 'kilo', 'notlar', 'kilo-hafta'], required: true } } });
m.widgets = [
  { id: 'bugun', title: 'Bugün', tool: 'widget', params: { gorunum: 'bugun' }, every: 15, sizes: ['small', 'medium', 'large'] },
  { id: 'kilo', title: 'Kilo', tool: 'widget', params: { gorunum: 'kilo' }, every: 60, sizes: ['medium', 'large'] },
  { id: 'notlar', title: 'Notlar', tool: 'widget', params: { gorunum: 'notlar' }, every: 30, sizes: ['medium', 'large'] },
];
writeFileSync(manifestFile, JSON.stringify(m, null, 2));
const KILO = [80.1, 79.9, 80, 79.6, 79.7, 79.2, 79.1, 78.9, 79, 78.8, 78.6, 78.7, 78.5, 78.4];
const DOCS = {
  bugun: { v: 1, title: 'Bugün', big: { value: '6.400', label: 'adım', tone: 'accent' }, rows: [{ label: 'Kalori', value: '1.450 kcal' }, { label: 'Su', value: '1,5 L', tone: 'ok' }], blocks: [{ type: 'ring', value: 6400, max: 10000, label: 'Adım' }, { type: 'bar', value: 1450, max: 2200, label: 'Kalori', unit: 'kcal', tone: 'warn' }, { type: 'spark', points: [3, 5, 4, 6, 7, 5, 8, 6, 7, 9], label: 'son 10 gün' }] },
  kilo: { v: 1, title: 'Kilo', big: { value: '78,4', label: '7 gün ortalaması', sub: 'kg' }, rows: [{ label: 'Haftalık', value: '−0,4 kg', tone: 'ok' }, { label: 'Hedef', value: '75 kg' }], blocks: [{ type: 'spark', points: KILO, tone: 'ok', label: 'son 14 gün' }] },
  notlar: { v: 1, title: 'Notlar', big: { value: '3', label: 'açık not' }, rows: [{ label: 'Pazartesi akşamı spor salonuna gitmeyi unutma', value: 'bugün' }], blocks: [{ type: 'spark', points: Array.from({ length: 50 }, (_, i) => i % 7) }] },
};
DOCS['kilo-hafta'] = { ...DOCS.kilo, title: 'Kilo · hafta' };
const server = readFileSync(join(appRoot, 'server.mjs'), 'utf-8').replace("dc.actions(['hello']);", "dc.actions(['hello', 'widget']);").replace("  'GET /api/hello': async (_req, res) => {", `  'GET /api/widget': async (req, res) => {\n    const DOCS = ${JSON.stringify(DOCS)};\n    const g = new URL(req.url, 'http://x').searchParams.get('gorunum');\n    res.writeHead(DOCS[g] ? 200 : 400, { 'content-type': 'application/json' });\n    res.end(JSON.stringify(DOCS[g] ?? { error: 'gorunum' }));\n  },\n  'GET /api/hello': async (_req, res) => {`);
check(server.includes('/api/widget') && server.includes("'widget']"), 'the scaffold server changed: no GET /api/hello or dc.actions to extend');
writeFileSync(join(appRoot, 'server.mjs'), server);
const valid = dc('apps', 'validate', SLUG);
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
const status = () => fetch(`http://127.0.0.1:${apiPort}/api/apps/${SLUG}/widget?vault=proj`).then((r) => r.json()).catch(() => null);
const rowOf = (st, id) => st?.widgets?.find((w) => w.id === id) ?? null;
/** Until the server says the widget is `state` (and, when on, has been read once). */
async function until(id, state, ms = 60_000) {
  const end = Date.now() + ms;
  let st = null;
  while (Date.now() < end) {
    st = await status();
    const r = rowOf(st, id);
    if (r?.state === state && (state !== 'on' || r.lastAt || r.error)) return st;
    await new Promise((x) => setTimeout(x, 800));
  }
  return st;
}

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
    await page.locator('.app-tile').filter({ hasText: 'Gün Defteri' }).first().locator('.app-tile__open').click();
    await appPage.waitFor({ state: 'visible', timeout: 10_000 });
    const shot = async (name) => { await page.screenshot({ path: join(SHOTS, `${name}-${w}.png`) }); };

    step(`${w}: open the Phone widgets sheet`);
    await appPage.getByRole('button', { name: 'Phone widgets (3)', exact: true }).click();
    const sheet = page.locator('.share-sheet').last();
    const card = (title) => sheet.locator('.widget-row').filter({ has: page.locator('.widget-row__name strong', { hasText: new RegExp(`^${title}$`) }) });
    const toggleOf = (title) => card(title).locator('input[role=switch]');
    await sheet.locator('.widget-row').first().waitFor({ state: 'visible', timeout: 10_000 });
    await page.waitForTimeout(400); // the sheet's open motion
    check((await sheet.locator('.widget-row').count()) === 3, `${w}: ${await sheet.locator('.widget-row').count()} widget cards, want 3`);
    check(await card('Bugün').getByText('small, medium, large · 15 min').isVisible(), `${w}: Bugün's sizes · every line is missing`);
    check(await sheet.getByText('The phone installs one script', { exact: false }).isVisible(), `${w}: no lede`);

    /** Turn a widget on the owner's way: the switch shows its preview, "Send to phone" consents. */
    const sendOn = async (title, id, { preview } = {}) => {
      const pv = page.waitForResponse((r) => r.url().includes('/widget/preview'), { timeout: 30_000 });
      if (preview) await preview(); else await toggleOf(title).click();
      const pr = await pv.catch(() => null);
      check(pr?.ok(), `${w}: ${id} preview answered ${pr?.status()}`);
      await card(title).locator('.widget-prev').waitFor({ state: 'visible', timeout: 10_000 }).catch(() => {});
      check(await card(title).locator('.widget-prev').isVisible(), `${w}: ${id} has no preview before Send`);
      check(await card(title).getByText('anyone who sees the unlocked phone sees it', { exact: false }).isVisible(), `${w}: ${id} preview has no consent text`);
      const shotName = `2-${id}-preview`;
      await card(title).scrollIntoViewIfNeeded().catch(() => {});
      await shot(shotName);
      const cr = page.waitForResponse((r) => r.url().includes('/widget/consent'), { timeout: 30_000 });
      await card(title).getByRole('button', { name: 'Send to phone' }).click();
      const c = await cr.catch(() => null);
      check(c?.ok(), `${w}: ${id} consent answered ${c?.status()}`);
      const st = await until(id, 'on');
      check(rowOf(st, id)?.state === 'on', `${w}: ${id} is ${rowOf(st, id)?.state} after Send`);
      return st;
    };

    if (w === 'desktop') {
      check((await sheet.locator('input[role=switch]:checked').count()) === 0, `${w}: a widget starts on`);
      await shot('1-off');

      step(`${w}: bugun on (ring, bar, spark preview)`);
      const pv = page.waitForResponse((r) => r.url().includes('/widget/preview'), { timeout: 30_000 });
      await toggleOf('Bugün').click();
      await pv.catch(() => null);
      await card('Bugün').locator('.widget-prev').waitFor({ state: 'visible', timeout: 10_000 }).catch(() => {});
      check(await card('Bugün').locator('.widget-prev__ring svg').isVisible(), `${w}: Bugün's preview has no ring`);
      check(await card('Bugün').locator('.widget-prev__track').isVisible(), `${w}: Bugün's preview has no bar`);
      check(await card('Bugün').locator('.widget-prev__spark svg').isVisible(), `${w}: Bugün's preview has no spark`);
      await card('Bugün').getByRole('button', { name: 'Cancel' }).click();
      check(!(await card('Bugün').locator('.widget-prev').isVisible()), `${w}: Cancel keeps the preview`);
      check(rowOf(await status(), 'bugun')?.state === 'off', `${w}: a preview alone turned bugun on`);
      let st = await sendOn('Bugün', 'bugun');

      step(`${w}: notlar on (two warnings), kilo on`);
      st = await sendOn('Notlar', 'notlar');
      check((rowOf(st, 'notlar')?.warnings ?? []).length === 2, `${w}: notlar has ${JSON.stringify(rowOf(st, 'notlar')?.warnings)} warnings, want 2`);
      st = await sendOn('Kilo', 'kilo');

      step(`${w}: kilo's declaration changes`);
      const m2 = JSON.parse(readFileSync(manifestFile, 'utf-8'));
      m2.widgets[1].params = { gorunum: 'kilo-hafta' };
      writeFileSync(manifestFile, JSON.stringify(m2, null, 2));
      st = await until('kilo', 'changed', 20_000);
      check(rowOf(st, 'kilo')?.state === 'changed', `${w}: kilo is ${rowOf(st, 'kilo')?.state} after its params changed, want changed`);
      await page.waitForTimeout(5500); // the sheet's own poll catches up
      check(await card('Kilo').getByText("This widget's definition changed", { exact: false }).isVisible(), `${w}: no changed note on Kilo`);
      check(await card('Notlar').getByText('2 fields cut:', { exact: false }).isVisible(), `${w}: no warnings line on Notlar`);
      check(await card('Bugün').locator('.widget-sheet__status').getByText('Last refreshed', { exact: false }).isVisible(), `${w}: no last-refresh line on Bugün`);
      await sheet.locator('.widget-row').first().scrollIntoViewIfNeeded().catch(() => {});
      await shot('3-states');

      // The address and the first App read: up to 60 s for a fresh quick tunnel.
      const end = Date.now() + 60_000;
      while (Date.now() < end) { st = await status(); if (st?.address?.state === 'on' || st?.address?.state === 'error') break; await page.waitForTimeout(1000); }
      tunnelUp = st?.address?.state === 'on';
      // With cloudflared on this Mac a closed address means the phone path went untested: red.
      check(tunnelUp || !cf, `${w}: the phone address did not open (${st?.address?.state} ${st?.address?.error ?? ''}), the phone path is untested`);
      if (tunnelUp) {
        step(`${w}: show the QR`);
        await page.waitForTimeout(5500);
        const mint = page.waitForResponse((r) => r.url().includes('/widget/install') && r.request().method() === 'POST', { timeout: 20_000 });
        await sheet.getByRole('button', { name: 'Show QR for the phone' }).click();
        const mr = await mint.catch(() => null);
        check(mr?.ok(), `${w}: QR mint answered ${mr?.status()}`);
        const link = mr ? await mr.json().catch(() => null) : null;
        await page.waitForTimeout(800);
        check(await sheet.locator('.widget-sheet__qr').isVisible(), `${w}: no QR after the mint`);
        check(await sheet.getByText('Under Parameter write', { exact: false }).isVisible(), `${w}: no Parameter step with several widgets`);
        await sheet.locator('.widget-sheet__qr').scrollIntoViewIfNeeded().catch(() => {});
        await shot('4-qr');
        if (link?.url) {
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
            check(body.includes('bugun') && body.includes('notlar'), 'the one-time page does not list the on widgets');
            await pp.screenshot({ path: join(SHOTS, '5-phone-install-page.png'), fullPage: true });
          }
          await phone.close();
        }
      }
    } else {
      step(`${w}: kilo's changed note → preview → Send`);
      await page.waitForTimeout(400);
      check(await card('Kilo').getByText("This widget's definition changed", { exact: false }).isVisible(), `${w}: no changed note on Kilo`);
      await shot('3-states');
      await sendOn('Kilo', 'kilo', { preview: () => card('Kilo').getByRole('button', { name: 'Send to phone' }).click() });

      step(`${w}: bugun off`);
      const off = page.waitForResponse((r) => /\/widget(\?|$)/.test(r.url()) && r.request().method() === 'POST', { timeout: 20_000 });
      await toggleOf('Bugün').click();
      const o = await off.catch(() => null);
      check(o?.ok(), `${w}: bugun off answered ${o?.status()}`);
      const st = await until('bugun', 'off', 10_000);
      check(rowOf(st, 'bugun')?.state === 'off', `${w}: the server still says bugun ${rowOf(st, 'bugun')?.state}`);
      check(rowOf(st, 'notlar')?.state === 'on', `${w}: turning bugun off touched notlar (${rowOf(st, 'notlar')?.state})`);
      await page.waitForTimeout(1200);
      await shot('6-bugun-off');
    }
    await context.close();
  }
  const cli = dc('apps', 'widget', SLUG, 'status');
  step(`apps widget status: ${(cli.stdout || cli.stderr).trim().split('\n').slice(0, 4).join(' | ')}`);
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
