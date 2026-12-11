#!/usr/bin/env node
/**
 * The phone's sliding tab switch (owner 2026-12-11, "Navigasyon bari geçiş animasyonu", his
 * reference recording): on a touch phone at 390 px, a tap on Apps slides the Apps page in from
 * the right while Chats leaves to the left, the selected capsule glides to the tapped tab, and the
 * way back slides the other way. Each page stays mounted (no rebuild, scroll kept). Records a video
 * of every switch both ways plus a few frames.
 *
 *   dreamcontext builder heavy -- node scripts/verify/phone-tab-slide.mjs
 * Env: OUT (folder), LABEL (video name, default `after`), BEFORE=1 (record only, no checks: the
 * code before the change has no deck to check).
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { openApp } from './lib/app.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = process.env.OUT || join(REPO, 'tmp', 'verify', 'phone-tab-slide');
const LABEL = process.env.LABEL || 'after';
const BEFORE = process.env.BEFORE === '1';
mkdirSync(OUT, { recursive: true });
const EXTRA = ['tilki', 'second-brain'];
const ICON = readFileSync(join(REPO, 'dashboard', 'public', 'logo.png'));

const app = await openApp({ suite: 'phone-tab-slide' });
const fails = [];
const check = (ok, what) => { if (BEFORE) return; process.stdout.write(`${ok ? 'PASS' : 'FAIL'}: ${what}\n`); if (!ok) fails.push(what); };

const env = { ...process.env, HOME: app.home, npm_config_cache: join(process.env.HOME ?? app.home, '.npm') };
for (const name of EXTRA) {
  const dir = join(dirname(app.proj), name);
  mkdirSync(join(dir, '_dream_context', 'state'), { recursive: true });
  spawnSync('npx', ['--yes', 'tsx', join(REPO, 'src', 'cli', 'index.ts'), 'vaults', 'add', name, dir], { cwd: dir, env, encoding: 'utf-8' });
}
await fetch(`${app.base}/api/launcher/ui-settings`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ theme: 'dark', projectOrder: ['proj', ...EXTRA] }) });

const APP = (n, name, vault, state = 'stopped') => ({ slug: `app-${n}`, hash: String(n).padStart(2, '0').repeat(8), name, vault, projectName: vault, state, windows: 0, hasIcon: true, phone: { canOpen: true } });
const APPS = [
  APP(1, 'Yük İzleme', 'proj'), APP(2, 'Tilki Admin', 'tilki'), APP(3, 'Marketing Intelligence', 'tilki'),
  APP(4, 'Funnel Masası', 'proj'), APP(5, 'Günlük', 'second-brain'), APP(6, 'Borç Takibi', 'second-brain'),
  APP(7, 'Personal Wallet', 'proj', 'running'), APP(8, 'Halo Lamba', 'second-brain', 'running'),
  APP(9, 'Kreatif Panosu', 'proj'), APP(10, 'Reklam Kütüphanesi', 'proj'), APP(11, 'Bütçe', 'tilki'), APP(12, 'Takvim', 'second-brain'),
];

const browser = await chromium.launch();
const errors = [];
const vids = join(OUT, `.video-${LABEL}`);
rmSync(vids, { recursive: true, force: true });
const ctx = await browser.newContext({
  viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: 'dark',
  recordVideo: { dir: vids, size: { width: 390, height: 844 } },
});
const page = await ctx.newPage();
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });
page.on('pageerror', (e) => errors.push(`crash: ${String(e.message).slice(0, 200)}`));
let appsAsks = 0;
await page.route(/\/api\/apps(\?|$)/, (route) => { appsAsks += 1; return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ apps: APPS, macOnly: true }) }); });
await page.route(/\/api\/apps\/[^/]+\/icon/, (route) => route.fulfill({ status: 200, contentType: 'image/png', body: ICON }));

await page.goto(`${app.base}/?vault=proj`, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('[data-testid="pg-home"] [data-testid="pg-tab-apps"]', { timeout: 60_000 });
for (let i = 0; i < 3; i++) { const x = page.locator('.announcements-modal-close'); if (!(await x.count())) break; await x.first().click().catch(() => {}); await page.waitForTimeout(300); }
await page.waitForTimeout(1500);

let shot = 0;
const save = async (label) => {
  shot += 1;
  const file = join(OUT, `${LABEL === 'after' ? 'result' : LABEL}-${shot}.png`);
  await page.screenshot({ path: file });
  process.stdout.write(`screenshot ${file.split('/').pop()}: ${label}\n`);
};
const pillX = () => page.evaluate(() => {
  const p = document.querySelector('.pg-tab-pill');
  return p ? new DOMMatrixReadOnly(getComputedStyle(p).transform).m41 : null;
});
const pageX = (tab) => page.evaluate((t) => {
  const p = document.querySelector(`.pg-tab-page[data-page="${t}"]`);
  return p ? new DOMMatrixReadOnly(getComputedStyle(p).transform).m41 : null;
}, tab);

// Chats -> Apps: mid-slide the Apps page is between the right edge and the screen, Chats leaving left.
const chatsPill = await pillX();
await page.locator('[data-testid="pg-tab-apps"]').tap();
await page.waitForTimeout(90);
const midApps = await pageX('apps');
const midChats = await pageX('chats');
const midPill = await pillX();
if (!BEFORE) await save('Chats -> Apps, mid-slide');
await page.waitForTimeout(600);
const appsPill = await pillX();
check(midApps != null && midApps > 0 && midApps < 390, `Apps slides in from the right (mid-slide x=${midApps?.toFixed(0)})`);
check(midChats != null && midChats < 0 && midChats > -390, `Chats leaves to the left (mid-slide x=${midChats?.toFixed(0)})`);
check(chatsPill != null && appsPill != null && appsPill > chatsPill && midPill > chatsPill && midPill < appsPill, `the capsule glides right (${chatsPill?.toFixed(0)} -> ${midPill?.toFixed(0)} -> ${appsPill?.toFixed(0)})`);
check(await pageX('apps') === 0 && await pageX('chats') === -390, 'settled: Apps on screen, Chats one page to the left');
if (!BEFORE) check(await page.locator('.pg-tab-page[data-page="chats"]').evaluate((e) => getComputedStyle(e).visibility === 'hidden' && e.inert), 'the page that left is hidden and inert');
await page.waitForSelector('.pg-apps .app-tile');
await page.waitForTimeout(400);
await save('Apps settled');

// The Apps page keeps its node and its scroll across a round trip.
const scroller = BEFORE ? '.pg-home .pg-home-scroll' : '.pg-tab-page[data-page="apps"] .pg-home-scroll';
await page.locator(scroller).evaluate((e) => { e.scrollTop = 160; e.dataset.mark = 'kept'; }).catch(() => {});
await page.waitForTimeout(300);
const scrolled = await page.locator(scroller).evaluate((e) => e.scrollTop).catch(() => 0);
const asksBefore = appsAsks;

await page.locator('[data-testid="pg-tab-chats"]').tap();
await page.waitForTimeout(90);
const backApps = await pageX('apps');
const backChats = await pageX('chats');
if (!BEFORE) await save('Apps -> Chats, mid-slide (the other way)');
await page.waitForTimeout(600);
check(backApps != null && backApps > 0 && backChats != null && backChats < 0, `the way back slides the other way (Apps x=${backApps?.toFixed(0)}, Chats x=${backChats?.toFixed(0)})`);
check(await pillX() === chatsPill, 'the capsule is back under Chats');

await page.locator('[data-testid="pg-tab-apps"]').tap();
await page.waitForTimeout(700);
const kept = await page.locator(scroller).evaluate((e) => ({ mark: e.dataset.mark, top: e.scrollTop })).catch(() => ({}));
check(kept.mark === 'kept', 'Apps was not rebuilt on the round trip (same node)');
check(scrolled > 0 && kept.top === scrolled, `Apps kept its scroll (${scrolled} -> ${kept.top})`);
check(appsAsks === asksBefore, `no reload of the App list on the way back (${asksBefore} -> ${appsAsks} asks)`);
const wobble = await page.evaluate(() => document.scrollingElement.scrollLeft + (document.querySelector('.pg-tab-deck')?.scrollLeft ?? 0));
check(wobble === 0, `nothing scrolled sideways (${wobble})`);

// Two more round trips for the video.
for (const t of ['chats', 'apps', 'chats']) { await page.locator(`[data-testid="pg-tab-${t}"]`).tap(); await page.waitForTimeout(900); }
await save('back on Chats');

const video = page.video();
await ctx.close();
const webm = video ? await video.path() : join(vids, readdirSync(vids)[0]);
const mp4 = join(OUT, `result-${LABEL}.mp4`);
const ff = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', webm, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', mp4], { encoding: 'utf-8' });
if (ff.status === 0) { rmSync(vids, { recursive: true, force: true }); process.stdout.write(`video ${mp4}\n`); }
else { const keep = join(OUT, `result-${LABEL}.webm`); renameSync(webm, keep); process.stdout.write(`video (ffmpeg failed: ${ff.stderr}) ${keep}\n`); }

await browser.close();
const real = errors.filter((e) => !/Failed to load resource/.test(e));
for (const e of real) process.stdout.write(`CONSOLE: ${e}\n`);
await app.stop();
if (BEFORE) { process.stdout.write('RECORDED (before)\n'); process.exit(0); }
process.stdout.write(`${fails.length || real.length ? 'NOT CLEAN' : 'CLEAN'}: ${fails.length} failed check(s), ${real.length} console error(s)\n`);
process.exit(fails.length || real.length ? 1 : 0);
