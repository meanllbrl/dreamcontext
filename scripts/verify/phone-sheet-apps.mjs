#!/usr/bin/env node
/**
 * Unit C of telefon-akici (the owner's findings 10 and 11), proven on the real phone app at 390 px:
 *  10. "Your Mac" is an iOS sheet: it slides up from the bottom edge, follows a finger drag down,
 *      springs back from a short pull and slides out on a long one (and on ✕).
 *  11. "Open on phone" keeps one "Opening…" while the App's address comes up (a cold lease answers
 *      `503 host_not_ready` several times) and then goes to the App's install page; a lease that
 *      failed says so at once (`address_down`), never "try again" after 5 s.
 *  telefon-app-acilis-hiz: while it waits a line under the button names the step the Mac reports
 *      (`step: address` then `reach`), and a cold reload draws the last known App tiles before the
 *      Mac answers (the Apps answer is held back 4 s; the tiles must be there well before).
 *
 * The Mac is the real dashboard server on a scratch HOME (`DREAMCONTEXT_MAC_VERIFY_FAKE_TUNNEL=1`),
 * the phone signs in through the tunnel listener's QR. The App list and the open route are stubbed
 * in the browser (a fixed address needs the live edge); everything else is real.
 *
 *   npm run build && node scripts/verify/phone-sheet-apps.mjs
 * Screenshots: tmp/verify/phone-sheet-apps/*.png (+ OUT_DIR copies when set)
 */
import { spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import { chmodSync, copyFileSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(realpathSync(tmpdir()), 'dreamcontext-verify-phone-sheet-apps');
const HOME = join(SCRATCH, 'home');
const PROJ = join(SCRATCH, 'proj');
const POWER_LOG = join(SCRATCH, 'power.log');
const SHOTS = join(REPO, 'tmp', 'verify', 'phone-sheet-apps');
const CLI = join(REPO, 'dist', 'index.js');
const OUT_DIR = process.env.OUT_DIR || null;

const report = {
  pass: 0, fails: [],
  check(label, cond, detail) {
    if (cond) { this.pass++; console.log(`  ✓ ${label}`); }
    else { this.fails.push(label); console.log(`  ✗ ${label}${detail ? `\n      ${detail}` : ''}`); }
  },
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000, step = 150) {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { if (await fn()) return true; } catch { /* retry */ } await sleep(step); }
  return false;
}
const cli = (args, cwd = PROJ) => spawnSync(process.execPath, [CLI, ...args], { cwd, env: { ...process.env, HOME }, encoding: 'utf-8' });
const freePort = () => new Promise((resolve, reject) => {
  const srv = net.createServer();
  srv.on('error', reject);
  srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
});

function setupScratch() {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(HOME, '.local', 'bin'), PROJ, SHOTS]) mkdirSync(d, { recursive: true });
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, `#!${process.execPath}\nprocess.stdout.write('{}\\n');\n`);
  chmodSync(bin, 0o755);
  spawnSync('git', ['init', '-q'], { cwd: PROJ });
  cli(['init', '-y', '--name', 'proj', '--description', 'A scratch project for the phone sheet check'], PROJ);
  const r = cli(['vaults', 'add', 'proj', PROJ], PROJ);
  if (r.status !== 0) throw new Error(`vaults add: ${r.stderr || r.stdout}`);
}

async function startServer(port) {
  const PATH = ['/usr/bin', '/bin', '/usr/sbin', '/sbin', dirname(process.execPath), join(HOME, '.local', 'bin')].join(':');
  const srv = spawn(process.execPath, [CLI, 'dashboard', '--no-open', '-p', String(port)], {
    cwd: PROJ,
    env: { ...process.env, HOME, PATH, DREAMCONTEXT_DESKTOP: '1', DREAMCONTEXT_MAC_VERIFY_POWER_LOG: POWER_LOG, DREAMCONTEXT_MAC_VERIFY_FAKE_TUNNEL: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  srv.stderr.on('data', () => {});
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try { if ((await fetch(`http://127.0.0.1:${port}/`)).ok) return srv; } catch { /* not up yet */ }
    await sleep(300);
  }
  srv.kill();
  throw new Error('dashboard server did not come up');
}
async function mac(port, method, path, body) {
  const res = await fetch(`http://127.0.0.1:${port}/api/handsfree/mac/${path}`, {
    method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

const shot = async (page, name) => {
  const p = join(SHOTS, `${name}.png`);
  await page.screenshot({ path: p });
  if (OUT_DIR) { mkdirSync(OUT_DIR, { recursive: true }); copyFileSync(p, join(OUT_DIR, `${name}.png`)); }
  return p;
};
/** How far below its rest the sheet is now (px; 0 at rest). */
const sheetDy = (page) => page.evaluate(() => {
  const s = document.querySelector('[data-testid="pg-disc-sheet"]');
  if (!s) return null;
  const m = new DOMMatrixReadOnly(getComputedStyle(s).transform);
  return Math.round(m.m42);
});

/** A finger drag through CDP touch events (start, `steps` moves, end); `hold` keeps the finger down. */
async function drag(cdp, x, y0, y1, { steps = 12, stepMs = 16, hold = false } = {}) {
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: y0 }] });
  for (let i = 1; i <= steps; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y0 + ((y1 - y0) * i) / steps }] });
    await sleep(stepMs);
  }
  if (!hold) await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

const APP = (hash, name, slug) => ({
  slug, hash, name, vault: 'proj', projectName: 'proj', state: 'stopped', windows: 0, hasIcon: false,
  phone: { canOpen: true },
});
const INSTALL = (hash) => `https://demo-${hash}.dreamcontext.app/__share/install?i=ticket`;

let server = null;
let browser = null;
const errors = [];
try {
  const { chromium, devices } = await import('@playwright/test');
  setupScratch();
  const port = await freePort();
  server = await startServer(port);
  report.check('Mac mode is set up', (await mac(port, 'POST', 'setup', {})).status === 200);
  const started = await mac(port, 'POST', 'start', { vaults: ['proj'] });
  report.check('Mac mode starts (loopback stand-in tunnel)', started.status === 200 && !!started.json.url, JSON.stringify(started.json).slice(0, 200));
  const qr = (await mac(port, 'POST', 'qr')).json.url;

  browser = await chromium.launch();
  const ctx = await browser.newContext({ ...devices['iPhone 13'], viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, colorScheme: 'dark' });
  const page = await ctx.newPage();
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });
  page.on('pageerror', (e) => errors.push(`pageerror: ${String(e).slice(0, 200)}`));

  // The App list and its open route (the fixed address needs the live edge, so they are stubbed).
  let asks = 0;
  const opened = [];
  /** ms the Apps answer is held back (the cold-reload check sets it). */
  let appsDelay = 0;
  await page.route(/\/api\/apps(\?|$)/, async (route) => {
    if (appsDelay) await sleep(appsDelay);
    await route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ apps: [APP('aaaaaaaaaaaaaaaa', 'Yük İzleme', 'yuk-izleme'), APP('bbbbbbbbbbbbbbbb', 'Günlük', 'gunluk')] }),
    }).catch(() => {});
  });
  await page.route(/\/api\/handsfree\/apps\/([^/]+)\/open/, async (route) => {
    const hash = /apps\/([^/]+)\/open/.exec(route.request().url())[1];
    if (hash === 'bbbbbbbbbbbbbbbb') {
      await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'address_down', message: "Mac'in kalıcı adresi şu an açılmıyor; dreamcontext her dakika yeniden deniyor." }) });
      return;
    }
    asks++;
    await sleep(asks <= 2 ? 1400 : 400);
    if (asks <= 3) {
      await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'host_not_ready', message: 'Birkaç saniye sonra tekrar dene.', step: asks <= 2 ? 'address' : 'reach' }) });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ url: INSTALL(hash) }) });
  });
  await page.route(/dreamcontext\.app\/__share\/install/, (route) => {
    opened.push(route.request().url());
    return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: '<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width"><body style="font:600 22px -apple-system,system-ui;background:#111;color:#fff;display:grid;place-items:center;height:100vh;margin:0">Yük İzleme · install page</body>' });
  });

  await page.goto(qr, { waitUntil: 'domcontentloaded', timeout: 45_000 });
  report.check('the phone signed in', await until(async () => page.url().includes('vault='), 25000), page.url());
  await page.waitForTimeout(2000);
  for (let i = 0; i < 3; i++) { const x = page.locator('.announcements-modal-close'); if (!(await x.count())) break; await x.first().click().catch(() => {}); await page.waitForTimeout(300); }
  report.check('the glass phone face is on', await until(async () => (await page.evaluate(() => document.body.dataset.phoneGlass)) === 'phone', 15000));

  // ── 10. The "Your Mac" sheet ──
  const cdp = await ctx.newCDPSession(page);
  await page.locator('[data-testid="pg-mac-disc"]').tap();
  await page.waitForTimeout(90);
  const dyIn = await sheetDy(page);
  await shot(page, 'sheet-1-rising');
  report.check('10: the sheet rises from below (mid-slide it is still well below its rest)', dyIn !== null && dyIn > 40, String(dyIn));
  await page.waitForTimeout(600);
  report.check('10: then rests at the bottom edge', (await sheetDy(page)) === 0, String(await sheetDy(page)));
  await shot(page, 'sheet-2-open');

  const box = await page.locator('[data-testid="pg-disc-sheet"]').boundingBox();
  // A short pull: the sheet follows the finger, then springs back.
  await drag(cdp, 195, box.y + 30, box.y + 90, { hold: true });
  const dyHeld = await sheetDy(page);
  await shot(page, 'sheet-3-dragging');
  report.check('10: a drag moves the sheet with the finger', dyHeld !== null && dyHeld >= 40, String(dyHeld));
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForTimeout(450);
  report.check('10: a short slow pull springs back and stays open', (await sheetDy(page)) === 0 && (await page.locator('[data-testid="pg-disc-sheet"]').count()) === 1, String(await sheetDy(page)));

  // A long pull closes it, sliding out.
  await drag(cdp, 195, box.y + 30, box.y + 30 + Math.max(160, box.height * 0.4), { steps: 14, stepMs: 20 });
  await page.waitForTimeout(80);
  const dyOut = await sheetDy(page);
  await shot(page, 'sheet-4-closing');
  report.check('10: a long pull slides it out (still on screen mid-slide, below where it was let go)', dyOut !== null && dyOut > 100, String(dyOut));
  report.check('10: and then it is gone', await until(async () => (await page.locator('[data-testid="pg-disc-sheet"]').count()) === 0, 2000));

  // ✕ slides it out too.
  await page.locator('[data-testid="pg-mac-disc"]').tap();
  await page.waitForTimeout(600);
  await page.locator('[data-testid="pg-disc-close"]').tap();
  await page.waitForTimeout(80);
  const dyX = await sheetDy(page);
  report.check('10: ✕ slides it out instead of cutting it', dyX !== null && dyX > 20, String(dyX));
  report.check('10: and then it is gone (✕)', await until(async () => (await page.locator('[data-testid="pg-disc-sheet"]').count()) === 0, 2000));
  await shot(page, 'sheet-5-closed');

  // ── 11. Apps open on the phone ──
  await page.locator('[data-testid="pg-tab-apps"]').tap();
  report.check('11: the Apps tab lists the two Apps', await until(async () => (await page.locator('[data-testid="app-phone-open"]').count()) === 2, 10000));
  await shot(page, 'apps-1-list');
  await page.locator('[data-testid="app-phone-open"]').nth(1).tap();
  report.check('11: a failed lease says why at once (address_down), not "try again"', await until(async () => (await page.getByText("Mac'in kalıcı adresi", { exact: false }).count()) > 0 || (await page.getByText("permanent address is not coming up", { exact: false }).count()) > 0, 3000));
  await shot(page, 'apps-2-address-down');
  await page.locator('[data-testid="app-phone-open"]').first().tap();
  await page.waitForTimeout(1900);
  const label = await page.locator('[data-testid="app-phone-open"]').first().textContent().catch(() => '');
  const progress = await page.locator('[data-testid="app-phone-progress"]').first().textContent().catch(() => '');
  await shot(page, 'apps-3-opening');
  report.check('acilis-hiz: the line under it names the step the Mac reports', /address|adres/i.test(progress ?? ''), progress);
  report.check('11: one tap keeps "Opening…" while the address comes up', /Open|Açıl/i.test(label ?? '') && (await page.locator('[data-testid="app-phone-open"]').first().isDisabled()), label);
  report.check('11: after three "not ready" answers the same tap reaches the App\'s install page', await until(async () => opened.length === 1, 15000), JSON.stringify({ asks, opened }));
  report.check('11: the phone is on the App\'s page', await until(async () => page.url().includes('/__share/install'), 5000), page.url());
  await shot(page, 'apps-4-opened');

  // ── telefon-app-acilis-hiz: a cold reload draws the last known tiles before the Mac answers ──
  appsDelay = 4000;
  await page.goBack({ waitUntil: 'domcontentloaded' }).catch(() => {});
  const t0 = Date.now();
  await page.reload({ waitUntil: 'domcontentloaded' });
  await until(async () => (await page.evaluate(() => document.body.dataset.phoneGlass)) === 'phone', 15000);
  await page.locator('[data-testid="pg-tab-apps"]').tap();
  const drawn = await until(async () => (await page.locator('[data-testid="app-phone-open"]').count()) === 2, 3000);
  const tilesMs = Date.now() - t0;
  await shot(page, 'apps-5-cold-last-known');
  console.log(`  cold reload: tiles on screen after ${tilesMs} ms (the Mac's Apps answer held back ${appsDelay} ms)`);
  report.check('acilis-hiz: a cold reload shows the last known tiles before the Mac answers', drawn && tilesMs < appsDelay, `${tilesMs} ms`);
  appsDelay = 0;

  const real = errors.filter((e) => !/Failed to load resource/.test(e));
  report.check('no console errors', real.length === 0, real.join(' | '));
} catch (e) {
  report.fails.push(`crashed: ${e?.stack ?? e}`);
  console.error(e);
} finally {
  await browser?.close().catch(() => {});
  server?.kill('SIGTERM');
}
console.log(`\n${report.pass} passed, ${report.fails.length} failed`);
if (report.fails.length) console.log(report.fails.map((f) => `  - ${f}`).join('\n'));
process.exit(report.fails.length ? 1 : 0);
