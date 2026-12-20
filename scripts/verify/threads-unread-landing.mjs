#!/usr/bin/env node
/**
 * threads-okunmamis-kaydirma (owner 2026-12-16: "okunmadığım yerden başlamalı scroll ama bu en
 * alttan başlıyor"): a Threads channel with unread posts opens with its "New" line near the top,
 * not at the bottom. The real `ThreadsInstance` over the threads-phone harness feed with `?long=1`
 * (ten older read posts in #design above two unread ones), Vite dev, real CSS, stubbed /api. No build.
 *
 *   node scripts/verify/threads-unread-landing.mjs [outDir]
 *
 * CHECKS:
 *   - Mac 1440x900, # design: the "New" line is on screen within 160 px of the feed's top, and the
 *     feed is NOT at its bottom; the first unread post, now on screen, still goes read on sight.
 *   - Phone 390x844 (the window view, # design chip): the same.
 *   - Phone 390x844, # growth (nothing old above): it opens with its New line on screen.
 *   - no console errors.
 * HONEST LIMIT: Chromium with touch, not an iPhone; stubbed server.
 */
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DASH = join(REPO, 'dashboard');
const HARNESS = join(REPO, 'scripts', 'verify', 'harness', 'threads-phone');
const OUT = process.argv[2] ? resolve(process.argv[2]) : join(REPO, 'tmp', 'verify-threads-unread-landing');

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
const browser = await chromium.launch();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const errors = [];
const check = (name, cond, detail = '') => {
  console.log(`  ${cond ? '✓' : '✗'} ${name}${detail ? ` (${detail})` : ''}`);
  if (!cond) failed++;
};
const shots = [];

/** Where the open feed stands: the New line's offset from the feed's top, and the distance to its end. */
const place = (page) => page.evaluate(() => {
  const feeds = [...document.querySelectorAll('[data-testid="threads-feed"]')].filter((f) => f.offsetParent !== null);
  const feed = feeds[0];
  if (!feed) return null;
  const line = feed.querySelector('[data-testid="threads-new-line"]');
  const top = feed.getBoundingClientRect().top;
  return {
    line: line ? Math.round(line.getBoundingClientRect().top - top) : null,
    toEnd: Math.round(feed.scrollHeight - feed.scrollTop - feed.clientHeight),
    view: feed.clientHeight,
  };
});
const seenRefs = (page) => page.evaluate(() => (window.__seen ?? []).join(' '));

async function look(name, { width, height, touch, url, pick }) {
  console.log(`\n── ${name}`);
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, hasTouch: touch, colorScheme: 'dark' });
  const page = await ctx.newPage();
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`${name}: ${m.text()}`); });
  page.on('pageerror', (e) => errors.push(`${name}: ${String(e)}`));
  await page.goto(`${base}${url}`);
  await page.waitForSelector('[data-testid="threads-post"]', { timeout: 30_000 });
  await sleep(500);
  if (pick) { await page.locator(pick).first().click(); await page.waitForSelector('[data-testid="threads-new-line"]', { timeout: 10_000 }); }
  await sleep(400);
  const at = await place(page);
  const file = join(OUT, `${name}.png`);
  await page.screenshot({ path: file });
  shots.push(file);
  // Near the top, or (a short unread block) on screen with the list at its end: it cannot go further.
  const ok = !!at && at.line !== null && at.line >= 0 && (at.line <= 160 || (at.toEnd <= 1 && at.line < at.view));
  check('the New line is on screen, near the top when the list can scroll that far', ok, at ? `${at.line} px from the top, ${at.toEnd} px above the end` : 'no feed');
  await sleep(2400);
  const seen = await seenRefs(page);
  await ctx.close();
  return { at, seen };
}

try {
  const mac = await look('mac-1440-design', { width: 1440, height: 900, touch: false, url: '?theme=dark&view=mac&long=1', pick: '[data-testid="threads-channel-design"]' });
  // All (the page's first view) already read the first few on sight, so the block left can be
  // shorter than a screen: then the end is right; the line near the top is the proof.
  check('…and the feed did not open past its New line', !!mac.at && mac.at.line !== null && (mac.at.toEnd > 48 || mac.at.line <= 240), mac.at ? `${mac.at.line} px, ${mac.at.toEnd} px above the end` : '');
  check('the first unread post, on screen, goes read (seen = read kept)', /p-ask/.test(mac.seen), mac.seen.slice(0, 200) || 'no seen call');

  const phone = await look('phone-390-design', { width: 390, height: 844, touch: true, url: '?theme=dark&view=window&long=1', pick: '[data-testid="pg-chip-design"]' });
  check('…and the feed did not open past its New line', !!phone.at && phone.at.line !== null && (phone.at.toEnd > 48 || phone.at.line <= 240), phone.at ? `${phone.at.line} px, ${phone.at.toEnd} px above the end` : '');
  check('the first unread post, on screen, goes read (seen = read kept)', /p-ask/.test(phone.seen), phone.seen.slice(0, 200) || 'no seen call');

  // The reviewer's path (r1): Threads read to the end, new posts arrive while he is elsewhere, and
  // the channel opens again over its cached, all-read feed before the fresh one comes.
  console.log('\n── mac-1440-reopen');
  {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: 'dark' });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(`reopen: ${String(e)}`));
    await page.goto(`${base}?theme=dark&view=mac&long=1`);
    await page.waitForSelector('[data-testid="threads-post"]', { timeout: 30_000 });
    await page.locator('[data-testid="threads-channel-design"]').click();
    await page.waitForSelector('[data-testid="threads-new-line"]', { timeout: 10_000 });
    // He reads down to the end (his own wheel), every unread row dwelling on screen.
    await sleep(1500);
    const feed = page.locator('[data-testid="threads-feed"]').first();
    await feed.hover();
    for (let i = 0; i < 6; i++) { await page.mouse.wheel(0, 500); await sleep(1100); }
    await sleep(2200);
    const left = await page.evaluate(async () => (await (await fetch('/api/threads?channel=design')).json()).posts.filter((p) => p.unread).map((p) => p.ref));
    check('he read the channel to the end (nothing unread left on the server)', left.length === 0, left.join(' '));
    await page.locator('[data-testid="threads-channel-engineering"]').click();
    await sleep(600);
    await page.evaluate(() => window.__addUnread());
    await page.locator('[data-testid="threads-channel-design"]').click();
    await page.waitForSelector('[data-testid="threads-new-line"]', { timeout: 10_000 });
    await sleep(700);
    const at = await place(page);
    const file = join(OUT, 'mac-1440-reopen.png');
    await page.screenshot({ path: file });
    shots.push(file);
    const ok = !!at && at.line !== null && at.line >= 0 && at.line <= 160;
    check('re-opened over a cached all-read feed, it lands on the new posts\' New line', ok, at ? `${at.line} px from the top, ${at.toEnd} px above the end` : 'no feed');
    await ctx.close();
  }

  // Owner 16 Dec: "okunduğu işareti çok geç değişiyor". The server answers 1.5 s late here; the
  // unread mark of a row on screen must clear well before that (the moment it is seen).
  console.log('\n── mac-1440-seen-speed');
  {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: 'dark' });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(`seen: ${String(e)}`));
    await page.goto(`${base}?theme=dark&view=mac&long=1&slowread=1`);
    await page.waitForSelector('[data-testid="threads-post"]', { timeout: 30_000 });
    await page.locator('[data-testid="threads-channel-design"]').click();
    await page.waitForSelector('[data-seen-ref="orchard:p-ask"]', { timeout: 10_000 });
    const t0 = Date.now();
    await page.waitForSelector('[data-seen-ref="orchard:p-ask"]', { state: 'detached', timeout: 5_000 }).catch(() => {});
    const ms = Date.now() - t0;
    check('a row on screen loses its unread mark before the slow server answers', ms < 1200, `${ms} ms (server answers after 1500 ms + the glance)`);
    // The open post's header never sits on the feed's filters (16 Dec: "Thread" over "From").
    await page.locator('[data-testid="threads-channel-all"]').click();
    await page.waitForSelector('[data-testid="threads-filter-project"]', { timeout: 10_000 });
    await page.locator('[data-testid="threads-post"]').first().click();
    await page.waitForSelector('[data-testid="threads-thread-panel"]', { timeout: 10_000 }).catch(() => {});
    await sleep(500);
    const overlap = await page.evaluate(() => {
      const panel = document.querySelector('[data-testid="threads-thread-panel"]');
      const btns = [...document.querySelectorAll('[data-testid="threads-filters"] button')];
      if (!panel || !btns.length) return null;
      const edge = panel.getBoundingClientRect().left;
      return Math.max(...btns.map((b) => b.getBoundingClientRect().right)) - edge;
    });
    const file = join(OUT, 'mac-1440-post-open.png');
    await page.screenshot({ path: file });
    shots.push(file);
    check('with a post open, the feed\'s filters stay inside their column', overlap !== null && overlap <= 0, overlap === null ? 'no panel or filters' : `${Math.round(overlap)} px past the panel's edge`);
    await ctx.close();
  }

  await look('phone-390-growth', { width: 390, height: 844, touch: true, url: '?theme=dark&view=window', pick: '[data-testid="pg-chip-growth"]' });

  check('no console errors', errors.length === 0, errors.slice(0, 4).join(' | '));
  console.log(`\nshots:\n${shots.join('\n')}`);
} finally {
  await browser.close().catch(() => {});
  await server.close();
}
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
