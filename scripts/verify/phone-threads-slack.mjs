#!/usr/bin/env node
/**
 * The phone's Threads tab as Slack's phone app (threads-telefon-slack), criteria 1 to 10, 12 to 14:
 * the home, its places and a thread, walked with a finger. The real `ThreadsInstance` and tab bar
 * over the threads-phone harness (`?view=tab&slack=1&live=1`: a stubbed server that keeps what he
 * does), Chromium with touch at 390 and 430, dark and light. No build.
 *
 *   node scripts/verify/phone-threads-slack.mjs [outDir] [--mac-only | --box-only]
 *
 * It ends with the Mac window's and the upright tablet's pictures; `--mac-only` takes only those
 * (criterion 11: run it on the old tree too, and compare the files). `--box-only` walks only which
 * post his answer goes to.
 * HONEST LIMIT: Chromium with touch, not an iPhone: no safe area, no real keyboard, no haptics.
 */
import { join, resolve } from 'node:path';
import { openThreadsPhone, REPO, sleep } from './lib/threadsPhone.mjs';

const args = process.argv.slice(2);
const macOnly = args.includes('--mac-only');
const boxOnly = args.includes('--box-only');
const durableOnly = args.includes('--durable-only');
const notSentOnly = args.includes('--not-sent-only');
const asksOnly = args.includes('--asks-only');
const outArg = args.find((a) => !a.startsWith('--'));
const app = await openThreadsPhone(outArg ? resolve(outArg) : join(REPO, 'tmp', 'verify-phone-threads-slack'));
const { check } = app;
const id = (x) => `[data-testid="${x}"]`;
const Q = 'view=tab&slack=1&live=1';

/** One finger, real touch events (Playwright's tap has no drag). */
async function finger(page) {
  const cdp = await page.context().newCDPSession(page);
  const send = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
  return {
    async drag(x0, y, x1) {
      await send('touchStart', x0, y);
      for (let i = 1; i <= 8; i++) { await send('touchMove', x0 + ((x1 - x0) * i) / 8, y); await sleep(16); }
      await send('touchEnd', x1, y);
    },
    async hold(x, y, ms = 600) { await send('touchStart', x, y); await sleep(ms); await send('touchEnd', x, y); },
  };
}
const front = (page, layer) => page.locator(`.th-layer--${layer}[data-shown="true"]`).count().then((n) => n === 1);
const barAway = (page) => page.locator('.pg-tab-bar').evaluate((e) => e.hasAttribute('data-away'));
const tabCount = async (page) => Number(await page.locator(`${id('pg-tab-threads')} .pg-tab-item-n`).innerText().catch(() => '0'));
const badges = (page) => page.locator('.th-hbadge').allInnerTexts().then((l) => l.reduce((s, x) => s + Number(x), 0));
const back = (page, layer) => page.locator(`.th-layer--${layer} ${id('pg-nav-back')}`).tap();
const focused = (page) => page.evaluate(() => { const a = document.activeElement; return a?.classList.contains('chat-cmp-input') ? a.closest('[data-testid$="composer"]')?.getAttribute('data-testid') ?? '' : ''; });
const send = async (page, box, text) => {
  const c = page.locator(id(box)).last();
  await c.locator('.chat-cmp-input').fill(text);
  // A mention's own list would cover the arrow: it closes once the name is whole.
  await sleep(150);
  await c.locator('.chat-cmp-send').tap();
  await sleep(500);
};
const geometry = (page) => page.evaluate(() => {
  const inFront = [...document.querySelectorAll('.th-layer:not([inert])')];
  const small = inFront.flatMap((l) => [...l.querySelectorAll('button, input, textarea')])
    .filter((e) => e.getClientRects().length && !e.closest('.answer-prose, .answer-files, .chat-cmp'))
    .map((e) => { const el = e.closest('label') ?? e; const r = el.getBoundingClientRect(); return { n: e.getAttribute('data-testid') || e.className || e.tagName, w: Math.round(r.width), h: Math.round(r.height) }; })
    .filter((r) => r.w < 44 || r.h < 44);
  const zoom = inFront.flatMap((l) => [...l.querySelectorAll('input, textarea')]).filter((e) => e.getClientRects().length && parseFloat(getComputedStyle(e).fontSize) < 16).length;
  return { small: small.map((s) => `${s.n} ${s.w}x${s.h}`), zoom, sideways: document.documentElement.scrollWidth - innerWidth, wide: inFront.filter((l) => l.scrollWidth > l.clientWidth).length };
});
const fits = async (page, where) => { const g = await geometry(page); check(`${where}: targets 44 px, no field zoom, no sideways scroll`, !g.small.length && !g.zoom && g.sideways <= 0 && !g.wide, JSON.stringify(g)); };
const ready = async (query, opt) => { const p = await app.page(query, opt); await p.locator(id('threads-home')).waitFor({ timeout: 60_000 }); return p; };
const settle = () => sleep(520);
/** Cases side by side: one that stops half way is a failed check, never a silent end of the others. */
const whole = async (cases) => {
  for (const r of await Promise.allSettled(cases)) if (r.status === 'rejected') check('the walk completed', false, String(r.reason?.stack ?? r.reason).slice(0, 900));
};

async function macShots() {
  for (const scheme of ['dark', 'light']) {
    const mac = await app.page('view=mac', { width: 1440, height: 900, touch: false, scheme });
    await mac.locator(id('threads-post')).first().waitFor({ timeout: 60_000 });
    await sleep(2500); // the rows on screen went read: a settled picture
    await app.shot(mac, `mac-feed-${scheme}`);
    await mac.locator(id('threads-post'), { hasText: 'Release 0.9 is out' }).click({ position: { x: 200, y: 12 } });
    await mac.locator(id('threads-thread-post')).waitFor();
    await sleep(600);
    await app.shot(mac, `mac-thread-${scheme}`);
    await mac.context().close();
    const tab = await app.page('view=window', { width: 820, height: 1180, scheme });
    await tab.locator(id('threads-post')).first().waitFor({ timeout: 60_000 });
    await sleep(2500);
    await app.shot(tab, `tablet-feed-${scheme}`);
    await tab.context().close();
  }
}

async function homeAndPlaces() {
  const page = await ready(Q);
  const f = await finger(page);
  await page.locator(id('threads-section-dms')).waitFor();
  await settle();
  console.log('\n· the home (1, 2)');
  for (const x of ['threads-search', 'threads-tile-unreads', 'threads-tile-all', 'threads-tile-sent', 'threads-section-unread', 'threads-section-channels', 'threads-section-dms']) check(`the home has ${x}`, (await page.locator(id(x)).count()) === 1);
  const noRow = 0; // every unread post in this fixture has a row
  check("the badges add up to the tab's count", (await badges(page)) === (await tabCount(page)) - noRow, `${await badges(page)} / ${await tabCount(page)}`);
  check('a channel post counts on its channel only', (await page.locator(`${id('threads-channel-growth')} .th-hbadge`).innerText()) === '2' && (await page.locator(`${id('threads-dm-member:nightly-digest@orchard')} .th-hbadge`).count()) === 0);
  check('a waiting agent wears "Needs your yes" (14)', /Needs your yes/.test(await page.locator(id('threads-dm-super@orchard')).innerText()));
  await fits(page, 'home');
  await app.shot(page, 'result-1-home');

  console.log('\n· a channel (4, 5, 10)');
  const before = await tabCount(page);
  await page.locator(id('threads-channel-pulse')).tap();
  await page.locator(id('threads-place')).waitFor();
  const line = page.locator(id('threads-new-line'));
  await line.waitFor();
  await settle();
  const seat = await page.evaluate(() => { const s = document.querySelector('[data-testid="threads-feed"]').getBoundingClientRect(); const n = document.querySelector('[data-testid="threads-new-line"]').getBoundingClientRect(); return { top: n.top - s.top, h: s.height }; });
  check('it opens at the New line', seat.top >= -2 && seat.top < seat.h, JSON.stringify(seat));
  check('a 30-line post shows its last line', await page.locator(id('threads-post'), { hasText: 'Thirty lines' }).getByText('point 30', { exact: true }).evaluate((e) => e.getClientRects().length > 0));
  check('the bar stays in a channel', !(await barAway(page)));
  await app.shot(page, 'result-2-channel');
  const tall = await page.evaluate(() => { const s = document.querySelector('[data-testid="threads-feed"]'); return [...s.querySelectorAll('[data-testid="threads-post"]')].filter((e) => /tall one/.test(e.textContent)).map((e) => +(e.offsetHeight / s.clientHeight).toFixed(1)); });
  await page.evaluate(async () => { const s = document.querySelector('[data-testid="threads-feed"]'); for (let i = 0; i < 40; i++) { s.scrollTop += s.clientHeight / 4; await new Promise((r) => setTimeout(r, 160)); } });
  await sleep(1500);
  const seen = await page.evaluate(() => (window.__seen ?? []).join());
  check(`posts of ${tall.join(' and ')} views go read on screen (5)`, tall.length === 2 && tall[0] > 1.6 && tall[1] > 4 && /p-tall2/.test(seen) && /p-tall5/.test(seen), seen.slice(0, 160));
  check("the tab's count dropped with no reload", (await tabCount(page)) === before - 2, `${before} -> ${await tabCount(page)}`);

  console.log('\n· answering an old post (7, 7b, 10)');
  const old = page.locator(id('threads-post'), { hasText: 'İstanbul deposu' });
  await old.evaluate((e) => e.scrollIntoView({ block: 'center' }));
  await sleep(300);
  const at0 = await page.locator(id('threads-feed')).evaluate((e) => e.scrollTop);
  let box = await old.boundingBox();
  await page.evaluate(() => { window.__first = null; new MutationObserver((_, o) => { const p = document.querySelector('[data-testid="threads-thread-panel"]'); if (p) { window.__first = p.innerText; o.disconnect(); } }).observe(document.body, { childList: true, subtree: true }); });
  await f.drag(330, box.y + box.height / 2, 200);
  await page.locator(id('threads-thread-panel')).waitFor();
  check("a swipe opens its thread, THAT thread's box focused", (await focused(page)) === 'threads-composer', await focused(page));
  check('the post is there on the first frame', /İstanbul deposu/.test(await page.evaluate(() => window.__first ?? '')));
  check('the bar steps away in a thread', await barAway(page));
  await settle();
  await fits(page, 'thread');
  await app.shot(page, 'result-3-thread');
  await send(page, 'threads-composer', 'Swiped answer');
  let said = await page.evaluate(() => window.__said.at(-1));
  check('the words went under that post', said?.ref === 'orchard:p-kaldi' && said.text === 'Swiped answer', JSON.stringify(said));
  await f.drag(6, 420, 300);
  await sleep(700);
  check('a finger from the left edge goes back ONE screen, scroll kept', (await front(page, 'place')) && (await page.locator('.th-layer--thread').count()) === 0 && Math.abs((await page.locator(id('threads-feed')).evaluate((e) => e.scrollTop)) - at0) < 60);
  check('the bar is back', !(await barAway(page)));
  await old.evaluate((e) => e.scrollIntoView({ block: 'center' }));
  box = await old.boundingBox();
  await f.hold(200, box.y + box.height / 2);
  await page.locator(id('threads-row-menu')).waitFor();
  await sleep(350);
  check('a long press: Reply in thread, Copy text, Open chat', (await page.locator('.pg-msg-row').allInnerTexts()).join('|') === "Reply in thread|Copy text|Open Atlas's chat", (await page.locator('.pg-msg-row').allInnerTexts()).join('|'));
  await app.shot(page, 'result-7-long-press');
  await page.locator(id('pg-msg-reply')).tap();
  await page.locator(id('threads-thread-panel')).waitFor();
  check("the menu's Reply focuses the thread's box", (await focused(page)) === 'threads-composer');
  await settle();
  await back(page, 'thread');
  await settle();
  await old.tap({ position: { x: 150, y: 14 } });
  await page.locator(id('threads-thread-panel')).waitFor();
  check('a press opens it, no box focused', (await focused(page)) === '');
  await settle();
  await back(page, 'thread');
  await settle();

  console.log('\n· writing in a channel (6)');
  await page.locator(`${id('threads-channel-composer')} .chat-cmp-input`).tap();
  await page.keyboard.type('@sco');
  const row = page.locator('.chat-cmp-mention-row', { hasText: 'Scout' }).first();
  await row.waitFor();
  await row.tap();
  await page.keyboard.type('look at this');
  await sleep(200);
  await page.locator(`${id('threads-channel-composer')} .chat-cmp-send`).tap();
  await sleep(1200);
  said = await page.evaluate(() => window.__said.at(-1));
  check('it lands in that channel, handed to the agent', said?.channel === 'pulse' && said.mentions?.[0]?.target === 'member:acme-storefront/scout', JSON.stringify(said));
  const mine = page.locator(id('threads-post'), { hasText: 'look at this' });
  check('his row says where it went', (await mine.count()) === 1 && (await mine.locator(id('threads-owner-sent')).count()) === 1, await mine.innerText().catch(() => 'none'));
  await page.evaluate(() => document.activeElement?.blur());
  await f.drag(6, 420, 300);
  await sleep(700);
  check('back on the home', (await front(page, 'home')) && (await page.locator('.th-layer--place').count()) === 0);

  console.log('\n· Sent, Unreads, an agent (3, 7b, 14)');
  check('the Sent tile counts the ones on it', /1 on it/.test(await page.locator(id('threads-tile-sent')).innerText()), await page.locator(id('threads-tile-sent')).innerText());
  await page.locator(id('threads-tile-sent')).tap();
  await settle();
  check('Sent lists his messages, each with where it went', (await page.locator(id('threads-post')).count()) === 2 && (await page.locator(id('threads-owner-sent')).count()) === 2);
  await page.locator(id('pg-tab-threads')).tap();
  await settle();
  check('the Threads tab returns home from a place', await front(page, 'home'));
  await page.locator(id('threads-tile-unreads')).tap();
  await sleep(2500);
  const n = await page.locator(id('threads-post')).count();
  check('Unreads keeps what it showed after it went read', n >= 4, n);
  check('Unreads has no box', (await page.locator(`.th-layer--place ${id('threads-channel-composer')}`).count()) === 0 && (await page.locator(id('threads-feed-note')).count()) === 0);
  await app.shot(page, 'result-4-unreads');
  const digest = page.locator(id('threads-post'), { hasText: 'Nightly digest: 12' });
  await digest.evaluate((e) => e.scrollIntoView({ block: 'center' }));
  await sleep(300);
  await digest.tap({ position: { x: 150, y: 14 } });
  await page.locator(id('threads-thread-panel')).waitFor();
  await settle();
  await send(page, 'threads-composer', 'From Unreads');
  await back(page, 'thread');
  await sleep(900);
  check('the answered row stays and shows the reply', /1 reply/.test(await digest.innerText()), (await digest.innerText()).slice(-60));
  await back(page, 'place');
  await settle();
  await page.locator(id('threads-dm-member:scout@orchard')).tap();
  await page.locator(id('threads-chat')).waitFor();
  await settle();
  check('an agent opens as flat rows with "replied to"', (await page.locator(id('threads-chat-reply')).count()) === 1 && /replied to/.test(await page.locator(id('threads-chat-reply')).innerText()));
  await fits(page, 'agent');
  await app.shot(page, 'result-6-agent');
  await page.locator(id('threads-chat-reply')).tap();
  await page.locator(id('threads-thread-panel')).waitFor();
  check('a press on an inline reply opens its post', /check step 4 again/.test(await page.locator(id('threads-thread-post')).innerText()));
  await settle();
  await back(page, 'thread');
  await settle();
  await page.locator(id('threads-chat-open')).tap();
  check("the header's button opens the agent's own chat", (await page.evaluate(() => location.hash)) === '#chat/orchard/member/scout');
  await page.locator(id('pg-tab-threads')).tap();
  await settle();
  check('the Threads tab returns home from an agent', await front(page, 'home'));
  await page.context().close();
}

async function homeControls() {
  const page = await ready(Q, { scheme: 'light' });
  await page.locator(id('threads-section-dms')).waitFor();
  await settle();
  await app.shot(page, 'result-5-light-home');
  console.log('\n· the search, the controls (9, 14)');
  const search = page.locator(id('threads-search'));
  await search.tap();
  await search.fill('kaldı');
  await sleep(250);
  check('the field keeps the focus while the header gives way', await search.evaluate((e) => e === document.activeElement) && (await page.locator('.th-layer--home .pg-nav-header').count()) === 0);
  const first = page.locator(id('threads-result')).first();
  check('"kaldı" finds the old post, its word in the line', /1 post/.test(await page.locator(id('threads-search-count')).innerText()) && (await first.locator('.th-result-b .pg-hit').innerText()) === 'kaldı');
  await fits(page, 'search');
  await app.shot(page, 'result-6-search-light');
  for (const w of ['İstanbul', 'istanbul', 'IŞIK', 'ışık']) { await search.fill(w); await sleep(120); check(`"${w}" finds it`, /İstanbul deposu/.test(await page.locator(id('threads-result')).allInnerTexts().then((l) => l.join()))); }
  await search.fill('puls');
  await sleep(120);
  check('a channel is found too', (await page.locator(`${id('threads-search-results')} ${id('threads-channel-pulse')}`).count()) === 1);
  await search.fill('zzzz');
  await sleep(120);
  check('no match says so', (await page.locator(id('threads-search-none')).count()) === 1);
  await search.fill('kaldı');
  await sleep(120);
  await first.tap();
  await page.locator(id('threads-thread-panel')).waitFor();
  check('a result opens its thread', /İstanbul deposu/.test(await page.locator(id('threads-thread-post')).innerText()));
  await settle();
  await back(page, 'thread');
  await settle();
  check('back to the results', (await search.inputValue()) === 'kaldı');
  await page.locator(id('threads-search-close')).tap();
  await sleep(200);
  check('X brings the home back', (await page.locator(id('threads-tile-all')).count()) === 1 && (await page.locator('.th-layer--home .pg-nav-header').count()) === 1);
  await page.locator(id('threads-compose')).tap();
  check('the pencil opens All posts with its box focused', (await page.locator(id('threads-place')).getAttribute('data-place')) === 'all' && (await focused(page)) === 'threads-channel-composer', await focused(page));
  await settle();
  await page.evaluate(() => { document.activeElement?.blur(); window.__open({ kind: 'unread' }); });
  await settle();
  check("a widget's Unreads opens Unreads", (await page.locator(id('threads-place')).getAttribute('data-place')) === 'unreads');
  await page.evaluate(() => window.__open({ kind: 'post', ref: 'orchard:p-release' }));
  await page.locator(id('threads-thread-post')).waitFor();
  await settle();
  check("a widget's post opens its thread over the home", /Release 0\.9/.test(await page.locator(id('threads-thread-post')).innerText()) && (await page.locator('.th-layer--place').count()) === 0);
  await back(page, 'thread');
  await settle();
  check('…and back is the home', await front(page, 'home'));
  await page.locator(id('threads-add-channel')).tap();
  await page.locator(id('threads-create-name')).fill('launch');
  await sleep(200);
  await page.locator(id('threads-create-submit')).tap();
  await settle();
  check('+ makes a channel and lands in it', (await page.locator(id('threads-place')).getAttribute('data-place').catch(() => '')) === 'channel:launch');
  await page.locator(id('pg-tab-threads')).tap();
  await settle();
  await page.locator(`${id('threads-section-channels')} .th-hsec-b`).tap();
  check('a section folds', (await page.locator(id('threads-channel-growth')).count()) === 0);
  await page.reload();
  await page.locator(id('threads-section-dms')).waitFor({ timeout: 30_000 });
  check('…and is still folded after a reload', (await page.locator(id('threads-channel-growth')).count()) === 0);
  await page.context().close();
}

/** The questions that wait on him (soru-1, soru-2): plain rows on the home, answered in the post. */
async function questions(scheme) {
  const page = await ready(Q, { scheme });
  await page.locator(id('threads-section-dms')).waitFor();
  await settle();
  console.log(`\n· the questions that wait on him, ${scheme}`);
  const sec = page.locator(id('threads-section-asks'));
  const rows = page.locator(id('threads-ask'));
  const bar = page.locator(id('threads-ask-bar'));
  const input = page.locator(`${id('threads-composer')} .chat-cmp-input`);
  const open = async (i) => { await rows.nth(i).tap(); await page.locator(id('threads-thread-post')).waitFor(); await settle(); };
  const home = async () => { await back(page, 'thread'); await settle(); };
  const texts = await rows.allInnerTexts();
  check('two waiting: two rows, the newest first', texts.length === 2 && /9\.99/.test(texts[0]) && /10% of new users/.test(texts[1]), texts.join(' | '));
  check('…each says who, where and when', /#growth\s+· \d/.test(texts[0]) && /#design\s+· /.test(texts[1]));
  check('the section says how many, first under the tiles, with no button in it', /Needs your yes\s*2/.test(await sec.innerText()) && (await page.evaluate(() => document.querySelector('.th-tiles').nextElementSibling.getAttribute('data-testid'))) === 'threads-section-asks' && (await page.locator('.th-home .pg-filter-chip').count()) === 0);
  await fits(page, 'home with questions');
  await app.shot(page, `result-soru-1-home-${scheme}`);

  await open(1);
  check('a post that did not say what Yes and No bring draws no such lines', (await page.locator(id('threads-means')).count()) === 0 && (await bar.count()) === 1);
  await app.shot(page, `result-soru-5-no-meanings-${scheme}`);
  await home();
  await open(0);
  check('a press opens the post: its words, what Yes and No bring, the two answers', /ran 14 days/.test(await page.locator(id('threads-thread-post')).innerText()) && (await page.locator(`${id('threads-means')} dd`).allInnerTexts()).join('|') === '9.99 goes live in both markets.|the price goes back tomorrow at 09:00.' && (await bar.locator('button').allInnerTexts()).join('|') === 'Yes|No');
  const lines = await page.evaluate(() => [...document.querySelectorAll('.th-means > div')].map((row) => {
    const top = (el) => { const r = document.createRange(); r.selectNodeContents(el); return r.getClientRects()[0].top; };
    const one = [...row.querySelectorAll('div')].filter((d) => parseFloat(getComputedStyle(d).borderBottomWidth) > 0 || parseFloat(getComputedStyle(d).paddingTop) > 0).length;
    return { inner: one, off: Math.abs(top(row.querySelector('dt')) - top(row.querySelector('dd p'))), high: Math.round(row.getBoundingClientRect().height) };
  }));
  check('…each on one row, level with its Yes or No, one hairline under it', lines.length === 2 && lines.every((l) => l.inner === 0 && l.off < 2 && l.high <= 72), JSON.stringify(lines));
  check('…those lines are not said twice', !/Yes:|No:/.test(await page.locator(id('threads-thread-post')).innerText()));
  check('the box asks for his own answer', /Or write your own answer/.test(await input.getAttribute('placeholder') ?? ''), await input.getAttribute('placeholder'));
  const ground = await page.locator(id('threads-thread-post')).evaluate((e) => { const c = getComputedStyle(e); return `${e.dataset.priority} ${c.backgroundColor} ${c.boxShadow}`; });
  check('a Priority question lies flat: no orange ground, no orange edge', ground === 'true rgba(0, 0, 0, 0) none', ground);
  const file = page.locator(`${id('threads-thread-post')} ${id('answer-file-page')}`);
  const tall = Math.round((await file.boundingBox())?.height ?? 0);
  check('its page is one row that names it, with no preview box', /price-test\.html\s+Report/.test(await file.innerText()) && tall >= 44 && tall <= 72 && (await page.locator(`${id('threads-thread-post')} ${id('chat-present-preview')}`).count()) === 0, `${tall}`);
  await fits(page, 'a question');
  await app.shot(page, `result-soru-2-post-${scheme}`);

  await file.tap();
  const close = page.locator('.chat-slideover-close');
  check('…and a press opens the page', await close.waitFor({ timeout: 9000 }).then(() => true, () => false));
  await close.tap();
  await close.waitFor({ state: 'detached', timeout: 4000 });
  await settle();

  await page.evaluate(() => { window.__failSay = true; });
  await bar.locator(id('threads-ask-yes')).tap();
  const kept = page.locator(`${id('threads-composer')} ${id('pending-voice')}`);
  await kept.waitFor({ timeout: 9000 });
  check('a Yes that did not go says why, and the two answers stay', /didn't send/.test(await kept.innerText()) && (await bar.locator(id('threads-ask-no')).isEnabled()));
  await app.shot(page, `result-soru-4-not-sent-${scheme}`);
  await home();
  check('…its row stays on the home', (await rows.count()) === 2);
  await open(0);
  await bar.locator(id('threads-ask-no')).tap();
  await kept.nth(1).waitFor({ timeout: 9000 });
  check('…a No pressed after it stands beside it, the Yes does not vanish', (await page.locator(`${id('threads-composer')} ${id('held-words')}`).allInnerTexts()).map((x) => x.trim()).join('|') === 'Yes|No', await kept.allInnerTexts().then((l) => l.join(' | ')));
  await kept.nth(1).locator(id('pending-voice-remove')).tap();
  await kept.nth(1).waitFor({ state: 'detached' });
  await page.evaluate(() => { window.__failSay = false; window.__sayHeld = ['Yes']; });
  await input.fill('A draft of mine');
  await bar.locator(id('threads-ask-yes')).tap();
  await sleep(200);
  check('on its way: neither answer can be pressed again', (await bar.locator('button:disabled').count()) === 2 && (await kept.count()) === 0);
  await page.evaluate(() => { window.__sayHeld = []; });
  await bar.waitFor({ state: 'detached', timeout: 9000 });
  await page.locator(id('threads-thread-owner')).waitFor({ timeout: 9000 });
  const said = await page.evaluate(() => window.__said);
  check('one Yes went, under that post, as a job', said.length === 1 && said[0].ref === 'orchard:p-price' && said[0].text === 'Yes' && said[0].intent === 'job' && !!said[0].sayId, JSON.stringify(said));
  check('…what he was writing is still in the box', (await input.inputValue()) === 'A draft of mine');
  await input.fill('');
  check('…his answer stands under the post with where it went, the box is the plain one', (await page.locator(id('threads-handed-line')).count()) === 1 && /^Reply/.test(await input.getAttribute('placeholder') ?? ''));
  await page.evaluate(() => document.activeElement?.blur());
  await sleep(300);
  const slid = await page.evaluate(() => [...document.querySelectorAll('.pg-home, .threads-window, .th-layer')].filter((e) => e.scrollTop !== 0).map((e) => `${e.className} ${e.scrollTop}`));
  check('…and the screen stands where it stood', slid.length === 0, slid.join(' | '));
  await app.shot(page, `result-soru-3-answered-${scheme}`);
  await home();
  check('…and its row left the home', (await rows.count()) === 1 && /10% of new users/.test(await rows.innerText()));

  await open(0);
  await send(page, 'threads-composer', 'Only 5%, and tell me on Friday');
  check('his own words close a question too', await bar.waitFor({ state: 'detached', timeout: 9000 }).then(() => true, () => false) && (await page.evaluate(() => window.__said.at(-1)))?.ref === 'orchard:p-onboard');
  await home();
  check('nothing waits: no section', (await sec.count()) === 0);
  await page.reload();
  await page.locator(id('threads-section-dms')).waitFor({ timeout: 20_000 });
  await page.context().close();
}

/** An answer nobody heard back about (a lost answer, no signal) is never taken twice, and says so. */
async function lostAnswer() {
  const page = await ready(Q);
  await page.locator(id('threads-section-dms')).waitFor();
  await settle();
  console.log('\n· an answer that was not heard of');
  const bar = page.locator(id('threads-ask-bar'));
  const yes = bar.locator(id('threads-ask-yes'));
  const kept = page.locator(`${id('threads-composer')} ${id('pending-voice')}`);
  const count = () => page.evaluate(() => ({ taken: window.__said.length, ids: [...(window.__sayIds ?? [])] }));
  await page.locator(id('threads-ask')).nth(0).tap();
  await bar.waitFor();
  await settle();
  await page.evaluate(() => { window.__failSay = true; });
  await page.context().setOffline(true);
  await yes.tap();
  check('no signal: it says so at once, and Yes can be pressed again', await kept.waitFor({ timeout: 4000 }).then(() => true, () => false) && /didn't send/.test(await kept.innerText()) && (await yes.isEnabled()));
  await page.context().setOffline(false);
  await page.evaluate(() => { window.__failSay = false; window.__loseSay = true; window.__feedDown = true; });
  await yes.tap();
  await page.waitForFunction(() => (window.__sayIds ?? []).length === 1, null, { timeout: 9000 }).catch(() => {});
  await kept.waitFor({ timeout: 9000 });
  check('taken, but the answer was lost: it still waits, once', (await kept.count()) === 1 && (await count()).taken === 1, JSON.stringify(await count()));
  await page.evaluate(() => { window.__loseSay = false; });
  await yes.tap();
  await bar.waitFor({ state: 'detached', timeout: 9000 });
  const end = await count();
  check('Yes pressed again is the same message: taken once, one id', end.taken === 1 && end.ids.length === 2 && new Set(end.ids).size === 1, JSON.stringify(end));
  check('…and nothing is left above the box', (await kept.count()) === 0);
  await page.evaluate(() => { window.__feedDown = false; });
  await page.context().close();
}

/** Review round 1: a visit ends when he leaves, a send outlives its box, words stay with their post. */
async function sendsAndVisits() {
  const page = await ready(Q);
  await page.locator(id('threads-section-dms')).waitFor();
  await settle();
  console.log('\n· a second visit, a send that fails after he left, a newer post while he writes');
  await page.locator(id('threads-tile-unreads')).tap();
  await sleep(2500);
  const first = await page.locator(id('threads-post')).count();
  await back(page, 'place');
  await settle();
  const left = await tabCount(page);
  await page.locator(id('threads-tile-unreads')).tap();
  await page.locator(id('threads-place')).waitFor();
  const second = await page.locator(id('threads-post')).count();
  check('Unreads opened again lists only what is unread', left < first && second === left && (left > 0 || (await page.locator(id('threads-feed-empty')).count()) === 1), `${first} -> ${second}, unread ${left}`);
  await back(page, 'place');
  await settle();

  await page.locator(id('threads-channel-support')).tap();
  await settle();
  await page.evaluate(() => { window.__failSay = true; window.__sayDelay = 900; });
  const box = page.locator(id('threads-channel-composer'));
  await box.locator('.chat-cmp-input').fill('Do not lose me');
  await sleep(150);
  await box.locator('.chat-cmp-send').tap();
  await back(page, 'place');
  const lost = page.locator(id('threads-unsent'));
  check('a send that failed after he left is said on the home', await lost.waitFor({ timeout: 4000 }).then(() => true, () => false) && /#support/.test(await lost.innerText()));
  await fits(page, 'the notice');
  await app.shot(page, 'result-8-unsent');
  await page.locator(id('threads-unsent-open')).tap();
  await settle();
  const kept = box.locator(id('pending-voice'));
  check('Open brings the box, the message above it with the reason', /Do not lose me/.test(await kept.innerText()) && /didn't send/.test(await kept.innerText()) && (await lost.count()) === 0);
  await page.evaluate(() => { window.__failSay = false; window.__sayDelay = 0; });
  await kept.locator(id('pending-voice-retry')).tap();
  await sleep(500);
  check('Try again sends it, and it is gone from the box', (await kept.count()) === 0 && (await page.evaluate(() => window.__said.at(-1)))?.text === 'Do not lose me');
  await page.locator(id('pg-tab-threads')).tap();
  await settle();

  await page.locator('[data-testid^="threads-dm-member:atlas"]').tap();
  await page.locator(id('threads-chat')).waitFor();
  await settle();
  await page.evaluate(() => { window.__sayDelay = 1200; });
  await send(page, 'threads-chat-composer', 'First words');
  const dm = page.locator(id('threads-chat-composer'));
  await dm.locator('.chat-cmp-input').fill('Words for the first post');
  await page.evaluate(() => window.__addAtlas());
  await page.locator(id('threads-chat-post'), { hasText: 'A newer question' }).waitFor({ timeout: 6000 });
  const says = page.locator(id('threads-chat-answering'));
  check('a newer post came: the box says which post it answers', /Only for you/.test(await says.innerText().catch(() => '')));
  await app.shot(page, 'result-9-answering');
  await page.evaluate(() => { window.__sayDelay = 0; });
  await dm.locator('.chat-cmp-send').tap();
  await sleep(600);
  let said = await page.evaluate(() => window.__said.at(-1));
  check('his words went under the post they were written for', said?.ref === 'orchard:p-dm' && said.text === 'Words for the first post', JSON.stringify(said));
  check('the empty box moves on to the newest post, and says so', /A newer question/.test(await says.innerText().catch(() => '')));
  await send(page, 'threads-chat-composer', 'And the new one');
  said = await page.evaluate(() => window.__said.at(-1));
  check('the next words go there', said?.ref === 'orchard:p-atlas-late', JSON.stringify(said));
  await page.context().close();
}

/** Atlas's conversation with a send on its way; the newer post comes in when that send lands
 *  (`newer`), at the moment the case picks, never by the clock. */
async function dmWithNewer(held = []) {
  const page = await ready(Q);
  await page.locator('[data-testid^="threads-dm-member:atlas"]').tap();
  await page.locator(id('threads-chat')).waitFor();
  await settle();
  await page.evaluate((h) => { window.__sayHeld = ['First words', ...h]; }, held);
  await send(page, 'threads-chat-composer', 'First words');
  return { page, dm: page.locator(id('threads-chat-composer')), says: page.locator(id('threads-chat-answering')),
    newer: async () => {
      await page.evaluate(() => { window.__addAtlas(); window.__sayHeld = window.__sayHeld.filter((x) => x !== 'First words'); });
      await page.locator(id('threads-chat-post'), { hasText: 'A newer question' }).waitFor({ timeout: 9000 });
    } };
}
const lineOf = (says) => says.innerText().catch(() => '');
const FIRST = /Only for you/;
const NEWER = /A newer question/;
const lastSaid = (page) => page.evaluate(() => window.__said.at(-1));

/** Holds the mic, or lets it go (a pointer that started on it). */
async function mic(page, dm, type) {
  const b = await dm.locator('.chat-cmp-mic').first().boundingBox();
  await page.evaluate(([s, t, x, y]) => document.querySelector(s)?.dispatchEvent(new PointerEvent(t, { bubbles: true, cancelable: true, pointerId: 7, pointerType: 'touch', isPrimary: true, clientX: x, clientY: y, buttons: t === 'pointerup' ? 0 : 1 })),
    [`${id('threads-chat-composer')} .chat-cmp-mic`, type, (b?.x ?? 0) + (b?.width ?? 0) / 2, (b?.y ?? 0) + (b?.height ?? 0) / 2]);
}

/** A voice note is on its way and he writes a second answer meanwhile; a newer post comes in. */
async function speaksThenWrites() {
  const it = await dmWithNewer();
  const { page, dm } = it;
  await page.evaluate(() => { window.__voiceWords = 'Spoken to the first'; window.__wordsHeld = true; });
  await mic(page, dm, 'pointerdown');
  await page.locator(id('pg-rec')).waitFor({ timeout: 5000 });
  await sleep(900);
  await mic(page, dm, 'pointerup');
  await dm.locator(id('pending-voice')).waitFor({ timeout: 9000 });
  await dm.locator('.chat-cmp-input').fill('Yes to the first');
  await it.newer();
  return it;
}

async function boxKeepsItsPost() {
  console.log('\n· his answer stays with the post he began it under');
  await whole([
    (async () => {
      const { page, dm, says, newer } = await dmWithNewer(['Yes to the first']);
      check('the box says which post it writes to, before anything newer', FIRST.test(await lineOf(says)));
      await send(page, 'threads-chat-composer', 'Yes to the first');
      await newer();
      await page.evaluate(() => { window.__failSay = true; window.__sayHeld = []; });
      const kept = dm.locator(id('pending-voice'));
      await kept.waitFor({ timeout: 9000 });
      await sleep(200);
      check('a send failed on screen: it waits above the box and names its post', /Yes to the first/.test(await kept.innerText()) && FIRST.test(await kept.innerText()) && (await dm.locator('.chat-cmp-input').inputValue()) === '');
      check('…the empty box moves on and says so', NEWER.test(await lineOf(says)), await lineOf(says));
      await app.shot(page, 'result-12-not-sent');
      await page.evaluate(() => { window.__failSay = false; });
      await kept.locator(id('pending-voice-retry')).tap();
      await sleep(700);
      const said = await lastSaid(page);
      check('sent again it goes under the post it was written for', said?.ref === 'orchard:p-dm' && said.text === 'Yes to the first', JSON.stringify(said));
      check('…and nothing is left of it', (await kept.count()) === 0);
      await page.context().close();
    })(),
    (async () => {
      const { page, dm, says, newer } = await dmWithNewer();
      await page.evaluate(() => { window.__voiceWords = 'Spoken to the first'; });
      await mic(page, dm, 'pointerdown');
      await page.locator(id('pg-rec')).waitFor({ timeout: 5000 });
      await newer();
      await sleep(400);
      check('a newer post while he speaks: the box says which post it answers', FIRST.test(await lineOf(says)));
      await mic(page, dm, 'pointerup');
      await page.waitForFunction(() => window.__said.some((s) => /Spoken to the first/.test(s.text)), null, { timeout: 15_000 }).catch(() => {});
      const said = await lastSaid(page);
      check('his spoken words went under the post he spoke to', said?.ref === 'orchard:p-dm' && /Spoken to the first/.test(said.text), JSON.stringify(said));
      await page.context().close();
    })(),
    (async () => {
      const { page, dm, says } = await speaksThenWrites();
      await page.evaluate(() => { window.__wordsHeld = false; });
      await page.waitForFunction(() => window.__said.some((s) => /Spoken to the first/.test(s.text)), null, { timeout: 15_000 }).catch(() => {});
      await sleep(900);
      const spoken = await lastSaid(page);
      check('he wrote while his voice note went: the note went under its post', spoken?.ref === 'orchard:p-dm' && spoken.text === 'Spoken to the first', JSON.stringify(spoken));
      check('…his draft is untouched and still says its post', (await dm.locator('.chat-cmp-input').inputValue()) === 'Yes to the first' && FIRST.test(await lineOf(says)), await lineOf(says));
      await app.shot(page, 'result-10-voice-and-draft');
      await dm.locator('.chat-cmp-send').tap();
      await sleep(700);
      const said = await lastSaid(page);
      check('…and it goes under the post its first letter was written for', said?.ref === 'orchard:p-dm' && said.text === 'Yes to the first', JSON.stringify(said));
      check('…then the empty box moves on and says so', NEWER.test(await lineOf(says)), await lineOf(says));
      await page.context().close();
    })(),
    (async () => {
      const { page, dm, says } = await speaksThenWrites();
      await page.evaluate(() => { window.__failSay = true; window.__wordsHeld = false; });
      const kept = dm.locator(`${id('pending-voice')}[data-status="failed"]`);
      const waits = await kept.waitFor({ timeout: 15_000 }).then(() => true, () => false);
      check('the note did not go: it waits above the box with its words', waits && /Spoken to the first/.test(await kept.innerText()));
      check('…his draft is untouched and still says its post', (await dm.locator('.chat-cmp-input').inputValue()) === 'Yes to the first' && FIRST.test(await lineOf(says)), await dm.locator('.chat-cmp-input').inputValue());
      await app.shot(page, 'result-11-voice-failed');
      await fits(page, 'a kept voice note');
      await page.evaluate(() => { window.__failSay = false; });
      await dm.locator('.chat-cmp-send').tap();
      await sleep(700);
      const said = await lastSaid(page);
      check('…the draft goes alone, under its post', said?.ref === 'orchard:p-dm' && said.text === 'Yes to the first', JSON.stringify(said));
      if (waits) await kept.locator(id('pending-voice-retry')).tap();
      await sleep(700);
      const again = await lastSaid(page);
      check('…Try again sends the note under the post it was spoken to', again?.ref === 'orchard:p-dm' && again.text === 'Spoken to the first' && (await kept.count()) === 0, JSON.stringify(again));
      await page.context().close();
    })(),
    survivesReload(),
    neverComesBack(),
    longNotSent(),
    agentGone(),
  ]);
}

/** A message that did not go: he leaves the conversation, the window reloads, it is still there. */
async function survivesReload() {
  const page = await ready(Q);
  const atlas = page.locator('[data-testid^="threads-dm-member:atlas"]');
  await atlas.tap();
  await page.locator(id('threads-chat')).waitFor();
  await settle();
  await page.evaluate(() => { window.__failSay = true; });
  await send(page, 'threads-chat-composer', 'Do not lose this one');
  await sleep(600);
  await back(page, 'place');
  await page.reload();
  const lost = page.locator(id('threads-unsent'));
  check('it did not go, he left, the window reloaded: the home says so', await lost.waitFor({ timeout: 20_000 }).then(() => true, () => false));
  await atlas.tap();
  const kept = page.locator(id('pending-voice'));
  const there = await kept.waitFor({ timeout: 5000 }).then(() => true, () => false);
  check('…the message waits above its box, whole', there && /Do not lose this one/.test(await kept.innerText()));
  if (there) await kept.locator(id('pending-voice-retry')).tap();
  await sleep(700);
  const said = await lastSaid(page);
  check('…Try again sends it under its post, with an id', said?.ref === 'orchard:p-dm' && said.text === 'Do not lose this one' && !!said.sayId, JSON.stringify(said));
  await page.reload();
  await page.locator(id('threads-section-dms')).waitFor({ timeout: 20_000 });
  await sleep(500);
  check('…sent, nothing of it is left after another reload', (await lost.count()) === 0);
  await page.context().close();
}

/** An agent that writes in two projects: what he sent to it never comes back into the box. */
async function neverComesBack() {
  const page = await ready(Q);
  const add = (n, project) => page.evaluate(([a, b]) => window.__addCoach(a, b), [n, project]);
  const cmp = page.locator(id('threads-chat-composer'));
  const says = page.locator(id('threads-chat-answering'));
  const open = async (who) => { await page.locator(`[data-testid^="threads-dm-${who}"]`).first().tap(); await page.locator(id('threads-chat')).waitFor(); await settle(); };
  // A send anywhere reads the feed again, and Coach's new post comes in with it.
  const refresh = async () => { await open('member:atlas'); await send(page, 'threads-chat-composer', 'Hello'); await sleep(600); await back(page, 'place'); await settle(); };
  await add(1, 'orchard');
  await refresh();
  await open('global:coach');
  await add(2, 'harbor');
  await send(page, 'threads-chat-composer', 'Hello Coach');
  await page.waitForFunction((s) => /Coach post 2/.test(document.querySelector(s)?.textContent ?? ''), id('threads-chat-answering'), { timeout: 9000 }).catch(() => {});
  await cmp.locator('.chat-cmp-input').fill('Do it tomorrow');
  await sleep(300);
  await back(page, 'place');
  await settle();
  await open('global:coach');
  check('two projects: his draft is there when he comes back', (await cmp.locator('.chat-cmp-input').inputValue()) === 'Do it tomorrow' && /Coach post 2/.test(await lineOf(says)));
  await cmp.locator('.chat-cmp-send').tap();
  await sleep(700);
  await back(page, 'place');
  await add(3, 'orchard');
  await refresh();
  await open('global:coach');
  const box = await cmp.locator('.chat-cmp-input').inputValue();
  check('…sent, it never comes back, under a post of the other project', box === '' && /Coach post 3/.test(await lineOf(says)), box);
  check('…and it went once', (await page.evaluate(() => window.__said.filter((s) => s.text === 'Do it tomorrow').length)) === 1);
  await page.context().close();
}

/** On screen with no scroll: inside its list and the window, and nothing drawn over it. */
const inSight = (loc) => loc.evaluate((el) => {
  const r = el.getBoundingClientRect();
  const list = el.closest('.th-pending')?.getBoundingClientRect() ?? { top: 0, bottom: innerHeight };
  const over = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  return r.height > 0 && r.top >= Math.max(0, list.top) - 1 && r.bottom <= Math.min(innerHeight, list.bottom) + 1 && !!over && (el.contains(over) || over.contains(el));
}).catch(() => false);
const LONG = 'A full sentence he wrote with some care. '.repeat(18).slice(0, 700).trim();

/** A long message that did not go, then more: the reason and Try again are in sight, whatever the length. */
async function longNotSent() {
  const page = await ready(Q);
  await page.locator('[data-testid^="threads-dm-member:atlas"]').tap();
  await page.locator(id('threads-chat')).waitFor();
  await settle();
  await page.evaluate(() => { window.__failSay = true; });
  const rows = page.locator(id('pending-voice'));
  const seen = async (row) => (await inSight(row.locator(id('pending-voice-note')))) && (await inSight(row.locator(id('pending-voice-retry'))));
  await send(page, 'threads-chat-composer', LONG);
  await rows.first().waitFor({ timeout: 9000 });
  await sleep(300);
  check('700 characters did not go: the reason and Try again are in sight', await seen(rows.first()));
  await app.shot(page, 'result-13-long-not-sent');
  await send(page, 'threads-chat-composer', 'And a short one');
  await sleep(500);
  check('a second one fails after it: its reason and Try again are in sight', (await rows.count()) === 2 && (await seen(rows.nth(1))));
  check('…and the first one\'s still are', await seen(rows.first()));
  await app.shot(page, 'result-14-two-not-sent');
  await send(page, 'threads-chat-composer', LONG);
  await sleep(500);
  check('a third, long: the newest is the one in sight', (await rows.count()) === 3 && (await seen(rows.nth(2))));
  await fits(page, 'three that did not go');
  const fold = rows.nth(2).locator(id('held-fold'));
  const short = await fold.evaluate((e) => e.clientHeight).catch(() => 0);
  await fold.tap({ timeout: 3000 }).catch(() => {});
  await sleep(200);
  const whole_ = await fold.evaluate((e) => [e.clientHeight, e.scrollHeight]).catch(() => [0, 1]);
  check('a press on the words opens them whole', short > 0 && whole_[0] > short * 2 && whole_[1] <= whole_[0] + 1, `${short} -> ${whole_}`);
  await page.evaluate(() => { window.__failSay = false; });
  for (let i = 0; i < 3; i++) { await rows.first().locator(id('pending-voice-retry')).tap({ timeout: 5000 }).catch(() => {}); await sleep(500); }
  check('Try again sends each, whole', (await rows.count()) === 0 && (await page.evaluate((l) => window.__said.filter((s) => s.text === l).length, LONG)) >= 2);
  await page.context().close();
}

/** The agent a failed message was for is not in the feed any more: the home's line can be closed. */
async function agentGone() {
  const page = await ready(Q);
  const lost = page.locator(id('threads-unsent'));
  await page.locator('[data-testid^="threads-dm-member:atlas"]').tap();
  await page.locator(id('threads-chat')).waitFor();
  await settle();
  await page.evaluate(() => { window.__failSay = true; });
  await send(page, 'threads-chat-composer', 'Words for one who left');
  await sleep(500);
  await page.addInitScript(() => { window.__gone = 'atlas'; });
  await page.reload();
  await lost.waitFor({ timeout: 20_000 });
  await page.locator(id('threads-section-dms')).waitFor();
  await settle();
  check('its agent has no row now', (await page.locator('[data-testid^="threads-dm-member:atlas"]').count()) === 0);
  check('the line does not cover the search', await inSight(page.locator(id('threads-search'))));
  check('it offers no Open that opens nothing, and shows his words', (await page.locator(id('threads-unsent-open')).count()) === 0 && /Words for one who left/.test(await lost.innerText()));
  await fits(page, 'the line, its agent gone');
  await app.shot(page, 'result-15-agent-gone');
  await page.locator(id('threads-unsent-close')).tap({ timeout: 3000 }).catch(() => {});
  await sleep(300);
  check('it can be closed', (await lost.count()) === 0);
  await page.reload();
  await page.locator(id('threads-section-dms')).waitFor({ timeout: 20_000 });
  await sleep(500);
  check('…and a reload does not bring it back', (await lost.count()) === 0);
  await page.context().close();
}

async function statesAndSizes() {
  console.log('\n· every state (1)');
  const cold = await ready(`${Q}&fail=cold`);
  check('a cold open draws skeleton rows and the channels', (await cold.locator(id('threads-skeleton')).count()) > 0 && (await cold.locator(id('threads-channel-growth')).waitFor().then(() => true, () => false)));
  await cold.context().close();
  const proj = await ready(`${Q}&fail=project`);
  check('a project that could not be read has its line', await proj.locator(id('threads-failed')).first().waitFor({ timeout: 8000 }).then(() => true, () => false));
  await proj.context().close();
  const bad = await ready(`${Q}&fail=feed`);
  const err = bad.locator(id('threads-feed-error'));
  check('a failed request has its line', await err.waitFor({ timeout: 20_000 }).then(() => true, () => false));
  check('…and the tiles claim nothing it did not say', !/today|on it|All read/.test((await bad.locator('.th-tile').allInnerTexts()).join()));
  await bad.evaluate(() => { window.__feedOk = true; });
  await bad.locator(id('threads-feed-error-retry')).tap();
  check('Retry mends it', await bad.locator(id('threads-dm-super@orchard')).waitFor({ timeout: 8000 }).then(() => true, () => false));
  await bad.context().close();
  const counts = await ready(`${Q}&fail=unread`);
  const chFailed = counts.locator(id('threads-channels-failed'));
  check('channels that could not load say so, never "no channels"', await chFailed.waitFor({ timeout: 20_000 }).then(() => true, () => false) && (await counts.locator(id('threads-channels-empty')).count()) === 0);
  await fits(counts, 'channels failed');
  await counts.evaluate(() => { window.__feedOk = true; });
  await counts.locator(id('threads-channels-retry')).tap();
  check('…and Retry brings them', await counts.locator(id('threads-channel-growth')).waitFor({ timeout: 8000 }).then(() => true, () => false));
  await counts.context().close();
  console.log('\n· 430 px, and the drawings\' light screens (13)');
  for (const [w, scheme] of [[430, 'dark'], [430, 'light'], [390, 'light']]) {
    const p = await ready(Q, { width: w, height: w === 430 ? 932 : 844, scheme });
    await p.locator(id('threads-section-dms')).waitFor();
    await fits(p, `home ${w} ${scheme}`);
    if (w === 430) await app.shot(p, `result-430-home-${scheme}`);
    await p.locator(id('threads-channel-design')).tap();
    await settle();
    await fits(p, `channel ${w} ${scheme}`);
    await app.shot(p, `result-${w}-channel-${scheme}`);
    await p.context().close();
  }
  console.log('\n· 300 full posts');
  const many = await ready(`${Q}&many=1`);
  await many.locator(id('threads-section-dms')).waitFor();
  await settle();
  const ms = await many.evaluate(async () => {
    const t0 = performance.now();
    document.querySelector('[data-testid="threads-tile-all"]').click();
    while (document.querySelectorAll('[data-testid="threads-post"]').length < 300) await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    return Math.round(performance.now() - t0);
  });
  check('All posts opens with 300 full posts within a second', ms < 1000, `${ms} ms`);
  await many.context().close();
}

try {
  if (macOnly) await macShots();
  else if (asksOnly) await whole([questions('dark'), questions('light'), lostAnswer()]);
  else if (notSentOnly) await whole([longNotSent(), agentGone()]);
  else if (durableOnly) await whole([survivesReload(), neverComesBack()]);
  else if (boxOnly) await whole([boxKeepsItsPost()]);
  // Independent walks, each in its own browser context.
  else {
    await whole([homeAndPlaces(), questions('dark'), questions('light'), lostAnswer(), homeControls(), sendsAndVisits(), boxKeepsItsPost(), statesAndSizes()]);
    await macShots();
    // The failed feed of `fail=feed` is a 500 the page logs itself.
    const real = app.errors.filter((e) => !/status of 500/.test(e));
    check('no console errors', real.length === 0, real.slice(0, 4).join(' | '));
  }
} finally {
  await app.done();
}
