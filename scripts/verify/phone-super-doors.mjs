#!/usr/bin/env node
/**
 * The phone Super chat's Agenda and Stage (direction B, owner 2026-12-05), driven through the
 * phone-super-doors harness (Vite dev, real CSS, the phone glass face) at 390x844, dark and light.
 *
 *   node scripts/verify/phone-super-doors.mjs [outDir]
 *
 * Shots per theme: 1 the chat with the two pills, 2 the Agenda with two lines chipped in the
 * composer, 3 the chat right after Send, 4 a stage item (the picture set) full screen, 5 the
 * Stage page.
 * CHECKS: two pills under the header, each >= 44 px to the thumb, Agenda counts 2 waiting; the
 * Agenda page covers the chat and the composer stays drawn and on top at the bottom; two comment
 * icons stage two About chips; a status set from the circle posts { id, status }; Send closes
 * the page, the sent message carries both About headers and is in view; the Stage page lists the
 * set, the page, the PDF and the Mac-only browser (not openable); the set opens full screen with
 * "1 of 5"; the back arrow returns to the chat; no horizontal overflow; no console error.
 * Exit 0 iff every check passed.
 *
 * HONEST LIMIT: a harness of the real components wired as ChatPane wires them, not the full
 * app over a phone socket; Chromium, not an iPhone's touch.
 */
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DASH = join(REPO, 'dashboard');
const HARNESS = join(REPO, 'scripts', 'verify', 'harness', 'phone-super-doors');
const OUT = process.argv[2] ? resolve(process.argv[2]) : join(REPO, 'tmp', 'verify-phone-super-doors');
const THEMES = (process.env.THEMES || 'dark,light').split(',');
const PICS = process.env.PICTURES ? readdirSync(process.env.PICTURES).filter((f) => f.endsWith('.png')).sort().map((f) => join(process.env.PICTURES, f)) : [];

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
const report = [];
const check = (theme, name, cond, detail = '') => {
  report.push({ theme, name, ok: !!cond, ...(detail ? { detail } : {}) });
  if (!cond) { failed++; console.log(`  ✗ ${theme}: ${name}${detail ? ` (${detail})` : ''}`); } else console.log(`  ✓ ${theme}: ${name}`);
};
const noOverflow = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

try {
  for (const theme of THEMES) {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
    const errors = [];
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    page.on('pageerror', (e) => errors.push(String(e)));
    // A picture the page draws with <img> never goes through the harness's fetch stub: served
    // here, from PICTURES (a folder of PNGs) when given, else a 1x1 PNG.
    await page.route('**/api/agent/file**', async (route) => {
      const u = new URL(route.request().url());
      const m = /directions\/(\d)\.png$/.exec(u.searchParams.get('path') ?? '');
      if (!m || u.searchParams.get('raw') !== '1') return route.fallback();
      const files = PICS.length ? PICS : null;
      const body = files ? readFileSync(files[(Number(m[1]) - 1) % files.length]) : Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');
      return route.fulfill({ status: 200, contentType: 'image/png', body });
    });
    await page.goto(`${base}?theme=${theme}`);
    await page.waitForSelector('[data-testid="phone-super-pills"]');
    await sleep(400);
    const shot = (n, name) => page.screenshot({ path: join(OUT, `result-${n}-${theme}-${name}.png`) });

    // 1 · the chat with the two pills
    const head = await page.locator('[data-testid="pg-nav-header"]').first().boundingBox();
    const ag = await page.locator('[data-testid="phone-agenda-pill"]').boundingBox();
    const st = await page.locator('[data-testid="phone-stage-pill"]').boundingBox();
    check(theme, 'pills sit under the header', ag && head && ag.y >= head.y + head.height - 16 && Math.abs(ag.y - st.y) < 1, JSON.stringify({ head, ag }));
    const hit = await page.evaluate(() => [...document.querySelectorAll('.pg-super-pill')].map((b) => {
      const r = b.getBoundingClientRect();
      const after = getComputedStyle(b, '::after');
      return r.height + (parseFloat(after.top) < 0 ? -2 * parseFloat(after.top) : 0);
    }));
    check(theme, 'each pill is >= 44 px to the thumb', hit.every((h) => h >= 44), hit.join(','));
    check(theme, 'Agenda pill counts 2 waiting', (await page.locator('[data-testid="phone-agenda-pill"] .pg-super-pill-n').textContent())?.trim() === '2');
    check(theme, 'no horizontal overflow (chat)', await noOverflow(page));
    await shot(1, 'chat-pills');

    // 2 · the Agenda, two lines chipped in the composer
    await page.click('[data-testid="phone-agenda-pill"]');
    await page.waitForSelector('[data-testid="phone-agenda-page"]');
    await sleep(350);
    const cmp = await page.locator('.chat-cmp').boundingBox();
    const onTop = await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('.chat-cmp'), { x: cmp.x + cmp.width / 2, y: cmp.y + cmp.height / 2 });
    check(theme, 'composer stays drawn and on top in the Agenda', onTop && cmp.y + cmp.height <= 844 + 1, JSON.stringify(cmp));
    const asks = page.locator('[data-testid="phone-agenda-page"] [data-testid="super-agenda-about"]');
    const nAsk = await asks.count();
    check(theme, 'each line has a comment icon', nAsk >= 2, String(nAsk));
    await asks.nth(0).click();
    await asks.nth(1).click();
    await sleep(200);
    const chips = await page.evaluate(() => document.querySelectorAll('.chat-cmp .chat-cmp-hl-ref, .chat-cmp [data-kind="about"]').length);
    check(theme, 'two About chips in the composer', chips >= 2, String(chips));
    // a status from the circle
    const circle = page.locator('[data-testid="phone-agenda-page"] [data-testid="super-agenda-status"]').first();
    if (await circle.count()) {
      await circle.click();
      await sleep(200);
      const item = page.locator('[role="menuitemradio"], [role="menuitem"]').filter({ hasText: /In progress/i }).first();
      if (await item.count()) { await item.click(); await sleep(200); }
      await page.keyboard.press('Escape').catch(() => {});
    }
    const pad = await page.evaluate(() => window.__pad);
    check(theme, 'the circle posts { id, status }', pad.length >= 1 && typeof pad[0].id === 'string' && typeof pad[0].status === 'string', JSON.stringify(pad));
    // Into the text after the chips (a tap on a chip opens its card instead).
    await page.locator('.chat-cmp textarea').first().focus();
    await page.keyboard.press('End');
    await page.keyboard.type('İkisini de bugün bitirelim');
    await sleep(150);
    check(theme, 'no horizontal overflow (agenda)', await noOverflow(page));
    await shot(2, 'agenda-two-chips');

    // 3 · Send closes the Agenda; the message is in the chat
    await page.locator('.chat-cmp-send').click();
    await sleep(400);
    check(theme, 'Send closed the Agenda page', (await page.locator('[data-testid="phone-agenda-page"]').count()) === 0);
    const sent = await page.evaluate(() => window.__sent);
    check(theme, 'the message carries both About headers', sent.length === 1 && (sent[0].match(/\[About agenda line/g) ?? []).length === 2, JSON.stringify(sent));
    const bubble = await page.locator('[data-testid="sent-bubble"]').last().boundingBox();
    check(theme, 'the sent message is in view', bubble && bubble.y > 0 && bubble.y + bubble.height < 844);
    await shot(3, 'chat-after-send');

    // 4/5 · the Stage page and a stage item full screen
    await page.click('[data-testid="phone-stage-pill"]');
    await page.waitForSelector('[data-testid="phone-stage-page"]');
    await sleep(400);
    const rows = await page.locator('[data-testid="phone-stage-row"]').evaluateAll((els) => els.map((e) => ({ what: e.getAttribute('data-what'), disabled: e.disabled })));
    check(theme, 'Stage lists the set, the page, the PDF and the Mac-only browser', JSON.stringify(rows.map((r) => r.what)) === JSON.stringify(['pictures', 'page', 'pdf', 'mac']), JSON.stringify(rows));
    check(theme, 'the Mac-only card does not open', rows.find((r) => r.what === 'mac')?.disabled === true);
    await sleep(300);
    await shot(5, 'stage-page');
    await page.locator('[data-testid="phone-stage-row"][data-what="pictures"]').click();
    await page.waitForSelector('[data-testid="phone-present"]');
    await sleep(700);
    check(theme, 'the set opens full screen, 1 of 5', /1\D+5/.test((await page.locator('[data-testid="phone-present-count"]').textContent()) ?? ''));
    await shot(4, 'stage-item-fullscreen');
    await page.click('[data-testid="present-close"]');
    await sleep(200);
    await page.click('[data-testid="phone-stage-page-back"]');
    await sleep(200);
    check(theme, 'back returns to the chat', (await page.locator('[data-testid="phone-stage-page"]').count()) === 0 && (await page.locator('[data-testid="phone-super-pills"]').count()) === 1);
    check(theme, 'no console error', errors.length === 0, errors.slice(0, 3).join(' | '));
    await page.close();
  }
} finally {
  await browser.close();
  await server.close();
}
writeFileSync(join(OUT, 'report.json'), JSON.stringify(report, null, 2));
console.log(failed === 0 ? `PASS ${report.length}/${report.length}` : `FAIL ${failed} of ${report.length}`);
process.exit(failed === 0 ? 0 : 1);
