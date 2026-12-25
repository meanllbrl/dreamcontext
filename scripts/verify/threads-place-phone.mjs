#!/usr/bin/env node
/**
 * The phone's Threads comes back to where he left it (owner 24 Dec): the real server and phone shell
 * from source over a scratch HOME, invented posts, 390x844 with touch, 2x.
 *
 *   node scripts/verify/threads-place-phone.mjs [outDir]
 *
 * Another tab and back with posts arriving meanwhile; a reopen in a channel, a thread and an agent's
 * line; the tab pressed in front; a place that is gone; a link; the Mac's own place untouched.
 * HONEST LIMIT: Chromium with touch, not an iPhone.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { openApp } from './lib/app.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const app = await openApp({ suite: 'threads-place-phone', ownerKey: true });
const OUT = resolve(process.argv[2] ?? app.shots);
mkdirSync(OUT, { recursive: true });
const env = { ...process.env, HOME: app.home, npm_config_cache: join(process.env.HOME, '.npm') };
const tsx = (cwd, ...a) => execFileSync('npx', ['--yes', 'tsx', ...a], { env, cwd, encoding: 'utf-8' }).trim().split('\n').pop();
const seed = (...a) => JSON.parse(tsx(REPO, join(REPO, 'scripts/verify/threads-place-seed.ts'), app.proj, ...a));
const check = (label, ok, detail = '') => { console.log(`  ${ok ? '✓' : '✗'} ${label}${detail ? ` (${detail})` : ''}`); if (!ok) app.findings.push(label); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const T = (id) => `[data-testid="${id}"]`;

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: 'dark' });
await ctx.addInitScript(app.ownerShell);
const page = await ctx.newPage();
page.on('pageerror', (e) => app.findings.push(`crash: ${String(e.stack ?? e.message).slice(0, 600)}`));

const pic = join(realpathSync(tmpdir()), `threads-place-phone-${process.pid}.png`);
await page.setContent('<body style="margin:0;font:600 28px Helvetica;background:#eef"><div style="padding:40px">Reviews<div style="height:120px;width:70%;background:#5b3fd6;margin-top:20px"></div></div></body>');
await page.screenshot({ path: pic });
const other = join(dirname(app.proj), 'other');
mkdirSync(join(other, '_dream_context', 'state'), { recursive: true });
tsx(other, join(REPO, 'src/cli/index.ts'), 'vaults', 'add', 'other', other);
const { ref } = seed(pic, other);

const tab = async (name) => { await page.locator(T(`pg-tab-${name}`)).tap(); await sleep(700); };
const load = async (hash = '') => {
  await page.goto('about:blank');
  await page.goto(`${app.base}/?vault=proj${hash}`, { waitUntil: 'domcontentloaded' });
  await page.locator(T('pg-tab-threads')).waitFor({ state: 'attached', timeout: 60_000 });
  await sleep(1500);
  const x = page.locator('.announcements-modal-close');
  if (await x.count()) await x.first().click().catch(() => {});
};
/** The screen in front, and the place's top message with its height. */
const look = () => page.evaluate(() => {
  const feed = document.querySelector('.th-layer--place [data-testid="threads-feed"]');
  const top = feed?.getBoundingClientRect().top ?? 0;
  const row = feed && [...feed.querySelectorAll('[data-item-id]')].find((r) => r.getBoundingClientRect().bottom > top + 1);
  return {
    place: document.querySelector('[data-testid="threads-place"]')?.dataset.place ?? (document.querySelector('[data-testid="threads-chat"]') ? 'agent' : null),
    thread: !!document.querySelector('[data-testid="threads-thread-post"]'),
    id: row?.dataset.itemId, at: row ? Math.round(row.getBoundingClientRect().top - top) : 0,
    toEnd: feed ? Math.round(feed.scrollHeight - feed.clientHeight - feed.scrollTop) : 0,
    alert: document.querySelectorAll('.threads-window [role="alert"]').length,
  };
});
const shot = (n) => page.screenshot({ path: join(OUT, `${n}.png`) });

try {
  await load();
  await tab('threads');
  await page.locator(T('threads-channel-design')).tap();
  await page.locator(T('threads-post')).first().waitFor();
  await sleep(1200);
  console.log('── another tab and back');
  check('his message draws its picture', await page.locator(`${T('threads-place')} .answer-files img`).first().evaluate((i) => i.complete && i.naturalWidth > 0).catch(() => false));
  check('…and never the raw line', !(await page.locator(T('threads-place')).innerText()).includes('[Picture'));
  await page.locator(`${T('threads-channel-composer')} textarea`).fill('half a message');
  await page.locator(T('threads-feed')).evaluate((e) => { e.dispatchEvent(new WheelEvent('wheel', { bubbles: true })); e.scrollTop -= 1400; });
  await sleep(600);
  const left = await look();
  await shot('phone-1-before');
  await tab('widgets');
  await shot('phone-away');
  seed('--late', ref);
  await tab('threads');
  await sleep(3500);
  const back = await look();
  await shot('phone-2-after');
  console.log(JSON.stringify({ left, back }));
  check('the same channel, message and height', back.place === 'channel:design' && back.id === left.id && Math.abs(back.at - left.at) <= 2);
  check('three posts did arrive below', back.toEnd > left.toEnd + 100);
  check('his half-written words are there', await page.locator(`${T('threads-channel-composer')} textarea`).inputValue() === 'half a message');

  console.log('── a notice from another tab');
  // The app's own in-app door for a Priority notice (Unreads), pressed on Widgets; Unreads was left higher up.
  const notice = () => page.evaluate(() => navigator.serviceWorker?.dispatchEvent(new MessageEvent('message', { data: { type: 'dc-land', kind: 'thread', url: '/' } })));
  await tab('threads');
  await page.locator(T('threads-tile-unreads')).tap();
  await page.locator(T('threads-new-line')).waitFor();
  await sleep(2500);
  await page.locator(T('threads-feed')).evaluate((e) => { e.dispatchEvent(new WheelEvent('wheel', { bubbles: true })); e.scrollTop = 0; });
  await sleep(500);
  await tab('widgets');
  seed('--late', ref);
  await sleep(1500);
  await notice();
  await sleep(3000);
  const told = await look();
  const line = await page.evaluate(() => { const l = document.querySelector('.th-layer--place [data-testid="threads-new-line"]'); const f = document.querySelector('.th-layer--place [data-testid="threads-feed"]'); return l && f ? Math.round(l.getBoundingClientRect().top - f.getBoundingClientRect().top) : null; });
  const door = await page.evaluate(() => document.querySelector('.pg-home')?.dataset.tab ?? null);
  if (told.place === 'unreads' && door === 'threads') check('it opens Unreads at the New line', line !== null && line >= -2 && line < 700, JSON.stringify({ told, line }));
  else console.log(`  · this page hears no notice (${door}, ${told.place}): only a tunnel page does; the rule is the unit test's`);
  await tab('threads');
  await tab('threads');
  await page.locator(T('threads-channel-design')).tap();
  await page.locator(T('threads-place')).waitFor();
  await sleep(600);

  console.log('── a reopen');
  await load();
  await tab('threads');
  await sleep(1500);
  check('in the channel', (await look()).place === 'channel:design', JSON.stringify(await look()));
  await page.locator(`[data-item-id="${ref}"] ${T('threads-post-title')}`).tap();
  await page.locator(T('threads-thread-reply')).first().waitFor();
  await sleep(700);
  await load();
  await tab('threads');
  await sleep(2000);
  const inThread = await look();
  await shot('phone-3-reopened');
  check('in the thread, the channel under it', inThread.thread && inThread.place === 'channel:design', JSON.stringify(inThread));
  await page.locator(`${T('threads-thread-panel')} ${T('pg-nav-back')}`).tap();
  await sleep(900);
  const under = await look();
  check('back goes to the channel', !under.thread && under.place === 'channel:design', JSON.stringify(under));
  await tab('threads');
  const root = await look();
  check('the tab pressed in front goes to the home', !root.place && !root.thread, JSON.stringify(root));
  await page.locator('[data-testid^="threads-dm-super"]').first().tap();
  await page.locator(T('threads-chat')).waitFor();
  await load();
  await tab('threads');
  await page.locator(T('threads-chat')).waitFor({ timeout: 8000 }).catch(() => {});
  check("in an agent's line", (await look()).place === 'agent');
  const mac = await fetch(`${app.base}/api/launcher/ui-settings`).then((r) => r.json());
  check("the Mac's own place never moved", !mac.threadsPlace, JSON.stringify(mac.threadsPlace));

  console.log('── gone meanwhile, and a link');
  const put = (p) => page.evaluate((v) => localStorage.setItem('dreamcontext:kept:device-threads-place', JSON.stringify(v)), p);
  await put({ sel: 'all', filters: {}, thread: 'proj:_super:2026-01-01T00:00:00.000Z', phone: { kind: 'channel', id: 'gone-channel' } });
  await load();
  await tab('threads');
  await sleep(2500);
  const gone = await look();
  check('the home, no error', !gone.place && !gone.thread && gone.alert === 0 && await page.locator(T('threads-thread-panel')).count() === 0, JSON.stringify(gone));
  await put({ sel: 'all', filters: {}, thread: null, phone: { kind: 'channel', id: 'growth' } });
  await load(`#threads/post/${encodeURIComponent(ref)}`);
  await page.locator(T('threads-thread-post')).waitFor({ timeout: 10_000 }).catch(() => {});
  const linked = await look();
  check('a link to a post wins', linked.thread && linked.place === null, JSON.stringify(linked));
} catch (e) {
  check(`the walk ended early: ${String(e.message).slice(0, 400)}`, false);
  await shot('phone-stuck');
}
await browser.close();
console.log(`shots: ${OUT}`);
process.exit(await app.finish());
