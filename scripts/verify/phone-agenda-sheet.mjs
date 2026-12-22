#!/usr/bin/env node
/**
 * The phone's agenda sheet with its own row (telefon-ajanda-duzen, owner 12 Dec "berbat
 * gözüküyor"), driven through the phone-super-doors harness (Vite dev, real CSS, the phone glass
 * face) at 390 and 402 wide, dark and light, with real touch events (CDP).
 *
 *   node scripts/verify/phone-agenda-sheet.mjs [outDir]
 *
 * Shots per width and theme: 1 the list, 2 a swipe half way, 3 a long press (the lifted row and its
 * menu), 4 Later's times, 5 search open in the head row.
 * CHECKS (criteria 1-5 of the plan): no button column, filter pills or lone search row in the
 * sheet; every row's text starts at the same x (mark + 12) and ends 16 from the right edge; a job
 * row has no mode/model; one surface (no panel colour inside the sheet); the sheet keeps its height
 * across search and the Agenda/Stage switch; a swipe left stages an About chip and closes the
 * sheet; a long press opens exactly that row's items and lifts its whole text; Later posts
 * { key, until }; Done posts { id, status: 'done' }; a vertical drag opens nothing; holding the
 * status circle opens the five statuses, not the row menu; a job row offers Open its chat; no
 * horizontal overflow; no console error. Exit 0 iff every check passed.
 *
 * HONEST LIMIT: a harness of the real components wired as ChatPane wires them, not the full app
 * over a phone socket; Chromium's touch, not an iPhone.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DASH = join(REPO, 'dashboard');
const HARNESS = join(REPO, 'scripts', 'verify', 'harness', 'phone-super-doors');
const OUT = process.argv[2] ? resolve(process.argv[2]) : join(REPO, 'tmp', 'verify-phone-agenda-sheet');
const THEMES = (process.env.THEMES || 'dark,light').split(',');
const WIDTHS = (process.env.WIDTHS || '390,402').split(',').map(Number);
const HEIGHT = { 390: 844, 402: 874 };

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
const SHEET = '[data-testid="phone-super-sheet"]';
const MENU = '[data-testid="phone-agenda-menu"]';

try {
  for (const width of WIDTHS) {
    for (const theme of THEMES) {
      const tag = `${width}-${theme}`;
      const check = (name, cond, detail = '') => {
        report.push({ tag, name, ok: !!cond, ...(detail ? { detail } : {}) });
        if (!cond) { failed++; console.log(`  ✗ ${tag}: ${name}${detail ? ` (${detail})` : ''}`); } else console.log(`  ✓ ${tag}: ${name}`);
      };
      const page = await browser.newPage({ viewport: { width, height: HEIGHT[width] ?? 844 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true });
      const cdp = await page.context().newCDPSession(page);
      const touch = (type, x = 0, y = 0) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 1 }] });
      const errors = [];
      page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
      page.on('pageerror', (e) => errors.push(String(e)));
      const shot = (n, name) => page.screenshot({ path: join(OUT, `result-${n}-${tag}-${name}.png`) });
      const open = async () => {
        await page.click('[data-testid="phone-super-door"]');
        await page.waitForSelector(`${SHEET} [data-testid="phone-agenda"]`);
        await sleep(450);
      };
      const rowBtn = (text) => page.locator(`${SHEET} .super-agenda-row`).filter({ hasText: text }).first().locator('.super-agenda-row-btn');
      const centre = async (loc) => { const b = await loc.boundingBox(); return { x: b.x + b.width / 2, y: b.y + Math.min(b.height / 2, 20), b }; };
      const hold = async (loc, ms = 650) => { const c = await centre(loc); await touch('touchStart', c.x, c.y); await sleep(ms); return c; };
      const menuItems = () => page.locator(`${MENU} [role="menuitem"]`).evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')));
      const sheetBox = () => page.locator(SHEET).boundingBox();

      await page.goto(`${base}?theme=${theme}`);
      await page.waitForSelector('[data-testid="phone-super-door"]');
      await sleep(400);

      // 1 · the list
      await open();
      const forbidden = await page.locator(`${SHEET} :is(.today-gut, .today-strip, .today-seg, .agenda-hover, .today-icon, [data-testid="super-agenda-about"])`).count();
      check('no button column, hover strip or filter pills in the sheet', forbidden === 0, String(forbidden));
      check('search is in the head row beside ✕, no lone search row', (await page.locator(`${SHEET} .phone-agenda-head .agenda-find`).count()) === 1
        && (await page.locator(`${SHEET} .phone-agenda-head [data-testid="phone-super-sheet-close"]`).count()) === 1
        && (await page.locator(`${SHEET} .pg-super-find`).count()) === 0);
      const geo = await page.evaluate((sel) => {
        const sheet = document.querySelector(sel).getBoundingClientRect();
        const names = [...document.querySelectorAll(`${sel} :is(.super-agenda-row .super-agenda-name, .today-job .today-name)`)].map((e) => {
          const r = e.getBoundingClientRect();
          return { text: e.textContent.slice(0, 24), left: Math.round(r.left - sheet.left), right: Math.round(sheet.right - r.right), btnRight: Math.round(sheet.right - e.parentElement.getBoundingClientRect().right) };
        });
        const bg = (q) => { const e = document.querySelector(`${sel} ${q}`); return e ? getComputedStyle(e).backgroundColor : 'none'; };
        return { names, bgs: [bg('.today-col'), bg('.today-scroll'), bg('.pg-super-agenda')], w: sheet.width };
      }, SHEET);
      const lefts = [...new Set(geo.names.map((n) => n.left))];
      check('every row\'s text starts at the same x, mark + 12 (50 from the edge)', geo.names.length >= 3 && lefts.length === 1 && Math.abs(lefts[0] - 50) <= 1, JSON.stringify(geo.names));
      check('the text column runs to 16 from the right edge', geo.names.every((n) => n.right >= 15), JSON.stringify(geo.names.map((n) => n.right)));
      check('one surface: no panel colour inside the sheet', geo.bgs.every((c) => c === 'rgba(0, 0, 0, 0)' || c === 'none'), geo.bgs.join(' | '));
      const jobTitle = (await page.locator(`${SHEET} .today-job .today-name`).first().textContent()) ?? '';
      check('the job row is his words: no mode/model on it', jobTitle === 'Composer ek çipleri yapımı', jobTitle);
      const jobMeta = (await page.locator(`${SHEET} .today-job .today-line`).first().textContent()) ?? '';
      check('the job\'s time is in its grey line', /\d+\s*(min|dk|m)\b|super\.today/i.test(jobMeta) || /\d/.test(jobMeta), jobMeta);
      const metas = await page.locator(`${SHEET} [data-testid="phone-agenda-meta"]`).allTextContents();
      check('a line\'s grey line says where it came from and when', metas.some((m) => /Super/.test(m) && /\d{1,2}[:.]\d{2}/.test(m)), JSON.stringify(metas.slice(0, 3)));
      check('no horizontal overflow (list)', await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
      await shot(1, 'list');

      // Height: search open, Stage, back to Agenda: the sheet never jumps.
      const h0 = (await sheetBox()).height;
      await page.click(`${SHEET} [data-testid="super-agenda-search-open"]`);
      await sleep(350);
      const h1 = (await sheetBox()).height;
      const field = await page.locator(`${SHEET} .phone-agenda-head .agenda-find-cap`).boundingBox();
      const close = await page.locator(`${SHEET} [data-testid="phone-super-sheet-close"]`).boundingBox();
      check('open search grows over the title and leaves ✕ beside it', field && close && field.width > 200 && field.x + field.width <= close.x + 1, JSON.stringify({ field, close }));
      await shot(5, 'search');
      await page.click(`${SHEET} [data-testid="super-agenda-search-close"]`);
      await sleep(250);
      await page.click('[data-testid="phone-super-tab-stage"]');
      await sleep(350);
      const h2 = (await sheetBox()).height;
      await page.click('[data-testid="phone-super-tab-agenda"]');
      await sleep(350);
      const h3 = (await sheetBox()).height;
      check('the sheet keeps one height across search and the Agenda/Stage switch', [h1, h2, h3].every((h) => Math.abs(h - h0) <= 1), JSON.stringify([h0, h1, h2, h3]));

      // 3 · long press on the long waiting line: the lifted row with its whole text, its items
      const LONG = 'OpenRouter hesabına';
      await hold(rowBtn(LONG));
      const menuOpen = (await page.locator(MENU).count()) === 1;
      await touch('touchEnd');
      await sleep(200);
      check('a long press opens the row\'s menu', menuOpen);
      check('a plain waiting line offers exactly Write about it, Done, Later', JSON.stringify(await menuItems()) === JSON.stringify(['pg-msg-ask', 'pg-msg-done', 'pg-msg-later']), JSON.stringify(await menuItems()));
      const lift = await page.evaluate(() => {
        const n = document.querySelector('[data-testid="phone-agenda-lift"] .super-agenda-name');
        return n ? { text: n.textContent, cut: n.scrollHeight > n.clientHeight + 1 } : null;
      });
      check('the lifted row shows its whole text', !!lift && lift.text.endsWith('bir kez daha dene') && !lift.cut, JSON.stringify(lift));
      await shot(3, 'longpress');
      await page.click(`${MENU} [data-testid="pg-msg-later"]`);
      await sleep(250);
      const sub = await menuItems();
      // This evening drops once it is past 21:00 (laterOptions).
      const times = ['hour', ...(new Date().getHours() < 21 ? ['evening'] : []), 'morning', 'week'].map((k) => `pg-msg-later-${k}`);
      check('Later opens its times under a back row', JSON.stringify(sub) === JSON.stringify(['pg-msg-back', ...times]), JSON.stringify(sub));
      await shot(4, 'later');
      await page.click(`${MENU} [data-testid="pg-msg-later-hour"]`);
      await sleep(300);
      const later = await page.evaluate(() => window.__later);
      check('Later posts { key, until } to the phone\'s stage door', later.length === 1 && typeof later[0].key === 'string' && later[0].until > Date.now(), JSON.stringify(later));
      check('the menu closes after a pick', (await page.locator(MENU).count()) === 0);

      // The lowest row that offers Later, held at the sheet's bottom edge: its longer time list is
      // measured again and stays on the screen (review r1: measured once, the list ran off it).
      const notes = page.locator(`${SHEET} .super-agenda-row[data-kind="note"] .super-agenda-row-btn`);
      let low = null;
      for (let i = (await notes.count()) - 1; i >= 0 && !low; i--) {
        const btn = notes.nth(i);
        await btn.evaluate((el) => el.scrollIntoView({ block: 'end' }));
        await sleep(150);
        await hold(btn);
        await touch('touchEnd');
        await sleep(200);
        if ((await page.locator(`${MENU} [data-testid="pg-msg-later"]`).count()) === 1) {
          await page.click(`${MENU} [data-testid="pg-msg-later"]`);
          await sleep(250);
          low = await page.evaluate(() => {
            const s = document.querySelector('.pg-msg-menu-stack').getBoundingClientRect();
            const vh = window.visualViewport?.height ?? window.innerHeight;
            return { bottom: Math.round(s.bottom), floor: Math.round(vh - 16), top: Math.round(s.top) };
          });
        }
        // A tap on the scrim's corner, as a finger does: its centre is under the menu itself.
        if (await page.locator(MENU).count()) await page.locator('[data-testid="pg-msg-scrim"]').click({ position: { x: 8, y: 8 } });
        await sleep(200);
      }
      check('Later\'s time list on the lowest row stays on the screen', !!low && low.bottom <= low.floor + 1 && low.top >= 0, JSON.stringify(low));
      // Back to the top, so the next steps hold rows that are on the screen.
      await page.locator(SHEET).evaluate((s) => { for (const el of [s, ...s.querySelectorAll('*')]) if (el.scrollTop) el.scrollTop = 0; });
      await sleep(200);

      // A vertical drag on a row scrolls: no menu, no swipe.
      const v = await centre(rowBtn('Phone: pick how'));
      await touch('touchStart', v.x, v.y);
      for (let i = 1; i <= 6; i++) { await touch('touchMove', v.x, v.y + i * 12); await sleep(16); }
      await sleep(600);
      const vMenu = await page.locator(MENU).count();
      await touch('touchEnd');
      await sleep(200);
      check('a vertical drag opens nothing', vMenu === 0 && (await page.locator(`${SHEET} [data-swiping]`).count()) === 0);

      // Holding the status circle opens the five statuses, never the row's menu.
      const circle = page.locator(`${SHEET} .super-agenda-row`).filter({ hasText: 'Phone: pick how' }).first().locator('[data-testid="super-agenda-status"]');
      if (await circle.count()) {
        await hold(circle, 700);
        await touch('touchEnd');
        await sleep(250);
        const five = await page.locator('[data-testid="super-agenda-status-menu"]').count();
        check('holding the status circle opens the five statuses, not the row menu', five === 1 && (await page.locator(MENU).count()) === 0);
        await page.keyboard.press('Escape');
        await sleep(200);
      } else check('the line has its status circle', false);

      // A job row: Open its chat.
      await hold(page.locator(`${SHEET} .today-job .today-job-btn`).first());
      await touch('touchEnd');
      await sleep(200);
      check('a job row offers only Open its chat', JSON.stringify(await menuItems()) === JSON.stringify(['pg-msg-openChat']), JSON.stringify(await menuItems()));
      await page.click(`${MENU} [data-testid="pg-msg-openChat"]`);
      await sleep(300);
      check('Open its chat opens that job', (await page.evaluate(() => window.__jobs)).length === 1);

      // Done from the long press posts the status.
      if (!(await page.locator(SHEET).count())) await open();
      await hold(rowBtn('Phone: pick how'));
      await touch('touchEnd');
      await sleep(200);
      await page.click(`${MENU} [data-testid="pg-msg-done"]`);
      await sleep(300);
      const pad = await page.evaluate(() => window.__pad);
      check('Done posts { id, status: done }', pad.some((p) => p.status === 'done' && typeof p.id === 'string'), JSON.stringify(pad));

      // 2 · swipe left: the reply mark, then an About chip and the sheet goes.
      const s = await centre(rowBtn(LONG));
      await touch('touchStart', s.x, s.y);
      for (let i = 1; i <= 10; i++) { await touch('touchMove', s.x - i * 10, s.y + 1); await sleep(16); }
      await sleep(120);
      const swiping = await page.locator(`${SHEET} [data-swiping]`).count();
      await shot(2, 'swipe');
      await touch('touchEnd');
      await page.waitForSelector(SHEET, { state: 'detached', timeout: 3000 }).catch(() => {});
      await sleep(300);
      const chips = await page.evaluate(() => document.querySelectorAll('.chat-cmp .chat-cmp-hl-ref, .chat-cmp [data-kind="about"]').length);
      check('a swipe left shows the reply mark', swiping === 1);
      check('…and stages the line as an About chip, the sheet gone', chips >= 1 && (await page.locator(SHEET).count()) === 0, String(chips));

      check('no console error', errors.length === 0, errors.slice(0, 3).join(' | '));
      await page.close();
    }
  }
} finally {
  await browser.close();
  await server.close();
}
writeFileSync(join(OUT, 'report.json'), JSON.stringify(report, null, 2));
console.log(failed === 0 ? `PASS ${report.length}/${report.length}` : `FAIL ${failed} of ${report.length}`);
process.exit(failed === 0 ? 0 : 1);
