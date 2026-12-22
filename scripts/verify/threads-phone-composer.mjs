#!/usr/bin/env node
/**
 * Threads on the phone (branch super/threads-telefon-composer, owner 2026-12-07: "Threads
 * kısmındaki composer bok gibi"): the thread box and the channel box are the phone chat's own
 * box, observed in WebKit at 390x844 through the threads-phone harness (Vite dev, the real
 * ThreadSendBox / ChannelComposer / Composer and their real CSS). No build.
 *
 *   node scripts/verify/threads-phone-composer.mjs [outDir] [--prefix result] [--before]
 *
 * Per view (thread, channel): empty, typing, @ open, Send ▾ by a long press on the send arrow,
 * a held voice take. CHECKS (skipped with --before, which only shoots the old face):
 *   - the box carries the phone marker and draws no Mac caret (▾);
 *   - the card sits at the bottom (no gap under it beyond the home-indicator inset);
 *   - an empty box shows the mic, a typed one the send arrow, both inside the card, uncovered;
 *   - the @ picker opens above the card and lists the agents;
 *   - a long press on the arrow opens Send ▾ and sends nothing; "Send as FYI" sends with intent fyi;
 *     a plain tap sends with intent job;
 *   - holding the mic draws the phone recorder over the card with its lock rail.
 * Exit 0 iff every check passed.
 *
 * HONEST LIMIT: WebKit desktop with touch emulation, not an iPhone. Headless WebKit opens no
 * microphone, so its held-mic step is skipped and said so; `ENGINE=chromium` runs the whole list
 * with Chromium's fake microphone and checks the recorder.
 */
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium, webkit } from 'playwright';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DASH = join(REPO, 'dashboard');
const HARNESS = join(REPO, 'scripts', 'verify', 'harness', 'threads-phone');
const args = process.argv.slice(2);
const before = args.includes('--before');
const pi = args.indexOf('--prefix');
const PREFIX = pi >= 0 ? args[pi + 1] : 'result';
const positional = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--prefix');
const OUT = positional[0] ? resolve(positional[0]) : join(REPO, 'tmp', 'verify-threads-phone-composer');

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

// ENGINE=chromium: the same run in Chromium (its fake microphone), when WebKit's recorder will not open.
const ENGINE = process.env.ENGINE === 'chromium' ? 'chromium' : 'webkit';
const browser = ENGINE === 'chromium'
  ? await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] })
  : await webkit.launch();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const errors = [];
const check = (name, cond, detail = '') => {
  console.log(`  ${cond ? '✓' : '✗'} ${name}${detail ? ` (${detail})` : ''}`);
  if (!cond) failed++;
};
const shots = [];
async function shot(page, name) {
  const file = join(OUT, `${PREFIX}-${name}.png`);
  await page.screenshot({ path: file });
  shots.push(file);
}
const pointer = (page, sel, type, x, y) => page.locator(sel).first().dispatchEvent(type, {
  pointerId: 1, pointerType: 'touch', isPrimary: true, button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX: x, clientY: y,
});
const box = (page, sel) => page.locator(sel).first().boundingBox();
const overlaps = (a, b) => !!a && !!b && a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

try {
  for (const view of ['thread', 'channel']) {
    console.log(`\n── ${view}`);
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, hasTouch: true, isMobile: false });
    const page = await ctx.newPage();
    page.on('console', (m) => { if (m.type() === 'error') errors.push(`${view}: ${m.text()}`); });
    page.on('pageerror', (e) => errors.push(`${view}: ${String(e)}`));
    await page.goto(`${base}?theme=dark&view=${view}`);
    const wrap = view === 'thread' ? '[data-testid="threads-composer"]' : '[data-testid="threads-channel-composer"]';
    await page.waitForSelector(`${wrap} .chat-cmp-input`, { timeout: 30_000 });
    await sleep(800);
    const n = view === 'thread' ? 1 : 2;

    // 1 · empty
    await shot(page, `${n}a-${view}-bos`);
    if (!before) {
      check('the box carries the phone marker', await page.locator(`${wrap}[data-phone-cmp]`).count() === 1);
      check('no Mac caret (▾) on the phone', await page.locator('[data-testid="threads-send-caret"]').count() === 0);
      const card = await box(page, `${wrap} .chat-cmp-card`);
      check('the card ends at the screen bottom (≤ 12 px under it)', !!card && 844 - (card.y + card.height) <= 12, card ? `${Math.round(844 - (card.y + card.height))} px` : 'no card');
      check('the card spans the screen (10 px sides)', !!card && Math.round(card.x) === 10 && Math.round(card.width) === 370, JSON.stringify(card));
      const mic = await box(page, `${wrap} .chat-cmp-mic`);
      check('empty: the mic shows inside the card', !!mic && !!card && mic.x + mic.width <= card.x + card.width && mic.y + mic.height <= card.y + card.height, JSON.stringify(mic));
    }

    // 2 · typing
    const input = page.locator(`${wrap} .chat-cmp-input`).first();
    await input.click();
    await page.keyboard.type('Bu hafta kaç kişi abone oldu?');
    await sleep(300);
    await shot(page, `${n}b-${view}-yazarken`);
    if (!before) {
      const send = await box(page, `${wrap} .chat-cmp-send.is-enabled`);
      const card = await box(page, `${wrap} .chat-cmp-card`);
      check('typed: the send arrow shows inside the card', !!send && !!card && send.x + send.width <= card.x + card.width, JSON.stringify(send));
      check('typed: the mic gives way to the arrow', !(await page.locator(`${wrap} .chat-cmp-mic`).first().isVisible().catch(() => false)));
    }

    // 3 · @ open
    await input.fill('');
    await page.keyboard.type('@');
    await sleep(500);
    await shot(page, `${n}c-${view}-at-acik`);
    if (!before) {
      const rows = await page.locator('[data-testid="threads-mention-row"]').count();
      check('@: the picker lists the agents', rows >= 2, `${rows} rows`);
      const menu = await box(page, '.chat-cmp-mention');
      const card = await box(page, `${wrap} .chat-cmp-card`);
      check('@: the picker opens above the card, inside the screen', !!menu && !!card && menu.y + menu.height <= card.y + 1 && menu.y >= 0, JSON.stringify(menu));
    }
    await page.keyboard.press('Escape');
    await input.fill('');

    // 4 · Send ▾ by a long press
    if (!before) {
      await input.click();
      await page.keyboard.type('Haftalık rakamlar iyi görünüyor');
      await sleep(200);
      const s = await box(page, `${wrap} .chat-cmp-send.is-enabled`);
      const c = { x: s.x + s.width / 2, y: s.y + s.height / 2 };
      const said0 = await page.evaluate(() => window.__said.length);
      await pointer(page, `${wrap} .chat-cmp-send.is-enabled`, 'pointerdown', c.x, c.y);
      await sleep(700);
      await pointer(page, `${wrap} .chat-cmp-send.is-enabled`, 'pointerup', c.x, c.y);
      await page.locator(`${wrap} .chat-cmp-send.is-enabled`).first().dispatchEvent('click');
      await sleep(300);
      check('long press: Send ▾ opens', await page.locator('[data-testid="threads-send-menu"]').isVisible());
      check('long press: nothing sent', (await page.evaluate(() => window.__said.length)) === said0);
      await shot(page, `${n}d-${view}-gonder-menusu`);
      const m = await box(page, '[data-testid="threads-send-menu"]');
      check('Send ▾ sits inside the screen, above the box', !!m && m.x >= 0 && m.x + m.width <= 390 && m.y >= 0, JSON.stringify(m));
      await page.locator('[data-testid="threads-send-fyi"]').click();
      await sleep(400);
      const last = await page.evaluate(() => window.__said.at(-1));
      check('"Send as FYI" sends with intent fyi', last?.intent === 'fyi' && /Haftalık/.test(last?.text ?? ''), JSON.stringify(last));
      await input.click();
      await page.keyboard.type('Scout bunu kontrol eder mi');
      await sleep(200);
      await page.locator(`${wrap} .chat-cmp-send.is-enabled`).first().click();
      await sleep(400);
      const last2 = await page.evaluate(() => window.__said.at(-1));
      check('a plain tap sends with intent job', last2?.intent === 'job' && /kontrol/.test(last2?.text ?? ''), JSON.stringify(last2));

      // A long press whose closing click never comes (Android, a slid finger), the menu closed
      // outside: the next tap still sends. And a tap on the arrow with the menu open closes it.
      await input.click();
      await page.keyboard.type('Uzun basış sonrası');
      await sleep(200);
      const s2 = await box(page, `${wrap} .chat-cmp-send.is-enabled`);
      const c2 = { x: s2.x + s2.width / 2, y: s2.y + s2.height / 2 };
      await pointer(page, `${wrap} .chat-cmp-send.is-enabled`, 'pointerdown', c2.x, c2.y);
      await sleep(700);
      await pointer(page, `${wrap} .chat-cmp-send.is-enabled`, 'pointerup', c2.x, c2.y);
      await sleep(200);
      check('long press without a click: Send ▾ opens', await page.locator('[data-testid="threads-send-menu"]').isVisible());
      const said1 = await page.evaluate(() => window.__said.length);
      await page.locator(`${wrap} .chat-cmp-send.is-enabled`).first().click();
      await sleep(400);
      const last3 = await page.evaluate(() => window.__said.at(-1));
      check('the next tap still sends (job), nothing swallowed', (await page.evaluate(() => window.__said.length)) === said1 + 1 && last3?.intent === 'job' && /Uzun basış/.test(last3?.text ?? ''), JSON.stringify(last3));
      check('sending closes Send ▾', !(await page.locator('[data-testid="threads-send-menu"]').isVisible().catch(() => false)));
    }

    // 5 · a held voice take
    await input.fill('');
    await page.locator('body').click({ position: { x: 200, y: 200 } }).catch(() => {});
    await sleep(300);
    const micSel = `${wrap} .chat-cmp-mic`;
    const mb = await box(page, micSel);
    if (mb) {
      const c = { x: mb.x + mb.width / 2, y: mb.y + mb.height / 2 };
      await pointer(page, micSel, 'pointerdown', c.x, c.y);
      const held = await page.waitForSelector('[data-testid="pg-rec"]', { timeout: 8000 }).then(() => true, () => false);
      if (!held) console.log(`    (no recorder: voice=${await page.locator(`${wrap} .chat-cmp-card`).getAttribute('data-voice').catch(() => '?')} notes=${JSON.stringify(await page.locator('.chat-cmp-voice-note').allTextContents().catch(() => []))})`);
      await sleep(1600);
      await shot(page, `${n}e-${view}-ses-kaydi`);
      if (!before && !held && ENGINE === 'webkit') {
        console.log('  - held mic: SKIPPED in WebKit (no microphone in headless WebKit); ENGINE=chromium checks the recorder');
      } else if (!before) {
        check('held mic: the phone recorder covers the card', held && await page.locator('.pg-rec-lock').isVisible().catch(() => false));
        const rec = held ? await box(page, '[data-testid="pg-rec"]') : null;
        check('held mic: the recorder sits inside the screen', !!rec && rec.y + rec.height <= 844 && rec.x >= 0 && rec.x + rec.width <= 390, JSON.stringify(rec));
        const caret = (await page.locator('[data-testid="threads-send-caret"]').count()) ? await box(page, '[data-testid="threads-send-caret"]') : null;
        check('held mic: nothing of the Mac box overlaps it', !overlaps(caret, rec));
      }
      await pointer(page, micSel, 'pointermove', c.x - 160, c.y);
      await pointer(page, micSel, 'pointerup', c.x - 160, c.y);
      await sleep(400);
    } else if (!before) {
      check('the mic is there to hold', false);
    }
    await ctx.close();
  }
  if (!before) check('no console errors', errors.length === 0, errors.slice(0, 4).join(' | '));
} catch (e) {
  failed++;
  console.log(`✗ threw: ${String(e?.stack ?? e).slice(0, 1200)}`);
} finally {
  await browser.close().catch(() => {});
  await server.close();
}
console.log('\nshots:');
for (const s of shots) console.log(`  ${s}`);
console.log(failed ? `\nFAIL ${failed} check(s)` : '\nPASS');
process.exit(failed ? 1 : 0);
