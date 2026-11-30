#!/usr/bin/env node
/**
 * Panel browser frame rate and CPU, per mode (task: panel-tarayici-akici).
 *
 *   node scripts/verify/panel-browser-fps.mjs --mirror <compiled browser-mirror.js> [--seconds 10] [--modes watch,fluid] [--scale 2 --quality 80]
 *
 * `--scale` draws the page at that device pixel ratio and (with a mirror that has `setCapture`)
 * captures the pane in device pixels at `--quality`, as the panel does on a Retina screen;
 * without it the page is drawn at 1x with the mirror's default capture (the build before).
 *
 * Starts the panel's headless Chrome (the same switches as `panelChromeArgv`), opens a local page
 * that repaints every display frame (a moving picture, like a playing video), attaches the given
 * mirror build and counts the frames it hands to the pane each second. CPU is the Chrome process
 * group's and this Node process's CPU time over the window, as a percent of one core.
 *
 * Modes: `watch` = the Browser tab shown, fluid mode off (today's default); `fluid` = fluid mode
 * on (only when the mirror has `setFluid`); `paused` = nothing watches (must give 0 frames).
 * Prints one JSON line per mode and exits 0; 78 = no system Chrome.
 */
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const arg = (name, d) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : d; };
const MIRROR = arg('mirror');
const SECONDS = Number(arg('seconds', '10'));
const MODES = arg('modes', 'paused,watch,fluid').split(',');
const SCALE = Number(arg('scale', '0'));
const QUALITY = Number(arg('quality', '60'));
if (!MIRROR) { console.log('usage: --mirror <compiled browser-mirror.js>'); process.exit(2); }
const CHROMES = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', join(homedir(), 'Applications', 'Google Chrome.app', 'Contents', 'MacOS', 'Google Chrome')];
const CHROME = CHROMES.find((p) => existsSync(p));
if (!CHROME) { console.log('HARNESS: no system Chrome'); process.exit(78); }
const { createBrowserMirror } = await import(pathToFileURL(resolve(MIRROR)).href);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const PAGE_HTML = `<!doctype html><title>Moving picture</title><style>html,body{margin:0;background:#111}canvas{display:block;width:100vw;height:100vh}</style>
<canvas id=c></canvas><script>
const c=document.getElementById('c'),x=c.getContext('2d');let n=0;
function f(){c.width=innerWidth;c.height=innerHeight;const w=c.width,h=c.height;
const g=x.createLinearGradient(0,0,w,h);g.addColorStop(0,'hsl('+(n*3%360)+',70%,45%)');g.addColorStop(1,'hsl('+((n*3+180)%360)+',70%,35%)');
x.fillStyle=g;x.fillRect(0,0,w,h);x.fillStyle='#fff';x.beginPath();x.arc((n*6)%w,h/2+Math.sin(n/9)*h/4,40,0,7);x.fill();
x.font='bold 48px sans-serif';x.fillText('frame '+n,24,64);n++;requestAnimationFrame(f)}f();
</script>`;
const pages = createServer((_req, res) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(PAGE_HTML); });
const pagePort = await new Promise((r) => pages.listen(0, '127.0.0.1', () => r(pages.address().port)));
const freePort = () => new Promise((r) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });

const scratch = mkdtempSync(join(tmpdir(), 'panel-fps-'));
const port = await freePort();
const marker = randomBytes(16).toString('hex');
const chrome = spawn(CHROME, ['--headless=new', `--user-data-dir=${join(scratch, 'profile')}`, `--remote-debugging-port=${port}`, `--dc-spawn=${marker}`,
  '--use-mock-keychain', '--password-store=basic', '--disable-sync', '--no-first-run', '--no-default-browser-check', ...(SCALE > 1 ? [`--force-device-scale-factor=${SCALE}`] : []), 'about:blank'], { stdio: 'ignore', detached: true });

let frames = 0;
let bytes = 0;
const mirror = createBrowserMirror({ source: 'panel', port, server: '\u0000panel', marker, send: (f) => { if (f.subtype === 'browser_frame') { frames += 1; bytes += f.data.length * 0.75; } } });

/** CPU seconds of the Chrome process group (ps `time` is user+sys, cumulative). */
function groupCpu() {
  const out = execFileSync('ps', ['-A', '-o', 'pgid=,time='], { encoding: 'utf8' });
  let sum = 0;
  for (const line of out.split('\n')) {
    const [pg, t] = line.trim().split(/\s+/);
    if (Number(pg) !== chrome.pid || !t) continue;
    const parts = t.split(':').map(Number);
    sum += parts.length === 3 ? parts[0] * 3600 + parts[1] * 60 + parts[2] : parts[0] * 60 + parts[1];
  }
  return sum;
}

const results = [];
try {
  if (!(await mirror.attachNow())) throw new Error('mirror did not attach');
  for (let n = 0; n < 50 && !mirror.shownPage(); n += 1) await sleep(100);
  await mirror.command('Emulation.setDeviceMetricsOverride', { width: 560, height: 700, deviceScaleFactor: SCALE || 0, mobile: false });
  const CAP = Number(arg('capture-scale', String(SCALE)));
  if (SCALE && typeof mirror.setCapture === 'function') mirror.setCapture({ width: 560 * CAP, height: 700 * CAP, quality: QUALITY, ...(!process.argv.includes('--no-moving') && CAP > 1 ? { moving: { width: 560, height: 700 } } : {}) });
  await mirror.command('Page.navigate', { url: `http://127.0.0.1:${pagePort}/` });
  await sleep(1500);
  for (const mode of MODES) {
    if (mode === 'fluid' && typeof mirror.setFluid !== 'function') { results.push({ mode, skipped: 'this build has no fluid mode' }); continue; }
    mirror.setPaused(mode === 'paused');
    mirror.setFast?.(mode !== 'paused');
    mirror.setFluid?.(mode === 'fluid');
    await sleep(2000);
    frames = 0;
    bytes = 0;
    const c0 = groupCpu();
    const n0 = process.cpuUsage();
    const t0 = Date.now();
    await sleep(SECONDS * 1000);
    const wall = (Date.now() - t0) / 1000;
    const c1 = groupCpu();
    const n1 = process.cpuUsage(n0);
    results.push({
      mode,
      fps: +(frames / wall).toFixed(1),
      chromeCpuPct: +(((c1 - c0) / wall) * 100).toFixed(1),
      nodeCpuPct: +((((n1.user + n1.system) / 1e6) / wall) * 100).toFixed(1),
      kbPerFrame: frames ? Math.round(bytes / frames / 1024) : 0,
      seconds: +wall.toFixed(1),
    });
  }
} finally {
  mirror.dispose();
  try { process.kill(-chrome.pid, 'SIGKILL'); } catch { /* gone */ }
  pages.close();
  await sleep(300);
  rmSync(scratch, { recursive: true, force: true });
}
for (const r of results) console.log(JSON.stringify(r));
