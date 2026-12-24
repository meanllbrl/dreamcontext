#!/usr/bin/env node
/**
 * Paging between projects on the phone never moves the screen sideways (owner 2026-12-24, screen
 * recording: at the last project the search row, the strip and the tab bar stood ~95 px off).
 * Only the list pages; no ancestor of the project strip may scroll.
 *
 *   dreamcontext builder heavy -- node scripts/verify/phone-ekran-kayma.mjs
 * Env: OUT (folder), LABEL (picture name, default `sonra`).
 *
 * Chromium and WebKit (iOS's engine). The pager is scrolled page by page and chips are tapped; no
 * finger drag is played (Playwright's WebKit has none). After each step nothing but the strip and
 * the pager may stand sideways, and every frame the header, strip and tab bar must be in place.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, webkit } from 'playwright';
import { openApp } from './lib/app.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = process.env.OUT || join(REPO, 'tmp', 'verify', 'phone-ekran-kayma');
const LABEL = process.env.LABEL || 'sonra';
mkdirSync(OUT, { recursive: true });
const NAMES = ['kader-matematik', 'Genevous', 'Kader-finance', 'Rovo'];
const LAST = NAMES.at(-1);

const app = await openApp({ suite: 'phone-ekran-kayma' });
const fails = [];
const check = (ok, what) => { process.stdout.write(`${ok ? 'PASS' : 'FAIL'}: ${what}\n`); if (!ok) fails.push(what); };
const env = { ...process.env, HOME: app.home, npm_config_cache: join(process.env.HOME ?? app.home, '.npm') };
for (const name of NAMES) {
  const dir = join(dirname(app.proj), name);
  mkdirSync(join(dir, '_dream_context', 'state'), { recursive: true });
  const r = spawnSync('npx', ['--yes', 'tsx', join(REPO, 'src', 'cli', 'index.ts'), 'vaults', 'add', name, dir], { cwd: dir, env, encoding: 'utf-8' });
  if (r.status !== 0) { process.stdout.write(`HARNESS: could not add ${name}: ${r.stderr || r.stdout || r.error?.message}\n`); await app.stop(); process.exit(78); }
}
await fetch(`${app.base}/api/launcher/ui-settings`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ theme: 'dark', projectOrder: ['proj', ...NAMES] }) });
const CHATS = NAMES.map((vault, i) => ({ conversationId: `c-${i}`, vault, title: vault, busy: false, state: 'idle', lastLine: 'Şu an çalışan bir iş yok. İstersen yeni bir sohbet açalım.', updatedAt: Date.now() - i * 3_600_000 }));

/** Everything that stands sideways now, bar the two rows meant to: the strip and the pager. */
const sideways = (page) => page.evaluate(() => {
  const out = [];
  for (const e of [document.scrollingElement, ...document.body.querySelectorAll('*')]) {
    if (e.scrollLeft && !e.matches('.pg-strip, .pg-pager')) out.push(`${e.className || e.tagName}=${Math.round(e.scrollLeft)}`);
  }
  return out;
});
const watch = (page) => page.evaluate(() => {
  const w = (window.__w = { max: 0, who: '' });
  const parts = ['.pg-app-header', '.pg-strip', '.pg-tab-bar'].map((s) => document.querySelector(`.pg-home ${s}`));
  const home = parts.map((p) => p.getBoundingClientRect().left);
  const tick = () => {
    parts.forEach((p, i) => { const d = Math.abs(p.getBoundingClientRect().left - home[i]); if (d > w.max) { w.max = d; w.who = p.className; } });
    requestAnimationFrame(tick);
  };
  tick();
});
/** Nothing outside a real scroller may be scrollable by script: the hidden trap itself. */
const traps = (page) => page.evaluate(() => {
  const out = [];
  for (let e = document.querySelector('.pg-home .pg-strip')?.parentElement; e; e = e.parentElement) {
    const was = e.scrollLeft;
    e.scrollLeft = 40;
    if (e.scrollLeft !== was) out.push(String(e.className || e.tagName));
    e.scrollLeft = was;
  }
  return out;
});

/** Resolves once nothing has moved sideways for 250 ms (3 s at most), instead of a fixed wait. */
const settle = (page) => page.evaluate(() => new Promise((done) => {
  const end = performance.now() + 3000;
  let last = ''; let since = performance.now();
  const tick = () => {
    const now = performance.now();
    const at = ['.pg-strip', '.pg-pager', '.pg-home'].map((q) => document.querySelector(q)?.scrollLeft).join();
    if (at !== last) { last = at; since = now; }
    if (now - since > 250 || now > end) done(); else requestAnimationFrame(tick);
  };
  tick();
}));

/** The two engines run side by side, each in its own browser. */
async function run(engine, type) {
  const browser = await type.launch();
  const ctx = await browser.newContext({ viewport: { width: 402, height: 874 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: 'dark' });
  // Playwright's WebKit may answer `pointer: coarse` as a Mac does; the phone layout needs a finger.
  await ctx.addInitScript(() => {
    const real = window.matchMedia.bind(window);
    window.matchMedia = (q) => real(q.replace('(pointer: coarse)', 'all'));
  });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => check(false, `${engine} crash: ${String(e.message).slice(0, 200)}`));
  await page.route('**/api/agent/live-chats*', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ chats: CHATS, draining: [] }) }));
  await page.goto(`${app.base}/?vault=proj`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector(`[data-testid="pg-home"] .pg-filter-chip[data-key="${LAST}"]`, { timeout: 60_000 }).catch(async (err) => {
    await page.screenshot({ path: join(OUT, `kurulum-${engine}.png`) });
    throw err;
  });
  await page.waitForTimeout(1500);
  for (let i = 0; i < 3; i++) { const x = page.locator('.announcements-modal-close'); if (!(await x.count())) break; await x.first().click().catch(() => {}); await page.waitForTimeout(300); }
  await watch(page);

  const swipe = async (dir) => {
    await page.locator('.pg-pager').evaluate((el, d) => el.scrollTo({ left: (Math.round(el.scrollLeft / el.clientWidth) + d) * el.clientWidth, behavior: 'smooth' }), dir);
    await page.waitForTimeout(120);
    await settle(page);
  };
  const at = () => page.evaluate(() => {
    const strip = document.querySelector('.pg-home .pg-strip').getBoundingClientRect();
    const el = document.querySelector('.pg-home .pg-filter-chip[aria-selected="true"]');
    const c = el.getBoundingClientRect();
    const pager = document.querySelector('.pg-pager');
    return { key: el.dataset.key, seen: c.left >= strip.left - 1 && c.right <= strip.right + 1, page: Math.round(pager.scrollLeft / pager.clientWidth), settled: pager.scrollLeft % pager.clientWidth === 0 };
  });
  const keys = ['*all', 'proj', ...NAMES];
  const step = async (i, how) => {
    const s = await at();
    const off = await sideways(page);
    check(off.length === 0, `${engine} ${how} ${keys[i]}: nothing stands sideways (${off.join(', ') || '0'})`);
    check(s.key === keys[i] && s.page === i && s.settled && s.seen, `${engine} ${how} ${keys[i]}: its page is on screen and its chip in view (${JSON.stringify(s)})`);
  };
  const start = keys.indexOf((await at()).key);
  for (let i = start + 1; i < keys.length; i++) { await swipe(1); await step(i, 'swipe to'); }
  await page.screenshot({ path: join(OUT, `${LABEL}${engine === 'webkit' ? '' : '-chromium'}.png`) });
  await swipe(1); await step(keys.length - 1, 'past the end, still');
  for (let i = keys.length - 2; i >= 0; i--) { await swipe(-1); await step(i, 'back to'); }
  await page.locator(`.pg-home .pg-strip`).evaluate((el) => { el.scrollLeft = el.scrollWidth; });
  await page.locator(`.pg-filter-chip[data-key="${LAST}"]`).tap();
  await page.waitForTimeout(120);
  await settle(page);
  await step(keys.length - 1, 'chip tap on');
  const w = await page.evaluate(() => window.__w);
  check(w.max < 1, `${engine}: header, strip and tab bar never moved, frame by frame (${Math.round(w.max)} px ${w.who})`);

  // The other tabs: Apps and Widgets share the strip and the frame, Threads has a strip of its own.
  for (const tab of ['widgets', 'apps', 'threads', 'chats']) {
    const b = page.locator(`[data-testid="pg-tab-${tab}"]`);
    if (!(await b.count())) { check(false, `${engine}: no ${tab} tab`); continue; }
    await b.tap();
    await page.waitForTimeout(500);
    const off = await sideways(page);
    check(off.length === 0, `${engine} ${tab} tab: nothing stands sideways (${off.join(', ') || '0'})`);
  }
  const t = await traps(page);
  check(t.length === 0, `${engine}: no box around the strip can be scrolled sideways, even by script (${t.join(', ') || 'none'})`);
  await browser.close();
}
for (const r of await Promise.allSettled([run('chromium', chromium), run('webkit', webkit)])) {
  if (r.status === 'rejected') check(false, `the check stopped: ${String(r.reason?.message ?? r.reason).split('\n')[0]}`);
}
await app.stop();
process.stdout.write(`${fails.length ? 'NOT CLEAN' : 'CLEAN'}: ${fails.length} failed check(s)\n`);
process.exit(fails.length ? 1 : 0);
