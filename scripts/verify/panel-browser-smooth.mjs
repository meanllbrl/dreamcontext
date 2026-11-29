#!/usr/bin/env node
/**
 * Is the panel browser smooth? Measured end to end, Smooth off and on (task tarayici-smooth-kasma).
 * Not a pass/fail suite: a MEASUREMENT, run on the build before a change and after it, same scenario.
 *
 *   node scripts/verify/panel-browser-smooth.mjs [--cli dist/index.js] [--label after] [--engines webkit,chromium] [--seconds 8] [--video]
 *
 * THE STAGE: the real dashboard server from a built dist (scratch HOME, stand-in `claude` as the
 * Super), the real dashboard in Playwright WebKit (the app's WKWebView engine) and Chromium at
 * 1280x832, DPR 2 (the owner's Retina Mac). The main Super's Browser tab opens a local test page:
 * a full-page moving picture with noise (a playing video's JPEG weight) and three marker squares
 * whose colours ENCODE values the dashboard reads back off the painted picture:
 *   A = the page's clock (4 ms units) -> how old the picture on screen is (glass to glass)
 *   B = the page's scroll position     -> wheel-to-paint latency and how long a scroll keeps going
 *   C = a mousedown counter            -> click-to-paint latency
 *
 * PER ENGINE x MODE (smooth off / on), each scenario a --seconds window:
 *   watch   the picture plays: painted fps, picture age p50/p95/max, the dashboard's frame gaps
 *           (rAF p95/max, gaps over 50 ms), long tasks (Chromium), socket frames/s, CPU of the
 *           dashboard server (node) and of the panel's Chrome
 *   scroll  a wheel tick every 30 ms for 2 s, then hands off: first response, and how long the
 *           picture keeps scrolling after the last tick (a queue drains), the picture age meanwhile
 *   click   10 clicks 400 ms apart: click-to-paint p50/max
 * Writes tmp/panel-smooth/<label>.json and prints it. --video records one 10 s clip per engine
 * with Smooth on (playing, scroll, clicks) into tmp/panel-smooth/<label>-<engine>.webm.
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { chmodSync, createWriteStream, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { cleanEnv, freePort, superStandin, toMainStage, until } from './lib/super-scratch.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const { values } = parseArgs({
  options: {
    cli: { type: 'string', default: join(REPO, 'dist', 'index.js') },
    label: { type: 'string', default: 'after' },
    engines: { type: 'string', default: 'webkit,chromium' },
    seconds: { type: 'string', default: '8' },
    video: { type: 'boolean', default: false },
    viewport: { type: 'string', default: '1280x832' },
    busy: { type: 'string', default: '0' },
    hiccup: { type: 'string', default: '0' },
  },
});
const CLI = resolve(values.cli);
const OUT = join(REPO, 'tmp', 'panel-smooth');
const SECONDS = Number(values.seconds);
const [VW, VH] = values.viewport.split('x').map(Number);
/** Main-thread work the app itself does (a streaming chat, the stage): this many ms busy in every 100. */
const BUSY = Number(values.busy);
/** One long stall of this many ms every 2 s (a big re-render, a burst of chat): what piles up behind it. */
const HICCUP = Number(values.hiccup);
const SCRATCH = join(tmpdir(), `dc-verify-panel-smooth-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const VAULT = 'lumen';
const PROJ = join(SCRATCH, VAULT);
const KEY = 'verifyOwnerKey_0123456789abcdefghijklmnopqrstuv';
const SHELL = `window.__TAURI_INTERNALS__ = { invoke: async (cmd) => (cmd === 'owner_key' ? ${JSON.stringify(KEY)} : cmd === 'confirm_dialog' ? true : null), transformCallback: () => 0, metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } } }; window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── The test page ────────────────────────────────────────────────────────────────────────────
// Markers: 48x48 squares at CSS (8..56, 8..56), (64..), (120..); value v (12 bits) -> rgb nibbles x17.
const PAGE_HTML = `<!doctype html><title>Smooth probe</title><style>
html,body{margin:0;background:#000}body{height:20000px}canvas{position:fixed;inset:0;width:100vw;height:100vh}
.m{position:fixed;top:8px;width:48px;height:48px;z-index:2}#a{left:8px}#b{left:64px}#c{left:120px}</style>
<canvas id=v></canvas><div class=m id=a></div><div class=m id=b></div><div class=m id=c></div><script>
const enc=(v)=>{v&=4095;return 'rgb('+((v>>8)&15)*17+','+((v>>4)&15)*17+','+(v&15)*17+')'};
const cv=document.getElementById('v'),x=cv.getContext('2d');let n=0,clicks=0,noise=null;
const A=document.getElementById('a'),B=document.getElementById('b'),C=document.getElementById('c');
addEventListener('mousedown',()=>{clicks++});
function f(){const w=innerWidth,h=innerHeight;if(cv.width!==w||cv.height!==h){cv.width=w;cv.height=h;noise=x.createImageData(w,h)}
const d=noise.data;for(let i=0;i<d.length;i+=4){const r=(Math.random()*255)|0;d[i]=r;d[i+1]=(r+n*5)&255;d[i+2]=(n*3)&255;d[i+3]=255}
x.putImageData(noise,0,0);x.fillStyle='hsl('+(n*3%360)+',70%,45%)';x.beginPath();x.arc((n*6)%w,h/2+Math.sin(n/9)*h/4,60,0,7);x.fill();n++;
A.style.background=enc(Math.floor(Date.now()/4));B.style.background=enc(Math.floor(scrollY/20));C.style.background=enc(clicks);requestAnimationFrame(f)}f();
</script>`;

// ── The dashboard-side probe (init script) ──────────────────────────────────────────────────
const PROBE = `(() => {
  const P = window.__probe = { gaps: [], paints: [], ages: [], scroll: [], clicks: [], wsFrames: 0, longTasks: [], downs: [] };
  addEventListener('pointerdown', () => P.downs.push(Date.now()), true);
  if (${BUSY} > 0) setInterval(() => { const e = performance.now() + ${BUSY}; while (performance.now() < e) {} }, 100);
  if (${HICCUP} > 0) setInterval(() => { const e = performance.now() + ${HICCUP}; while (performance.now() < e) {} }, 2000);
  const W = window.WebSocket;
  window.WebSocket = class extends W { constructor(...a) { super(...a); this.addEventListener('message', (e) => { if (typeof e.data === 'string' && e.data.includes('"browser_frame"')) P.wsFrames++; }); } };
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) P.longTasks.push(e.duration); }).observe({ entryTypes: ['longtask'] }); } catch {}
  const cv = document.createElement('canvas'); cv.width = 3; cv.height = 1;
  const cx = cv.getContext('2d', { willReadFrequently: true });
  const dec = (r, g, b) => (Math.round(r / 17) << 8) | (Math.round(g / 17) << 4) | Math.round(b / 17);
  let lastSrc = null, last = performance.now();
  const tick = () => {
    const t = performance.now();
    P.gaps.push(t - last); last = t;
    const img = document.querySelector('.panel-browser-picture');
    if (img && img.src && img.src !== lastSrc && img.complete && img.naturalWidth > 0) {
      lastSrc = img.src;
      const s = 1;
      try {
        for (let i = 0; i < 3; i++) cx.drawImage(img, (32 + 56 * i) * s, 32 * s, 1, 1, i, 0, 1, 1);
        const d = cx.getImageData(0, 0, 3, 1).data;
        const now = Date.now();
        const a = dec(d[0], d[1], d[2]), b = dec(d[4], d[5], d[6]), c = dec(d[8], d[9], d[10]);
        let age = ((Math.floor(now / 4) & 4095) - a + 4096) % 4096 * 4;
        P.paints.push(t); P.ages.push(age); P.scroll.push([now, b]); P.clicks.push([now, c]);
      } catch {}
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
})();`;

const pct = (arr, p) => { if (!arr.length) return null; const s = [...arr].sort((a, b) => a - b); return +s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))].toFixed(1); };

/** CPU seconds (user+sys) summed over processes whose command line matches. */
function cpuOf(match) {
  const out = execFileSync('ps', ['-A', '-o', 'time=,command='], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  let sum = 0;
  for (const line of out.split('\n')) {
    const m = line.trim().match(/^(\S+)\s+(.*)$/);
    if (!m || !match(m[2])) continue;
    const parts = m[1].split(':').map(Number);
    sum += parts.length === 3 ? parts[0] * 3600 + parts[1] * 60 + parts[2] : parts[0] * 60 + parts[1];
  }
  return sum;
}
const pidCpu = (pid) => { try { const t = execFileSync('ps', ['-o', 'time=', '-p', String(pid)], { encoding: 'utf8' }).trim().split(':').map(Number); return t.length === 3 ? t[0] * 3600 + t[1] * 60 + t[2] : t[0] * 60 + t[1]; } catch { return 0; } };
const chromeCpu = () => cpuOf((c) => c.includes('Chrome') && c.includes(SCRATCH));

function setup(cliPath) {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(PROJ, '_dream_context', 'state'), OUT]) mkdirSync(d, { recursive: true });
  writeFileSync(join(HOME, '.dreamcontext', 'agent-ui.json'), `${JSON.stringify({
    enabled: true, restoreTabs: true, defaultAgent: 'claude', autoTitle: false, hotkey: 'Ctrl+A', renderer: 'dom',
    chatView: true, screenMigrated: true, chatPermissionMode: 'auto', chatDefaultModel: '', chatDefaultEffort: '', lightMode: 'off', superAgent: true,
  }, null, 2)}\n`);
  spawnSync('git', ['-C', PROJ, 'init', '-q'], { encoding: 'utf-8' });
  mkdirSync(join(HOME, '.local', 'bin'), { recursive: true });
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, superStandin({ reports: join(SCRATCH, 'reports.ndjson'), cli: cliPath, main: "return 'Tamam.';" }));
  chmodSync(bin, 0o755);
  const r = spawnSync(process.execPath, [cliPath, 'vaults', 'add', VAULT, PROJ], { env: cleanEnv(HOME), encoding: 'utf-8' });
  if (r.status !== 0) throw new Error(`vaults add failed: ${r.stderr || r.stdout}`);
}

async function startServer(port) {
  const PATH = [join(HOME, '.local', 'bin'), '/usr/bin', '/bin', '/usr/sbin', '/sbin', dirname(process.execPath)].join(':');
  const srv = spawn(process.execPath, [CLI, 'dashboard', '--no-open', '-p', String(port)], { cwd: PROJ, env: { ...cleanEnv(HOME), PATH, DREAMCONTEXT_OWNER_KEY_STDIN: '1' }, stdio: ['pipe', 'pipe', 'pipe'] });
  srv.stdin.write(`${KEY}\n`);
  const log = createWriteStream(join(SCRATCH, 'server.log'));
  srv.stdout.pipe(log); srv.stderr.pipe(log);
  for (const end = Date.now() + 30_000; Date.now() < end;) {
    try { if ((await fetch(`http://127.0.0.1:${port}/`)).ok) return srv; } catch { /* not up */ }
    await sleep(300);
  }
  srv.kill();
  throw new Error('dashboard server did not come up');
}

const reset = (page) => page.evaluate(() => { const P = window.__probe; P.gaps = []; P.paints = []; P.ages = []; P.scroll = []; P.clicks = []; P.wsFrames = 0; P.longTasks = []; P.downs = []; });
const take = (page) => page.evaluate(() => JSON.parse(JSON.stringify(window.__probe)));

async function watchWindow(page, srv) {
  await reset(page);
  const c0 = chromeCpu(), n0 = pidCpu(srv.pid), t0 = Date.now();
  await sleep(SECONDS * 1000);
  const wall = (Date.now() - t0) / 1000;
  const c1 = chromeCpu(), n1 = pidCpu(srv.pid);
  const P = await take(page);
  return {
    paintedFps: +(P.paints.length / wall).toFixed(1),
    socketFramesPerS: +(P.wsFrames / wall).toFixed(1),
    ageP50: pct(P.ages, 50), ageP95: pct(P.ages, 95), ageMax: pct(P.ages, 100),
    gapP95: pct(P.gaps, 95), gapMax: pct(P.gaps, 100), gapsOver50: P.gaps.filter((g) => g > 50).length,
    longTasks: P.longTasks.length, longTaskMs: Math.round(P.longTasks.reduce((a, b) => a + b, 0)),
    chromeCpuPct: +(((c1 - c0) / wall) * 100).toFixed(0), serverCpuPct: +(((n1 - n0) / wall) * 100).toFixed(0),
  };
}

async function scrollWindow(page, box) {
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await reset(page);
  const t0 = Date.now();
  const ticks = Math.round(2000 / 30);
  for (let i = 0; i < ticks; i++) { await page.mouse.wheel(0, 60); await sleep(30); }
  const tLast = Date.now();
  await sleep(6000);
  const P = await take(page);
  const s = P.scroll;
  const start = s.find(([t]) => t >= t0)?.[1] ?? s[0]?.[1] ?? 0;
  const firstMove = s.find(([t, v]) => t >= t0 && v !== start);
  const final = s.length ? s[s.length - 1][1] : start;
  const settled = s.find(([t, v]) => v === final && t >= t0);
  const during = P.ages.filter((_, i) => P.paints[i] !== undefined);
  // Back to the top for the next run.
  for (let i = 0; i < 5; i++) await page.keyboard.press('Home').catch(() => {});
  return {
    firstResponseMs: firstMove ? firstMove[0] - t0 : null,
    keepsScrollingMs: settled ? Math.max(0, settled[0] - tLast) : null,
    scrolledUnits: (final - start + 4096) % 4096,
    paintedFps: +(P.paints.length / ((Date.now() - t0) / 1000)).toFixed(1),
    ageP95: pct(during, 95), ageMax: pct(during, 100),
    gapMax: pct(P.gaps, 100), gapsOver50: P.gaps.filter((g) => g > 50).length,
  };
}

async function clickWindow(page, box) {
  await reset(page);
  for (let i = 0; i < 10; i++) { await page.mouse.click(box.x + box.width * 0.6, box.y + box.height * 0.6); await sleep(400); }
  await sleep(1500);
  const P = await take(page);
  // Each press: the first painted picture whose counter moved past the one before it.
  const lat = [];
  let prev = P.clicks.find(([t]) => t <= (P.downs[0] ?? 0))?.[1] ?? (P.clicks[0]?.[1] ?? 0);
  for (const d of P.downs) {
    const hit = P.clicks.find(([t, v]) => t >= d && v !== prev);
    if (!hit) { lat.push(5000); continue; }
    lat.push(hit[0] - d); prev = hit[1];
  }
  return { clickP50: pct(lat, 50), clickMax: pct(lat, 100), clicks: lat.length };
}

async function setSmooth(page, on) {
  const sw = page.locator('[data-testid="panel-browser-fluid"]');
  if ((await sw.getAttribute('aria-checked')) !== String(on)) await sw.click();
  await until(page, async () => (await sw.getAttribute('aria-checked')) === String(on), 5000);
  await sleep(2500);
}

async function runEngine(pw, name, base, pageUrl, srv) {
  const browser = await pw[name].launch();
  const vdir = join(SCRATCH, `video-${name}`);
  const context = await browser.newContext({ viewport: { width: VW, height: VH }, deviceScaleFactor: 2, ...(values.video ? { recordVideo: { dir: vdir, size: { width: VW, height: VH } } } : {}) });
  await markAnnouncementsSeen(context, base);
  await context.addInitScript(SHELL);
  await context.addInitScript(PROBE);
  const page = await context.newPage();
  const out = {};
  try {
    await page.goto(`${base}/?vault=${VAULT}`, { waitUntil: 'domcontentloaded' });
    await sleep(2500);
    for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await sleep(100); }
    if (!(await toMainStage(page))) throw new Error('main Super did not open');
    await page.locator('[data-testid="super-page-tabs-browser"]').click();
    await sleep(600);
    await page.locator('[data-testid="panel-browser-address"]').fill(pageUrl);
    await page.keyboard.press('Enter');
    const picture = page.locator('.panel-browser-picture');
    if (!(await until(page, async () => (await picture.count()) === 1 && (await picture.evaluate((i) => i.naturalWidth > 0)), 60000))) throw new Error('no picture');
    await sleep(3000);
    const box = await picture.boundingBox();
    if (values.video) {
      await setSmooth(page, true);
      await sleep(3000);
      for (let i = 0; i < 50; i++) { await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await page.mouse.wheel(0, 60); await sleep(30); }
      await sleep(2500);
      for (let i = 0; i < 4; i++) { await page.mouse.click(box.x + box.width * 0.6, box.y + box.height * 0.6); await sleep(400); }
      await sleep(1000);
      return { video: true };
    }
    for (const smooth of [false, true]) {
      await setSmooth(page, smooth);
      const mode = smooth ? 'smoothOn' : 'smoothOff';
      out[mode] = { watch: await watchWindow(page, srv), scroll: await scrollWindow(page, box), click: await clickWindow(page, box) };
      console.log(`  ${name} ${mode}: ${JSON.stringify(out[mode])}`);
    }
  } finally {
    await context.close().catch(() => {});
    await browser.close().catch(() => {});
    if (values.video) {
      try {
        const f = readdirSync(vdir).find((x) => x.endsWith('.webm'));
        if (f) { renameSync(join(vdir, f), join(OUT, `${values.label}-${name}.webm`)); console.log(`  video ${join(OUT, `${values.label}-${name}.webm`)}`); }
      } catch { /* none */ }
    }
  }
  return out;
}

async function main() {
  setup(CLI);
  // The picture's frame width equals the page's CSS width (deviceScaleFactor 0 -> 1 in headless):
  // the probe reads markers at CSS coordinates scaled by naturalWidth / frame width = 1.
  const pages = createServer((_req, res) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(PAGE_HTML); });
  const pagePort = await new Promise((r) => pages.listen(0, '127.0.0.1', () => r(pages.address().port)));
  const port = await freePort();
  const srv = await startServer(port);
  const pw = await import('playwright');
  const result = { label: values.label, cli: CLI, seconds: SECONDS, at: new Date().toISOString() };
  try {
    for (const e of values.engines.split(',')) result[e] = await runEngine(pw, e, `http://127.0.0.1:${port}`, `http://127.0.0.1:${pagePort}/`, srv);
  } finally {
    srv.kill('SIGTERM');
    pages.close();
    await sleep(1500);
    spawnSync('pkill', ['-f', SCRATCH]);
    rmSync(SCRATCH, { recursive: true, force: true });
  }
  if (!values.video) writeFileSync(join(OUT, `${values.label}.json`), `${JSON.stringify(result, null, 2)}\n`);
  console.log(JSON.stringify(result));
}

main().then(() => process.exit(0), (err) => { console.error(err); process.exit(1); });
