#!/usr/bin/env node
/**
 * Threads on the phone, telefon A + C's Yes / No card (owner 2026-12-07: "threads kısmı mobilde
 * daha kullanışlı olmalı daha hızlı olmalı"; picked "A, sonra C'nin Evet/Hayır kartı"). The real
 * `ThreadsInstance` (phone) over the sample feed of the threads-phone harness (Vite dev, real CSS,
 * stubbed /api/threads*), WebKit at 390x844, dark and light. No build.
 *
 *   node scripts/verify/threads-phone-a.mjs [outDir]
 *
 * CHECKS per theme:
 *   - no channel screen: Threads opens on the feed, the channels are chips on top;
 *   - one-line glass header (≤ 56 px tall) with a 44 px back and the Unreads-only bell;
 *   - every target on the feed screen (header, chips, card, box) is at least 44x44;
 *   - a feed post's text is at most two lines; no file card and no AGENT tag in the feed;
 *   - the empty box is one row, 52 px (± 2), and opens whole when the field is tapped;
 *   - the Needs-your-yes card shows the priority post with Yes / No / Open; Yes sends the reply
 *     "Yes" under that post with intent job; the card stays on it ("Yes sent", OK) and only OK
 *     brings the next waiting post; Open opens the thread;
 *   - a press on Attach in the open empty box keeps it open; a tap outside folds it;
 *   - a chip switches the channel (only its posts show);
 *   - a thread is its own screen with the same 44 px back; its whole post text shows;
 *   - the @ list rows are at least 44 px tall;
 *   - no console errors.
 * Exit 0 iff every check passed. HONEST LIMIT: WebKit desktop with touch, not an iPhone; the server
 * is stubbed (the real-server phone walk is threads-faz1.mjs S6).
 */
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { webkit } from 'playwright';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DASH = join(REPO, 'dashboard');
const HARNESS = join(REPO, 'scripts', 'verify', 'harness', 'threads-phone');
const OUT = process.argv[2] ? resolve(process.argv[2]) : join(REPO, 'tmp', 'verify-threads-phone-a');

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
const shots = [];
const shot = async (page, name) => {
  const file = join(OUT, `${name}.png`);
  await page.screenshot({ path: file });
  shots.push(file);
};
const box = (page, sel) => page.locator(sel).first().boundingBox();

try {
  for (const theme of ['dark', 'light']) {
    console.log(`\n── ${theme}`);
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: false });
    const page = await ctx.newPage();
    page.on('console', (m) => { if (m.type() === 'error') errors.push(`${theme}: ${m.text()}`); });
    page.on('pageerror', (e) => errors.push(`${theme}: ${String(e)}`));
    await page.goto(`${base}?theme=${theme}&view=window`);
    await page.waitForSelector('[data-testid="threads-post"]', { timeout: 30_000 });
    await sleep(900);

    // 1 · the feed with its chips and the Yes / No card
    await shot(page, `a1-feed-${theme}`);
    check('Threads opens on the feed; there is no channel screen', await page.locator('[data-testid="threads-channels"]').count() === 0);
    const chips = await page.locator('.th-phonestrip [role="tab"]').allInnerTexts();
    check('the channels are chips on top: All, engineering, design, growth', chips.map((c) => c.replace(/\d+/g, '').trim()).join(',') === 'All,engineering,design,growth', chips.join(' | '));
    const head = await box(page, '.th-main .pg-nav-header-row');
    check('the header is one line (≤ 56 px)', !!head && head.height <= 56, head ? `${head.height} px` : 'none');
    const back = await box(page, '.th-main [data-testid="pg-nav-back"]');
    check('the back button is 44 px', !!back && back.height >= 44 && back.width >= 44, back ? `${back.width}x${back.height}` : 'none');
    check('the Unreads-only bell is in the header', await page.locator('.th-main .pg-nav-header [data-testid="threads-filter-unread"]').count() === 1);
    const small = await page.evaluate(() => {
      const out = [];
      for (const el of document.querySelectorAll('.th-main .pg-nav-header button, .th-phonestrip button, .th-yes button, .th-cmpwrap .chat-cmp-card button')) {
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        if (r.height < 44 || r.width < 44) out.push(`${el.getAttribute('aria-label') || el.textContent?.trim() || el.className} ${Math.round(r.width)}x${Math.round(r.height)}`);
      }
      return out;
    });
    check('every target on the feed screen is at least 44x44', small.length === 0, small.join(' | '));
    const clamp = await page.evaluate(() => [...document.querySelectorAll('.th-stream .th-text')].map((el) => {
      const md = el.querySelector('.markdown-body') ?? el; const lh = parseFloat(getComputedStyle(md).lineHeight) || 20;
      return Math.round(el.getBoundingClientRect().height / lh * 10) / 10;
    }));
    check('a feed post is at most two lines', clamp.length > 0 && clamp.every((n) => n <= 2.2), clamp.join(', '));
    const hidden = await page.evaluate(() => [...document.querySelectorAll('.th-stream .th-files, .th-stream .th-tag')].filter((el) => el.getBoundingClientRect().height > 0).length);
    check('no file card and no AGENT tag in the feed', hidden === 0, `${hidden} shown`);
    const card = await box(page, '[data-testid="threads-channel-composer"] .chat-cmp-card');
    check('the empty box is one row, 52 px', !!card && Math.abs(card.height - 52) <= 2, card ? `${card.height} px` : 'none');
    const yes = page.locator('[data-testid="threads-needs-yes"]');
    check('the Needs-your-yes card shows the priority post', /Raise the trial price/.test(await yes.innerText().catch(() => '')));
    check('…with Yes, No and Open', await yes.locator('[data-testid="threads-yes-yes"], [data-testid="threads-yes-no"], [data-testid="threads-yes-open"]').count() === 3);
    const posts = await page.locator('[data-testid="threads-post"]').count();
    console.log(`  · ${posts} posts in the feed`);

    // 2 · the box opens whole when the field is tapped
    await page.locator('[data-testid="threads-channel-composer"] .chat-cmp-input').tap();
    await sleep(300);
    const open = await box(page, '[data-testid="threads-channel-composer"] .chat-cmp-card');
    check('a tap on the field opens the box whole', !!open && open.height > 70, open ? `${open.height} px` : 'none');
    await shot(page, `a2-box-open-${theme}`);
    // A press on Attach in the open, empty box lands on Attach: the row never re-lays under it.
    const clipSel = '[data-testid="threads-channel-composer"] .chat-cmp-card button[aria-label*="ttach" i], [data-testid="threads-channel-composer"] .chat-cmp-photobtn';
    const clipLoc = page.locator(clipSel).locator('visible=true').first();
    const clip = await clipLoc.boundingBox().catch(() => null);
    if (clip) {
      await clipLoc.dispatchEvent('pointerdown', { pointerId: 1, pointerType: 'touch', isPrimary: true, button: 0, buttons: 1 });
      await clipLoc.focus().catch(() => {});
      await sleep(150);
      const during = await clipLoc.boundingBox().catch(() => null);
      check('a press on Attach in the open box keeps the box open (Attach does not move)', !!during && Math.abs(during.x - clip.x) < 2 && Math.abs(during.y - clip.y) < 2, `${Math.round(clip.x)},${Math.round(clip.y)} → ${during ? `${Math.round(during.x)},${Math.round(during.y)}` : 'gone'}`);
      await clipLoc.dispatchEvent('pointerup', { pointerId: 1, pointerType: 'touch', isPrimary: true, button: 0, buttons: 0 });
    } else {
      check('the open box shows Attach', false);
    }
    await page.locator('.th-main .pg-nav-title').tap();
    await sleep(300);
    const shut = await box(page, '[data-testid="threads-channel-composer"] .chat-cmp-card');
    check('a tap outside folds the empty box back to one row', !!shut && Math.abs(shut.height - 52) <= 2, shut ? `${shut.height} px` : 'none');

    // 3 · a chip switches the channel
    await page.locator('[data-testid="pg-chip-growth"]').tap();
    await sleep(700);
    const titles = await page.locator('[data-testid="threads-post-title"]').allInnerTexts();
    check('# growth shows only its posts', titles.length === 2 && titles.every((x) => /trial price|Nightly digest/.test(x)), titles.join(' | '));
    check('…and its chip is the selected one', await page.locator('[data-testid="pg-chip-growth"][aria-selected="true"]').count() === 1);
    await shot(page, `a3-channel-growth-${theme}`);
    await page.locator('[data-testid="pg-chip-all"]').tap();
    await sleep(700);

    // 4 · Open on the card opens the thread; the thread is its own screen
    await page.locator('[data-testid="threads-yes-open"]').tap();
    await page.waitForSelector('[data-testid="threads-thread-panel"]', { timeout: 10_000 });
    await sleep(600);
    const tback = await box(page, '[data-testid="threads-thread-panel"] [data-testid="pg-nav-back"]');
    check('the thread has the same 44 px back', !!tback && tback.height >= 44, tback ? `${tback.width}x${tback.height}` : 'none');
    check('the thread shows the whole post text', /agenda card/.test(await page.locator('[data-testid="threads-thread-post"]').innerText().catch(() => '')));
    await shot(page, `a4-thread-${theme}`);

    // 5 · the @ list
    await page.locator('[data-testid="threads-composer"] .chat-cmp-input').tap();
    await page.keyboard.type('@');
    await page.waitForSelector('[data-testid="threads-mention-row"]', { timeout: 10_000 }).catch(() => {});
    await sleep(400);
    const rows = await page.evaluate(() => [...document.querySelectorAll('.chat-cmp-mention-row')].map((el) => Math.round(el.getBoundingClientRect().height)));
    check('the @ list rows are at least 44 px tall', rows.length > 0 && rows.every((h) => h >= 44), rows.join(', '));
    await shot(page, `a5-mention-${theme}`);
    await page.keyboard.press('Escape');
    await page.locator('[data-testid="threads-composer"] .chat-cmp-input').fill('');

    // 6 · back to the feed, then Yes is a reply under that post
    await page.locator('[data-testid="threads-thread-panel"] [data-testid="pg-nav-back"]').tap();
    await page.waitForSelector('[data-testid="threads-needs-yes"]', { timeout: 10_000 });
    await page.locator('[data-testid="threads-yes-yes"]').tap();
    await sleep(800);
    const said = await page.evaluate(() => window.__said);
    const last = said?.[said.length - 1];
    check('Yes sends the reply "Yes" under that post, intent job', !!last && last.ref === 'orchard:p-price' && last.text === 'Yes' && last.intent === 'job', JSON.stringify(last));
    const held = page.locator('[data-testid="threads-needs-yes"]');
    const heldText = await held.innerText().catch(() => '');
    check('…the card stays on that post and says "Yes sent", with OK (no Yes / No to tap again)',
      /Yes sent/.test(heldText) && /trial price/.test(heldText) && await page.locator('[data-testid="threads-yes-yes"]').count() === 0 && await page.locator('[data-testid="threads-yes-ok"]').count() === 1, heldText.replace(/\n/g, ' / '));
    await shot(page, `a6-yes-sent-${theme}`);
    // Leave the feed for a post's thread and come back: the card still says "Yes sent", never asks again.
    await page.locator('[data-testid="threads-post-title"]', { hasText: 'Release 0.9' }).tap();
    await page.waitForSelector('[data-testid="threads-thread-panel"]', { timeout: 10_000 });
    await page.locator('[data-testid="threads-thread-panel"] [data-testid="pg-nav-back"]').tap();
    await page.waitForSelector('[data-testid="threads-needs-yes"]', { timeout: 10_000 });
    check('back from a thread, the answered card still says "Yes sent" (no Yes / No again)',
      /Yes sent/.test(await held.innerText().catch(() => '')) && await page.locator('[data-testid="threads-yes-yes"]').count() === 0);
    const okBox = await box(page, '[data-testid="threads-yes-ok"]');
    check('OK is not where Yes was (right half of the card)', !!okBox && okBox.x > 150, okBox ? `x ${Math.round(okBox.x)}` : 'none');
    await page.locator('[data-testid="threads-yes-ok"]').tap();
    await sleep(400);
    check('OK brings the next waiting post, unanswered', /onboarding to 10%/.test(await held.innerText().catch(() => '')) && await page.locator('[data-testid="threads-yes-yes"]').count() === 1);
    check('…and nothing else was sent', (await page.evaluate(() => window.__said.length)) === said.length);
    await shot(page, `a7-next-card-${theme}`);
    await ctx.close();
  }
  check('no console errors', errors.length === 0, errors.slice(0, 4).join(' | '));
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
