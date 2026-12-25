#!/usr/bin/env node
/**
 * Threads comes back to where he left it (owner 24 Dec), on the Mac's window: the real server and
 * dashboard from source over a scratch HOME, invented posts, WebKit (the Mac app's engine), 2x.
 *
 *   node scripts/verify/threads-place.mjs [outDir]
 *
 * Another page and back, with posts and an answer arriving meanwhile: the channel, the filter, the
 * thread, both scroll places (read higher up; at the end) and the half-written text. Then a restart
 * (a fresh origin's empty storage), a channel and a thread that are gone, and a picture in his message.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.DC_VERIFY_ENGINE ??= 'webkit';
process.env.DC_VERIFY_DSF ??= '2';
process.env.DC_VERIFY_DESKTOP ??= '1280x763';
const { openApp } = await import('./lib/app.mjs');
const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const app = await openApp({ suite: 'threads-place', ownerKey: true });
const OUT = resolve(process.argv[2] ?? app.shots);
mkdirSync(OUT, { recursive: true });

const env = { ...process.env, HOME: app.home, npm_config_cache: join(process.env.HOME, '.npm') };
const seed = (...a) => JSON.parse(execFileSync('npx', ['--yes', 'tsx', join(REPO, 'scripts/verify/threads-place-seed.ts'), app.proj, ...a], { env, cwd: REPO, encoding: 'utf-8' }).trim().split('\n').pop());
const check = (label, ok, detail = '') => { console.log(`  ${ok ? '✓' : '✗'} ${label}${detail ? ` (${detail})` : ''}`); if (!ok) app.findings.push(label); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const T = (id) => `[data-testid="${id}"]`;

/** What he sees: the list, the thread, each list's top message and its height, each box's words. */
const look = (page) => page.evaluate(() => {
  const q = (id) => document.querySelector(`[data-testid="${id}"]`);
  const place = (el) => {
    if (!el) return null;
    const top = el.getBoundingClientRect().top;
    const row = [...el.querySelectorAll('[data-item-id]')].find((r) => r.getBoundingClientRect().bottom > top + 1);
    return { id: row?.dataset.itemId, at: Math.round(row ? row.getBoundingClientRect().top - top : 0), toEnd: Math.round(el.scrollHeight - el.clientHeight - el.scrollTop) };
  };
  return {
    sel: document.querySelector('.th-chan [aria-current="page"]')?.dataset.testid ?? null,
    feed: place(q('threads-feed')),
    thread: place(q('threads-thread-body')),
    box: q('threads-channel-composer')?.querySelector('textarea')?.value ?? null,
    reply: q('threads-composer')?.querySelector('textarea')?.value ?? null,
  };
});
/** The title of the post right under the "New" line, or null. */
const newAbove = (page) => page.evaluate(() => document.querySelector('[data-testid="threads-new-line"]')?.nextElementSibling?.querySelector('[data-testid="threads-post-title"]')?.textContent ?? null);
const same = (a, b) => !!a && !!b && a.id === b.id && Math.abs(a.at - b.at) <= 2;
const threads = async (page) => {
  const row = page.locator(`${T('drawer-threads')}:visible`).first();
  // A page's own sidebar (Tasks) has no Threads row: he goes through Chat.
  if (!(await row.count())) await page.locator(`${T('ns-tab-chat')}:visible`).first().click();
  await row.click();
  await page.locator(`${T('threads-window')}:visible`).waitFor();
};
const away = async (page, tab) => {
  await page.locator(`${T(`ns-tab-${tab}`)}:visible`).first().click();
  await page.locator(T('threads-window')).waitFor({ state: 'hidden' });
  await sleep(500);
};
const wheel = async (page, id, dy) => { await page.locator(T(id)).hover(); await page.mouse.wheel(0, dy); await sleep(500); };

const pic = join(realpathSync(tmpdir()), `threads-place-${process.pid}.png`);
let ref = '';

async function walk(page) {
  await threads(page);
  await page.locator(T('threads-channel-design')).click();
  await page.locator(T('threads-post')).first().waitFor();
  await sleep(1500);
  await wheel(page, 'threads-feed', 20000);
  const mine = page.locator(T('threads-post')).last();
  check('his message draws its picture', await mine.locator('.answer-files img').first().evaluate((i) => i.complete && i.naturalWidth > 0).catch(() => false));
  check('…and never the raw line', !(await page.locator(T('threads-feed')).innerText()).includes('[Picture'));
  await page.screenshot({ path: join(OUT, 'picture.png') });

  console.log('── reading higher up');
  await page.locator(`[data-item-id="${ref}"] ${T('threads-post-title')}`).click();
  await page.locator(T('threads-thread-reply')).nth(10).waitFor();
  await sleep(1200);
  await page.locator(`${T('threads-channel-composer')} textarea`).fill('half a channel message');
  await page.locator(`${T('threads-composer')} textarea`).fill('half a reply');
  await wheel(page, 'threads-feed', -900);
  await wheel(page, 'threads-thread-body', -700);
  const left = await look(page);
  await page.screenshot({ path: join(OUT, 'result-1.png') });
  await away(page, 'tasks');
  await page.screenshot({ path: join(OUT, 'away.png') });
  seed('--late', ref);
  await threads(page);
  const first = await look(page);
  await sleep(3500);
  const back = await look(page);
  await page.screenshot({ path: join(OUT, 'result-2.png') });
  console.log(JSON.stringify({ left, first, back }));
  check('the same channel and thread', back.sel === 'threads-channel-design' && !!back.thread);
  check('the feed: same message, same height, at once and after the new posts', same(left.feed, first.feed) && same(left.feed, back.feed));
  check('the thread: same message, same height, at once and after the new answer', same(left.thread, first.thread) && same(left.thread, back.thread));
  check('three posts and an answer did arrive below', back.feed.toEnd > left.feed.toEnd + 100 && back.thread?.toEnd > left.thread.toEnd + 20);
  check('the New line stands above the first one that came', await newAbove(page) === 'Late report 1');
  check('both half-written texts are there', back.box === 'half a channel message' && back.reply === 'half a reply');

  console.log('── at the end');
  await wheel(page, 'threads-feed', 20000);
  await wheel(page, 'threads-thread-body', 20000);
  await sleep(1500);
  await away(page, 'chat');
  seed('--late', ref);
  await threads(page);
  await sleep(3500);
  const end = await look(page);
  await page.screenshot({ path: join(OUT, 'result-3.png') });
  console.log(JSON.stringify(end));
  check('both at the end, what came included', end.feed.toEnd <= 2 && end.thread?.toEnd <= 2);
  const line = await newAbove(page);
  check('the New line stands above a post that came', !!line?.startsWith('Late report'), String(line));

  console.log('── the filter, then a restart');
  await page.locator(T('threads-filter-unread')).click();
  await page.locator(T('threads-archived')).click();
  await sleep(800);
  await away(page, 'tasks');
  await threads(page);
  check('the filter is still on', await page.locator('.th-tog.is-on').count() === 1);
  await page.locator(T('threads-filter-unread')).click();
  await sleep(900);
  const restart = async () => {
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await page.locator(`${T('ns-tabs')}:visible`).waitFor();
    await sleep(1500);
    await threads(page);
    await sleep(2500);
  };
  await restart();
  const again = await look(page);
  await page.screenshot({ path: join(OUT, 'result-4.png') });
  check('after a restart: the channel, the thread, Archived unfolded', again.sel === 'threads-channel-design' && !!again.thread
    && await page.locator(T('threads-archived')).getAttribute('aria-expanded') === 'true', JSON.stringify(again));

  console.log('── gone meanwhile');
  const before = app.findings.length;
  await page.evaluate((p) => fetch('/api/launcher/ui-settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ threadsPlace: p }) }),
    { sel: 'gone-channel', filters: {}, thread: 'proj:_super:2026-01-01T00:00:00.000Z', archived: false });
  await restart();
  // The 404 of the thread that is gone is this step's own.
  const own = app.findings.splice(before).filter((f) => !/404|2026-01-01/.test(f));
  app.findings.push(...own);
  const gone = await look(page);
  check('All, no thread, no error', gone.sel === 'threads-channel-all' && gone.thread === null && await page.locator('.threads-window [role="alert"]').count() === 0, JSON.stringify(gone));

  console.log('── a link that names a post');
  await page.locator(T('threads-channel-growth')).click();
  await sleep(900);
  await page.evaluate((h) => { window.location.hash = h; }, `#threads/post/${encodeURIComponent(ref)}`);
  await page.reload();
  await page.locator(T('threads-thread-post')).waitFor({ timeout: 15000 }).catch(() => {});
  const linked = await look(page);
  check('wins over the remembered channel', linked.sel === 'threads-channel-all' && !!linked.thread, JSON.stringify(linked));
}

await app.look('/?vault=proj', async (page, w) => {
  if (w.name === 'desktop') {
    try { await walk(page); } catch (e) { check(`the walk ended early: ${String(e.message).slice(0, 400)}`, false); await page.screenshot({ path: join(OUT, 'stuck.png') }); }
    return;
  }
  // The phone's pass only draws the picture his message carries, and seeds the posts.
  await page.setContent('<body style="margin:0;font:600 28px Helvetica;background:#eef"><div style="padding:40px">Reviews<div style="height:120px;width:70%;background:#5b3fd6;margin-top:20px"></div></div></body>');
  writeFileSync(pic, await page.screenshot());
  // The picture is saved in another project than the one the post is kept in.
  const other = join(dirname(app.proj), 'other');
  mkdirSync(join(other, '_dream_context', 'state'), { recursive: true });
  execFileSync('npx', ['--yes', 'tsx', join(REPO, 'src/cli/index.ts'), 'vaults', 'add', 'other', other], { env, cwd: other });
  ref = seed(pic, other).ref;
}, { init: () => app.ownerShell });
console.log(`shots: ${OUT}`);
process.exit(await app.finish());
