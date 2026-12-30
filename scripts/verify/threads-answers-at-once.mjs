#!/usr/bin/env node
/**
 * His words under a member's routine post (owner 26 Dec), seen in the app at 390 and 1440: within
 * seconds the thread says the member has them; a second message says what it waits behind and is taken
 * in while the first job is still open; a question gets its answer beside both. The real server and
 * dashboard from source over a scratch HOME; only the model is a stand-in
 * (fixtures/fake-claude-threads-at-once.mjs).
 *
 *   node scripts/verify/threads-answers-at-once.mjs [outDir] [phone|desktop]
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

process.env.DC_VERIFY_DSF ??= '2';
const { openApp } = await import('./lib/app.mjs');
const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const FAKE = join(REPO, 'scripts/verify/fixtures/fake-claude-threads-at-once.mjs');
chmodSync(FAKE, 0o755);
const app = await openApp({ suite: 'threads-answers-at-once', ownerKey: true, claude: FAKE });
const OUT = resolve(process.argv[2] ?? app.shots);
mkdirSync(OUT, { recursive: true });
execFileSync('npx', ['tsx', join(REPO, 'scripts/verify/threads-answers-at-once-seed.ts'), app.proj], { env: { ...process.env, HOME: app.home, npm_config_cache: join(process.env.HOME, '.npm') }, cwd: REPO });

const check = (label, ok, detail = '') => { console.log(`  ${ok ? '✓' : '✗'} ${label}${detail ? ` (${detail})` : ''}`); if (!ok) app.findings.push(label); };
const T = (id) => `[data-testid="${id}"]:visible`;

async function send(page, text) {
  const field = page.locator(`${T('threads-composer')} textarea`).first();
  await field.click();
  await field.fill(text);
  await page.locator(`${T('threads-composer')} .chat-cmp-send.is-enabled`).first().click();
  return Date.now();
}

async function walk(page, w) {
  const shot = (n) => page.screenshot({ path: join(OUT, `${w.name}-${n}.png`) });
  const phone = w.name === 'phone';
  // Seconds from sending to the first line that says so.
  const says = async (label, re, from, within) => {
    await page.getByText(re).last().waitFor({ timeout: 60_000 });
    const s = (Date.now() - from) / 1000;
    check(`${w.name}: ${label}`, s <= within, `${s.toFixed(1)} s`);
  };
  try {
    const close = page.locator('.announcements-modal-close');
    if (await close.count()) await close.first().click().catch(() => {});
    await (phone ? page.locator(T('pg-tab-threads')) : page.locator('button:has-text("Threads"):visible').first()).click({ timeout: 30_000 });
    if (phone) await page.locator(T('threads-tile-all')).first().click({ timeout: 20_000 });
    const post = page.locator(T('threads-post')).filter({ hasText: `(${w.name})` }).first();
    await post.waitFor({ timeout: 20_000 });
    await post.click();
    await page.locator(T('threads-composer')).waitFor({ timeout: 20_000 });

    const a = await send(page, 'Do the first one');
    await says('it has his message', /as a job · (starting|on it)/, a, 5);
    await shot('1-seen');
    const b = await send(page, 'And the second');
    await says('the second says what it waits behind', /waits behind “Do the first one”/, b, 5);
    await shot('2-waits');
    await page.waitForFunction(() => (document.body.innerText.match(/as a job · on it/g) ?? []).length >= 2, null, { timeout: 90_000 });
    check(`${w.name}: both are taken in, neither job is finished`, (await page.locator(T('threads-thread-reply')).count()) === 0);
    await shot('3-side-by-side');
    await send(page, 'Does the tablet get it too?');
    await page.locator(T('threads-thread-reply')).first().waitFor({ timeout: 90_000 });
    check(`${w.name}: a question is answered while both run`, (await page.locator(T('threads-thread-reply')).first().innerText()).includes('Both jobs still run'));
    await page.waitForTimeout(600);
    await shot('4-answered');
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
  page.on('console', (m) => { if (m.type() === 'error') console.log(`  console ${name}: ${m.text().slice(0, 200)}`); });
  await page.goto(`${app.base}/?vault=proj`, { waitUntil: 'domcontentloaded' });
  await walk(page, w);
  await ctx.close();
}
await browser.close();
const frames = join(app.home, 'frames.ndjson');
if (app.findings.length && existsSync(frames)) console.log(readFileSync(frames, 'utf-8').slice(-6000));
process.exit(await app.finish());
