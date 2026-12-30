#!/usr/bin/env node
/**
 * A member's post reaches the owner (owner 26 Dec), at 1440 and 390: he left Threads on an empty
 * channel, two members post their plans in channels of theirs, and the number shows on the Threads
 * row and on both channels; Threads then opens on All, and what he saw stops counting. The real
 * server and dashboard from source over a scratch HOME; no model, no notification.
 *
 *   node scripts/verify/threads-news.mjs [outDir] [phone|desktop]
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

process.env.DC_VERIFY_DSF ??= '2';
const { openApp } = await import('./lib/app.mjs');
const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const app = await openApp({ suite: 'threads-news', ownerKey: true });
const OUT = resolve(process.argv[2] ?? app.shots);
mkdirSync(OUT, { recursive: true });
const seed = (...a) => execFileSync('npx', ['tsx', join(REPO, 'scripts/verify/threads-news-seed.ts'), app.proj, ...a], {
  env: { ...process.env, HOME: app.home, npm_config_cache: join(process.env.HOME, '.npm') }, cwd: REPO,
});
seed();

const check = (label, ok, detail = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${detail ? ` (${detail})` : ''}`);
  if (!ok) app.findings.push(label);
};
const T = (id) => `[data-testid="${id}"]:visible`;

async function walk(page, name) {
  const phone = name === 'phone';
  const shot = (n) => page.screenshot({ path: join(OUT, `${name}-${n}.png`) });
  const row = () => page.locator(T(phone ? 'pg-tab-threads' : 'drawer-threads')).first();
  const load = async () => {
    await page.goto(`${app.base}/?vault=proj`, { waitUntil: 'domcontentloaded' });
    await row().waitFor({ timeout: 30_000 });
    const close = page.locator('.announcements-modal-close');
    if (await close.count()) await close.first().click().catch(() => {});
  };
  try {
    await load();
    await row().click();
    await page.locator(T('threads-channel-numbers')).first().click({ timeout: 20_000 });
    await page.waitForTimeout(1200);
    await shot('1-left-on-empty');

    seed('post');
    await load();
    let said = '';
    for (let i = 0; i < 40 && !/2/.test(said); i++) {
      await page.waitForTimeout(500);
      said = await row().innerText();
    }
    check(`${name}: the Threads row says 2`, /2/.test(said), said.replace(/\n/g, ' '));
    await shot('2-number');

    await row().click();
    await page.locator(T('threads-post')).first().waitFor({ timeout: 20_000 });
    const posts = await page.locator(T('threads-post')).count();
    check(`${name}: Threads opened on All, both plans there`, posts === 2, `${posts} posts`);
    if (phone) await page.waitForTimeout(500); // the screen slides in
    await shot('3-opened');
    if (!phone) {
      const g = await page.locator(T('threads-channel-garden')).first().innerText();
      const k = await page.locator(T('threads-channel-kitchen')).first().innerText();
      check('desktop: both channels are marked', /1/.test(g) && /1/.test(k), `${g} | ${k}`.replace(/\n/g, ' '));
    }
    await page.waitForTimeout(3500);
    await shot('4-seen');
    const left = await row().innerText();
    check(`${name}: seen, the number is gone`, !/\d/.test(left), left.replace(/\n/g, ' '));
    // His own choice stands: an empty channel he opens himself stays open.
    if (!phone) {
      await page.locator(T('threads-channel-numbers')).first().click();
      seed('post');
      await page.waitForTimeout(4000);
      check('desktop: an empty channel he picked stays', (await page.locator(T('threads-channel-name')).first().innerText()).includes('numbers'));
    }
  } catch (err) {
    await shot('stuck');
    check(`${name}: the walk finished`, false, String(err.message).split('\n')[0]);
  }
}

const only = process.argv[3];
const browser = await chromium.launch();
for (const { name, ...device } of [
  { name: 'desktop', viewport: { width: 1440, height: 900 } },
  { name: 'phone', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
]) {
  if (only && only !== name) continue;
  // Each width starts with no post and nothing read.
  rmSync(join(app.proj, '_dream_context', 'automations', 'threads'), { recursive: true, force: true });
  rmSync(join(app.home, '.dreamcontext', 'threads-read.json'), { force: true });
  const ctx = await browser.newContext({ ...device, deviceScaleFactor: 2 });
  await ctx.addInitScript(app.ownerShell);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => app.findings.push(`${name} crash: ${String(e.message).slice(0, 200)}`));
  await walk(page, name);
  await ctx.close();
}
await browser.close();
process.exit(await app.finish());
