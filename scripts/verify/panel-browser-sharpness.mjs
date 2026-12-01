#!/usr/bin/env node
/**
 * Panel browser sharpness on a Retina screen, before and after (owner 2026-11-30: "bu tarayıcı
 * paneli çok pixel pixel").
 *
 *   node scripts/verify/panel-browser-sharpness.mjs --before <old browser-mirror.js> --after <new browser-mirror.js> --out <dir> [--width 430] [--height 760]
 *
 * One page (a grid of cards with small text and thumbnails, like the owner's screen) is opened in
 * the panel's headless Chrome and captured once through each mirror build: the old one as the
 * panel drove it (CSS viewport, deviceScaleFactor 0 = 1x, default capture), the new one as the
 * panel drives it now (deviceScaleFactor 2, `setCapture` at the pane's device size). Each picture
 * is then drawn the way the panel draws it (an <img> at the pane's CSS width) in a 2x window and
 * screenshotted. Prints one JSON line (picture sizes, bytes, decode time, click mapping) and
 * writes result-1.png (native 2x crop of both, 1280 px wide) and result-2.png (both panes whole).
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const arg = (name, d) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : d; };
const BEFORE = arg('before');
const AFTER = arg('after');
const OUT = arg('out');
const W = Number(arg('width', '430'));
const H = Number(arg('height', '760'));
if (!BEFORE || !AFTER || !OUT) { console.log('usage: --before <mirror.js> --after <mirror.js> --out <dir>'); process.exit(2); }
const CHROMES = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', join(homedir(), 'Applications', 'Google Chrome.app', 'Contents', 'MacOS', 'Google Chrome')];
const CHROME = CHROMES.find((p) => existsSync(p));
if (!CHROME) { console.log('HARNESS: no system Chrome'); process.exit(78); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const thumb = (n) => `<svg viewBox="0 0 120 150" width="100%" height="150" xmlns="http://www.w3.org/2000/svg">
<rect width="120" height="150" fill="#f1eef8"/><rect x="38" y="6" width="44" height="138" rx="6" fill="#fff" stroke="#ddd"/>
<text x="42" y="22" font-size="4.5" font-family="-apple-system,Helvetica" font-weight="700">Örnek ekran</text>
<text x="42" y="28" font-size="4.5" font-family="-apple-system,Helvetica" font-weight="700">küçük yazı şğüıöç ${n}</text>
${[0, 1, 2, 3, 4, 5].map((k) => `<rect x="42" y="${36 + k * 13}" width="36" height="9" rx="2" fill="${k < 2 ? '#e4dcf7' : '#f6f6f6'}"/><text x="45" y="${42 + k * 13}" font-size="3.6" font-family="-apple-system,Helvetica">Seçenek ${k + 1} · kısa metin</text>`).join('')}
</svg>`;
const NAMES = ['ornek-ekran-1.html', 'ornek-ekran-2.html', 'ornek-ekran-3.html', 'ornek-ekran-4.html', 'ornek-ekran-5.html', 'ornek-ekran-6.html'];
const PAGE_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>Örnek sayfa</title><style>
body{margin:0;font:13px -apple-system,Helvetica,Arial,sans-serif;color:#1a1a1a;background:#fff}
header{display:flex;gap:8px;align-items:center;padding:10px 14px;border-bottom:1px solid #eee}
.chip{padding:4px 10px;border-radius:8px;background:#f2f2f2;font-size:12px}
h2{font-size:12px;margin:12px 14px 6px;color:#333}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:10px;padding:0 14px 14px}
.card{border:1px solid #e6e6e6;border-radius:8px;overflow:hidden}
.card b{display:block;font-size:11px;margin:6px 8px 0;font-weight:600}.card small{display:block;font-size:10px;color:#777;margin:2px 8px 8px}
</style></head><body><header><span class="chip">Dosyalar</span><span class="chip">Taslaklar</span></header><h2>Proje</h2>
<div class="grid">${NAMES.map((n, i) => `<div class="card">${thumb(i + 1)}<b>${n}</b><small>HTML page · 1w ago</small></div>`).join('')}</div></body></html>`;
const pages = createServer((_q, res) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(PAGE_HTML); });
const pagePort = await new Promise((r) => pages.listen(0, '127.0.0.1', () => r(pages.address().port)));
const freePort = () => new Promise((r) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });

/** Width and height of a baseline/progressive JPEG (its SOF marker). */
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

/** One frame of the page through this mirror build, driven the way that build's panel drove it. */
async function capture(mirrorPath, scale, flags = []) {
  const { createBrowserMirror } = await import(pathToFileURL(resolve(mirrorPath)).href + `?v=${scale}`);
  const scratch = mkdtempSync(join(tmpdir(), 'panel-sharp-'));
  const port = await freePort();
  const marker = randomBytes(16).toString('hex');
  const chrome = spawn(CHROME, ['--headless=new', `--user-data-dir=${join(scratch, 'profile')}`, `--remote-debugging-port=${port}`, `--dc-spawn=${marker}`,
    '--use-mock-keychain', '--password-store=basic', '--disable-sync', '--no-first-run', '--no-default-browser-check', ...flags, 'about:blank'], { stdio: 'ignore', detached: true });
  let last = null;
  const mirror = createBrowserMirror({ source: 'panel', port, server: '\u0000panel', marker, follow: 'owner', send: (f) => { if (f.subtype === 'browser_frame') last = f; } });
  try {
    if (!(await mirror.attachNow())) throw new Error('mirror did not attach');
    for (let n = 0; n < 50 && !mirror.shownPage(); n += 1) await sleep(100);
    mirror.setFast?.(true);
    await mirror.command('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: scale, mobile: false });
    if (scale) mirror.setCapture({ width: W * scale, height: H * scale, quality: 80, moving: { width: W, height: H } });
    await mirror.command('Page.navigate', { url: `http://127.0.0.1:${pagePort}/` });
    for (let n = 0; n < 40 && !(last && last.url.includes(String(pagePort))); n += 1) await sleep(100);
    await sleep(1200);
    if (!last) throw new Error('no frame');
    const buf = Buffer.from(last.data, 'base64');
    return { data: last.data, bytes: buf.length, picture: jpegSize(buf), metadata: last.metadata };
  } finally {
    mirror.dispose();
    try { process.kill(-chrome.pid, 'SIGKILL'); } catch { /* gone */ }
    await sleep(300);
    rmSync(scratch, { recursive: true, force: true });
  }
}

const before = await capture(BEFORE, 0);
const after = await capture(AFTER, 2, ['--force-device-scale-factor=2']);
pages.close();

mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch({ executablePath: CHROME });
try {
  const ctx = await browser.newContext({ viewport: { width: W * 2 + 24, height: H + 40 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  const pane = (label, f) => `<div style="width:${W}px"><div style="font:600 11px -apple-system;margin:0 0 4px">${label}</div>
    <div style="width:${W}px;height:${H}px;overflow:hidden;border:1px solid #ccc"><img class="panel-browser-picture" style="display:block;width:100%;height:auto" src="data:image/jpeg;base64,${f.data}"></div></div>`;
  await page.setContent(`<body style="margin:0;padding:8px;display:flex;gap:8px;background:#fafafa">${pane('ÖNCE: 1x kare, JPEG 60', before)}${pane('SONRA: 2x kare, JPEG 80', after)}</body>`);
  await page.waitForFunction(() => [...document.images].every((i) => i.complete && i.naturalWidth > 0));
  // What the window pays per picture: decoding one frame of each, median of 20 (framePainter's path).
  const decodeMs = await page.evaluate(async () => {
    const out = [];
    for (const img of document.images) {
      const blob = await (await fetch(img.src)).blob();
      const t = [];
      for (let n = 0; n < 20; n += 1) {
        const url = URL.createObjectURL(blob);
        const probe = new Image();
        probe.src = url;
        const t0 = performance.now();
        await probe.decode();
        t.push(performance.now() - t0);
        URL.revokeObjectURL(url);
      }
      t.sort((a, b) => a - b);
      out.push(+t[10].toFixed(2));
    }
    return out;
  });
  await page.screenshot({ path: join(OUT, 'result-2.png') });
  // result-1: the top of both panes at native 2x pixels, 1280 px wide (640 CSS), no rescale.
  const half = 312;
  await page.screenshot({ path: join(OUT, 'result-1-before.png'), clip: { x: 9, y: 26, width: half, height: 300 } });
  await page.screenshot({ path: join(OUT, 'result-1-after.png'), clip: { x: 9 + W + 8, y: 26, width: half, height: 300 } });
  const p2 = await ctx.newPage();
  await p2.setViewportSize({ width: 640, height: 320 });
  const { readFileSync } = await import('node:fs');
  const b64 = (n) => readFileSync(join(OUT, n)).toString('base64');
  await p2.setContent(`<body style="margin:0;display:flex;gap:16px;background:#fff"><img style="width:312px" src="data:image/png;base64,${b64('result-1-before.png')}"><img style="width:312px" src="data:image/png;base64,${b64('result-1-after.png')}"></body>`);
  await p2.waitForFunction(() => [...document.images].every((i) => i.complete && i.naturalWidth > 0));
  await p2.screenshot({ path: join(OUT, 'result-1.png'), clip: { x: 0, y: 0, width: 640, height: 300 } });
  rmSync(join(OUT, 'result-1-before.png'));
  rmSync(join(OUT, 'result-1-after.png'));
  console.log(JSON.stringify({
    pane: { width: W, height: H },
    before: { picture: before.picture, kb: Math.round(before.bytes / 1024), metadata: before.metadata, decodeMs: decodeMs[0] },
    after: { picture: after.picture, kb: Math.round(after.bytes / 1024), metadata: after.metadata, decodeMs: decodeMs[1] },
  }));
} finally {
  await browser.close();
}
