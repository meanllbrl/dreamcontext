#!/usr/bin/env node
/**
 * thread-detay-kayma (owner 18 Dec, 0.50.6: "thread detayını açınca ekran kayıyor"): on the Mac,
 * opening a post's thread puts the 560 px panel beside the feed; the feed must keep what he was
 * reading. The real `ThreadsInstance` over the threads-phone harness feed (`?view=mac&long=1`),
 * Vite dev, real CSS, stubbed /api, in WebKit (the Mac app's engine). No build.
 *
 *   node scripts/verify/threads-detay-kayma.mjs [outDir]
 *
 * CHECKS (1440x900):
 *   - at the bottom: open the newest post's thread -> the feed is still at its bottom, every frame
 *     after the panel is drawn (sampled for 1.2 s), and the post he clicked never leaves the view.
 *   - scrolled up: the row at the view's top stays within 2 px of where it was.
 *   - closing the panel keeps the place too.
 * Shots: <out>/<case>-before.png and -after.png.
 * HONEST LIMIT: Playwright WebKit, not the Tauri window; stubbed server.
 */
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { webkit } from 'playwright';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DASH = join(REPO, 'dashboard');
const HARNESS = join(REPO, 'scripts', 'verify', 'harness', 'threads-phone');
const OUT = process.argv[2] ? resolve(process.argv[2]) : join(REPO, 'tmp', 'verify-threads-detay-kayma');

const fromDash = (p) => import(pathToFileURL(join(DASH, 'node_modules', p)).href);
const { createServer } = await fromDash('vite/dist/node/index.js');
const react = (await fromDash('@vitejs/plugin-react/dist/index.js')).default;

mkdirSync(OUT, { recursive: true });
const server = await createServer({
  configFile: false,
  root: HARNESS,
  logLevel: 'error',
  plugins: [react()],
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
  server: { port: 0, host: '127.0.0.1', fs: { allow: [REPO] } },
  optimizeDeps: { entries: [join(HARNESS, 'index.html')] },
});
await server.listen();
const base = server.resolvedUrls.local[0];
const browser = await webkit.launch();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const errors = [];
const check = (name, cond, detail = '') => {
  console.log(`  ${cond ? '✓' : '✗'} ${name}${detail ? ` (${detail})` : ''}`);
  if (!cond) failed++;
};

/** Samples, every painted frame for `ms`: distance to the feed's end, and the tracked row's offset from the feed's top. */
const sample = (page, ms) => page.evaluate((ms) => new Promise((done) => {
  const feed = document.querySelector('[data-testid="threads-feed"]');
  const row = window.__track;
  const out = [];
  const t0 = performance.now();
  // Read after each frame is painted (a task queued from rAF runs after that frame's resize
  // observers and paint), so a reading is what he SAW, never a layout the observer fixes first.
  const tick = () => setTimeout(read, 0);
  const read = () => {
    out.push({
      t: Math.round(performance.now() - t0),
      toEnd: Math.round(feed.scrollHeight - feed.scrollTop - feed.clientHeight),
      row: row ? Math.round(row.getBoundingClientRect().top - feed.getBoundingClientRect().top) : null,
      width: feed.clientWidth,
    });
    if (performance.now() - t0 < ms) requestAnimationFrame(tick); else done(out);
  };
  requestAnimationFrame(tick);
}), ms);

async function run(name, { scrollUp }) {
  console.log(`\n── ${name}`);
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: 'light' });
  const page = await ctx.newPage();
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`${name}: ${m.text()}`); });
  page.on('pageerror', (e) => errors.push(`${name}: ${String(e)}`));
  await page.goto(`${base}?theme=light&view=mac&long=1`);
  await page.waitForSelector('[data-testid="threads-post"]', { timeout: 30_000 });
  await sleep(1200);
  const feed = page.locator('[data-testid="threads-feed"]');
  if (scrollUp) {
    await feed.hover();
    await page.mouse.wheel(0, -scrollUp);
    await sleep(600);
  } else {
    await feed.hover();
    await page.mouse.wheel(0, 20000);
    await sleep(600);
  }
  // The row to watch: the one at the view's top (scrolled up), or the newest post (at the bottom).
  const pick = await page.evaluate((up) => {
    const feed = document.querySelector('[data-testid="threads-feed"]');
    const top = feed.getBoundingClientRect().top;
    const posts = [...feed.querySelectorAll('[data-testid="threads-post"]')];
    const row = up ? posts.find((p) => p.getBoundingClientRect().bottom > top + 40) : posts[posts.length - 1];
    window.__track = row;
    // Where to click: a post fully in view (the newest at the bottom; the middle one scrolled up),
    // by screen point, so nothing scrolls it into view first (Playwright's locator click would).
    const fb = feed.getBoundingClientRect();
    const inView = posts.filter((p) => { const r = p.getBoundingClientRect(); return r.top >= fb.top && r.top + 24 <= fb.bottom; });
    const target = up ? inView[Math.floor(inView.length / 2)] : inView[inView.length - 1];
    const r = target.getBoundingClientRect();
    return { x: r.left + 300, y: r.top + 12 };
  }, !!scrollUp);
  const before = (await sample(page, 50)).at(-1);
  await page.screenshot({ path: join(OUT, `${name}-before.png`) });
  // Open a thread: the newest post's (the video's case), by a click on its body.
  await page.mouse.click(pick.x, pick.y);
  const frames = await sample(page, 1200);
  await page.screenshot({ path: join(OUT, `${name}-after.png`) });
  const opened = await page.locator('[data-testid="threads-thread-panel"]').count();
  check('the thread panel opened', opened === 1);
  const narrowed = frames.filter((f) => f.width < before.width);
  check('the feed got narrower (the panel sits beside it)', narrowed.length > 0, `${before.width} -> ${frames.at(-1).width} px`);
  if (scrollUp) {
    const worst = Math.max(...narrowed.map((f) => Math.abs(f.row - before.row)));
    check('the row he was reading stays where it was, every frame', worst <= 2, `row at ${before.row} px before, worst drift ${worst} px`);
  } else {
    const worst = Math.max(...narrowed.map((f) => f.toEnd));
    check('the feed stays at its bottom, every frame', worst <= 2, `worst ${worst} px above the end`);
    const left = narrowed.filter((f) => f.row < -20 || f.row > 900);
    check('the post he clicked never leaves the view', left.length === 0, `${left.length} frames off screen`);
  }
  // Close again: the place holds the other way too.
  const mid = (await sample(page, 50)).at(-1);
  await page.locator('[data-testid="threads-thread-close"]').click();
  const closing = await sample(page, 600);
  const wide = closing.filter((f) => f.width > mid.width);
  const drift = scrollUp ? Math.max(0, ...wide.map((f) => Math.abs(f.row - mid.row))) : Math.max(0, ...wide.map((f) => f.toEnd));
  check('closing the panel keeps the place too', drift <= 2, `${drift} px`);
  console.log(`  frames: ${JSON.stringify(frames.slice(0, 6))}`);
  await ctx.close();
}

try {
  await run('at-bottom', { scrollUp: 0 });
  await run('scrolled-up', { scrollUp: 500 });
  check('no console errors', errors.length === 0, errors.slice(0, 3).join(' | '));
} finally {
  await browser.close();
  await server.close();
}
console.log(`\nshots: ${OUT}`);
console.log(failed ? `FAIL (${failed})` : 'PASS');
process.exit(failed ? 1 : 0);
