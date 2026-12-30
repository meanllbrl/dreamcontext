#!/usr/bin/env node
/**
 * A stopped scheduler is put back and told in Threads: the replay (scheduler-watch-seed.ts), then
 * the post as the owner sees it, at 1440 and 390.
 *   node scripts/verify/scheduler-watch.mjs [outDir]     (needs dist/index.js: npm run build:cli)
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

process.env.DC_VERIFY_DSF ??= '2';
const { openApp } = await import('./lib/app.mjs');
const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const FAKE = join(REPO, 'scripts/verify/fixtures/fake-claude-threads-member.mjs');
chmodSync(FAKE, 0o755);
const app = await openApp({ suite: 'scheduler-watch', ownerKey: true, claude: FAKE });
const OUT = resolve(process.argv[2] ?? app.shots);
mkdirSync(OUT, { recursive: true });
const check = (label, ok, detail = '') => { console.log(`  ${ok ? '✓' : '✗'} ${label}${detail ? ` (${detail})` : ''}`); if (!ok) app.findings.push(label); };
const raw = execFileSync('npx', ['tsx', join(REPO, 'scripts/verify/scheduler-watch-seed.ts'), app.proj, join(REPO, 'dist/index.js')], { env: { ...process.env, HOME: app.home, npm_config_cache: join(process.env.HOME, '.npm') }, cwd: REPO, encoding: 'utf8' });
const r = JSON.parse(raw.trim().split('\n').pop());
check('a label held by a trial is not shown as on', r.seenAsOn === false);
check('put back at the first look', r.first === 'repaired' && r.ours, r.first);
check('the real tick ran again', r.beat === true);
check('and it was told', r.second === 'back', r.second);

const T = (id) => `[data-testid="${id}"]:visible`;
const browser = await chromium.launch();
await Promise.all([{ name: 'phone', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }, { name: 'desktop', viewport: { width: 1440, height: 900 } }].map(async ({ name, ...device }) => {
  const ctx = await browser.newContext({ ...device, deviceScaleFactor: 2 });
  await ctx.addInitScript(app.ownerShell);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => app.findings.push(`${name} crash: ${String(e.message).slice(0, 200)}`));
  const shot = (n) => page.screenshot({ path: join(OUT, `${name}-${n}.png`) });
  try {
    // The pill's answer is played: a refresh click here must never reach a real scheduler.
    let refreshed = false;
    const good = { supported: true, platform: 'darwin', installed: true, bootstrapped: true, plistPresent: true, plistCurrent: true, wrapperPresent: true, wrapperCurrent: true, mismatch: false, resolvedBin: null, runningBin: null, logPath: '', logSizeBytes: 0, projectRegistered: true };
    await page.route(/\/api\/automations\/dispatcher/, (route) => {
      if (route.request().method() !== 'GET') { refreshed = true; return route.fulfill({ json: { installed: true, warnings: [], notifier: { built: true }, dispatcher: { ...good, current: true } } }); }
      return route.fulfill({ json: { dispatcher: { ...good, current: refreshed } } });
    });
    await page.goto(`${app.base}/?vault=proj`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2500);
    const close = page.locator('.announcements-modal-close');
    if (await close.count()) await close.first().click().catch(() => {});
    await (name === 'phone' ? page.locator(T('pg-tab-threads')) : page.locator('button:has-text("Threads"):visible').first()).click({ timeout: 30_000 });
    await page.locator(T('threads-channel-teams')).first().click({ timeout: 20_000 });
    const post = page.locator(T('threads-post')).filter({ hasText: 'Sabah raporu' }).first();
    await post.waitFor({ timeout: 20_000 });
    const text = await post.innerText();
    check(`${name}: the post names both missed routines`, text.includes('Gece kontrolü'), text.replace(/\s+/g, ' ').slice(0, 300));
    await page.waitForTimeout(600);
    await shot('post');
    if (name === 'desktop') {
      await page.locator(T('drawer-team-row')).first().click();
      await page.locator(T('tw-more')).first().click({ timeout: 20_000 });
      await page.locator(T('manage-members-org')).first().click();
      const pill = page.locator('.auto-dispatch-pill:visible').first();
      await pill.waitFor({ timeout: 20_000 });
      check('desktop: a broken scheduler shows a warning pill', /needs a refresh/.test(await pill.innerText()), await pill.innerText());
      await shot('pill-warn');
      await pill.click();
      await page.locator('.auto-dispatch-pill:visible').filter({ hasNotText: /refresh|Turning/ }).first().waitFor({ timeout: 20_000 });
      check('desktop: one click refreshes it', refreshed, await page.locator('.auto-dispatch-pill:visible').first().innerText());
      await shot('pill-ok');
    }
  } catch (err) {
    await shot('stuck').catch(() => {});
    check(`${name}: the walk finished`, false, String(err.message).split('\n')[0]);
  }
  await ctx.close();
}));
await browser.close();
process.exit(await app.finish());
