#!/usr/bin/env node
/**
 * threads-sohbet-listesi AC7 / AC8 (observed): the phone's Threads TAB as a WhatsApp chat list, one
 * row per agent, and one agent's conversation. The real `ThreadsInstance` (phone tab) over the
 * threads-phone harness feed (Vite dev, real CSS, stubbed /api/threads*), Chromium with touch at 390x844, dark and
 * light; then the Mac's Threads window at 1440x900 (unchanged by this run). No build.
 *
 *   node scripts/verify/phone-threads-list.mjs [outDir]
 *
 * CHECKS per theme:
 *   - the list: a large Threads title with the bell, the search field, one row per agent (Scout,
 *     the project's Super, Nightly digest), the waiting (needs-yes) row on top;
 *   - his own post that tagged Scout sits in Scout's row (no row of its own);
 *   - a row tap opens that agent's conversation at the "N unread" divider; the divider counts
 *     every unread post of the row (2: his answered post + the new report);
 *   - the answer under his post is a left bubble carrying the post's seen mark; his words a right
 *     bubble with "1 reply ›"; Scout's report a card;
 *   - posts on screen go read: the stub receives a seen call for both unread refs;
 *   - back returns to the list; no sideways overflow; no console errors.
 * Mac: the Threads window at 1440 shows its feed (not the phone list).
 * Exit 0 iff every check passed. HONEST LIMIT: Chromium with touch (this Mac has no Playwright WebKit), not an iPhone; stubbed server.
 */
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DASH = join(REPO, 'dashboard');
const HARNESS = join(REPO, 'scripts', 'verify', 'harness', 'threads-phone');
const OUT = process.argv[2] ? resolve(process.argv[2]) : join(REPO, 'tmp', 'verify-phone-threads-list');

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
const shot = async (page, name) => {
  const file = join(OUT, `${name}.png`);
  await page.screenshot({ path: file });
  shots.push(file);
};
const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

try {
  for (const theme of ['dark', 'light']) {
    console.log(`\n── ${theme}`);
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: false, colorScheme: theme });
    const page = await ctx.newPage();
    page.on('console', (m) => { if (m.type() === 'error') errors.push(`${theme}: ${m.text()}`); });
    page.on('pageerror', (e) => errors.push(`${theme}: ${String(e)}`));
    await page.goto(`${base}?theme=${theme}&view=tab`);
    await page.waitForSelector('[data-testid="threads-list-rows"] [data-testid^="threads-row-"]', { timeout: 30_000 });
    await sleep(900);

    // 1 · the list
    await shot(page, `list-${theme}`);
    const painted = await page.evaluate(() => {
      const bg = getComputedStyle(document.querySelector('[data-testid="threads-list"]') ?? document.body).backgroundColor;
      const rgb = (bg.match(/\d+(\.\d+)?/g) ?? []).slice(0, 3).map(Number);
      const lum = rgb.length === 3 ? (rgb[0] * 0.299 + rgb[1] * 0.587 + rgb[2] * 0.114) : -1;
      return { theme: document.documentElement.getAttribute('data-theme'), lum: Math.round(lum), bg };
    });
    check(`the page is painted ${theme}`, painted.theme === theme, `${painted.theme} · ${painted.bg}`);
    const ids = await page.locator('[data-testid^="threads-row-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid').replace('threads-row-', '')));
    check('one row per agent: Super, Scout, Nightly digest', ['super@orchard', 'member:scout@orchard', 'member:nightly-digest@orchard'].every((id) => ids.includes(id)) && ids.length === 3, ids.join(' | '));
    check('the waiting (needs-yes) row is on top', ids[0] === 'super@orchard', ids[0]);
    check('the search field is there', await page.locator('[data-testid="threads-list-search"]').count() === 1);
    check('the Unreads bell is in the header', await page.locator('[data-testid="threads-filter-unread"]').count() === 1);
    check('no sideways overflow on the list', (await overflow(page)) <= 0);

    // 2 · Scout's conversation
    await page.locator('[data-testid="threads-row-member:scout@orchard"]').tap();
    await page.waitForSelector('[data-testid="threads-chat"]', { timeout: 10_000 });
    await sleep(700);
    await shot(page, `chat-${theme}`);
    const divider = page.locator('[data-testid="threads-chat-unread"]');
    check('the conversation has ONE unread divider', await divider.count() === 1);
    check('…counting every unread post of the row (2)', /2/.test(await divider.innerText().catch(() => '')), await divider.innerText().catch(() => 'none'));
    const dTop = await divider.boundingBox().catch(() => null);
    check('it opens at the divider (on screen)', !!dTop && dTop.y >= 0 && dTop.y < 844, dTop ? `${Math.round(dTop.y)} px` : 'none');
    const answer = page.locator('[data-testid="threads-chat-reply"][data-seen-ref="orchard:p-ask"]');
    check('the answer under his post is a left bubble carrying its seen mark', await answer.count() === 1);
    check('his words are a right bubble with "1 reply ›"', await page.locator('[data-testid="threads-chat-mine"] [data-testid="threads-chat-replies"]').count() === 1);
    check('Scout\'s new report is a card', await page.locator('[data-testid="threads-chat-post"][data-seen-ref="orchard:p-step4"]').count() === 1);
    check('the composer answers Scout', await page.locator('[data-testid="threads-chat-composer"]').count() === 1);
    check('no sideways overflow in the conversation', (await overflow(page)) <= 0);
    await sleep(2200);
    const sent = (await page.evaluate(() => (window.__seen ?? []).join(' '))) ?? '';
    check('posts on screen go read (seen sent for both unread refs)', sent.includes('orchard:p-ask') && sent.includes('orchard:p-step4'), sent.slice(0, 160) || 'no seen call');

    // 3 · back to the list
    await page.locator('[data-testid="threads-chat"] [data-testid="pg-nav-back"]').tap();
    await page.waitForSelector('[data-testid="threads-list"]', { timeout: 5_000 });
    check('back returns to the list', await page.locator('[data-testid="threads-chat"]').count() === 0);
    await ctx.close();
  }

  // 4 · the Mac's Threads window (unchanged): its feed, not the phone list
  console.log('\n── mac 1440');
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`mac: ${m.text()}`); });
  page.on('pageerror', (e) => errors.push(`mac: ${String(e)}`));
  await page.goto(`${base}?theme=dark&view=mac`);
  await page.waitForSelector('[data-testid="threads-post"]', { timeout: 30_000 });
  await sleep(900);
  await shot(page, 'mac-1440');
  check('the Mac shows its feed of posts', await page.locator('[data-testid="threads-post"]').count() >= 4);
  check('…and never the phone list', await page.locator('[data-testid="threads-list"]').count() === 0);
  await ctx.close();

  check('no console errors', errors.length === 0, errors.slice(0, 4).join(' | '));
  console.log(`\nshots:\n${shots.join('\n')}`);
} finally {
  await browser.close().catch(() => {});
  await server.close();
}
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
