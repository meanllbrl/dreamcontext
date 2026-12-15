#!/usr/bin/env node
/**
 * Unit B of the owner's 2026-12-06 phone findings: the list header is solid and the tab bar sits
 * on the safe area (1), a file of any size attaches (5), the window ends on the keyboard (6).
 *
 *   npm run build && node scripts/verify/phone-composer-akici.mjs
 *
 * Real dashboard server (scratch HOME, a scripted `claude`), Chromium as a 402x874 touch phone
 * (the owner's iPhone) with a 34px bottom safe area. The keyboard is the visual viewport made
 * shorter, as iOS does; a grey block stands where the keyboard would be. Shots: DC_SHOTS.
 */

import { spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import { chmodSync, mkdirSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { drawerShown, newChat, openDrawer } from './lib/phone-shell.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(realpathSync(tmpdir()), 'dreamcontext-verify-phone-composer-akici');
const HOME = join(SCRATCH, 'home');
const PROJ = join(SCRATCH, 'proj');
const SHOTS = process.env.DC_SHOTS || join(REPO, 'tmp', 'verify-phone-composer-akici');
const CLI = process.env.DC_CLI || join(REPO, 'dist', 'index.js');
const W = 402;
const H = 874;

const STANDIN = `#!${process.execPath}
const argv = process.argv.slice(2);
if (!argv.includes('stream-json')) { process.stdout.write('{}\\n'); process.exit(0); }
process.stdin.on('data', () => {});
process.stdin.on('end', () => process.exit(0));
`;

const fails = [];
let passed = 0;
const check = (label, cond, detail = '') => {
  if (cond) { passed++; console.log(`  ✓ ${label}`); } else { fails.push(label); console.log(`  ✗ ${label} ${detail}`); }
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
  cli(['init', '-y', '--name', 'proj', '--description', 'A scratch project for the composer check']);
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

const gapUnder = (page, selector) => page.evaluate((s) => {
  const e = [...document.querySelectorAll(s)].find((x) => x.getBoundingClientRect().height > 0);
  return e ? Math.round(innerHeight - e.getBoundingClientRect().bottom) : null;
}, selector);

let server = null;
let browser = null;
try {
  const { chromium, devices } = await import('@playwright/test');
  setupScratch();
  const port = await freePort();
  server = await startServer(port);
  browser = await chromium.launch();
  const ctx = await browser.newContext({ ...devices['iPhone 13'], viewport: { width: W, height: H }, deviceScaleFactor: 3 });
  await ctx.addInitScript(() => {
    document.addEventListener('readystatechange', () => {
      if (document.readyState !== 'interactive' || document.querySelector('meta[name="dreamcontext-surface"]')) return;
      const m = document.createElement('meta'); m.name = 'dreamcontext-surface'; m.content = 'mac'; document.head.appendChild(m);
    });
  });
  const page = await ctx.newPage();
  const consoleErrors = [];
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(`${m.text()} ${m.location()?.url ?? ''}`); });
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { bottom: 34, bottomMax: 34 } });
  await page.goto(`http://127.0.0.1:${port}/?vault=proj`, { waitUntil: 'domcontentloaded' });
  await until(() => drawerShown(page), 25000);
  await page.waitForTimeout(3000);
  for (let i = 0; i < 3; i++) { const x = page.locator('.announcements-modal-close'); if (!(await x.count())) break; await x.first().click().catch(() => {}); await page.waitForTimeout(300); }

  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
  await page.waitForTimeout(300);
  // (1) The list: a solid header, the tab bar on the safe area, the window the measured height.
  const box = await page.evaluate(() => ({
    h: getComputedStyle(document.documentElement).getPropertyValue('--app-h').trim(),
    header: getComputedStyle(document.querySelector('.pg-app-header')).backgroundImage,
    stage: getComputedStyle(document.querySelector('.pg-home')).backgroundImage,
  }));
  check(`the window is measured (--app-h ${box.h})`, box.h === `${H}px`, JSON.stringify(box));
  check('the list header is solid, no fade over dots', box.header === 'none' && box.stage === 'none', JSON.stringify(box));
  const barGap = await gapUnder(page, '.pg-tab-bar-cap');
  check(`the tab bar sits on the safe area (${barGap}px under it, 34 + 8)`, barGap !== null && Math.abs(barGap - 42) <= 2);
  await page.screenshot({ path: join(SHOTS, 'list.png') });

  // (5) A file bigger than the old 25 MB cap (and than one 16 MB part) attaches.
  await newChat(page, 'proj');
  const input = page.locator('.chat-cmp-input:visible').first();
  check('a chat opens', await until(async () => (await input.count()) > 0));
  await input.tap();
  await input.fill('Bu ekran kaydına bak ');
  const big = join(SCRATCH, 'ScreenRecording_12-06-2026.mov');
  writeFileSync(big, Buffer.alloc(80 * 1024 * 1024, 7));
  await page.locator('[data-testid="phone-photo-input"]').first().setInputFiles(big);
  const dropDir = join(PROJ, '_dream_context', 'tmp', 'agent-drops');
  const landed = await until(() => readdirSync(dropDir).some((n) => n.endsWith('ScreenRecording_12-06-2026.mov') && statSync(join(dropDir, n)).size === 80 * 1024 * 1024), 60000);
  check('an 80 MB video lands on the Mac whole, in parts', landed, JSON.stringify((() => { try { return readdirSync(dropDir); } catch { return []; } })()));
  await page.waitForTimeout(800);
  const failedChip = await page.locator('.chat-cmp [data-failed="true"], .chat-cmp .is-failed').count();
  check('its chip is not refused', failedChip === 0);
  await page.screenshot({ path: join(SHOTS, 'video-chip.png') });

  // (6) The keyboard: iOS shortens the visual viewport; the window ends right on it.
  const KB = 336;
  await page.evaluate((kb) => {
    const vv = window.visualViewport;
    Object.defineProperty(vv, 'height', { configurable: true, get: () => window.innerHeight - kb });
    Object.defineProperty(vv, 'offsetTop', { configurable: true, get: () => 0 });
    vv.dispatchEvent(new Event('resize'));
    const k = document.createElement('div');
    k.id = 'fake-kb';
    k.style.cssText = `position:fixed;left:0;right:0;bottom:0;height:${kb}px;background:#3a3d44;z-index:99999;display:grid;place-items:center;color:#c9ccd3;font:600 15px system-ui`;
    k.textContent = 'klavye (simüle)';
    document.body.appendChild(k);
  }, KB);
  await page.waitForTimeout(600);
  const kbGap = await page.evaluate((kb) => {
    const c = [...document.querySelectorAll('.chat-cmp-card')].find((x) => x.getBoundingClientRect().height > 0);
    return c ? Math.round((innerHeight - kb) - c.getBoundingClientRect().bottom) : null;
  }, KB);
  check(`with the keyboard up the composer sits on it (${kbGap}px between)`, kbGap !== null && kbGap >= 0 && kbGap <= 8);
  await page.screenshot({ path: join(SHOTS, 'keyboard.png') });
  await page.evaluate(() => {
    const vv = window.visualViewport;
    delete vv.height; delete vv.offsetTop;
    vv.dispatchEvent(new Event('resize'));
    document.getElementById('fake-kb')?.remove();
  });
  await openDrawer(page);
  // The scratch server has no phone listener: its pairing probe and service worker answer 404 here.
  const real = consoleErrors.filter((e) => !/api\/handsfree\/phone|fetching the script/.test(e));
  check('no console errors', real.length === 0, real.slice(0, 3).join(' | '));
} catch (e) {
  check(`the run finished: ${e?.message ?? e}`, false);
} finally {
  await browser?.close().catch(() => {});
  server?.kill();
}
console.log(`\n${passed} passed, ${fails.length} failed`);
process.exit(fails.length ? 1 : 0);
