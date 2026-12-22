#!/usr/bin/env node
/**
 * The phone Super chat's Agenda and Stage (direction A, owner 2026-12-07), driven through the
 * phone-super-doors harness (Vite dev, real CSS, the phone glass face) at 390x844, dark and light.
 *
 *   node scripts/verify/phone-super-doors.mjs [outDir]
 *
 * Shots per theme: 1 the chat (closed), 2 the sheet on the Agenda, 3 a row tapped (the circle's
 * menu), 4 the line as an About chip in the composer (long press, Write about it), 5 the sheet on the Stage, 6 a stage item
 * full screen.
 * CHECKS: no pills under the header; the Agenda button sits in the header row, 44 px, counting 2
 * waiting; the sheet opens on the Agenda; the status menu is drawn over the sheet and posts
 * { id, status }; a long press's Write about it stages an About chip and the sheet goes; the Stage tab lists
 * the set, the page, the PDF and the Mac-only browser (not openable); the set opens full screen
 * with "1 of 5"; the close returns to the chat; no horizontal overflow; no console error.
 * Exit 0 iff every check passed.
 *
 * HONEST LIMIT: a harness of the real components wired as AgentSurface and ChatPane wire them,
 * not the full app over a phone socket; Chromium, not an iPhone's touch.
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
    const cdp = await page.context().newCDPSession(page);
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
    await page.waitForSelector('[data-testid="phone-super-door"]');
    await sleep(400);
    const shot = (n, name) => page.screenshot({ path: join(OUT, `result-${n}-${theme}-${name}.png`) });

    // 1 · the chat: no pills, the Agenda button in the header with the count
    const head = await page.locator('[data-testid="pg-nav-header"]').first().boundingBox();
    const door = await page.locator('[data-testid="phone-super-door"]').boundingBox();
    check(theme, 'no pills under the header', (await page.locator('.pg-super-pills, [data-testid="phone-super-pills"]').count()) === 0);
    check(theme, 'the Agenda button sits in the header row', door && head && door.y >= head.y - 1 && door.y + door.height <= head.y + head.height + 1, JSON.stringify({ head, door }));
    check(theme, 'the button is 44 px to the thumb', door && door.width >= 44 && door.height >= 44, JSON.stringify(door));
    check(theme, 'the button counts 2 waiting', (await page.locator('[data-testid="phone-super-door-n"]').textContent())?.trim() === '2');
    check(theme, 'no horizontal overflow (chat)', await noOverflow(page));
    await shot(1, 'chat-closed');

    // 2 · the sheet opens on the Agenda
    await page.click('[data-testid="phone-super-door"]');
    await page.waitForSelector('[data-testid="phone-super-sheet"] [data-testid="phone-agenda"]');
    await sleep(450);
    check(theme, 'the sheet opens on the Agenda tab', (await page.locator('[data-testid="phone-super-tab-agenda"]').getAttribute('aria-selected')) === 'true');
    check(theme, 'no horizontal overflow (agenda)', await noOverflow(page));
    await shot(2, 'sheet-agenda');

    // 3 · a row tapped: the circle's menu
    await page.locator('[data-testid="phone-super-sheet"] [data-testid="super-agenda-status"]').nth(1).click();
    await page.waitForSelector('[data-testid="super-agenda-status-menu"]');
    await sleep(250);
    const menuOnTop = await page.evaluate(() => {
      const m = document.querySelector('[data-testid="super-agenda-status-menu"]');
      if (!m) return false;
      const r = m.getBoundingClientRect();
      return !!document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest('[data-testid="super-agenda-status-menu"]');
    });
    check(theme, 'the status menu is drawn over the sheet', menuOnTop);
    await shot(3, 'row-tapped');
    const item = page.locator('[data-testid="super-agenda-status-menu"] [role="menuitemradio"], [data-testid="super-agenda-status-menu"] [role="menuitem"]').filter({ hasText: /In progress/i }).first();
    if (await item.count()) { await item.click(); await sleep(200); } else await page.keyboard.press('Escape');
    const pad = await page.evaluate(() => window.__pad);
    check(theme, 'the circle posts { id, status }', pad.length >= 1 && typeof pad[0].id === 'string' && typeof pad[0].status === 'string', JSON.stringify(pad));

    // 4 · a long press, Write about it: an About chip in the composer, the sheet slides away
    // (the phone row has no comment icon since telefon-ajanda-duzen; phone-agenda-sheet.mjs drives the swipe).
    const rowBox = await page.locator('[data-testid="phone-super-sheet"] .super-agenda-row .super-agenda-row-btn').nth(1).boundingBox();
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: rowBox.x + rowBox.width / 2, y: rowBox.y + 16, id: 1 }] });
    await sleep(650);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForSelector('[data-testid="phone-agenda-menu"]');
    await sleep(200);
    await page.click('[data-testid="phone-agenda-menu"] [data-testid="pg-msg-ask"]');
    await page.waitForSelector('[data-testid="phone-super-sheet"]', { state: 'detached' });
    await sleep(250);
    const chips = await page.evaluate(() => document.querySelectorAll('.chat-cmp .chat-cmp-hl-ref, .chat-cmp [data-kind="about"]').length);
    check(theme, 'the line is an About chip in the composer', chips >= 1, String(chips));
    await shot(4, 'composer-about');

    // 5 · the Stage tab and a stage item full screen
    await page.click('[data-testid="phone-super-door"]');
    await page.waitForSelector('[data-testid="phone-super-sheet"]');
    await page.click('[data-testid="phone-super-tab-stage"]');
    await page.waitForSelector('[data-testid="phone-stage"]');
    await sleep(350);
    const rows = await page.locator('[data-testid="phone-stage-row"]').evaluateAll((els) => els.map((e) => ({ what: e.getAttribute('data-what'), disabled: e.disabled })));
    check(theme, 'Stage lists the set, the page, the PDF and the Mac-only browser', JSON.stringify(rows.map((r) => r.what)) === JSON.stringify(['pictures', 'page', 'pdf', 'mac']), JSON.stringify(rows));
    check(theme, 'the Mac-only card does not open', rows.find((r) => r.what === 'mac')?.disabled === true);
    await shot(5, 'sheet-stage');
    await page.locator('[data-testid="phone-stage-row"][data-what="pictures"]').click();
    await page.waitForSelector('[data-testid="phone-present"]');
    await sleep(700);
    check(theme, 'the set opens full screen, 1 of 5', /1\D+5/.test((await page.locator('[data-testid="phone-present-count"]').textContent()) ?? ''));
    await shot(6, 'stage-item-fullscreen');
    await page.click('[data-testid="present-close"]');
    await sleep(200);
    await page.click('[data-testid="phone-super-sheet-close"]');
    await page.waitForSelector('[data-testid="phone-super-sheet"]', { state: 'detached' });
    check(theme, 'the close returns to the chat', (await page.locator('[data-testid="phone-super-door"]').count()) === 1);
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
