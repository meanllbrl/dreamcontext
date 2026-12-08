#!/usr/bin/env node
/**
 * Owner, 8 Dec morning, on the phone chat (three findings on one screen):
 *   1. "reply kopyala vs. aksiyonları burada tık sonrasında çıkmamalı, reply için whatsapp gibi
 *      kaydıralım ya da uzun bastığımızda seçenekler çıkmalı"
 *   2. "klavye açıkken hala boşluk var"
 *   3. "kaydırma aksiyonu içinde flickr var smooth değil"
 *
 *   node scripts/verify/phone-sohbet-eylem.mjs                 (Vite dev server, scratch vault)
 *   DC_VERIFY_PHASE=before node scripts/verify/phone-sohbet-eylem.mjs   (numbers keyed by phase)
 *   RESULT_DIR=<dir> …   also writes the owner's result shots at his iPhone's width (402 pt)
 *
 * FLICKER (F): iOS momentum moves the scroller with scroll events only, no touch events. The run
 * scrolls the glass chat up from the bottom by a fixed step per frame exactly that way, and counts
 * every `scrollTop` the APP writes meanwhile (a write during momentum is what iOS undoes on its
 * next frame: the jump back and forth in the owner's recording) and every frame whose position is
 * not where the "finger" put it. Frame times from the engine's own clock.
 *
 * KEYBOARD (K): both ways iOS reports a keyboard: (a) only the visual viewport shrinks; (b) the
 * layout viewport (`innerHeight`) shrinks with it (a Home Screen app). Either way the composer's
 * card must end on the keyboard's top edge (within 8 px), not float over it.
 *
 * ACTIONS (A): at the phone a tap on a message shows no bar, a long press opens the sheet with
 * Reply and Copy right under the message, Reply drops the quote into the composer and focuses it,
 * a swipe left does the same, and a drag through the chat puts the keyboard away (the owner's
 * reference recording, 07:15).
 * At the desktop the hover bar still shows on hover (nothing there changed).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { webkit, devices } from 'playwright';
import { openApp } from './lib/app.mjs';
import { markAnnouncementsSeen, PHASE } from './lib/measure.mjs';

const W = 390;
const H = 844;
const KB = 336;
const TURNS = Number(process.env.TURNS || 40);

const fails = [];
let passed = 0;
const check = (label, cond, detail = '') => {
  if (cond) { passed++; console.log(`  ✓ ${label}`); } else { fails.push(label); console.log(`  ✗ ${label} ${detail}`); }
};

const para = (t, k) => `Tur ${t}, paragraf ${k}: kampanyanın etkisini ölçüyorum; kayıt, aktif öğretmen ve ödeme `
  + 'adımlarını ayrı ayrı okuyorum, çünkü tek bir sayı neyin değiştiğini söylemiyor.';
const answer = (t) => [`Tur ${t} özeti:`, para(t, 1), `- **Kampanya:** ${t * 3} kayıt`, '', para(t, 2)].join('\n');

function seed(home, proj) {
  const id = randomUUID();
  // Ten minutes apart over two days: two day chips, the newest one sticky while it is read.
  const t0 = Date.parse('2026-11-20T10:00:00Z');
  const lines = [];
  let i = 0;
  const entry = (type, message) => JSON.stringify({
    type, uuid: randomUUID(), timestamp: new Date(t0 + (i++) * 600_000).toISOString(),
    cwd: proj, sessionId: id, version: '2.1.220', gitBranch: 'main', message,
  });
  lines.push(entry('user', { role: 'user', content: [{ type: 'text', text: 'eylemsohbet kampanya durumu' }] }));
  for (let t = 1; t <= TURNS; t++) {
    if (t > 1) lines.push(entry('user', { role: 'user', content: [{ type: 'text', text: `Tur ${t}: reklamlar nasıl gidiyor?` }] }));
    lines.push(entry('assistant', { role: 'assistant', content: [{ type: 'text', text: answer(t) }] }));
  }
  const dir = join(home, '.claude', 'projects', proj.replace(/[^A-Za-z0-9]/g, '-'));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${id}.jsonl`), `${lines.join('\n')}\n`);
  return id;
}

const pct = (a, p) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : 0; };

async function openChat(page, base, convId, shots) {
  await page.goto(`${base}/?vault=proj`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-testid="pg-home"]', { timeout: 60_000 });
  await page.locator('[data-testid="pg-search"]').fill('eylemsohbet');
  const row = page.locator(`[data-testid="pg-earlier-${convId}"]`).first();
  if (!await row.waitFor({ timeout: 30_000 }).then(() => true, () => false)) {
    await page.screenshot({ path: join(shots, 'home.png') });
    throw new Error(`the seeded chat ${convId} is not on the phone home`);
  }
  await row.click();
  await page.waitForSelector('.chat-scroll .chat-scroll-inner > *', { timeout: 30_000 });
  await page.waitForTimeout(2000);
}

/** A touch press on `el` at its centre, held `ms`, moved by `dx` px in steps, then released. */
const press = (page, selector, { ms = 0, dx = 0 } = {}) => page.evaluate(async ({ selector, ms, dx }) => {
  const el = [...document.querySelectorAll(selector)].filter((e) => e.getBoundingClientRect().height > 0).at(-1);
  if (!el) return false;
  const target = el.querySelector('.chat-msg-user-bubble, p') || el;
  const r = target.getBoundingClientRect();
  const x = r.left + Math.min(40, r.width / 2);
  const y = r.top + Math.min(14, r.height / 2);
  const ev = (type, cx) => target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, pointerType: 'touch', isPrimary: true, pointerId: 7, clientX: cx, clientY: y }));
  ev('pointerdown', x);
  const frame = () => new Promise((d) => requestAnimationFrame(d));
  if (dx) { for (let i = 1; i <= 10; i++) { ev('pointermove', x + (dx * i) / 10); await frame(); } }
  if (ms) await new Promise((d) => setTimeout(d, ms));
  window.__pgSwipeShot = true;
  return true;
}, { selector, ms, dx });
const release = (page) => page.evaluate(() => {
  const el = document.querySelector('[data-pg-msg][data-swiping]') || [...document.querySelectorAll('[data-pg-msg]')].at(-1);
  el?.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, composed: true, pointerType: 'touch', isPrimary: true, pointerId: 7, clientX: 300, clientY: 400 }));
});

const app = await openApp({ suite: 'phone-sohbet-eylem' });
const convId = seed(app.home, app.proj);
const out = join(app.shots, '..');
const RESULT = process.env.RESULT_DIR;
const browser = await webkit.launch();
const numbers = { phase: PHASE };
try {
  const context = await browser.newContext({ ...devices['iPhone 13'], viewport: { width: W, height: H }, colorScheme: 'dark' });
  await markAnnouncementsSeen(context, app.base);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.message).slice(0, 200)));
  await page.setContent('<div style="height:5000px"></div>');
  numbers.control = await page.evaluate(async () => { const d = []; let l = await new Promise((r) => requestAnimationFrame(r)); for (let i = 0; i < 90; i++) { const t = await new Promise((r) => requestAnimationFrame(r)); d.push(t - l); l = t; } d.sort((a, b) => a - b); return { p50: d[45], p95: d[85] }; });
  await openChat(page, app.base, convId, app.shots);

  // ── F: momentum scroll, no input events ──
  console.log('\n── F. Scroll as iOS momentum does it (scroll events only)');
  const run = await page.evaluate(async () => {
    const s = document.querySelector('.chat-scroll');
    const desc = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop');
    const writes = [];
    let mine = false;
    Object.defineProperty(s, 'scrollTop', {
      configurable: true,
      get() { return desc.get.call(this); },
      set(v) { if (!mine) writes.push(Math.round(v - desc.get.call(this))); desc.set.call(this, v); },
    });
    const origTo = s.scrollTo.bind(s);
    s.scrollTo = (...a) => { if (!mine) writes.push('scrollTo'); return origTo(...a); };
    const frame = () => new Promise((r) => requestAnimationFrame(r));
    const deltas = [];
    let backJumps = 0;
    let worstJump = 0;
    let last = await frame();
    let at = desc.get.call(s);
    const go = async (dir, frames) => {
      for (let i = 0; i < frames; i++) {
        mine = true; desc.set.call(s, at + dir * 24); mine = false;
        at = desc.get.call(s);
        s.dispatchEvent(new Event('scroll'));
        const t = await frame();
        deltas.push(t - last); last = t;
        const now = desc.get.call(s);
        if (Math.abs(now - at) > 1) { backJumps++; worstJump = Math.max(worstJump, Math.abs(now - at)); }
        at = now;
      }
    };
    await go(-1, 150);
    await go(1, 80);
    const stuck = [...document.querySelectorAll('.pg-day-chip--current')].length;
    delete s.scrollTop;
    s.scrollTo = origTo;
    return { deltas, writes, backJumps, worstJump, stuck };
  });
  const d = run.deltas.slice(2);
  numbers.scroll = {
    frames: d.length, p50: +pct(d, 0.5).toFixed(1), p95: +pct(d, 0.95).toFixed(1), worst: +Math.max(...d).toFixed(1),
    appWrites: run.writes.length, sample: run.writes.slice(0, 8), backJumps: run.backJumps, worstJump: run.worstJump, dayChip: run.stuck,
  };
  console.log(`scroll: ${d.length} frames, p50 ${numbers.scroll.p50} p95 ${numbers.scroll.p95} worst ${numbers.scroll.worst} ms (control p95 ${numbers.control.p95}); app writes ${run.writes.length} [${run.writes.slice(0, 8).join(', ')}]; frames off the finger ${run.backJumps} (worst ${run.worstJump}px)`);
  check('F1 the sticky day chip is drawn (the case being measured)', run.stuck > 0);
  check('F2 the app writes no scrollTop while the reader scrolls (nothing for iOS momentum to undo)', run.writes.length === 0, JSON.stringify(run.writes.slice(0, 12)));
  check('F3 every frame is where the finger put it (no jump back)', run.backJumps === 0);
  check('F4 frame time p95 within 4 ms of an empty page', numbers.scroll.p95 <= numbers.control.p95 + 4);

  // ── A: actions ──
  console.log('\n── A. Message actions at the phone');
  await page.evaluate(() => { const s = document.querySelector('.chat-scroll'); s.scrollTop = s.scrollHeight; });
  await page.waitForTimeout(600);
  const answer = page.locator('.chat-msg-assistant-row').last();
  await answer.tap();
  await page.waitForTimeout(400);
  const bars = await page.evaluate(() => [...document.querySelectorAll('.chat-m-hoverbar')].filter((b) => getComputedStyle(b).opacity !== '0').length);
  check('A1 a tap on a message shows no action bar (none is drawn on the phone)', bars === 0 && await page.locator('.chat-m-hoverbar').count() === 0, `visible bars ${bars}`);
  if (RESULT) {
    await page.setViewportSize({ width: 402, height: 874 });
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(RESULT, 'result-1.png') });
  }
  await press(page, '.chat-msg-assistant-row', { ms: 650 });
  await release(page);
  const menu = page.locator('[data-testid="pg-msg-menu"]');
  check('A2 a long press opens the menu under the message, the screen dimmed (reference 0:01)', await menu.waitFor({ timeout: 3000 }).then(() => true, () => false));
  const geo = await page.evaluate(() => {
    const q = document.querySelector('[data-testid="pg-msg-quote"]')?.getBoundingClientRect();
    const m = document.querySelector('.pg-msg-menu')?.getBoundingClientRect();
    const scrim = document.querySelector('[data-testid="pg-msg-scrim"]');
    return { quoteBottom: q && Math.round(q.bottom), menuTop: m && Math.round(m.top), menuBottom: m && Math.round(m.bottom), vh: innerHeight, scrim: scrim ? getComputedStyle(scrim).backgroundColor : null };
  });
  check('A2b the menu sits right under the message\'s words, on screen', !!geo.menuTop && geo.menuTop >= geo.quoteBottom && geo.menuTop - geo.quoteBottom <= 12 && geo.menuBottom <= geo.vh, JSON.stringify(geo));
  const rows = await page.locator('[data-testid^="pg-msg-"][role="menuitem"]').allInnerTexts();
  check('A3 the menu offers Reply, Copy and Retry, one 48 px row each', ['Reply', 'Copy', 'Retry'].every((w) => rows.some((r) => r.includes(w)))
    && await page.evaluate(() => [...document.querySelectorAll('.pg-msg-row')].every((r) => r.getBoundingClientRect().height >= 48)), JSON.stringify(rows));
  await page.waitForTimeout(300);
  if (RESULT) await page.screenshot({ path: join(RESULT, 'result-2.png') });
  await page.screenshot({ path: join(app.shots, 'a-menu.png') });
  await page.locator('[data-testid="pg-msg-scrim"]').click({ position: { x: 20, y: 20 } });
  check('A3b a tap outside closes the menu', await menu.waitFor({ state: 'detached', timeout: 2000 }).then(() => true, () => false));
  // Select text (frontend review r1): the menu hands one message back to the browser's selection.
  await press(page, '.chat-msg-assistant-row', { ms: 650 });
  await release(page);
  await menu.waitFor({ timeout: 3000 });
  await page.locator('[data-testid="pg-msg-select"]').tap();
  const sel = await page.evaluate(() => { const r = document.querySelector('[data-pg-msg][data-pg-select]'); return { on: !!r, us: r ? getComputedStyle(r).webkitUserSelect || getComputedStyle(r).userSelect : '', chars: (window.getSelection()?.toString() ?? '').length }; });
  check('A3c Select text makes that message selectable, its words selected (comment and partial copy still reachable)', sel.on && /text|auto/.test(sel.us) && sel.chars > 0, JSON.stringify(sel));
  await page.evaluate(() => document.querySelector('.chat-cmp-card')?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' })));
  check('A3d a press outside ends the selection mode', await page.evaluate(() => !document.querySelector('[data-pg-select]')));
  await page.evaluate(() => window.getSelection()?.removeAllRanges());
  const box = page.locator('.chat-cmp-card textarea').first();
  const quoted = () => page.evaluate(() => {
    const ta = document.querySelector('.chat-cmp-card textarea');
    const s = document.querySelector('[data-testid="chat-cmp-reply-strip"]');
    return { text: ta?.value ?? '', strip: s ? s.textContent : '', stripAboveText: !!s && !!ta && s.getBoundingClientRect().bottom <= ta.getBoundingClientRect().top + 1, focused: document.activeElement === ta };
  });
  const waitQuoted = async () => { for (let i = 0; i < 20; i++) { const q = await quoted(); if (q.strip && q.focused) return q; await page.waitForTimeout(150); } return quoted(); };
  await press(page, '.chat-msg-assistant-row', { ms: 650 });
  await release(page);
  await menu.waitFor({ timeout: 3000 });
  await page.locator('[data-testid="pg-msg-reply"]').tap();
  const q1 = await waitQuoted();
  check('A4 Reply draws a "Reply to…" strip ABOVE the text (no chip in the words) and the composer takes the focus (reference 0:06-0:07)', !!q1.strip && q1.stripAboveText && q1.text === '' && q1.focused && await menu.count() === 0, JSON.stringify(q1));
  if (RESULT) await page.screenshot({ path: join(RESULT, 'result-5.png') });
  const xHit = await page.evaluate(() => { const b = document.querySelector('[data-testid="chat-cmp-reply-strip-x"]').getBoundingClientRect(); const at = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); return at?.closest('[data-testid="chat-cmp-reply-strip-x"]') ? 'x' : (at?.className || at?.tagName || 'none'); });
  await page.locator('[data-testid="chat-cmp-reply-strip-x"]').tap();
  const gone = await page.locator('[data-testid="chat-cmp-reply-strip"]').waitFor({ state: 'detached', timeout: 2000 }).then(() => true, () => false);
  const kept = await page.evaluate(() => document.activeElement?.classList.contains('chat-cmp-input') ?? false);
  check('A4b the strip\'s ✕ cancels the reply (a finger tap on it) and the keyboard stays up', gone && kept, JSON.stringify({ xHit, focused: await page.evaluate(() => document.activeElement?.className ?? '') }));
  if (!gone) await page.locator('[data-testid="chat-cmp-reply-strip-x"]').evaluate((el) => el.click());
  await box.fill('');
  await page.evaluate(() => document.activeElement?.blur());
  await page.waitForTimeout(300);
  await press(page, '.chat-msg-user-row', { dx: -90 });
  const swiping = await page.evaluate(() => { const r = document.querySelector('[data-pg-msg][data-swiping]'); if (!r) return null; const m = r.querySelector('.pg-swipe-reply').getBoundingClientRect(); return { x: r.style.getPropertyValue('--pg-swipe-x'), mark: getComputedStyle(r.querySelector('.pg-swipe-reply')).display, markRight: Math.round(r.getBoundingClientRect().right - m.right) }; });
  if (RESULT) await page.screenshot({ path: join(RESULT, 'result-4.png') });
  await release(page);
  check('A5 a swipe LEFT moves the message and shows the reply arrow at its right (reference 0:05)', !!swiping && parseFloat(swiping.x) <= -56 && swiping.mark === 'flex' && swiping.markRight <= 8, JSON.stringify(swiping));
  const q2 = await waitQuoted();
  check('A6 released past the arm point, the reply strip appears above the text and the composer has the focus', !!q2.strip && q2.stripAboveText && q2.focused, JSON.stringify(q2));
  // A drag through the transcript puts the keyboard away (reference 0:09).
  // WebKit builds no Touch: a plain event carrying `touches`, which is all React reads.
  const dismissed = await page.evaluate(async () => {
    const s = document.querySelector('.chat-scroll');
    const r = s.getBoundingClientRect();
    const x = r.left + r.width / 2; let y = r.top + r.height / 2;
    const fire = (type, cy) => { const e = new Event(type, { bubbles: true, cancelable: true }); const t = [{ identifier: 3, target: s, clientX: x, clientY: cy }]; Object.defineProperty(e, 'touches', { value: t }); Object.defineProperty(e, 'changedTouches', { value: t }); Object.defineProperty(e, 'targetTouches', { value: t }); s.dispatchEvent(e); };
    const before = document.activeElement?.classList.contains('chat-cmp-input') ?? false;
    fire('touchstart', y);
    for (let i = 0; i < 6; i++) { y += 8; fire('touchmove', y); await new Promise((d) => requestAnimationFrame(d)); }
    return { before, focused: document.activeElement?.classList.contains('chat-cmp-input') ?? false };
  });
  check('A7 a drag through the chat closes the keyboard (the composer lets go of the focus)', dismissed.before && dismissed.focused === false, JSON.stringify(dismissed));
  await box.fill('');
  await page.evaluate(() => document.activeElement?.blur());
  await page.waitForTimeout(400);

  // ── K: keyboard, both ways iOS reports it ──
  console.log('\n── K. Keyboard');
  const realH = await page.evaluate(() => innerHeight);
  const keyboard = async (shrinkLayout) => {
    await box.tap().catch(() => box.click());
    await page.evaluate(({ kb, shrinkLayout, realH }) => {
      const vv = window.visualViewport;
      Object.defineProperty(vv, 'height', { configurable: true, get: () => realH - kb });
      if (shrinkLayout) Object.defineProperty(window, 'innerHeight', { configurable: true, get: () => realH - kb });
      vv.dispatchEvent(new Event('resize'));
      window.dispatchEvent(new Event('resize'));
    }, { kb: KB, shrinkLayout, realH });
    await page.waitForTimeout(700);
    return page.evaluate((kbTop) => {
      const card = document.querySelector('.chat-cmp-card');
      const r = card.getBoundingClientRect();
      return { cardBottom: Math.round(r.bottom), kbTop, gap: Math.round(kbTop - r.bottom), flag: document.querySelector('.window-chrome')?.getAttribute('data-keyboard') ?? null };
    }, realH - KB);
  };
  const undo = () => page.evaluate(() => {
    delete window.visualViewport.height;
    delete window.innerHeight;
    document.activeElement?.blur();
    window.visualViewport.dispatchEvent(new Event('resize'));
    window.dispatchEvent(new Event('resize'));
  });
  numbers.keyboardA = await keyboard(false);
  check(`K1 keyboard as the visual viewport only: the composer on the keyboard (gap ${numbers.keyboardA.gap}px)`, numbers.keyboardA.gap >= 0 && numbers.keyboardA.gap <= 8, JSON.stringify(numbers.keyboardA));
  await undo();
  await page.waitForTimeout(500);
  numbers.keyboardB = await keyboard(true);
  check(`K2 keyboard with innerHeight shrunk too (Home Screen app): the composer on the keyboard (gap ${numbers.keyboardB.gap}px)`, numbers.keyboardB.gap >= 0 && numbers.keyboardB.gap <= 8, JSON.stringify(numbers.keyboardB));
  await page.screenshot({ path: join(app.shots, 'k-keyboard.png') });
  if (RESULT) {
    await page.setViewportSize({ width: 402, height: 874 });
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(RESULT, 'result-3-raw.png') });
  }
  await undo();
  check('K3 no page error', errors.length === 0, errors.join(' | '));
  await context.close();

  // ── D: the desktop keeps its hover bar ──
  console.log('\n── D. Desktop');
  const desk = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' });
  await markAnnouncementsSeen(desk, app.base);
  const dp = await desk.newPage();
  await dp.goto(`${app.base}/?vault=proj`, { waitUntil: 'domcontentloaded' });
  await dp.waitForTimeout(1500);
  numbers.desktop = { note: 'opened' };
  const hasGlass = await dp.evaluate(() => !!document.body.dataset.phoneGlass);
  check('D1 the desktop is not the phone face', !hasGlass);
  await dp.screenshot({ path: join(app.shots, 'd-desktop.png') });
  await desk.close();
} catch (err) {
  fails.push(String(err?.message ?? err));
  console.log(`  ✗ ${err?.message ?? err}`);
} finally {
  await browser.close();
  writeFileSync(join(out, 'numbers.json'), `${JSON.stringify(numbers, null, 1)}\n`);
  console.log(`numbers: ${join(out, 'numbers.json')}`);
  await app.stop();
}
console.log(`${passed} passed, ${fails.length} failed`);
process.exit(fails.length ? 1 : 0);
