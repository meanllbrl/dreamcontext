#!/usr/bin/env node
/**
 * The phone app's opening animation (owner 2026-12-11: "Mac uygulaması açılış animasyonu ...
 * mobil uygulamada da gelmeli splash olarak").
 *
 *   npm run build && node scripts/verify/phone-splash.mjs check [outDir]
 *   npm run build && node scripts/verify/phone-splash.mjs serve [outDir]     (keeps a server up for the iOS Simulator)
 *
 * WHAT IT DRIVES: the real dashboard server (scratch HOME) with Mac mode on and
 * DREAMCONTEXT_MAC_VERIFY_FAKE_TUNNEL=1 (the real phone listener, gate and route policy on loopback).
 *
 * check (Chromium, iPhone 13 at 390x844, dark and light):
 *   - every launch image + the clip + the still answer 200 with NO cookie (what iOS fetches)
 *   - the page links one launch image per size and scheme, each decoding at its pixel size
 *   - a normal browser tab (not standalone) shows no splash and never downloads the clip
 *   - a cold start of the home-screen app (display-mode standalone, faked by an init script)
 *     shows the splash, ends it as soon as the first screen is drawn, a relaunch soon after the
 *     app was on screen (iOS ended its process) shows none, one after 31 minutes away shows it
 *     again (owner 2026-12-13), and a second load in the
 *     same session (a return from background) shows none
 *   - reduced motion shows the still lockup, no <video>
 *   - time to the first screen with and without the splash (median of N cold loads)
 * serve: prints the pairing URL; with DC_FAKE_STANDALONE=1 the SERVED index.html reports itself
 *   standalone (an iOS Simulator cannot add to the Home Screen from the command line); the file is
 *   restored on exit.
 */
import { spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const MODE = process.argv[2] === 'serve' ? 'serve' : 'check';
const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(realpathSync(tmpdir()), 'dreamcontext-verify-phone-splash');
const HOME = join(SCRATCH, 'home');
const PROJ = join(SCRATCH, 'proj');
const OUT = process.argv[3] ? resolve(process.argv[3]) : join(REPO, 'tmp', 'verify', 'phone-splash');
const CLI = join(REPO, 'dist', 'index.js');
const INDEX = join(REPO, 'dist', 'dashboard', 'index.html');
const INDEX_BAK = `${INDEX}.verify-orig`;

const report = {
  pass: 0, fails: [],
  check(label, cond, detail) {
    if (cond) { this.pass++; console.log(`  ✓ ${label}`); }
    else { this.fails.push(label); console.log(`  ✗ ${label}${detail ? `\n      ${detail}` : ''}`); }
  },
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000, step = 200) {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { if (await fn()) return true; } catch { /* retry */ } await sleep(step); }
  return false;
}
const cli = (args, cwd = PROJ) => spawnSync(process.execPath, [CLI, ...args], { cwd, env: { ...process.env, HOME }, encoding: 'utf-8' });
const freePort = () => new Promise((res, rej) => {
  const srv = net.createServer();
  srv.on('error', rej);
  srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => res(port)); });
});
const mac = async (port, method, path, body) => {
  const res = await fetch(`http://127.0.0.1:${port}/api/handsfree/mac/${path}`, {
    method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
};
const pngSize = (b) => (b.length > 24 && b.readUInt32BE(0) === 0x89504e47 ? [b.readUInt32BE(16), b.readUInt32BE(20)] : null);

function setupScratch() {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), PROJ, OUT]) mkdirSync(d, { recursive: true });
  spawnSync('git', ['init', '-q'], { cwd: PROJ });
  cli(['init', '-y', '--name', 'proj', '--description', 'A scratch project for the phone splash check'], PROJ);
  const r = cli(['vaults', 'add', 'proj', PROJ], PROJ);
  if (r.status !== 0) throw new Error(`vaults add: ${r.stderr || r.stdout}`);
}

async function startServer(port) {
  const PATH = ['/usr/bin', '/bin', '/usr/sbin', '/sbin', dirname(process.execPath)].join(':');
  const srv = spawn(process.execPath, [CLI, 'dashboard', '--no-open', '-p', String(port)], {
    cwd: PROJ,
    env: { ...process.env, HOME, PATH, DREAMCONTEXT_DESKTOP: '1', DREAMCONTEXT_MAC_VERIFY_POWER_LOG: join(SCRATCH, 'power.log'), DREAMCONTEXT_MAC_VERIFY_FAKE_TUNNEL: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  srv.stderr.on('data', (d) => { const s = String(d); if (/error/i.test(s)) process.stderr.write(`[server] ${s}`); });
  if (await until(async () => (await fetch(`http://127.0.0.1:${port}/`)).ok, 30000, 300)) return srv;
  srv.kill();
  throw new Error('dashboard server did not come up');
}

const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];

let server = null;
let browser = null;
const restore = () => { if (existsSync(INDEX_BAK)) { copyFileSync(INDEX_BAK, INDEX); rmSync(INDEX_BAK); } };
process.on('exit', restore);
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { server?.kill(); restore(); process.exit(1); });

try {
  console.log(`· build: ${CLI}`);
  restore();
  // A scratch edit of the BUILT page (restored on exit): DC_FAKE_STANDALONE=1 makes it report itself
  // a home-screen app (an iOS Simulator cannot add to the Home Screen from the command line);
  // DC_DELAY_MS=n starts the app's own script n ms late (a slow tunnel), so the animation has
  // something to cover.
  if (process.env.DC_FAKE_STANDALONE === '1' || process.env.DC_DELAY_MS) {
    copyFileSync(INDEX, INDEX_BAK);
    let html = readFileSync(INDEX, 'utf8');
    if (process.env.DC_FAKE_STANDALONE === '1') html = html.replace('<head>', '<head><script>Object.defineProperty(navigator,"standalone",{get:function(){return true}})</script>');
    const delay = Number(process.env.DC_DELAY_MS || 0);
    if (delay > 0) html = html.replace(/<script type="module"([^>]*?) src="([^"]+)"([^>]*)><\/script>/, (_m, a, src, b) => `<script>setTimeout(function(){var s=document.createElement('script');s.type='module';s.src='${src}';document.head.appendChild(s)},${delay})</script>`);
    writeFileSync(INDEX, html);
  }
  setupScratch();
  const port = await freePort();
  server = await startServer(port);
  report.check('Mac mode is set up', (await mac(port, 'POST', 'setup', {})).status === 200);
  const started = await mac(port, 'POST', 'start', { vaults: ['proj'] });
  report.check('Mac mode starts (loopback stand-in tunnel)', started.status === 200 && !!started.json.url);
  const phoneOrigin = new URL(started.json.url).origin;

  if (MODE === 'serve') {
    const qr = (await mac(port, 'POST', 'qr')).json.url;
    writeFileSync(join(OUT, 'serve.json'), JSON.stringify({ origin: phoneOrigin, qr, port }));
    console.log(`SERVE ${JSON.stringify({ origin: phoneOrigin, qr })}`);
    await new Promise(() => {});
  }

  // ── public assets, no cookie ──
  const sizes = [[1290, 2796], [1179, 2556], [1170, 2532], [1284, 2778], [1125, 2436], [1242, 2688], [828, 1792], [1206, 2622], [1320, 2868]];
  for (const scheme of ['dark', 'light']) {
    for (const [w, h] of sizes) {
      const r = await fetch(`${phoneOrigin}/splash/launch-${scheme}-${w}x${h}.png`);
      const b = Buffer.from(await r.arrayBuffer());
      report.check(`launch-${scheme}-${w}x${h}.png: 200 png at its size, no cookie`, r.status === 200 && JSON.stringify(pngSize(b)) === JSON.stringify([w, h]), `${r.status} ${JSON.stringify(pngSize(b))}`);
    }
  }
  for (const f of ['splash.mp4', 'splash-light.mp4', 'splash-still.jpg', 'splash-still-light.jpg']) {
    const r = await fetch(`${phoneOrigin}/splash/${f}`);
    report.check(`/splash/${f} answers 200 with no cookie`, r.status === 200, String(r.status));
  }
  const trav = await fetch(`${phoneOrigin}/splash/%2e%2e/api/handsfree/mac/status`);
  report.check('a path walking out of /splash/ is not public', trav.status !== 200, String(trav.status));

  const { chromium, devices } = await import('@playwright/test');
  browser = await chromium.launch();
  const STANDALONE = `(() => { const mm = window.matchMedia.bind(window); window.matchMedia = (q) => /display-mode:\\s*standalone/.test(q) ? { matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} } : mm(q); Object.defineProperty(navigator, 'standalone', { get: () => true }); })();`;
  // The app plays the clip only on an OPEN: not on screen for 30 min (owner 2026-12-13, a relaunch
  // after iOS ended the process is a return). Signing in already put the app on screen, so a page
  // that stands for "opened after a long time away" ages the stamp first.
  const aged = (p) => p.addInitScript(() => { try { localStorage.setItem('dc-phone-seen', String(Date.now() - 2 * 3600_000)); } catch { /* none */ } });
  const newCtx = async (scheme, extra = {}) => browser.newContext({ ...devices['iPhone 13'], viewport: { width: 390, height: 844 }, colorScheme: scheme, ...extra });
  const signIn = async (ctx) => {
    const qr = (await mac(port, 'POST', 'qr')).json.url;
    const page = await ctx.newPage();
    await page.goto(qr, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    await until(async () => page.url().includes('vault='), 25000);
    await page.close();
  };

  for (const scheme of ['dark', 'light']) {
    console.log(`\n· ${scheme}`);
    const ctx = await newCtx(scheme);
    await signIn(ctx);
    // 1. a normal tab: no splash, no clip download
    const tab = await ctx.newPage();
    const clipReqs = [];
    tab.on('request', (r) => { if (r.url().includes('/splash/splash')) clipReqs.push(r.url()); });
    await tab.goto(`${phoneOrigin}/`, { waitUntil: 'domcontentloaded' });
    await until(async () => (await tab.locator('#root *').count()) > 0, 15000);
    report.check(`${scheme}: a browser tab shows no splash and never fetches the clip`, (await tab.locator('#dc-splash').evaluate((e) => getComputedStyle(e).display)) === 'none' && clipReqs.length === 0, JSON.stringify(clipReqs));
    const links = await tab.evaluate(() => [...document.querySelectorAll('link[rel="apple-touch-startup-image"]')].map((l) => l.getAttribute('media')));
    report.check(`${scheme}: the page links 18 launch images`, links.length === 18, String(links.length));
    await tab.close();
    await ctx.close();

    // 2. cold start of the home-screen app
    const ctx2 = await newCtx(scheme);
    await ctx2.addInitScript(STANDALONE);
    await signIn(ctx2);
    const app = await ctx2.newPage();
    await aged(app);
    await app.goto(`${phoneOrigin}/`, { waitUntil: 'commit' });
    const seen = await until(async () => (await app.locator('#dc-splash').count()) > 0 && (await app.locator('html.dc-splash-on').count()) > 0, 8000, 20);
    report.check(`${scheme}: a cold start of the app shows the splash`, seen);
    await sleep(700);
    await app.screenshot({ path: join(OUT, `splash-${scheme}-mid.png`) });
    const gone = await until(async () => (await app.locator('#dc-splash').count()) === 0, 8000, 50);
    report.check(`${scheme}: the splash ends once the first screen is drawn`, gone);
    await until(async () => (await app.getByTestId('pg-home').count()) > 0, 15000);
    await app.screenshot({ path: join(OUT, `after-${scheme}.png`) });
    // 3. return from background: same session, the page loads again (a reload keeps sessionStorage)
    await app.reload({ waitUntil: 'commit' });
    await sleep(400);
    report.check(`${scheme}: a return in the same session shows no splash`, (await app.locator('html.dc-splash-on').count()) === 0);
    // 4. iOS ended the process while the app was away and starts it fresh (a new page, a fresh
    //    navigation, no referrer): within 30 min of the last time on screen it is a return.
    await app.close();
    const back = await ctx2.newPage();
    await back.goto(`${phoneOrigin}/`, { waitUntil: 'commit' });
    await sleep(400);
    const backKind = await back.evaluate(() => window.__dcLaunch?.kind ?? null).catch(() => null);
    report.check(`${scheme}: a relaunch soon after the app was on screen shows no splash`, (await back.locator('html.dc-splash-on').count()) === 0 && backKind === 'relaunch', String(backKind));
    await until(async () => (await back.getByTestId('pg-home').count()) > 0, 15000);
    await back.screenshot({ path: join(OUT, `relaunch-${scheme}.png`) });
    await back.close();
    // 5. the same start after 31 minutes away is an open again
    const later = await ctx2.newPage();
    await later.addInitScript(() => { try { localStorage.setItem('dc-phone-seen', String(Date.now() - 31 * 60_000)); } catch { /* none */ } });
    await later.goto(`${phoneOrigin}/`, { waitUntil: 'commit' });
    const again = await until(async () => (await later.locator('html.dc-splash-on').count()) > 0, 8000, 20);
    report.check(`${scheme}: an open after 31 minutes away shows the splash again`, again);
    await ctx2.close();
  }

  // reduced motion
  {
    const ctx = await newCtx('dark', { reducedMotion: 'reduce' });
    await ctx.addInitScript(STANDALONE);
    await signIn(ctx);
    const p = await ctx.newPage();
    await aged(p);
    await p.goto(`${phoneOrigin}/`, { waitUntil: 'commit' });
    await until(async () => (await p.locator('#dc-splash img').count()) > 0, 8000, 20);
    report.check('reduced motion: the still lockup, no video', (await p.locator('#dc-splash img').count()) === 1 && (await p.locator('#dc-splash video').count()) === 0);
    await p.screenshot({ path: join(OUT, 'splash-reduced-motion.png') });
    await ctx.close();
  }

  // ── time to the first screen, with and without the splash ──
  const slow = async (p) => { const c = await p.context().newCDPSession(p); await c.send('Network.enable'); await c.send('Network.emulateNetworkConditions', { offline: false, latency: 250, downloadThroughput: 250_000, uploadThroughput: 100_000 }); };
  async function firstScreen(withSplash, n, throttle = false) {
    const times = [];
    for (let i = 0; i < n; i++) {
      const ctx = await newCtx('dark');
      if (withSplash) await ctx.addInitScript(STANDALONE);
      await signIn(ctx);
      const p = await ctx.newPage();
      if (throttle) await slow(p);
      if (withSplash) await aged(p);
      await p.addInitScript(() => {
        window.__t0 = performance.now();
        const poll = () => { if (document.querySelector('[data-testid="pg-home"]')) window.__tReady = performance.now(); else requestAnimationFrame(poll); };
        document.addEventListener('DOMContentLoaded', poll);
      });
      await p.goto(`${phoneOrigin}/`, { waitUntil: 'commit' });
      await until(async () => (await p.evaluate(() => window.__tReady ?? null)) != null, 20000, 50);
      times.push(await p.evaluate(() => Math.round(window.__tReady)));
      await ctx.close();
    }
    return times;
  }
  const N = 7;
  await firstScreen(false, 1); // warm the server
  const without = await firstScreen(false, N);
  const withS = await firstScreen(true, N);
  console.log(`\n· first screen (ms from navigation start, ${N} cold loads each)\n    without splash: ${without.join(' ')}  median ${median(without)}\n    with splash:    ${withS.join(' ')}  median ${median(withS)}`);
  writeFileSync(join(OUT, 'timing.json'), JSON.stringify({ without, with: withS, medianWithout: median(without), medianWith: median(withS) }, null, 2));
  // A slow link (250 ms latency, 2 Mbit/s: a phone on a tunnel), the app's own bundle cold each time
  const sWithout = await firstScreen(false, 3, true);
  const sWith = await firstScreen(true, 3, true);
  console.log(`· first screen on a slow link (3 cold loads each)\n    without splash: ${sWithout.join(' ')}  median ${median(sWithout)}\n    with splash:    ${sWith.join(' ')}  median ${median(sWith)}`);
  writeFileSync(join(OUT, 'timing-slow.json'), JSON.stringify({ without: sWithout, with: sWith }, null, 2));
  report.check('slow link: the splash adds no time to the first screen (median within 150 ms)', median(sWith) - median(sWithout) <= 150, `${median(sWithout)} -> ${median(sWith)}`);
  // frames of a cold start whose scripts are slow, the clip already in the HTTP cache (every launch after the first)
  for (const scheme of ['dark', 'light']) {
    const ctx = await newCtx(scheme, { serviceWorkers: 'block' });
    await ctx.addInitScript(STANDALONE);
    await signIn(ctx);
    const warm = await ctx.newPage();
    await warm.goto(`${phoneOrigin}/`, { waitUntil: 'load' });
    await until(async () => (await warm.getByTestId('pg-home').count()) > 0, 15000);
    await warm.close();
    const p = await ctx.newPage();
    await aged(p);
    const t0 = Date.now();
    await p.goto(`${phoneOrigin}/`, { waitUntil: 'commit' });
    for (const at of [150, 600, 1000, 1400, 1800, 2200]) {
      const wait = at - (Date.now() - t0);
      if (wait > 0) await sleep(wait);
      await p.screenshot({ path: join(OUT, `frame-${scheme}-${at}ms.png`) }).catch(() => {});
    }
    await ctx.close();
  }
  report.check('the splash adds no time to the first screen (median within 100 ms)', median(withS) - median(without) <= 100, `${median(without)} -> ${median(withS)}`);
} catch (e) {
  report.check('the run completed', false, String(e?.stack ?? e));
} finally {
  await browser?.close().catch(() => {});
  server?.kill();
}
console.log(`\n${report.pass} passed, ${report.fails.length} failed${report.fails.length ? `: ${report.fails.join('; ')}` : ''}`);
console.log(`screenshots: ${OUT}`);
process.exit(report.fails.length ? 1 : 0);
