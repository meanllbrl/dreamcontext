/**
 * A long Threads message on the phone is folded with "Show more", as Slack's (LongMessage.tsx):
 * the real Threads tab over the sample feed, in a channel and in a thread with his own long words.
 *   node scripts/verify/phone-threads-long.mjs [out-dir]
 */
import { join, resolve } from 'node:path';
import { openThreadsPhone, REPO, sleep } from './lib/threadsPhone.mjs';

const app = await openThreadsPhone(process.argv[2] ? resolve(process.argv[2]) : join(REPO, 'tmp', 'verify-phone-threads-long'));
const { check } = app;
const id = (x) => `[data-testid="${x}"]`;
const toggle = id('threads-long-toggle');
const Q = 'view=tab&slack=1&live=1';
const rows = (page, list) => page.evaluate((l) => {
  const s = document.querySelector(l); const b = s.getBoundingClientRect();
  return { view: s.clientHeight, end: Math.round(s.scrollHeight - s.clientHeight - s.scrollTop),
    rows: [...s.querySelectorAll('.th-msg')].map((e) => { const r = e.getBoundingClientRect(); return { h: Math.round(r.height), top: Math.round(r.top - b.top), long: !!e.querySelector('.th-long[data-long]'), own: e.dataset.testid }; }) };
}, list);
/** The same screen as it was before the fold, for the before/after pictures. */
async function before(page, name) {
  const style = await page.addStyleTag({ content: '.th-long-clip { max-height: none !important; mask-image: none !important; -webkit-mask-image: none !important; } .th-long-btn { display: none !important; }' });
  await page.evaluate(() => { for (const s of document.querySelectorAll('.th-stream, .th-tbody')) s.scrollTop = s.scrollHeight; });
  await sleep(300);
  await app.shot(page, name);
  await style.evaluate((e) => e.remove());
  await sleep(300);
}
const LONG_WORDS = Array.from({ length: 14 }, (_, i) => `${i + 1}. Bu benim yazdığım uzun mesajın bir maddesi, telefonda iki satır tutacak kadar uzun.`).join('\n');

async function channel(scheme) {
  const page = await app.page(Q, { scheme });
  await page.locator(id('threads-home')).waitFor({ timeout: 60_000 });
  await page.locator(id('threads-channel-pulse')).tap();
  await page.locator(id('threads-new-line')).waitFor();
  await sleep(600);
  const feed = id('threads-feed');
  const at = await rows(page, feed);
  check(`${scheme}: every post fits well inside the screen`, at.rows.every((r) => r.h < at.view * 0.6), JSON.stringify(at.rows.map((r) => r.h)) + ` of ${at.view}`);
  check(`${scheme}: a short post has no button`, at.rows.some((r) => !r.long));
  await app.shot(page, `channel-${scheme}`);
  const tall = page.locator(id('threads-post'), { hasText: 'A tall one' });
  const btn = tall.locator(toggle);
  await btn.scrollIntoViewIfNeeded();
  await sleep(200);
  const size = await btn.boundingBox();
  check(`${scheme}: the press is 44 px high`, size.height >= 44, size.height);
  const top0 = (await tall.boundingBox()).y;
  await btn.tap();
  await sleep(400);
  const open = await tall.boundingBox();
  check(`${scheme}: Show more opens it in place, not its thread`, open.height > at.view && Math.abs(open.y - top0) < 2 && !(await page.locator(id('threads-thread-panel')).count()), `${Math.round(open.height)} px, moved ${Math.round(open.y - top0)}`);
  await btn.scrollIntoViewIfNeeded();
  await sleep(300);
  await btn.tap();
  await sleep(400);
  // At the list's own end the start may rest lower than the top; it is in view either way.
  const shut = await tall.evaluate((e) => { const l = e.closest('.th-stream').getBoundingClientRect(); const r = e.getBoundingClientRect(); return { top: Math.round(r.top - l.top), h: Math.round(r.height), view: Math.round(l.height) }; });
  check(`${scheme}: Show less folds it and brings its start back into view`, shut.h < shut.view * 0.6 && shut.top >= -2 && shut.top < shut.view - 60, JSON.stringify(shut));
  await page.context().close();
}

async function thread(scheme) {
  const page = await app.page(Q, { scheme });
  await page.locator(id('threads-home')).waitFor({ timeout: 60_000 });
  await page.locator(id('threads-channel-pulse')).tap();
  await page.locator(id('threads-post'), { hasText: 'İstanbul deposu' }).locator('.th-title').tap();
  const box = page.locator(`${id('threads-composer')} .chat-cmp-input`);
  await box.waitFor();
  for (const words of ['Kısa bir soru.', LONG_WORDS]) {
    await box.fill(words);
    await page.locator(`${id('threads-composer')} .chat-cmp-send`).tap();
    await sleep(1500);
  }
  await page.locator(id('threads-thread-owner')).nth(1).waitFor();
  await page.evaluate(() => document.activeElement?.blur());
  await sleep(700);
  const body = id('threads-thread-body');
  const at = await rows(page, body);
  const own = at.rows.filter((r) => r.own === 'threads-thread-owner');
  check(`${scheme}: his long words are folded, the short ones whole`, own.length === 2 && !own[0].long && own[1].long, JSON.stringify(own));
  const inView = at.rows.filter((r) => r.top >= -2 && r.top + r.h <= at.view + 2).length;
  check(`${scheme}: the whole thread is on one screen`, inView === at.rows.length, `${inView} of ${at.rows.length}`);
  await app.shot(page, `thread-${scheme}`);
  await before(page, `thread-before-${scheme}`);
  await page.evaluate((l) => { const s = document.querySelector(l); s.scrollTop = s.scrollHeight; }, body);
  await sleep(300);
  // At the end of the thread: opening must not throw him to the bottom, now or on the next refresh.
  const mine = page.locator(id('threads-thread-owner')).nth(1);
  const y = (await mine.boundingBox()).y;
  await mine.locator(toggle).tap();
  await sleep(300);
  await app.shot(page, `thread-open-${scheme}`);
  await sleep(6000);
  check(`${scheme}: the opened words stay where they are`, Math.abs((await mine.boundingBox()).y - y) < 2, `${Math.round((await mine.boundingBox()).y - y)} px`);
  await page.context().close();
}

/** A voice note written out as `n` characters, spoken into a thread's box. */
async function speaks(n) {
  const page = await app.page(Q);
  await page.locator(id('threads-home')).waitFor({ timeout: 60_000 });
  await page.locator('[data-testid^="threads-dm-member:atlas"]').tap();
  await page.locator(id('threads-chat')).waitFor();
  await sleep(600);
  await page.evaluate((k) => { window.__voiceWords = 'Uzun bir ses kaydının sözleri. '.repeat(Math.ceil(k / 31)).slice(0, k).trim(); }, n);
  const mic = async (type) => {
    const at = page.locator(`${id('threads-chat-composer')} .chat-cmp-mic`);
    const b = await at.boundingBox();
    await at.dispatchEvent(type, { bubbles: true, cancelable: true, pointerId: 7, pointerType: 'touch', isPrimary: true, clientX: b.x + b.width / 2, clientY: b.y + b.height / 2, buttons: type === 'pointerdown' ? 1 : 0 });
  };
  await mic('pointerdown');
  await page.locator(id('pg-rec')).waitFor({ timeout: 8000 });
  await sleep(900);
  await mic('pointerup');
  return page;
}

async function voice() {
  const page = await speaks(20_000);
  await page.waitForFunction(() => (window.__said ?? []).length > 0, null, { timeout: 20_000 }).catch(() => {});
  const got = await page.evaluate(() => window.__said.at(-1)?.text.length ?? 0);
  check('a voice note of 20,000 characters goes whole', got > 19_900, got);
  await page.context().close();
  const over = await speaks(70_000);
  const note = over.locator(id('pending-voice-note'));
  await note.filter({ hasText: /too long/ }).waitFor({ timeout: 20_000 }).catch(() => {});
  const said = await note.innerText().catch(() => '');
  check('over an hour of words stays here, playable, and says why', /too long/.test(said) && !/not reachable/.test(said), said);
  await over.context().close();
}

async function computer() {
  const mac = await app.page('view=mac&slack=1&live=1', { width: 1440, height: 900, touch: false });
  await mac.locator(id('threads-post')).first().waitFor({ timeout: 60_000 });
  await sleep(500);
  check('a computer shows every message whole', (await mac.locator('.th-long[data-long]').count()) === 0 && !(await mac.locator(toggle).first().isVisible()));
  await mac.context().close();
}

for (const r of await Promise.allSettled([channel('dark'), channel('light'), thread('dark'), thread('light'), voice(), computer()])) {
  if (r.status === 'rejected') check('the walk completed', false, String(r.reason?.stack ?? r.reason).slice(0, 700));
}
check('no page error', app.errors.length === 0, app.errors.slice(0, 3).join(' | ').slice(0, 300));
await app.done();
