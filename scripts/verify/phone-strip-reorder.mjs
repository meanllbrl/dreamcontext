#!/usr/bin/env node
/**
 * The phone's project-chip reorder (telefon-proje-sirala), on a touch phone at 390 px, dark and
 * light: a real touch hold-and-drag (CDP touch events) moves the last project chip to the front,
 * the order is saved on the Mac (`launcher-ui.json` projectOrder) and a reload keeps it; the `…`
 * entry opens the Reorder sheet. Screenshots: OUT (env) or tmp/verify/phone-strip-reorder.
 *
 *   dreamcontext builder heavy -- node scripts/verify/phone-strip-reorder.mjs
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { openApp } from './lib/app.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = process.env.OUT || join(REPO, 'tmp', 'verify', 'phone-strip-reorder');
mkdirSync(OUT, { recursive: true });
const EXTRA = ['genevous', 'second-brain', 'kader-matematik', 'tilki'];

const app = await openApp({ suite: 'phone-strip-reorder' });
const fails = [];
const check = (ok, what) => { process.stdout.write(`${ok ? 'PASS' : 'FAIL'}: ${what}\n`); if (!ok) fails.push(what); };

const env = { ...process.env, HOME: app.home };
for (const name of EXTRA) {
  const dir = join(dirname(app.proj), name);
  mkdirSync(join(dir, '_dream_context', 'state'), { recursive: true });
  const r = spawnSync('npx', ['--yes', 'tsx', join(REPO, 'src', 'cli', 'index.ts'), 'vaults', 'add', name, dir], { cwd: dir, env, encoding: 'utf-8' });
  check(r.status === 0, `registered ${name}`);
}
const api = (path, body) => fetch(`${app.base}/api${path}`, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}).then((r) => r.json());
const stored = () => { try { return JSON.parse(readFileSync(join(app.home, '.dreamcontext', 'launcher-ui.json'), 'utf-8')).projectOrder ?? []; } catch { return []; } };

const browser = await chromium.launch();
const errors = [];
const chipOrder = (page) => page.$$eval('.pg-strip .pg-filter-chip[data-key]', (els) => els.map((e) => e.getAttribute('data-key')));
let shot = 0;
const save = async (page, label) => {
  shot += 1;
  const file = join(OUT, `result-${shot}.png`);
  await page.screenshot({ path: file });
  process.stdout.write(`screenshot result-${shot}.png: ${label}\n`);
};

for (const theme of ['dark', 'light']) {
  await api('/launcher/ui-settings', { theme, projectOrder: ['proj', ...EXTRA] });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`${theme}: ${m.text().slice(0, 200)}`); });
  page.on('pageerror', (e) => errors.push(`${theme} crash: ${String(e.message).slice(0, 200)}`));
  await page.goto(`${app.base}/?vault=proj`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-testid="pg-home"] .pg-strip .pg-filter-chip[data-key="tilki"]', { timeout: 60_000 });
  await page.waitForTimeout(800);
  const before = await chipOrder(page);
  check(before.join(',') === ['*all', 'proj', ...EXTRA].join(','), `${theme}: the strip starts in the Mac's order (${before.join(' ')})`);

  // Bring the last chip into view, then hold it and drag it left onto the first project.
  const strip = page.locator('.pg-strip');
  await strip.evaluate((el) => { el.scrollLeft = el.scrollWidth; });
  await page.waitForTimeout(300);
  const box = await page.locator('.pg-filter-chip[data-key="tilki"]').boundingBox();
  const cdp = await ctx.newCDPSession(page);
  const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
  let x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await touch('touchStart', x, y);
  await page.waitForTimeout(550);
  check(await page.locator('.pg-filter-chip--lift[data-key="tilki"]').count() === 1, `${theme}: a hold lifts the chip`);
  for (let i = 0; i < 40; i += 1) { x -= 6; await touch('touchMove', Math.max(8, x), y); await page.waitForTimeout(16); }
  // Held near the left edge, the strip scrolls under the chip until the front.
  for (let i = 0; i < 120; i += 1) { await touch("touchMove", 12, y); await page.waitForTimeout(16); }
  await page.waitForTimeout(150);
  await save(page, `${theme}: the chip lifted and dragged to the front, mid-drag`);
  await touch('touchEnd', 0, 0);
  await page.waitForTimeout(700);
  const after = await chipOrder(page);
  check(after[0] === '*all' && after[1] === 'tilki', `${theme}: dropped first after All (${after.join(' ')})`);
  check(stored()[0] === 'tilki', `${theme}: saved on the Mac (${stored().join(' ')})`);

  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-testid="pg-home"] .pg-strip .pg-filter-chip[data-key="tilki"]', { timeout: 60_000 });
  await page.waitForTimeout(1000);
  const reloaded = await chipOrder(page);
  check(reloaded.join(',') === after.join(','), `${theme}: a reload keeps the order (${reloaded.join(' ')})`);
  await save(page, `${theme}: the new order after a reload`);

  await page.locator('[data-testid="pg-strip-reorder"]').scrollIntoViewIfNeeded();
  await page.locator('[data-testid="pg-strip-reorder"]').tap();
  await page.waitForSelector('[data-testid="pg-reorder-sheet"]');
  const was = stored().indexOf('proj');
  await page.locator('[data-testid="pg-reorder-row-proj"] button').nth(1).tap();
  await page.waitForTimeout(900);
  check(stored().indexOf('proj') === was + 1, `${theme}: the sheet's down arrow moves a project one place (${stored().join(' ')})`);
  await save(page, `${theme}: the Reorder sheet from the … entry`);
  await ctx.close();
}

await browser.close();
for (const e of errors) process.stdout.write(`CONSOLE: ${e}\n`);
await app.stop();
process.stdout.write(`${fails.length || errors.length ? 'NOT CLEAN' : 'CLEAN'}: ${fails.length} failed check(s), ${errors.length} console error(s)\n`);
process.exit(fails.length || errors.length ? 1 : 0);
