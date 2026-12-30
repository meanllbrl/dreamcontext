#!/usr/bin/env node
/**
 * The voice message player on a Mac that answers late (owner 2026-12-26: he taps play again and
 * again and it starts very late, it forgets his place on another page, it cannot be dragged).
 *
 *   dreamcontext builder heavy --max-wait 1200 -- node scripts/verify/voice-player.mjs
 *   RESULT_DIR=<dir> …   also writes the owner's result shots, 672 CSS px wide at 2x
 *
 * The real app on a scratch vault (Vite dev server), in WebKit, the engine of the Mac app and the
 * iPhone, at 1440 and at 390 with touch. A saved chat whose answer links two audio files; a proxy
 * in front holds every audio answer back for DELAY_MS.
 *
 * CHECKS, at both widths: the first tap shows loading at once; six taps ask for the file once and
 * it plays when the first request answers; a drag moves it, playing, and never the message; the
 * arrow keys and the speed chip; the place after a reload and after another audio took over; a
 * failure says so and Try again plays. On the Mac also a sent voice note's chip: play, pause, place.
 *
 * HONEST LIMIT: the finger is made of synthetic pointer events, so the browser's own choice
 * between a scroll and a drag (`touch-action`) and the haptic are not exercised here.
 */
import http from 'node:http';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { webkit, devices } from 'playwright';
import { openApp } from './lib/app.mjs';
import { markAnnouncementsSeen } from './lib/measure.mjs';

const DELAY_MS = 4000;
const SECS = 65;
const RESULT = process.env.RESULT_DIR;

const fails = [];
let passed = 0;
const checkFor = (width) => (label, cond, detail = '') => {
  if (cond) passed += 1; else fails.push(`${width}: ${label}`);
  console.log(`  ${cond ? '✓' : '✗'} ${width}: ${label}${detail === '' ? '' : ` (${detail})`}`);
};

/** A quiet tone, 16-bit mono. */
function wav(rate) {
  const n = SECS * rate;
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i += 1) b.writeInt16LE(Math.round(Math.sin(i / 20) * 500), 44 + i * 2);
  return b;
}

function seed(home, proj) {
  mkdirSync(join(proj, 'tmp'), { recursive: true });
  writeFileSync(join(proj, 'tmp', 'ozet.wav'), wav(8000));
  // Over the size a card fetches ahead: this one always streams from the Mac.
  writeFileSync(join(proj, 'tmp', 'uzun.wav'), wav(44100));
  const entryFor = (id) => (type, i, text) => JSON.stringify({
    type, uuid: randomUUID(), timestamp: new Date(Date.now() - 600_000 + i * 60_000).toISOString(),
    cwd: proj, sessionId: id, version: '2.1.220', gitBranch: 'main', message: { role: type, content: [{ type: 'text', text }] },
  });
  const answer = 'Temel bulguları ve yeni reklamlar için önerimi kısa bir sesli özet olarak hazırlıyorum.\n\n🎧\n\n[Sesli özeti dinle · 1 dk 5 sn](tmp/ozet.wav)\n\nİkincisi:\n\n[Uzun anlatım](tmp/uzun.wav)';
  const id = randomUUID();
  const entry = entryFor(id);
  const dir = join(home, '.claude', 'projects', proj.replace(/[^A-Za-z0-9]/g, '-'));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${id}.jsonl`), `${[entry('user', 0, 'sesliozet hazırla'), entry('assistant', 1, answer)].join('\n')}\n`);
  // His own voice note between his words: the Mac draws it as a chip (the proxy answers its audio).
  const noteId = randomUUID();
  const note = entryFor(noteId);
  writeFileSync(join(dir, `${noteId}.jsonl`), `${[note('user', 0, `notlucip buna bak\n\n[Voice 1: vt_${'a'.repeat(32)}]\nMenüdeki yazı küçük kalmış.`), note('assistant', 1, 'Baktım.')].join('\n')}\n`);
  return id;
}

/** In front of the app: holds audio back, counts its requests, and can refuse them. */
function slowProxy(target) {
  const st = { delay: DELAY_MS, fail: false, asked: [] };
  const to = new URL(target);
  const srv = http.createServer((req, res) => {
    // A saved take needs a real recording on the Mac: here its audio is the short file's.
    const take = /\/voice\/take\/vt_a+\/audio/.test(req.url);
    const path = take ? '/api/agent/file?path=tmp%2Fozet.wav&raw=1&vault=proj' : req.url;
    const audio = take || /\/agent\/file\?.*\.wav/.test(req.url);
    if (audio) st.asked.push({ url: req.url, range: req.headers.range ?? 'all', at: Date.now() });
    const headers = { ...req.headers, host: to.host };
    if (headers.origin) headers.origin = to.origin;
    const go = () => {
      if (res.destroyed) return;
      if (audio && st.fail) { res.writeHead(500); res.end(); return; }
      const up = http.request({ host: to.hostname, port: to.port, path, method: req.method, headers }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
      up.on('error', () => res.destroy());
      res.on('close', () => up.destroy());
      req.pipe(up);
    };
    if (audio) setTimeout(go, st.delay); else go();
  });
  return new Promise((ok) => { srv.listen(0, '127.0.0.1', () => ok({ st, base: `http://127.0.0.1:${srv.address().port}`, close: () => srv.close() })); });
}

const app = await openApp({ suite: 'voice-player' });
const convId = seed(app.home, app.proj);
const browser = await webkit.launch();

/** Opens the saved chat; one that never draws its audio is kept as a picture and opened once more. */
async function openChat(page, phone, proxy, name = 'sesliozet') {
  for (let turn = 1; ; turn += 1) {
    try { await openChatOnce(page, phone, proxy, name); return; } catch (e) {
      const who = `${phone ? 'phone' : 'desktop'}-stuck-${name}-${turn}`;
      await page.screenshot({ path: join(app.shots, `${who}.png`) }).catch(() => {});
      const said = await page.evaluate(() => document.body.innerText.replace(/\s+/g, ' ').slice(0, 600)).catch(() => '');
      console.log(`  ! ${who}: ${e.message.split('\n')[0]}\n    on screen: ${said}\n    page log: ${(page.dcLog ?? []).slice(-12).join(' | ')}\n    audio asked: ${proxy.st.asked.slice(-6).map((q) => `${q.url.slice(0, 120)} ${q.range}`).join(' | ')}`);
      if (turn === 2) throw e;
    }
  }
}
async function openChatOnce(page, phone, proxy, name) {
  await page.goto(`${proxy.base}/?vault=proj`, { waitUntil: 'domcontentloaded' });
  if (phone) {
    await page.waitForSelector('[data-testid="pg-home"]', { timeout: 60_000 });
    await page.locator('[data-testid="pg-search"]').fill('sesliozet');
    await page.locator(`[data-testid="pg-earlier-${convId}"], [data-testid*="${convId}"]`).first().click({ timeout: 30_000 });
  } else {
    await page.waitForSelector('[data-testid="ns-drawer-toggle"], [data-testid="drawer-history"]', { timeout: 60_000 });
    // The title bar draws before the drawer: only a drawer that stays away is closed. Pressing the
    // toggle too early shuts the one that is just coming.
    const drawn = await page.locator('[data-testid="drawer-history"]:visible').first().waitFor({ timeout: 15_000 }).then(() => true, () => false);
    if (!drawn) await page.getByTestId('ns-drawer-toggle').click();
    await page.locator('[data-testid="drawer-history"]').first().click();
    await page.locator('.chp-row', { hasText: name }).first().click({ timeout: 30_000 });
  }
  await (name === 'sesliozet' ? page.locator('[data-testid="pg-voice-bubble"]:visible').nth(1) : page.locator('[data-testid="chat-msg-voice"]:visible').first()).waitFor({ timeout: 45_000 });
}

async function run(w, proxy) {
  const check = checkFor(w.name);
  const phone = w.name === 'phone';
  const context = await browser.newContext(phone
    ? { ...devices['iPhone 13'], viewport: { width: w.width, height: w.height }, colorScheme: 'dark' }
    : { viewport: { width: w.width, height: w.height }, deviceScaleFactor: 2, colorScheme: 'dark' });
  await context.addInitScript(() => { try { if (!localStorage.getItem('dc-voice-speed')) localStorage.setItem('dc-voice-speed', '1.5'); } catch { /* blank page */ } });
  // Every time the app hands an audio a file: a restarted load is a second one.
  await context.addInitScript(() => {
    window.__srcs = [];
    const d = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'src');
    Object.defineProperty(HTMLMediaElement.prototype, 'src', { ...d, set(v) { window.__srcs.push(String(v)); d.set.call(this, v); } });
  });
  await markAnnouncementsSeen(context, app.base);
  const page = await context.newPage();
  page.dcLog = [];
  page.on('console', (m) => { if (m.type() === 'error') page.dcLog.push(m.text().slice(0, 200)); });
  page.on('response', (q) => { if (q.status() >= 400) page.dcLog.push(`${q.status()} ${q.url().replace(/^https?:\/\/[^/]+/, '').slice(0, 140)}`); });
  page.on('pageerror', (e) => {
    const said = String(e.message);
    // WebKit's words for a file still on its way when the page is opened again: the page let it go.
    if (/agent\/file\?.*\.wav.* due to access control checks/.test(said)) { page.dcLog.push(said.slice(0, 160)); return; }
    fails.push(`${w.name} crash: ${said.slice(0, 160)}`);
  });
  const shot = async (name) => {
    await page.screenshot({ path: join(app.shots, `${w.name}-${name}.png`) });
    if (RESULT && !phone) {
      const r = await card(0).boundingBox();
      const n = { loading: 1, playing: 2, dragged: 3, failed: 4 }[name];
      await page.screenshot({ path: join(RESULT, `result-${n}.png`), clip: { x: Math.max(0, r.x - 24), y: Math.max(0, r.y - 150), width: 672, height: name === 'failed' ? 460 : 301 } });
    }
  };
  const card = (i) => page.locator('[data-testid="pg-voice-bubble"]:visible').nth(i);
  const state = (i) => card(i).getAttribute('data-state');
  const place = (i) => card(i).locator('[role="slider"]').getAttribute('aria-valuenow').then(Number);
  const until = async (fn, ms = 10_000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await page.waitForTimeout(50); } return false; };
  const tap = (i) => card(i).locator('.pg-voice-play').click();

  proxy.st.delay = DELAY_MS;
  await openChat(page, phone, proxy);

  const gaps = await card(0).evaluate((el) => {
    const r = el.getBoundingClientRect();
    return [el.querySelector('.pg-voice-play').getBoundingClientRect().top - r.top, r.bottom - el.querySelector('.pg-voice-text').getBoundingClientRect().bottom].map(Math.round);
  });
  check('the card has the same room above and below', Math.abs(gaps[0] - gaps[1]) <= 1, `${gaps[0]} px above, ${gaps[1]} px below`);

  // The long file is never fetched ahead, so its tap always meets the slow Mac.
  await page.waitForTimeout(500);
  await page.evaluate(() => { window.__srcs.length = 0; });
  proxy.st.asked.length = 0;
  const t0 = Date.now();
  await tap(1);
  check('the first tap shows loading at once', await state(1) === 'loading', `${Date.now() - t0} ms with the click itself`);
  for (let i = 0; i < 5; i += 1) { await page.waitForTimeout(500); await tap(1); }
  check('five more taps leave it loading', await state(1) === 'loading');
  const played = await until(async () => await state(1) === 'playing', 20_000);
  const took = Date.now() - t0;
  const loads = await page.evaluate(() => window.__srcs.filter((u) => u.includes('uzun')).length);
  check('six taps load the file once', played && loads === 1, `${loads} loads`);
  const trips = proxy.st.asked.filter((q) => q.url.includes('uzun')).map((q) => `${q.at - t0} ms ${q.range}`);
  // What this engine needs for the same file with one plain play: it opens a file in several
  // requests, one after the other, and each meets the slow Mac.
  const plain = await page.evaluate(async (url) => {
    const a = new Audio(); a.muted = true;
    const from = performance.now();
    const ok = new Promise((done) => { a.onplaying = () => done(true); setTimeout(() => done(false), 25_000); });
    a.src = `${url}&plain=1`; void a.play().catch(() => {});
    const went = await ok; const ms = Math.round(performance.now() - from);
    a.pause(); a.removeAttribute('src'); a.load();
    return went ? ms : null;
  }, proxy.st.asked.find((q) => q.url.includes('uzun'))?.url ?? '');
  // Two rounds (the first bytes, the file) or three (the engine sometimes asks for the end too:
  // 8.4 s and 12.4 s measured for the same single load), never one per tap.
  check('it starts within the three requests this engine opens a file with', plain !== null && took <= DELAY_MS * 3 + 2500, `${took} ms, plain ${plain} ms, the Mac ${DELAY_MS} ms late; requests: ${trips.join(', ')}`);

  // The short one was fetched while it was on screen.
  const t1 = Date.now();
  await tap(0);
  if (!phone) {
    await until(async () => await state(0) === 'playing', 20_000);
    check('an audio already on screen plays without waiting for the Mac', Date.now() - t1 < 2500, `${Date.now() - t1} ms`);
  } else check('the second audio starts', await until(async () => await state(0) === 'playing', 20_000));
  check('only one plays: the other stopped and kept its place', await state(1) === 'idle');
  await page.waitForTimeout(2500);
  check('the time runs', await place(0) >= 2, `${await place(0)} s`);
  await shot('playing');

  // Drag to 60%, the finger held for the picture.
  const drag = (type, part) => card(0).locator('[role="slider"]').evaluate((el, a) => {
    const r = el.getBoundingClientRect();
    el.dispatchEvent(new PointerEvent(a.type, { bubbles: true, cancelable: true, composed: true, pointerType: 'touch', isPrimary: true, pointerId: 7, clientX: r.left + r.width * a.part, clientY: r.top + r.height / 2 }));
  }, { type, part });
  const box = await card(0).locator('[role="slider"]').boundingBox();
  const at = (part) => [box.x + box.width * part, box.y + box.height / 2];
  if (phone) { await drag('pointerdown', 0.9); for (const p of [0.8, 0.7, 0.6]) await drag('pointermove', p); } else {
    await page.mouse.move(...at(0.2)); await page.mouse.down(); await page.mouse.move(...at(0.4)); await page.mouse.move(...at(0.6));
  }
  await page.waitForTimeout(200);
  check('the time follows the finger', Math.abs(await place(0) - SECS * 0.6) <= 1, `${await place(0)} s, label ${await card(0).locator('.pg-voice-len').innerText()}`);
  check('the message does not swipe under the drag', await page.locator('[data-swiping]').count() === 0);
  await shot('dragged');
  if (phone) await drag('pointerup', 0.6); else await page.mouse.up();
  await page.waitForTimeout(1200);
  check('it plays on from where he let go', await state(0) === 'playing' && await place(0) >= 39 && await place(0) < 45, `${await place(0)} s`);

  await card(0).locator('.pg-voice-speed').click();
  check('the speed chip keeps the place', await place(0) >= 39 && await card(0).locator('.pg-voice-speed').innerText() === '2x', `${await place(0)} s`);
  await card(0).locator('[role="slider"]').focus();
  const before = await place(0);
  await page.keyboard.press('ArrowRight');
  check('the right arrow goes 5 s on', await place(0) - before >= 5, `${before} -> ${await place(0)}`);
  await tap(0);
  check('a tap pauses', await state(0) === 'paused');
  const left = await place(0);
  const other = await place(1);

  // Away and back: a new page of the app, the same device.
  await openChat(page, phone, proxy);
  check('after coming back the wave shows the place', Math.abs(await place(0) - left) <= 1 && Math.abs(await place(1) - other) <= 1, `${left} -> ${await place(0)}, the other ${other} -> ${await place(1)}`);
  await tap(0);
  if (await state(0) === 'loading') await shot('loading'); else check('the loading picture', false, await state(0) ?? '');
  await until(async () => await state(0) === 'playing', 20_000);
  await page.waitForTimeout(700);
  check('and it goes on from there', await place(0) >= left, `${left} -> ${await place(0)}`);

  proxy.st.delay = 300;
  proxy.st.fail = true;
  await tap(1);
  check('a failure is said', await card(1).locator('[data-testid="pg-voice-failed"]').waitFor({ timeout: 15_000 }).then(() => true, () => false));
  await shot('failed');
  proxy.st.fail = false;
  await card(1).getByText('Try again').click().catch(() => {});
  check('Try again plays', await until(async () => await state(1) === 'playing', 15_000));
  check('nothing overflows sideways', await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth) <= 1);

  if (!phone) {
    proxy.st.delay = 1500;
    await openChat(page, phone, proxy, 'notlucip');
    const chip = page.locator('[data-testid="chat-msg-voice"]:visible').first();
    const text = () => chip.innerText();
    const chipShot = async (name) => {
      const b = await page.locator('.chat-msg-user-bubble:visible').first().boundingBox();
      await page.screenshot({ path: join(app.shots, `desktop-chip-${name}.png`), clip: { x: b.x - 24, y: b.y - 16, width: b.width + 48, height: b.height + 32 } });
    };
    check('the voice note chip shows its length', await until(async () => /1:05/.test(await text())), await text());
    await chipShot('idle');
    await chip.click();
    check('its tap shows loading at once', await chip.getAttribute('data-state') === 'uploading', await text());
    await chipShot('loading');
    check('it plays', await until(async () => await chip.getAttribute('data-playing') === 'true'));
    await page.waitForTimeout(2000);
    check('it shows the place', /0:0[1-9] \/ 1:05/.test(await text()), await text());
    const bars = await chip.locator('.chat-cmp-hl-play').evaluate((el) => { const c = getComputedStyle(el, '::before'); return { sizing: c.boxSizing, gap: parseFloat(c.width) }; });
    check('its pause mark is two bars with a gap', bars.sizing === 'content-box' && bars.gap >= 1, `${bars.gap} px gap`);
    await chipShot('playing');
    await chip.click();
    check('a second tap pauses and keeps the place', await chip.getAttribute('data-playing') === null && /0:0[1-9] \/ 1:05/.test(await text()), await text());
    await chipShot('paused');
  }
  await context.close();
}

try {
  // Both widths at once, each behind its own slow Mac: neither sees the other's requests.
  await Promise.all([{ name: 'desktop', width: 1440, height: 900 }, { name: 'phone', width: 390, height: 844 }].map(async (w) => {
    const proxy = await slowProxy(app.base);
    await run(w, proxy)
      .catch((e) => { fails.push(`${w.name}: ${e.message.split('\n')[0]}`); console.log(`  ✗ ${w.name}: ${e.message.split('\n').slice(0, 4).join(' ')}`); })
      .finally(proxy.close);
  }));
} finally {
  await browser.close();
  await app.stop();
}
console.log(`\n${passed} passed, ${fails.length} failed${fails.length ? `: ${fails.join('; ')}` : ''}\nshots: ${app.shots}`);
process.exit(fails.length ? 1 : 0);
