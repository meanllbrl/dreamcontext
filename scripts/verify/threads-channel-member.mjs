#!/usr/bin/env node
/**
 * A channel that belongs to an AI Team member (owner 26 Dec), seen in the app at 390 and 1440: he
 * writes in it with no `@`, the member answers under his message, and a follow-up needs none either.
 * The real server and dashboard from source over a scratch HOME; only the model is a stand-in
 * (fixtures/fake-claude-threads-member.mjs).
 *
 *   node scripts/verify/threads-channel-member.mjs [outDir] [phone|desktop]
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

process.env.DC_VERIFY_DSF ??= '2';
const { openApp } = await import('./lib/app.mjs');
const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const FAKE = join(REPO, 'scripts/verify/fixtures/fake-claude-threads-member.mjs');
chmodSync(FAKE, 0o755);
const app = await openApp({ suite: 'threads-channel-member', ownerKey: true, claude: FAKE });
const OUT = resolve(process.argv[2] ?? app.shots);
mkdirSync(OUT, { recursive: true });
execFileSync('npx', ['tsx', join(REPO, 'scripts/verify/threads-channel-member-seed.ts'), app.proj], { env: { ...process.env, HOME: app.home, npm_config_cache: join(process.env.HOME, '.npm') }, cwd: REPO });

const check = (label, ok, detail = '') => { console.log(`  ${ok ? '✓' : '✗'} ${label}${detail ? ` (${detail})` : ''}`); if (!ok) app.findings.push(label); };
const T = (id) => `[data-testid="${id}"]:visible`;
const hintOf = (page) => page.locator(`${T('threads-channel-composer')} textarea`).first().getAttribute('placeholder');

async function send(page, box, text) {
  const field = page.locator(`${T(box)} textarea`).first();
  await field.click();
  await field.fill(text);
  await page.locator(`${T(box)} .chat-cmp-send.is-enabled`).first().click();
}

const back = async (page, layer) => { await page.locator(`.th-layer--${layer} ${T('pg-nav-back')}`).click(); await page.waitForTimeout(500); };

async function walk(page, w) {
  const shot = (n) => page.screenshot({ path: join(OUT, `${w.name}-${n}.png`) });
  const phone = w.name === 'phone';
  const ask = `Why is the bar so slow on the ${w.name}?`;
  try {
    const close = page.locator('.announcements-modal-close');
    if (await close.count()) await close.first().click().catch(() => {});
    await (phone ? page.locator(T('pg-tab-threads')) : page.locator('button:has-text("Threads"):visible').first()).click({ timeout: 30_000 });
    if (phone) { await page.locator(T('threads-channel-phone-app')).waitFor({ timeout: 20_000 }); await page.waitForTimeout(700); await shot('0-home'); }
    await page.locator(T('threads-channel-phone-app')).first().click({ timeout: 20_000 });
    await page.locator(T('threads-post')).first().waitFor({ timeout: 20_000 });
    check(`${w.name}: the box says who answers`, /Trinity/.test(await hintOf(page) ?? ''), await hintOf(page) ?? '');
    await shot('1-channel');

    await send(page, 'threads-channel-composer', ask);
    const mine = page.locator(T('threads-post')).filter({ hasText: ask }).first();
    await mine.waitFor({ timeout: 20_000 });
    await mine.getByText(/1 reply/).waitFor({ timeout: 90_000 });
    await shot('2-answered');
    await mine.getByText(/1 reply/).click();
    await page.locator(T('threads-thread-reply')).first().waitFor({ timeout: 20_000 });
    check(`${w.name}: the member answered under his message`, (await page.locator(T('threads-thread-reply')).first().innerText()).includes('redraws on every scroll'));
    await send(page, 'threads-composer', 'Do it, and the tablet too');
    await page.locator(T('threads-thread-reply')).nth(1).waitFor({ timeout: 90_000 });
    check(`${w.name}: the follow-up with no @ was answered, knowing the thread`, (await page.locator(T('threads-thread-reply')).nth(1).innerText()).includes('as we said above'));
    await page.waitForTimeout(600);
    await shot('3-thread');

    if (phone) {
      await back(page, 'thread');
      await back(page, 'place');
      await page.waitForTimeout(600);
      await page.locator(T('threads-channel-old-part')).first().click();
    } else {
      await page.locator(T('threads-thread-close')).click();
      await page.locator(T('threads-channel-old-part')).first().click();
    }
    await page.waitForTimeout(500);
    check(`${w.name}: a removed member's channel says it has no owner`, /[Nn]o owner|no owner/.test(await hintOf(page) ?? ''), await hintOf(page) ?? '');
    await shot('4-no-owner');

    if (phone) {
      await back(page, 'place');
      await page.waitForTimeout(600);
      await page.locator(T('threads-add-channel')).click();
      await page.locator(T('threads-create-member')).click();
      await page.locator(T('threads-member-option')).nth(1).waitFor();
      await shot('5-create');
      await page.locator(T('threads-create-dialog-close')).click();
    } else {
      await page.locator(T('threads-channel-studio')).first().click();
      await page.locator(T('threads-channel-name')).click();
      await page.locator(T('threads-details-member-edit')).click();
      await page.locator(T('threads-member-option')).nth(1).waitFor();
      await shot('5-pick');
      await page.locator(T('threads-member-option')).filter({ hasText: 'Edna' }).click();
      await page.locator(T('threads-details-member')).filter({ hasText: 'Edna' }).waitFor();
      await page.locator(T('threads-details-dialog-close')).click();
      await page.locator(T('threads-channel-owner')).filter({ hasText: 'Edna' }).waitFor();
      check('the header shows whose it is once he picks', true);
      await shot('6-set');
    }
  } catch (err) {
    await shot('stuck');
    check(`${w.name}: the walk finished`, false, String(err.message).split('\n')[0]);
  }
}

// The phone shell draws only for a touch screen, so each width gets a browser of its own kind.
const only = process.argv[3];
const browser = await chromium.launch();
for (const w of [{ name: 'phone', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }, { name: 'desktop', viewport: { width: 1440, height: 900 } }]) {
  if (only && only !== w.name) continue;
  const { name, ...device } = w;
  const ctx = await browser.newContext({ ...device, deviceScaleFactor: 2 });
  await ctx.addInitScript(app.ownerShell);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => app.findings.push(`${name} crash: ${String(e.message).slice(0, 200)}`));
  await page.goto(`${app.base}/?vault=proj`, { waitUntil: 'domcontentloaded' });
  await walk(page, w);
  await ctx.close();
}
await browser.close();
const frames = join(app.home, 'frames.ndjson');
if (app.findings.length && existsSync(frames)) console.log(readFileSync(frames, 'utf-8').slice(-6000));
process.exit(await app.finish());
