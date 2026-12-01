#!/usr/bin/env node
/**
 * The chat's own browser (the one Playwright MCP starts) on a Retina pane, one build: picture
 * size, frame rate and Chrome CPU (owner 2026-11-30: the chat's Browser tab still soft after the
 * Super panel's was fixed).
 *
 *   node scripts/verify/chat-browser-retina.mjs --build <dir> --out <dir> --label before|after [--seconds 8] [--width 430] [--height 760]
 *
 * `<dir>` holds a compiled `server/browser-mirror.js`, `server/chat-panel.js` and
 * `lib/browser-override.js` of one build (esbuild bundles). Chrome is launched the way the MCP
 * launches it: Playwright's `launchPersistentContext` on system Chrome, headless, with the launch
 * args that build's `mergedConfig` writes. The mirror is the chat's (follow: activity), registered
 * with `registerChatBrowser`, and the window's Browser tab is played through `chatBrowserOp`
 * (`viewport` with `scale: 2`, as PanelBrowser sends it). The agent's own page and screenshot go
 * through Playwright, so its view is checked too.
 *
 * Writes `<out>/<label>.jpg` (the frame the pane gets on a still page) and prints one JSON line:
 * picture size, the agent's devicePixelRatio and screenshot width, and per mode (`agent` = no tab
 * open, `watch` = the Browser tab open) fps and Chrome CPU on a page that repaints every frame.
 */
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const arg = (name, d) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : d; };
const BUILD = arg('build');
const OUT = arg('out');
const LABEL = arg('label', 'build');
const SECONDS = Number(arg('seconds', '8'));
const W = Number(arg('width', '430'));
const H = Number(arg('height', '760'));
if (!BUILD || !OUT) { console.log('usage: --build <dir> --out <dir> --label <name>'); process.exit(2); }
const CHROMES = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', join(homedir(), 'Applications', 'Google Chrome.app', 'Contents', 'MacOS', 'Google Chrome')];
const CHROME = CHROMES.find((p) => existsSync(p));
if (!CHROME) { console.log('HARNESS: no system Chrome'); process.exit(78); }
const load = (p) => import(pathToFileURL(resolve(BUILD, p)).href);
const { createBrowserMirror } = await load('server/browser-mirror.js');
const { registerChatBrowser, chatBrowserOp, noteChatBrowserTabs } = await load('server/chat-panel.js');
const { mergedConfig } = await load('lib/browser-override.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const thumb = (n) => `<svg viewBox="0 0 120 150" width="100%" height="150" xmlns="http://www.w3.org/2000/svg">
<rect width="120" height="150" fill="#f1eef8"/><rect x="38" y="6" width="44" height="138" rx="6" fill="#fff" stroke="#ddd"/>
<text x="42" y="22" font-size="4.5" font-family="-apple-system,Helvetica" font-weight="700">Örnek ekran</text>
<text x="42" y="28" font-size="4.5" font-family="-apple-system,Helvetica" font-weight="700">küçük yazı şğüıöç ${n}</text>
${[0, 1, 2, 3, 4, 5].map((k) => `<rect x="42" y="${36 + k * 13}" width="36" height="9" rx="2" fill="${k < 2 ? '#e4dcf7' : '#f6f6f6'}"/><text x="45" y="${42 + k * 13}" font-size="3.6" font-family="-apple-system,Helvetica">Seçenek ${k + 1} · kısa metin</text>`).join('')}
</svg>`;
const NAMES = ['05-a7-1-odak.html', '05-anket-b-taahhut.html', '05-anket-5-plan.html', '05-anket-4-ne-zaman.html', '05-anket-3-hedef.html', '05-anket-2-ilgi.html'];
const STILL = `<!doctype html><html><head><meta charset="utf-8"><title>Örnek sayfa</title><style>
body{margin:0;font:13px -apple-system,Helvetica,Arial,sans-serif;color:#1a1a1a;background:#fff}
header{display:flex;gap:8px;align-items:center;padding:10px 14px;border-bottom:1px solid #eee}
.chip{padding:4px 10px;border-radius:8px;background:#f2f2f2;font-size:12px}
h2{font-size:12px;margin:12px 14px 6px;color:#333}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:10px;padding:0 14px 14px}
.card{border:1px solid #e6e6e6;border-radius:8px;overflow:hidden}
.card b{display:block;font-size:11px;margin:6px 8px 0;font-weight:600}.card small{display:block;font-size:10px;color:#777;margin:2px 8px 8px}
</style></head><body><header><span class="chip">Design Files</span><span class="chip">05-onboarding</span></header><h2>Project</h2>
<div class="grid">${NAMES.map((n, i) => `<div class="card">${thumb(i + 1)}<b>${n}</b><small>HTML page · 1w ago</small></div>`).join('')}</div></body></html>`;
const MOVING = `<!doctype html><title>Moving picture</title><style>html,body{margin:0;background:#111}canvas{display:block;width:100vw;height:100vh}</style>
<canvas id=c></canvas><script>
const c=document.getElementById('c'),x=c.getContext('2d');let n=0;
function f(){c.width=innerWidth;c.height=innerHeight;const w=c.width,h=c.height;
const g=x.createLinearGradient(0,0,w,h);g.addColorStop(0,'hsl('+(n*3%360)+',70%,45%)');g.addColorStop(1,'hsl('+((n*3+180)%360)+',70%,35%)');
x.fillStyle=g;x.fillRect(0,0,w,h);x.fillStyle='#fff';x.beginPath();x.arc((n*6)%w,h/2+Math.sin(n/9)*h/4,40,0,7);x.fill();
x.font='bold 48px sans-serif';x.fillText('frame '+n,24,64);n++;requestAnimationFrame(f)}f();
</script>`;
const site = createServer((q, res) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(q.url === '/moving' ? MOVING : STILL); });
const sitePort = await new Promise((r) => site.listen(0, '127.0.0.1', () => r(site.address().port)));
const freePort = () => new Promise((r) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });

function jpegSize(buf) {
  let i = 2;
  while (i < buf.length) {
    if (buf[i] !== 0xff) { i += 1; continue; }
    const m = buf[i + 1];
    if (m >= 0xc0 && m <= 0xc3) return { width: buf.readUInt16BE(i + 7), height: buf.readUInt16BE(i + 5) };
    i += 2 + buf.readUInt16BE(i + 2);
  }
  return null;
}

/** CPU seconds of Chrome's main process (found by this run's marker) and every descendant. */
function chromeCpu(marker) {
  const out = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,time=,command='], { encoding: 'utf8', maxBuffer: 64 << 20 });
  const rows = out.split('\n').map((l) => l.trim().match(/^(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/)).filter(Boolean)
    .map(([, pid, ppid, t, cmd]) => ({ pid: +pid, ppid: +ppid, t, cmd }));
  const root = rows.find((r) => r.cmd.includes(`--dc-spawn=${marker}`) && !r.cmd.includes('--type='));
  if (!root) return 0;
  const tree = new Set([root.pid]);
  for (let grew = true; grew;) { grew = false; for (const r of rows) if (!tree.has(r.pid) && tree.has(r.ppid)) { tree.add(r.pid); grew = true; } }
  let sum = 0;
  for (const r of rows) {
    if (!tree.has(r.pid)) continue;
    const p = r.t.split(':').map(Number);
    sum += p.length === 3 ? p[0] * 3600 + p[1] * 60 + p[2] : p[0] * 60 + p[1];
  }
  return sum;
}

const scratch = mkdtempSync(join(tmpdir(), 'chat-retina-'));
const port = await freePort();
const marker = randomBytes(16).toString('hex');
const launchArgs = mergedConfig(null, port, { marker }).browser.launchOptions.args;
const ctx = await chromium.launchPersistentContext(join(scratch, 'profile'), { executablePath: CHROME, headless: true, args: launchArgs });
let frames = 0;
let last = null;
let mirror = null;
mirror = createBrowserMirror({ port, server: 'playwright', marker, send: (f) => { if (f.subtype === 'browser_frame') { frames += 1; last = f; } }, onTabs: () => noteChatBrowserTabs?.('chat-retina', mirror) });
const unregister = registerChatBrowser('chat-retina', mirror, () => false);
const result = { label: LABEL, launchArgs: launchArgs.filter((a) => !a.startsWith('--dc-spawn') && !a.startsWith('--remote-debugging-port')) };
try {
  /** fps and Chrome CPU over SECONDS on the moving page, then back to the still one. */
  const motion = async (mode) => {
    await page.goto(`http://127.0.0.1:${sitePort}/moving`);
    await sleep(4000);
    frames = 0;
    const c0 = chromeCpu(marker);
    const t0 = Date.now();
    await sleep(SECONDS * 1000);
    const wall = (Date.now() - t0) / 1000;
    const c1 = chromeCpu(marker);
    result.modes.push({ mode, fps: +(frames / wall).toFixed(1), chromeCpuPct: +(((c1 - c0) / wall) * 100).toFixed(1) });
  };
  result.modes = [];
  const page = ctx.pages()[0] ?? await ctx.newPage();
  await page.goto(`http://127.0.0.1:${sitePort}/`);
  if (!(await mirror.attachNow())) throw new Error("mirror did not attach");
  for (let n = 0; n < 50 && !mirror.shownPage(); n += 1) await sleep(100);
  // `agent`: the agent browses, the Browser tab was never opened (Playwright 1280x720, 1x).
  await motion("agent");
  // The window's Browser tab opens: PanelBrowser sends the body size and the screen's ratio.
  const vp = await chatBrowserOp("chat-retina", { op: "viewport", width: W, height: H, scale: 2 });
  if (vp.status !== 200) throw new Error(`viewport ${JSON.stringify(vp.body)}`);
  mirror.setFast?.(true);
  last = null;
  await page.goto(`http://127.0.0.1:${sitePort}/`);
  for (let n = 0; n < 40 && !last; n += 1) await sleep(100);
  await sleep(1500);
  if (!last) throw new Error("no frame");
  const buf = Buffer.from(last.data, "base64");
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, `${LABEL}.jpg`), buf);
  result.picture = jpegSize(buf);
  result.kb = Math.round(buf.length / 1024);
  result.metadata = last.metadata;
  result.agentDpr = await page.evaluate(() => devicePixelRatio);
  const shot = await page.screenshot({ type: "png", scale: "css" });
  result.agentScreenshotWidth = shot.readUInt32BE(16);

  // A tab the agent opens: shown by the mirror, sized like the last one (noteChatBrowserTabs).
  const second = await ctx.newPage();
  await second.goto(`http://127.0.0.1:${sitePort}/?tab2`);
  await second.bringToFront();
  last = null;
  for (let n = 0; n < 40 && !(last && last.url.includes("tab2")); n += 1) await sleep(100);
  await sleep(1200);
  if (last) result.secondTabPicture = jpegSize(Buffer.from(last.data, "base64"));
  await second.close();
  await sleep(800);
  // `watch`: the Browser tab open (the owner's fast pace while he drives).
  await motion("watch");
} finally {
  unregister();
  mirror.dispose();
  await ctx.close().catch(() => {});
  site.close();
  rmSync(scratch, { recursive: true, force: true });
}
console.log(JSON.stringify(result));
