#!/usr/bin/env node
/**
 * The keyboard's CLOSE on the phone (owner 2026-12-19 23:02, ScreenRecording: "açılış mükemmel,
 * kapanış takılıyor"). On his iPhone the composer stood still while the keys left, then came down
 * in visible steps with the list jumping under it: the close grew `--app-h` on <html> every frame,
 * which restyled the page and resized the list per frame (~130 ms a frame there).
 *
 *   npm run build && node scripts/verify/phone-klavye-kapanis.mjs [chromium|webkit]
 *
 * Real dashboard server (scratch HOME, a scripted `claude`), a 402x874 touch phone, a chat with a
 * dozen of his messages. The keyboard is the visual viewport made shorter, as iOS does, and stays
 * "up" for 300 ms after the field lets go (iOS reports the close late); a grey block slides down
 * where the keys are. Every frame of the close is sampled: how often the window box is written,
 * where the composer card and his last message are PAINTED (transforms included).
 */

import { spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import { chmodSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { drawerShown, newChat, submit } from './lib/phone-shell.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ENGINE = process.argv[2] === 'webkit' ? 'webkit' : 'chromium';
const SCRATCH = join(realpathSync(tmpdir()), `dreamcontext-verify-klavye-kapanis-${ENGINE}`);
const HOME = join(SCRATCH, 'home');
const PROJ = join(SCRATCH, 'proj');
const SHOTS = process.env.DC_SHOTS || join(REPO, 'tmp', 'verify-klavye-kapanis');
const CLI = process.env.DC_CLI || join(REPO, 'dist', 'index.js');
const W = 402;
const H = 874;
const KB = 336;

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
  cli(['init', '-y', '--name', 'proj', '--description', 'A scratch project for the keyboard close check']);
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

/** Keyboard up: the visual viewport shorter by KB, a grey block where the keys are. */
const keyboardUp = (page) => page.evaluate((kb) => {
  const vv = window.visualViewport;
  Object.defineProperty(vv, 'height', { configurable: true, get: () => window.innerHeight - (window.__kbUp ? kb : 0) });
  Object.defineProperty(vv, 'offsetTop', { configurable: true, get: () => 0 });
  window.__kbUp = true;
  vv.dispatchEvent(new Event('resize'));
  let k = document.getElementById('fake-kb');
  if (!k) {
    k = document.createElement('div');
    k.id = 'fake-kb';
    k.style.cssText = `position:fixed;left:0;right:0;bottom:0;height:${kb}px;background:#3a3d44;z-index:99999;pointer-events:none;transition:transform 200ms cubic-bezier(0.35,0,0.35,1)`;
    document.body.appendChild(k);
  }
  k.style.transform = 'none';
}, KB);

/** The close, as iOS does it: the field lets go, the keys slide down, the viewport reports 300 ms later.
 *  Every frame for 700 ms: box writes, the card's and his last message's painted top. */
const closeAndSample = (page) => page.evaluate(() => new Promise((resolve) => {
  const root = document.documentElement;
  const card = () => [...document.querySelectorAll('.chat-cmp-card')].find((x) => x.getBoundingClientRect().height > 0);
  const last = () => { const b = [...document.querySelectorAll('.chat-msg-user-bubble')]; return b[b.length - 1]; };
  let writes = 0;
  let lastH = root.style.getPropertyValue('--app-h');
  const mo = new MutationObserver(() => { const h = root.style.getPropertyValue('--app-h'); if (h !== lastH) { writes++; lastH = h; } });
  mo.observe(root, { attributes: true, attributeFilter: ['style'] });
  const frames = [];
  const sample = () => frames.push({ t: performance.now(), card: card()?.getBoundingClientRect().top ?? null, msg: last()?.getBoundingClientRect().top ?? null });
  sample();
  const t0 = performance.now();
  document.getElementById('fake-kb').style.transform = 'translateY(100%)';
  document.activeElement?.blur();
  setTimeout(() => { window.__kbUp = false; window.visualViewport.dispatchEvent(new Event('resize')); }, 300);
  // Read what each frame PAINTED: a task queued from the frame's rAF runs after its paint, so the
  // frame's own ResizeObserver work (the list's re-pin and slide) is already in.
  const tick = () => setTimeout(() => {
    sample();
    if (performance.now() - t0 < 700) requestAnimationFrame(tick);
    else { mo.disconnect(); resolve({ writes, frames }); }
  }, 0);
  requestAnimationFrame(tick);
}));

let server = null;
let browser = null;
try {
  const pw = await import('@playwright/test');
  setupScratch();
  const port = await freePort();
  server = await startServer(port);
  browser = await pw[ENGINE].launch();
  const dev = pw.devices['iPhone 13'];
  const ctx = await browser.newContext({ ...dev, viewport: { width: W, height: H }, deviceScaleFactor: 3, ...(ENGINE === 'webkit' ? { isMobile: false } : {}) });
  await ctx.addInitScript(() => {
    document.addEventListener('readystatechange', () => {
      if (document.readyState !== 'interactive' || document.querySelector('meta[name="dreamcontext-surface"]')) return;
      const m = document.createElement('meta'); m.name = 'dreamcontext-surface'; m.content = 'mac'; document.head.appendChild(m);
    });
  });
  const page = await ctx.newPage();
  const consoleErrors = [];
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  await page.goto(`http://127.0.0.1:${port}/?vault=proj`, { waitUntil: 'domcontentloaded' });
  await until(() => drawerShown(page), 25000);
  await page.waitForTimeout(2500);
  for (let i = 0; i < 3; i++) { const x = page.locator('.announcements-modal-close'); if (!(await x.count())) break; await x.first().click().catch(() => {}); await page.waitForTimeout(300); }
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
  const phone = await page.evaluate(() => document.body.dataset.phoneGlass === 'phone' && matchMedia('(hover: none)').matches);
  check(`${ENGINE}: the phone face is on, a touch screen`, phone);

  await newChat(page, 'proj');
  const input = page.locator('.chat-cmp-input:visible').first();
  check('a chat opens', await until(async () => (await input.count()) > 0));
  for (let i = 1; i <= 12; i++) {
    await input.click();
    await input.fill(`Mesaj ${i}: klavye kapanırken yazı kutusu ve liste birlikte aşağı kaymalı, takılmadan.`);
    await submit(page);
    await page.waitForTimeout(250);
  }
  const sent = await until(async () => (await page.locator('.chat-msg-user-bubble').count()) >= 12, 15000);
  check(`his 12 messages are in the list (${await page.locator('.chat-msg-user-bubble').count()})`, sent);

  for (let run = 1; run <= 2; run++) {
    await input.click();
    await keyboardUp(page);
    await page.waitForTimeout(700);
    const up = await page.evaluate(() => {
      const c = [...document.querySelectorAll('.chat-cmp-card')].find((x) => x.getBoundingClientRect().height > 0);
      return { cardBottom: c?.getBoundingClientRect().bottom ?? null, kbTop: window.innerHeight - 336 };
    });
    check(`run ${run}: keyboard up, the composer sits on it (${Math.round(up.kbTop - up.cardBottom)} px)`, up.cardBottom !== null && Math.abs(up.kbTop - up.cardBottom) <= 12);
    if (run === 1) await page.screenshot({ path: join(SHOTS, `${ENGINE}-up.png`) });
    await page.waitForTimeout(400);
    const { writes, frames } = await closeAndSample(page);
    const steps = (k) => frames.slice(1).map((f, i) => (f[k] ?? 0) - (frames[i][k] ?? 0));
    const cs = steps('card');
    const ms = steps('msg');
    const msgTotal = (frames.at(-1).msg ?? 0) - (frames[0].msg ?? 0);
    check(`run ${run}: his last message comes down too (${Math.round(msgTotal)} px)`, frames[0].msg !== null && msgTotal > KB - 60);
    const moving = cs.filter((d) => Math.abs(d) >= 0.5).length;
    const total = (frames.at(-1).card ?? 0) - (frames[0].card ?? 0);
    console.log(`    ${ENGINE} run ${run}: box writes ${writes}; card total ${Math.round(total)} px over ${moving} frames; biggest card step ${Math.round(Math.max(...cs))} px, message ${Math.round(Math.max(...ms))} px; frames ${frames.length}`);
    console.log(`    card steps: ${cs.map((d) => Math.round(d)).join(' ')}`);
    console.log(`    msg  steps: ${ms.map((d) => Math.round(d)).join(' ')}`);
    check(`run ${run}: the window box is written once for the close (${writes})`, writes <= 1);
    check(`run ${run}: the composer comes down the keyboard's height (${Math.round(total)} px)`, total > KB - 60);
    check(`run ${run}: the composer slides over several frames, never jumps (biggest step ${Math.round(Math.max(...cs))} px)`, moving >= 6 && Math.max(...cs) <= 70);
    check(`run ${run}: the composer never goes back up`, cs.every((d) => d >= -1));
    check(`run ${run}: his last message slides with it, never jumps (biggest step ${Math.round(Math.max(...ms))} px)`, Math.max(...ms) <= 70 && ms.every((d) => d >= -1));
    const rest = await page.evaluate(() => {
      const c = [...document.querySelectorAll('.chat-cmp-card')].find((x) => x.getBoundingClientRect().height > 0);
      return { gap: c ? Math.round(window.innerHeight - c.getBoundingClientRect().bottom) : null, transform: c ? getComputedStyle(c).transform : null };
    });
    check(`run ${run}: at rest the card is back on the safe-area gap with no transform left (${rest.gap} px, ${rest.transform})`, rest.gap !== null && rest.gap >= 0 && rest.gap <= 50 && (rest.transform === 'none' || rest.transform === null));
    if (run === 1) await page.screenshot({ path: join(SHOTS, `${ENGINE}-down.png`) });
  }
  const real = consoleErrors.filter((e) => !/api\/handsfree\/phone|fetching the script|Failed to load resource/.test(e));
  check('no console errors', real.length === 0, real.slice(0, 3).join(' | '));
} catch (e) {
  check(`the run finished: ${e?.message ?? e}`, false);
} finally {
  await browser?.close().catch(() => {});
  server?.kill();
}
console.log(`\n${passed} passed, ${fails.length} failed`);
process.exit(fails.length ? 1 : 0);
