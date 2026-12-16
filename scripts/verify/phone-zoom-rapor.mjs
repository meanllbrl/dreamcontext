#!/usr/bin/env node
/**
 * The phone viewer zooms an HTML report with two fingers, like a picture, and leaves a PDF to its plugin's own zoom (owner 16 Dec:
 * the page no longer zooms, so the viewer must). The REAL PhonePresent over a report frame with the
 * REAL zoom bridge and a PDF stand-in (`harness/phone-zoom-rapor/`), at 390 x 844 with touch:
 *   dreamcontext builder heavy -- node scripts/verify/phone-zoom-rapor.mjs [outDir]
 * Exit 0 iff every check passed.
 */
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createServer as netServer } from 'node:net';
import { chromium } from 'playwright';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DASH = join(REPO, 'dashboard');
const HARNESS = join(REPO, 'scripts', 'verify', 'harness', 'phone-zoom-rapor');
const OUT = resolve(process.argv[2] || join(REPO, 'tmp', 'verify', 'phone-zoom-rapor'));
mkdirSync(OUT, { recursive: true });

const fromDash = (p) => import(pathToFileURL(join(DASH, 'node_modules', p)).href);
const { createServer } = await fromDash('vite/dist/node/index.js');
const react = (await fromDash('@vitejs/plugin-react/dist/index.js')).default;
const freePort = () => new Promise((done, fail) => {
  const srv = netServer();
  srv.once('error', fail);
  srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => done(port)); });
});
const port = await freePort();
const server = await createServer({
  configFile: false, root: HARNESS, logLevel: 'error', plugins: [react()],
  define: { __DC_VERSION__: JSON.stringify('0.0.0-harness') },
  resolve: {
    alias: [
      { find: /^react$/, replacement: join(DASH, 'node_modules', 'react') },
      { find: /^react\/(.*)$/, replacement: join(DASH, 'node_modules', 'react', '$1') },
      { find: /^react-dom$/, replacement: join(DASH, 'node_modules', 'react-dom') },
      { find: /^react-dom\/(.*)$/, replacement: join(DASH, 'node_modules', 'react-dom', '$1') },
      { find: /^@tanstack\/react-query$/, replacement: join(DASH, 'node_modules', '@tanstack', 'react-query') },
    ],
    dedupe: ['react', 'react-dom'],
  },
  server: { port, strictPort: true, host: '127.0.0.1', fs: { allow: [REPO] } },
  optimizeDeps: { entries: [join(HARNESS, 'index.html')] },
});
await server.listen();
const base = server.resolvedUrls.local[0];
const browser = await chromium.launch();
let pass = 0; const fails = [];
const check = (label, ok, detail) => { if (ok) { pass++; console.log(`  ✓ ${label}`); } else { fails.push(label); console.log(`  ✗ ${label}${detail ? `\n      ${detail}` : ''}`); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  // A PDF is left to its plugin's own scroll and zoom (PhonePresent ZOOMED_KINDS): only its stage is checked.
  for (const s of ['html', 'pdf']) {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true,
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' });
    const page = await ctx.newPage();
    const errors = [];
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });
    page.on('pageerror', (e) => errors.push(`crash: ${String(e).slice(0, 200)}`));
    await page.goto(`${base}?s=${s}`, { waitUntil: 'networkidle' });
    await page.waitForSelector('[data-testid="phone-present"] iframe', { timeout: 15000 });
    await sleep(800);
    const cdp = await ctx.newCDPSession(page);
    const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id })) });
    const state = () => page.evaluate(() => {
      const slide = document.querySelector('.pg-present-track > section:not([data-place])');
      const bar = document.querySelector('.pg-present-bar')?.getBoundingClientRect();
      const m = /scale\(([\d.]+)\)/.exec(slide?.style.transform ?? '');
      const f = document.querySelector('[data-testid="pdf-frame"]');
      let docY = null;
      try { docY = f ? Math.round(f.contentWindow.scrollY) : null; } catch { /* other origin */ }
      return { page: visualViewport.scale, s: m ? Number(m[1]) : 1, barTop: bar ? Math.round(bar.top) : null, scrollY: Math.round(scrollY), docY,
        zoomed: document.querySelector('.pg-present-stage')?.hasAttribute('data-zoomed') ?? false };
    });
    await page.screenshot({ path: join(OUT, `${s}-1-fit.png`) });
    if (s === 'pdf') {
      const owner = await page.evaluate(() => document.querySelector('.pg-present-stage')?.hasAttribute('data-pinch-owner'));
      const pe = await page.evaluate(() => getComputedStyle(document.querySelector('[data-testid="pdf-frame"]')).pointerEvents);
      check('pdf: the viewer leaves the PDF its own touches (no viewer zoom, its frame takes the fingers)', owner === false && pe !== 'none', `${owner} ${pe}`);
      check('pdf: no console error', errors.length === 0, errors.join(' | '));
      await ctx.close();
      continue;
    }
    // Two fingers spread on the report (inside its frame for html: the bridge carries them out).
    const C = { x: 195, y: 420 };
    await touch('touchStart', [[C.x - 20, C.y - 20], [C.x + 20, C.y + 20]]);
    const steps = [];
    for (let i = 1; i <= 12; i++) { const d = 20 + i * 9; await touch('touchMove', [[C.x - d, C.y - d], [C.x + d, C.y + d]]); await sleep(40); steps.push((await state()).s); }
    await touch('touchEnd', []);
    await sleep(600);
    // Fingers only spreading: the zoom only grows, step by step (never jumps back and forth).
    check(`${s}: the zoom grows smoothly with the fingers (never falls back mid-pinch)`, steps.every((v, i) => i === 0 || v >= steps[i - 1] - 0.01) && steps.at(-1) > 2, steps.map((v) => v.toFixed(2)).join(' '));
    const z = await state();
    check(`${s}: two fingers zoom the ${s === 'html' ? 'report' : 'PDF'} in the viewer; the page stays 1x, the bar at the top`, z.s > 2 && z.page === 1 && z.barTop === 0 && z.zoomed, JSON.stringify(z));
    await page.screenshot({ path: join(OUT, `${s}-2-zoomed.png`) });
    // Then a long drag up: the zoomed slide pans to its edge, and the rest scrolls the document on.
    const before = await state();
    // At 4x the slide is 4 screens tall: three long drags reach its bottom edge and go past it.
    for (let k = 0; k < 3; k++) {
      await touch('touchStart', [[195, 760]]);
      for (let i = 1; i <= 20; i++) { await touch('touchMove', [[195, 760 - i * 35]]); await sleep(16); }
      await touch('touchEnd', []);
      await sleep(400);
    }
    const p = await state();
    check(`${s}: a drag after the zoom pans it; nothing else moves (page 1x, no scroll, bar at the top)`, p.s === z.s && p.page === 1 && p.scrollY === 0 && p.barTop === 0, JSON.stringify(p));
    await page.screenshot({ path: join(OUT, `${s}-3-zoomed-dragged.png`) });
    // Pinched back: it settles to fit.
    await touch('touchStart', [[C.x - 120, C.y - 120], [C.x + 120, C.y + 120]]);
    for (let i = 1; i <= 12; i++) { const d = 120 - i * 9.5; await touch('touchMove', [[C.x - d, C.y - d], [C.x + d, C.y + d]]); await sleep(16); }
    await touch('touchEnd', []);
    await sleep(700);
    const f = await state();
    check(`${s}: pinched back, it settles to fit`, f.s === 1 && !f.zoomed && f.page === 1, JSON.stringify(f));
    check(`${s}: no console error`, errors.length === 0, errors.join(' | '));
    await ctx.close();
  }
} catch (e) {
  fails.push(`crash: ${e?.stack ?? e}`);
  console.log(e);
} finally {
  await browser.close().catch(() => {});
  await server.close().catch(() => {});
}
console.log(`\n${pass} passed, ${fails.length} failed`);
process.exit(fails.length ? 1 : 0);
