#!/usr/bin/env node
/**
 * What he sends in Threads is on screen the moment he presses send (owner 26 Dec), at 390 and 1440:
 * with a server that takes 2.5 s to answer the row is there at once, never drawn twice while the
 * server's copy arrives, a send that fails says why with Try again, and a picture on its way is
 * seen to be on its way. The real server and dashboard from source over a scratch HOME.
 *
 *   node scripts/verify/threads-going.mjs [outDir] [phone|desktop]
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, webkit } from 'playwright';
import { openApp } from './lib/app.mjs';
import { markAnnouncementsSeen } from './lib/measure.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const app = await openApp({ suite: 'threads-going', ownerKey: true });
const OUT = resolve(process.argv[2] ?? app.shots);
mkdirSync(OUT, { recursive: true });
execFileSync('npx', ['tsx', join(REPO, 'scripts/verify/threads-going-seed.ts'), app.proj], { env: { ...process.env, HOME: app.home, npm_config_cache: join(process.env.HOME, '.npm') }, cwd: REPO });

const check = (label, ok, detail = '') => { console.log(`  ${ok ? '✓' : '✗'} ${label}${detail ? ` (${detail})` : ''}`); if (!ok) app.findings.push(label); };
const T = (id) => `[data-testid="${id}"]:visible`;
const SLOW_MS = 2_500;

/** From the press on: when `text` is first drawn outside the box, and the most and fewest rows of it after that. */
async function sendAndWatch(page, box, text) {
  const field = page.locator(`${T(box)} textarea`).first();
  await field.click();
  await field.fill(text);
  await page.evaluate((needle) => {
    const w = { first: null, max: 0, gaps: 0, press: null };
    window.__watch = w;
    window.addEventListener('pointerup', () => { w.press ??= performance.now(); }, { capture: true, once: true });
    const tick = () => {
      const rows = [...document.querySelectorAll('.th-msg')].filter((el) => el.getClientRects().length && el.innerText.includes(needle)).length;
      if (w.press !== null) {
        if (rows && w.first === null) w.first = performance.now() - w.press;
        if (w.first !== null && rows === 0) w.gaps += 1;
        w.max = Math.max(w.max, rows);
      }
      window.__watchRaf = requestAnimationFrame(tick);
    };
    tick();
  }, text);
  await page.locator(`${T(box)} .chat-cmp-send.is-enabled`).first().click();
}
const watched = (page) => page.evaluate(() => { cancelAnimationFrame(window.__watchRaf); return window.__watch; });

async function walk(page, w) {
  const shot = (n) => page.screenshot({ path: join(OUT, `${w.name}-${n}.png`) });
  const phone = w.name === 'phone';
  let mode = 'slow';
  await page.route('**/api/threads/say', async (route) => {
    if (mode === 'fail') { await route.abort(); return; }
    // The server takes it, and its answer never comes back.
    if (mode === 'lost') { await route.fetch(); await route.abort(); return; }
    await new Promise((r) => setTimeout(r, SLOW_MS));
    await route.continue();
  });
  let holdPicture = true;
  await page.route('**/api/agent/file?**', async (route) => {
    while (holdPicture) await new Promise((r) => setTimeout(r, 100));
    await route.continue();
  });
  try {
    await (phone ? page.locator(T('pg-tab-threads')) : page.locator('button:has-text("Threads"):visible').first()).click({ timeout: 30_000 });
    await page.locator(T('threads-channel-phone-app')).first().click({ timeout: 20_000 });
    const post = page.locator(T('threads-post')).first();
    await post.waitFor({ timeout: 20_000 });

    // A picture on its way: its cell is not one flat dark box.
    const skeleton = page.locator('.pg-present-preview-skeleton:visible').first();
    await skeleton.waitFor({ timeout: 10_000 });
    const look = await skeleton.evaluate((el) => { const b = el.getBoundingClientRect(); const s = getComputedStyle(el); return { w: Math.round(b.width), h: Math.round(b.height), own: s.backgroundColor !== getComputedStyle(el.parentElement).backgroundColor, moves: s.animationName !== 'none' }; });
    check(`${w.name}: a picture on its way fills its cell and moves`, look.w > 100 && look.h > 80 && look.own && look.moves, JSON.stringify(look));
    await shot('1-picture-coming');
    holdPicture = false;
    await page.locator('.pg-present-preview-cell img[data-state="ready"]:visible').first().waitFor({ timeout: 20_000 });
    check(`${w.name}: then the picture itself`, true);

    // The channel's own box.
    await sendAndWatch(page, 'threads-channel-composer', `Look at the tab bar, ${w.name}`);
    await page.locator(T('threads-going')).waitFor({ timeout: 2_000 });
    await shot('2-channel-sending');
    await page.locator(T('threads-post')).filter({ hasText: `Look at the tab bar, ${w.name}` }).waitFor({ timeout: 20_000 });
    await page.waitForTimeout(600);
    let r = await watched(page);
    check(`${w.name}: a channel message is drawn at once, one row, no gap`, r.first !== null && r.first < 400 && r.max === 1 && r.gaps === 0, `first ${Math.round(r.first)} ms, at most ${r.max}, gaps ${r.gaps}`);

    // Under the post: twice the same word, so an earlier one is never taken for the new one.
    await post.getByText('Two things').first().click();
    await page.locator(T('threads-composer')).waitFor({ timeout: 20_000 });
    await page.waitForTimeout(500);
    // Each width has words of its own: both write in the one thread.
    const yes = `Yes, start, ${w.name}`;
    for (const n of [1, 2]) {
      await sendAndWatch(page, 'threads-composer', yes);
      await page.locator(T('threads-going')).waitFor({ timeout: 2_000 });
      if (n === 1) await shot('3-thread-sending');
      await page.waitForFunction(([k, words]) => [...document.querySelectorAll('[data-testid="threads-thread-owner"]')].filter((el) => el.innerText.includes(words)).length >= k, [n, yes], { timeout: 20_000 });
      await page.waitForTimeout(600);
      r = await watched(page);
      check(`${w.name}: reply ${n} is drawn at once, never twice`, r.max === n && r.gaps === 0 && (n > 1 || r.first < 400), `first ${Math.round(r.first)} ms, at most ${r.max} of ${n}`);
    }
    await shot('4-thread-sent');

    // It cannot go: why, and Try again, in the thread; then it goes, once.
    mode = 'fail';
    const tablet = `And the tablet too, ${w.name}`;
    await sendAndWatch(page, 'threads-composer', tablet);
    const again = page.locator(T('threads-composer')).getByRole('button', { name: /try again/i }).first();
    await again.waitFor({ timeout: 10_000 });
    check(`${w.name}: a send that failed is no longer drawn as on its way`, (await page.locator(T('threads-going')).count()) === 0);
    await shot('5-failed');
    mode = 'slow';
    await again.click();
    await page.locator(T('threads-going')).waitFor({ timeout: 2_000 });
    await page.locator(T('threads-thread-owner')).filter({ hasText: tablet }).waitFor({ timeout: 20_000 });
    await page.waitForTimeout(600);
    check(`${w.name}: Try again sent it, once`, (await page.locator('.th-msg:visible').filter({ hasText: tablet }).count()) === 1);

    mode = 'lost';
    const lost = `And the watch, ${w.name}`;
    await sendAndWatch(page, 'threads-composer', lost);
    await page.locator(T('threads-thread-owner')).filter({ hasText: lost }).waitFor({ timeout: 20_000 });
    await page.waitForTimeout(1_500);
    check(`${w.name}: a lost answer is not a failed message, and it shows once`, (await again.count()) === 0 && (await page.locator('.th-msg:visible').filter({ hasText: lost }).count()) === 1);
    const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check(`${w.name}: nothing runs off the side`, over <= 1, `${over}px`);
  } catch (err) {
    holdPicture = false;
    await shot('stuck');
    check(`${w.name}: the walk finished`, false, String(err.message).split('\n')[0]);
  }
  await page.unrouteAll({ behavior: 'ignoreErrors' });
}

// The phone shell draws only for a touch screen, so each width gets a browser of its own kind.
const only = process.argv[3];
const browser = await (process.env.DC_VERIFY_ENGINE === 'webkit' ? webkit : chromium).launch();
for (const w of [{ name: 'phone', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }, { name: 'desktop', viewport: { width: 1440, height: 900 } }]) {
  if (only && only !== w.name) continue;
  const { name, ...device } = w;
  const ctx = await browser.newContext({ ...device, deviceScaleFactor: 2, ...(process.env.DC_VERIFY_VIDEO ? { recordVideo: { dir: OUT, size: device.viewport } } : {}) });
  await ctx.addInitScript(app.ownerShell);
  await markAnnouncementsSeen(ctx, app.base);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => app.findings.push(`${name} crash: ${String(e.message).slice(0, 200)}`));
  await page.goto(`${app.base}/?vault=proj`, { waitUntil: 'domcontentloaded' });
  await walk(page, w);
  await ctx.close();
}
await browser.close();
process.exit(await app.finish());
