#!/usr/bin/env node
/**
 * app-link-metin: the form's lines per level (Kullanabilir, Yalnız görüntüleme), screenshots result-1/2. Same setup as app-share-form.mjs.
 * The main window half of "share an App from its own window" (app-icinden-paylas): a
 * `dreamcontext://project/<vault>/app/<slug>?n=<nonce>` link that the server answers `{landed:'share'}`
 * opens that App's page with the Canlı link form open at the top, focus in the form, Esc closing only
 * the form. The server's answer is stubbed (its logic is unit-tested); everything else is the real
 * dashboard on the real API in a scratch HOME.
 *
 *   dreamcontext builder heavy -- node scripts/verify/app-share-level-text.mjs --out <dir>
 */
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { randomBytes } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { scratchDir } from './lib/measure.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const outArg = process.argv.indexOf('--out');
const OUT = outArg > 0 ? process.argv[outArg + 1] : join(REPO, 'tmp', 'share-form');
mkdirSync(OUT, { recursive: true });
const scratch = scratchDir(`dc-verify-share-form-${process.pid}`);
rmSync(scratch, { recursive: true, force: true });
const home = join(scratch, 'home');
const proj = join(scratch, 'pub');
mkdirSync(join(home, '.dreamcontext'), { recursive: true });
mkdirSync(join(proj, '_dream_context', 'state'), { recursive: true });
const bin = join(home, '.local', 'bin');
mkdirSync(bin, { recursive: true });
writeFileSync(join(bin, 'claude'), '#!/bin/sh\nexit 0\n');
chmodSync(join(bin, 'claude'), 0o755);
const KEY = randomBytes(32).toString('base64url');
const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(?:CLAUDE|DREAMCONTEXT_)/.test(k)));
const env = { ...clean, HOME: home, PATH: `${bin}:${process.env.PATH}`, npm_config_cache: join(process.env.HOME ?? home, '.npm'), DREAMCONTEXT_DESKTOP: '1', DREAMCONTEXT_AUTO_DASHBOARD: '0', GIT_CONFIG_GLOBAL: '/dev/null' };
const TSX = ['npx', ['--yes', 'tsx', join(REPO, 'src', 'cli', 'index.ts')]];
const dc = (...args) => spawnSync(TSX[0], [...TSX[1], ...args], { cwd: proj, env, encoding: 'utf-8' });
const findings = [];
const check = (ok, what) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${what}`); if (!ok) findings.push(what); };
const freePort = () => new Promise((d, f) => { const s = createServer(); s.once('error', f); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => d(port)); }); });
async function waitFor(url, ms = 90_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { const r = await fetch(url); if (r.status < 500) return; } catch {} await new Promise((r) => setTimeout(r, 300)); }
  throw new Error(`no answer from ${url}`);
}

dc('vaults', 'add', 'pub', proj);
const made = dc('apps', 'new', 'sayac', '--name', 'Sayac');
if (made.status !== 0) throw new Error(`apps new: ${made.stdout}${made.stderr}`);

const apiPort = await freePort();
const vitePort = await freePort();
const api = spawn(TSX[0], [...TSX[1], 'dashboard', '--no-open', '-p', String(apiPort)], { cwd: proj, env: { ...env, DREAMCONTEXT_OWNER_KEY_STDIN: '1' }, stdio: ['pipe', 'ignore', 'ignore'], detached: true });
api.stdin.write(`${KEY}\n`);
const vite = spawn(join(REPO, 'dashboard', 'node_modules', '.bin', 'vite'), ['--port', String(vitePort), '--strictPort', '--host', '127.0.0.1'], { cwd: join(REPO, 'dashboard'), env: { ...clean, DC_API_TARGET: `http://localhost:${apiPort}` }, stdio: 'ignore', detached: true });
const killAll = () => { for (const p of [api, vite]) { try { process.kill(-p.pid, 'SIGTERM'); } catch {} } };
process.on('exit', killAll);
let browser;
try {
  await waitFor(`http://127.0.0.1:${apiPort}/api/health`);
  const base = `http://127.0.0.1:${vitePort}`;
  await waitFor(base);
  writeFileSync(join(home, '.dreamcontext', 'desktop-server.json'), JSON.stringify({ schema: 1, pid: api.pid, port: apiPort, launchToken: 'x'.repeat(43), appBundleId: 'com.dreamcontext.trial' }), { mode: 0o600 });
  browser = await chromium.launch();
  const SHELL = `window.__TAURI_INTERNALS__ = { invoke: async (cmd) => (cmd === 'owner_key' ? ${JSON.stringify(KEY)} : cmd === 'confirm_dialog' ? true : null), transformCallback: () => 0, metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } } }; window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };`;
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: 'light' });
  await context.addInitScript(SHELL);
  await context.route('**/api/apps/sayac/launch', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ landed: 'share' }) }));
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.message)));
  const link = `dreamcontext://project/pub/app/sayac?n=${randomBytes(32).toString('base64url')}`;
  await page.goto(`${base}/?vault=pub&open=${encodeURIComponent(link)}`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(6000);
  const lines = () => page.evaluate(() => {
    const lbl = [...document.querySelectorAll('.live-share__lbl')].map((n) => n.textContent.trim());
    const lists = [...document.querySelectorAll('.live-share__list')].map((u) => [...u.querySelectorAll('li')].map((l) => l.textContent.trim()));
    return { lbl, lists };
  });
  const can = await lines();
  console.log('Kullanabilir', JSON.stringify(can));
  await page.screenshot({ path: join(OUT, 'result-1.png') });
  check(can.lists.flat().some((x) => /Add and change tasks/.test(x)), 'Kullanabilir: the form says tasks can be added and changed');
  check(!can.lists.flat().some((x) => /^Your brain, tasks/.test(x)), 'Kullanabilir: the old never line naming tasks is gone');
  check(can.lists.flat().some((x) => /Other apps/.test(x)), 'Kullanabilir: the never line names other apps');
  await page.getByRole('radio', { name: /View only/ }).check({ force: true });
  await page.waitForTimeout(600);
  const view = await lines();
  console.log('Yalnız görüntüleme', JSON.stringify(view));
  await page.screenshot({ path: join(OUT, 'result-2.png') });
  check(view.lists.flat().some((x) => /^Other apps and other projects/.test(x)), 'Yalnız görüntüleme: never line is other apps and projects');
  check(view.lists.flat().some((x) => /brain notes and files/.test(x)), 'Yalnız görüntüleme: says brain notes the app shows are visible');
  check(!view.lists.flat().some((x) => /brain's notes and files|Your brain, tasks/.test(x)), 'Yalnız görüntüleme: the old brain-never claim is gone');
  check(!/AI features on too/.test(await page.evaluate(() => document.body.innerText)), 'Yalnız görüntüleme: no AI switch');
  check(!view.lists.flat().some((x) => /Add and change tasks/.test(x)), 'Yalnız görüntüleme: no task-writing line');
  check(errors.length === 0, `no page errors ${errors.join('|').slice(0, 200)}`);
} finally {
  await browser?.close();
  killAll();
}
process.exit(findings.length ? 1 : 0);
