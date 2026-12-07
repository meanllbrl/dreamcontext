#!/usr/bin/env node
/**
 * Owner, 7 Dec 23:18 (iPhone, local cut R): "frame rate çok düşük, hiç akıcı değil" and "klavye
 * sorunu devam ediyor". Measures the phone chat in WebKit at 390 px.
 *
 *   node scripts/verify/phone-akicilik.mjs           (Vite dev server, scratch vault, no build)
 *   DC_VERIFY_PHASE=before node scripts/verify/phone-akicilik.mjs   (numbers keyed by phase)
 *
 * SCROLL: a long resumed transcript is opened in the glass phone chat and scrolled from the
 * bottom to the top and back by a fixed step per animation frame (a finger fling's speed). Per
 * rAF frame deltas → p50/p95/worst frame and frames over 20 ms; also the number of elements on
 * screen that carry a backdrop-filter, how many DOM mutations happen while idle (a re-render on
 * a timer shows here), and the DOM size.
 *
 * KEYBOARD: iOS, when the keyboard comes up, both shrinks the visual viewport AND scrolls the
 * document to show the focused field. The stand-in does exactly that (the visual viewport made
 * shorter, the document scrolled by the keyboard's height) and checks the composer still sits on
 * the keyboard's top edge, fully on screen.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { webkit, devices } from 'playwright';
import { openApp } from './lib/app.mjs';
import { markAnnouncementsSeen, PHASE } from './lib/measure.mjs';

const W = 390;
const H = 844;
const KB = 336; // an iPhone keyboard with its suggestion strip, in CSS px
const TURNS = Number(process.env.TURNS || 40);

const fails = [];
let passed = 0;
const check = (label, cond, detail = '') => {
  if (cond) { passed++; console.log(`  ✓ ${label}`); } else { fails.push(label); console.log(`  ✗ ${label} ${detail}`); }
};

const para = (t, k) => `Tur ${t}, paragraf ${k}: kampanyanın etkisini ölçüyorum; kayıt, aktif öğretmen ve ödeme `
  + 'adımlarını ayrı ayrı okuyorum, çünkü tek bir sayı neyin değiştiğini söylemiyor. Önce hacmi, sonra verimi ayırıyorum.';
const answer = (t) => [
  `Tur ${t} özeti:`, para(t, 1),
  `- **Kampanya:** ${t * 3} kayıt, ${t} aktif öğretmen`,
  '- **Bekleyen:** kapak ekranı onayı',
  '- **Sıradaki:** ödeme okuması',
  '', para(t, 2),
].join('\n');

function seed(home, proj) {
  const id = randomUUID();
  const t0 = Date.parse('2026-11-20T10:00:00Z');
  const lines = [];
  let i = 0;
  const entry = (type, message) => JSON.stringify({
    type, uuid: randomUUID(), timestamp: new Date(t0 + (i++) * 600_000).toISOString(),
    cwd: proj, sessionId: id, version: '2.1.220', gitBranch: 'main', message,
  });
  lines.push(entry('user', { role: 'user', content: [{ type: 'text', text: 'uzunsohbet kampanya durumu' }] }));
  for (let t = 1; t <= TURNS; t++) {
    if (t > 1) lines.push(entry('user', { role: 'user', content: [{ type: 'text', text: `Tur ${t}: reklamlar ve edinim nasıl gidiyor?` }] }));
    const tool = `toolu_${t}`;
    lines.push(entry('assistant', { role: 'assistant', content: [
      { type: 'text', text: answer(t) },
      { type: 'tool_use', id: tool, name: 'Bash', input: { command: `dreamcontext lab show k${t}`, description: `Read metric ${t}` } },
    ] }));
    lines.push(entry('user', { role: 'user', content: [{ type: 'tool_result', tool_use_id: tool, content: [{ type: 'text', text: 'ok' }] }] }));
    lines.push(entry('assistant', { role: 'assistant', content: [{ type: 'text', text: `Tur ${t} tamam.` }] }));
  }
  const dir = join(home, '.claude', 'projects', proj.replace(/[^A-Za-z0-9]/g, '-'));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${id}.jsonl`), `${lines.join('\n')}\n`);
  return id;
}

const pct = (a, p) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : 0; };

const app = await openApp({ suite: 'phone-akicilik' });
const convId = seed(app.home, app.proj);
const out = join(app.shots, '..');
const browser = await webkit.launch();
const numbers = { phase: PHASE };
try {
  const context = await browser.newContext({ ...devices['iPhone 13'], viewport: { width: W, height: H }, colorScheme: 'dark' });
  await markAnnouncementsSeen(context, app.base);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.message).slice(0, 200)));
  // Control: the same engine's frame clock on an empty page, so a cap of the engine is not read as the app's.
  await page.setContent('<div style="height:5000px"></div>');
  numbers.control = await page.evaluate(async () => { const d = []; let l = await new Promise((r) => requestAnimationFrame(r)); for (let i = 0; i < 90; i++) { const t = await new Promise((r) => requestAnimationFrame(r)); d.push(t - l); l = t; } d.sort((a, b) => a - b); return { p50: d[45], p95: d[85] }; });
  console.log(`control (empty page): rAF p50 ${numbers.control.p50} p95 ${numbers.control.p95} ms`);
  await page.goto(`${app.base}/?vault=proj`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-testid="pg-home"]', { timeout: 60_000 });
  // A past chat opens from the search's "Earlier chats" (the phone home lists only open chats).
  await page.locator('[data-testid="pg-search"]').fill('uzunsohbet');
  const row = page.locator(`[data-testid="pg-earlier-${convId}"]`).first();
  const found = await row.waitFor({ timeout: 30_000 }).then(() => true, () => false);
  if (!found) {
    await page.screenshot({ path: join(app.shots, 'home.png') });
    throw new Error(`the seeded chat ${convId} is not on the phone home (shot: ${join(app.shots, 'home.png')})`);
  }
  await row.click();
  await page.waitForSelector('.chat-scroll .chat-scroll-inner > *', { timeout: 30_000 });
  await page.waitForTimeout(2500);
  await page.screenshot({ path: join(app.shots, '1-chat.png') });

  const probe = () => page.evaluate(() => {
    const s = document.querySelector('.chat-scroll');
    const vis = [...document.querySelectorAll('body *')].filter((el) => {
      const cs = getComputedStyle(el);
      const f = [cs.backdropFilter, cs.webkitBackdropFilter].find((v) => v && v !== 'none');
      if (!f) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight;
    });
    return {
      dom: document.getElementsByTagName('*').length,
      blurOnScreen: vis.length,
      blurWho: vis.map((el) => el.className && String(el.className).split(' ')[0]).slice(0, 12),
      scrollH: s?.scrollHeight ?? 0, clientH: s?.clientHeight ?? 0, rows: s?.querySelector('.chat-scroll-inner')?.children.length ?? 0,
    };
  });
  const before = await probe();
  Object.assign(numbers, before);
  check('S1 the long transcript is open and scrollable', before.scrollH > before.clientH * 3, JSON.stringify(before));

  // Idle: DOM mutations in 3 s with nothing happening (a timer re-render shows here).
  numbers.idleMutations = await page.evaluate(() => new Promise((done) => {
    let n = 0;
    const mo = new MutationObserver((l) => { n += l.length; });
    mo.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
    setTimeout(() => { mo.disconnect(); done(n); }, 3000);
  }));

  // Scroll: fixed px per frame up 4000 px (or to the top) and back down, rAF deltas inside the page.
  const scrollRun = () => page.evaluate(async () => {
    const s = document.querySelector('.chat-scroll');
    const deltas = [];
    let mutations = 0;
    const mo = new MutationObserver((l) => { mutations += l.length; });
    mo.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
    const step = 40;
    const frame = () => new Promise((r) => requestAnimationFrame(r));
    let last = await frame();
    const go = async (dir, dist) => {
      let moved = 0;
      while (moved < dist) {
        const before = s.scrollTop;
        s.scrollTop = before + dir * step;
        const t = await frame();
        deltas.push(t - last);
        last = t;
        if (Math.abs(s.scrollTop - before) < 1 && dir < 0 && s.scrollTop <= 0) break;
        moved += step;
      }
    };
    await go(-1, 4000);
    await go(1, 4000);
    mo.disconnect();
    return { deltas, mutations };
  });
  const stats = (run) => {
    const d = run.deltas.slice(2);
    return {
      frames: d.length,
      p50: +pct(d, 0.5).toFixed(1), p95: +pct(d, 0.95).toFixed(1), worst: +Math.max(...d).toFixed(1),
      over20: d.filter((x) => x > 20).length, over34: d.filter((x) => x > 34).length,
      fps: +(1000 * d.length / d.reduce((a, b) => a + b, 0)).toFixed(1),
      mutations: run.mutations,
    };
  };
  const line = (tag, s) => console.log(`${tag}: ${s.frames} frames, ${s.fps} fps, p50 ${s.p50} p95 ${s.p95} worst ${s.worst} ms, >20ms ${s.over20}, >34ms ${s.over34}, DOM mutations ${s.mutations}`);
  // Two passes as the page is (the first warms the history reveals), then one with every
  // backdrop-filter off: the difference is what the live blur costs per frame.
  await scrollRun();
  numbers.scroll = stats(await scrollRun());
  line('scroll', numbers.scroll);
  await page.addStyleTag({ content: '*, *::before, *::after { backdrop-filter: none !important; -webkit-backdrop-filter: none !important; }' });
  numbers.scrollNoBlur = stats(await scrollRun());
  line('scroll, blur off (attribution)', numbers.scrollNoBlur);
  await page.evaluate(() => document.querySelectorAll('style').forEach((s) => { if (s.textContent.includes('backdrop-filter: none !important; -webkit')) s.remove(); }));
  console.log(`blur layers on screen ${before.blurOnScreen} (${before.blurWho.join(', ')}); DOM ${before.dom}; idle DOM mutations/3s ${numbers.idleMutations}`);
  // The engine's own clock is the ceiling (headless WebKit may tick slower than a display): the
  // chat must scroll at the empty page's frame rate, no slower.
  check('S2 the chat scrolls at the engine\'s own frame rate (p95 within 4 ms of an empty page)', numbers.scroll.p95 <= numbers.control.p95 + 4, JSON.stringify({ scroll: numbers.scroll, control: numbers.control }));
  await page.screenshot({ path: join(app.shots, '2-scrolled.png') });

  // Keyboard, as iOS does it: the visual viewport loses KB px AND the document is scrolled by KB.
  await page.locator('[data-testid="pg-nav-header"]').waitFor({ timeout: 5000 }).catch(() => {});
  const ta = page.locator('.chat-cmp-card textarea, .chat-composer textarea').first();
  await ta.tap().catch(() => ta.click());
  await page.evaluate((kb) => {
    const vv = window.visualViewport;
    const realH = innerHeight;
    Object.defineProperty(vv, 'height', { configurable: true, get: () => realH - kb });
    // iOS lets the document scroll by the keyboard's height to reveal the field, and pans there.
    document.documentElement.style.minHeight = `${realH + kb}px`;
    document.body.style.minHeight = `${realH + kb}px`;
    window.scrollTo(0, kb);
    vv.dispatchEvent(new Event('resize'));
    vv.dispatchEvent(new Event('scroll'));
    window.dispatchEvent(new Event('scroll'));
  }, KB);
  await page.waitForTimeout(400);
  const kb = await page.evaluate((kbPx) => {
    const card = document.querySelector('.chat-cmp-card') || document.querySelector('.chat-composer');
    const r = card.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, scrollY: window.scrollY, kbTop: innerHeight - kbPx, appTop: getComputedStyle(document.documentElement).getPropertyValue('--app-top') };
  }, KB);
  numbers.keyboard = kb;
  await page.screenshot({ path: join(app.shots, '3-keyboard.png') });
  check('K1 with the keyboard up the document is not left scrolled (iOS reveal undone)', kb.scrollY === 0, JSON.stringify(kb));
  check('K2 the composer sits on the keyboard top, on screen', kb.bottom <= kb.kbTop + 1 && kb.bottom >= kb.kbTop - 40 && kb.top > 0, JSON.stringify(kb));
  check('K3 no page error', errors.length === 0, errors.join(' | '));
  // RESULT_DIR: the owner's shots at his iPhone's width (402 pt, 1206 px at 3x).
  if (process.env.RESULT_DIR) {
    await page.setViewportSize({ width: 402, height: 874 });
    await page.waitForTimeout(500);
    await page.screenshot({ path: join(process.env.RESULT_DIR, 'result-2.png') });
    await page.evaluate(() => { delete window.visualViewport.height; document.activeElement?.blur(); window.visualViewport.dispatchEvent(new Event('resize')); });
    await page.waitForTimeout(500);
    await page.screenshot({ path: join(process.env.RESULT_DIR, 'result-1.png') });
    const back = page.locator('[data-testid="pg-nav-back"]').first();
    if (await back.count()) { await back.click(); await page.waitForTimeout(800); }
    await page.locator('[data-testid="pg-search"]').fill('').catch(() => {});
    await page.waitForTimeout(500);
    await page.screenshot({ path: join(process.env.RESULT_DIR, 'result-3.png') });
  }
  await context.close();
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
