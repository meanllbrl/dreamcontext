#!/usr/bin/env node
/**
 * The phone's recorder can always be stopped (owner 2026-12-13: "uygulamayı kapatıp tekrar açmadan
 * hiçbir şekilde ses kaydını durduramıyorum"), driven in the REAL Composer through the
 * phone-composer harness (Vite dev, real CSS, WebKit: the iPhone's engine) at 390x844. No build.
 *
 *   node scripts/verify/phone-rec-unstuck.mjs [outDir] [--repo <checkout>]
 *
 * `--repo` runs the same steps against another checkout (the code before the fix, with this
 * harness copied in) for the "before" column; only this checkout's run must be all green.
 *
 * Each case is a fresh page with a fake microphone (an oscillator whose level swings, so the
 * speech gate passes) and a stand-in Mac (`?stub=`). Every created stream is kept in `__streams`,
 * so "the microphone is off" is a fact read off the tracks, not the UI.
 *
 *  1 hold, the Mac link drops mid-hold (the mic goes disabled), the finger lifts: the take ends
 *  2 hold, the lift lands on the recorder card instead of the mic (pointer capture lost)
 *  3 hold, the lift never arrives at all; a tap on the stuck card opens Delete; Delete ends it
 *  4 the microphone never opens: a second press after a beat starts a working take
 *  5 the microphone never opens and nobody presses: the take is given up with a message
 *  6 regression: tap = hands free; Delete cancels; Pause, then Delete; Send sends; a hold sends
 *  7 the app goes to the background mid-take: paused, Delete and Send on screen
 *  8 the chat is left mid-take: every microphone track is stopped, and back in it the take is offered
 *  9 the track ends mid-take (iOS took the mic) and cannot be re-opened: Send still ends it
 * Exit 0 iff every check passed (this checkout).
 *
 * HONEST LIMIT: WebKit on the Mac with a scripted finger and a fake microphone, not an iPhone.
 */
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { webkit } from 'playwright';

const argv = process.argv.slice(2);
const flag = (name) => { const i = argv.indexOf(name); if (i < 0) return null; const v = argv[i + 1]; argv.splice(i, 2); return v; };
const repoArg = flag('--repo');
const HERE = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
// Real path: Vite's file guard compares resolved paths (/tmp is /private/tmp on macOS).
const REPO = repoArg ? realpathSync(resolve(repoArg)) : HERE;
const BEFORE = !!repoArg;
const HARNESS = join(REPO, 'scripts', 'verify', 'harness', 'phone-composer');
const OUT = argv[0] ? resolve(argv[0]) : join(HERE, 'tmp', 'verify-phone-rec-unstuck', BEFORE ? 'before' : 'after');
const NM = join(HERE, 'dashboard', 'node_modules');
const fromDash = (p) => import(pathToFileURL(join(NM, p)).href);
const { createServer } = await fromDash('vite/dist/node/index.js');
const react = (await fromDash('@vitejs/plugin-react/dist/index.js')).default;

mkdirSync(OUT, { recursive: true });
const server = await createServer({
  configFile: false,
  root: HARNESS,
  logLevel: 'error',
  plugins: [react()],
  define: { __DC_VERSION__: JSON.stringify('0.0.0-harness') },
  resolve: {
    alias: [
      { find: /^react$/, replacement: join(NM, 'react') },
      { find: /^react\/(.*)$/, replacement: join(NM, 'react', '$1') },
      { find: /^react-dom$/, replacement: join(NM, 'react-dom') },
      { find: /^react-dom\/(.*)$/, replacement: join(NM, 'react-dom', '$1') },
      { find: /^@tanstack\/react-query$/, replacement: join(NM, '@tanstack', 'react-query') },
      { find: /^mediabunny$/, replacement: join(NM, 'mediabunny') },
    ],
    dedupe: ['react', 'react-dom'],
  },
  server: { port: 0, host: '127.0.0.1', fs: { allow: [REPO, HERE] } },
  optimizeDeps: { entries: [join(HARNESS, 'index.html')] },
});
await server.listen();
const base = server.resolvedUrls.local[0];
const browser = await webkit.launch();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
let failed = 0;
let row = null;
const check = (name, cond, detail = '') => {
  row.checks.push({ name, ok: !!cond, ...(detail ? { detail } : {}) });
  console.log(`    ${cond ? '✓' : '✗'} ${name}${detail ? ` (${detail})` : ''}`);
  if (!cond) failed++;
};

/**
 * A fake microphone whose level swings (the speech gate needs a peak well over its floor), every
 * stream kept in `__streams`. `hang`: the first N `getUserMedia` calls never settle (`__gumHang`
 * can be raised later). The permission reads `granted`.
 */
const fakeMic = (hang = 0) => `
  window.__streams = [];
  window.__gumHang = ${hang};
  window.__gumCalls = 0;
  const open = async () => {
    window.__gumCalls += 1;
    if (window.__gumHang > 0) { window.__gumHang -= 1; return new Promise(() => {}); }
    const ctx = new AudioContext();
    const osc = ctx.createOscillator(); osc.frequency.value = 220;
    const amp = ctx.createGain(); amp.gain.value = 0;
    const lfo = ctx.createOscillator(); lfo.frequency.value = 1.5;
    const depth = ctx.createGain(); depth.gain.value = 0.35;
    lfo.connect(depth); depth.connect(amp.gain);
    const dst = ctx.createMediaStreamDestination();
    osc.connect(amp); amp.connect(dst); osc.start(); lfo.start();
    window.__streams.push(dst.stream);
    return dst.stream;
  };
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: open, enumerateDevices: async () => [{ kind: 'audioinput', deviceId: 'fake', label: 'Fake', groupId: '' }], addEventListener() {}, removeEventListener() {} } });
  Object.defineProperty(navigator, 'permissions', { configurable: true, value: { query: async () => ({ state: 'granted' }) } });
  localStorage.setItem('dc-phone-mic-hint', '1');
`;

async function newPage(id, { hang = 0 } = {}) {
  row = { id, checks: [], shots: {}, errors: [] };
  results.push(row);
  console.log(`  ${id}`);
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true });
  await ctx.addInitScript(fakeMic(hang));
  const page = await ctx.newPage();
  page.on('pageerror', (e) => row.errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') row.errors.push(m.text()); });
  await page.goto(`${base}?theme=dark&stub=1500`);
  await page.waitForSelector('.chat-cmp-mic', { timeout: 30_000 });
  await sleep(400);
  return { ctx, page };
}

const micAt = async (page) => {
  const b = await page.locator('.chat-cmp-mic').boundingBox();
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};
/** A touch pointer event, dispatched at `target`: 'mic', or 'point' = whatever is under (x, y). */
const touch = (page, type, { x, y }, id = 1, target = 'mic') => page.evaluate(({ type, x, y, id, target }) => {
  const el = target === 'mic' ? document.querySelector('.chat-cmp-mic') : document.elementFromPoint(x, y);
  el?.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, pointerId: id, pointerType: 'touch', isPrimary: true, button: 0, buttons: type === 'pointerdown' ? 1 : 0, clientX: x, clientY: y }));
  return el ? (el.className || el.tagName) : null;
}, { type, x, y, id, target });
const face = (page) => page.evaluate(() => document.querySelector('[data-testid="pg-rec"]')?.getAttribute('data-face') ?? null);
const liveTracks = (page) => page.evaluate(() => (window.__streams || []).reduce((n, s) => n + s.getAudioTracks().filter((t) => t.readyState === 'live').length, 0));
const waitFace = async (page, want, ms = 6000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if ((await face(page)) === want) return true; await sleep(100); }
  return false;
};
const waitGone = async (page, ms = 3000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if ((await face(page)) === null) return true; await sleep(100); }
  return false;
};
const shot = async (page, name) => {
  const p = join(OUT, `${row.id}-${name}.png`);
  await page.screenshot({ path: p });
  row.shots[name] = p;
};
/** Press and hold the mic until the recorder is up and recording. */
async function hold(page) {
  const c = await micAt(page);
  await touch(page, 'pointerdown', c);
  return { c, up: await waitFace(page, 'holding') };
}
const sentOrBubble = (page) => page.evaluate(() => document.querySelectorAll('[data-testid="sent-message"], .pg-voice-bubble').length);
const done = async (ctx) => {
  check('no page error', row.errors.length === 0, row.errors.join(' | ').slice(0, 300));
  await ctx.close();
};

try {
  // 1 ── the link drops mid-hold
  {
    const { ctx, page } = await newPage('1-link-drops');
    const { c, up } = await hold(page);
    check('the hold opens the recorder', up);
    await sleep(1600);
    await shot(page, 'recording');
    await page.evaluate(() => window.__setConnected(false));
    await sleep(300);
    // The mic is disabled in the old code, so the lift reaches whatever is under the finger.
    const disabled = await page.evaluate(() => document.querySelector('.chat-cmp-mic')?.disabled === true);
    const hit = await touch(page, 'pointerup', c, 1, disabled ? 'point' : 'mic');
    check('the lift ends the take: the recorder closes', await waitGone(page), `lift landed on ${hit}; mic disabled=${disabled}`);
    await sleep(800);
    check('the microphone is off', (await liveTracks(page)) === 0, `${await liveTracks(page)} live`);
    check('what was recorded went (his voice bubble)', await page.waitForFunction(() => document.querySelectorAll('[data-testid="sent-message"], .pg-voice-bubble').length > 0, null, { timeout: 8000 }).then(() => true, () => false));
    await shot(page, 'after');
    await done(ctx);
  }

  // 2 ── the lift lands off the mic (capture lost)
  {
    const { ctx, page } = await newPage('2-lift-off-mic');
    const { c, up } = await hold(page);
    check('the hold opens the recorder', up);
    await sleep(1400);
    const hit = await touch(page, 'pointerup', c, 1, 'point');
    check('a lift on the card ends the take', await waitGone(page), `landed on ${hit}`);
    await sleep(800);
    check('the microphone is off', (await liveTracks(page)) === 0);
    await done(ctx);
  }

  // 3 ── the lift never arrives; a tap on the stuck card
  {
    const { ctx, page } = await newPage('3-lift-lost');
    const { up } = await hold(page);
    check('the hold opens the recorder', up);
    await sleep(1200);
    await shot(page, 'stuck-holding');
    const card = await page.locator('[data-testid="pg-rec"]').boundingBox();
    const at = { x: card.x + card.width * 0.3, y: card.y + 20 };
    await touch(page, 'pointerdown', at, 2, 'point');
    await sleep(80);
    await touch(page, 'pointerup', at, 2, 'point');
    check('a tap on the stuck card opens the hands-free face', await waitFace(page, 'locked', 2000), `face=${await face(page)}`);
    const del = await page.locator('[data-testid="pg-rec-cancel"]').count();
    check('Delete is on screen', del === 1);
    await shot(page, 'unstuck-locked');
    if (del) await page.locator('[data-testid="pg-rec-cancel"]').click();
    check('Delete closes the recorder', await waitGone(page));
    check('the microphone is off', (await liveTracks(page)) === 0);
    await shot(page, 'cancelled');
    await done(ctx);
  }

  // 4 ── the microphone never opens; a second press after a beat
  {
    const { ctx, page } = await newPage('4-open-hangs-press-again', { hang: 1 });
    const c = await micAt(page);
    await touch(page, 'pointerdown', c); await sleep(100); await touch(page, 'pointerup', c);
    await sleep(2000);
    check('the first press never opened a recorder (the device hung)', (await face(page)) === null);
    await touch(page, 'pointerdown', c); await sleep(100); await touch(page, 'pointerup', c);
    check('a second press after a beat starts a working take', await waitFace(page, 'locked', 4000), `face=${await face(page)}, getUserMedia calls=${await page.evaluate(() => window.__gumCalls)}`);
    if (await page.locator('[data-testid="pg-rec-send"]').count()) {
      await sleep(1500);
      await page.locator('[data-testid="pg-rec-send"]').click();
      check('Send ends it', await waitGone(page));
      check('the microphone is off', (await liveTracks(page)) === 0);
    }
    await done(ctx);
  }

  // 5 ── the microphone never opens and nobody presses
  {
    const { ctx, page } = await newPage('5-open-hangs-deadline', { hang: 1 });
    const c = await micAt(page);
    await touch(page, 'pointerdown', c); await sleep(100); await touch(page, 'pointerup', c);
    const note = await page.waitForFunction(() => /did not go through|not open/i.test(document.querySelector('.chat-cmp-mic')?.getAttribute('title') ?? ''), null, { timeout: 12_000 }).then(() => true, () => false);
    check('past the deadline the take is given up and says so', note, (await page.locator('.chat-cmp-mic').getAttribute('title')) ?? '');
    await shot(page, 'given-up');
    await touch(page, 'pointerdown', c); await sleep(100); await touch(page, 'pointerup', c);
    check('the next press records', await waitFace(page, 'locked', 4000));
    await done(ctx);
  }

  // 6 ── regression: the paths that worked keep working
  {
    const { ctx, page } = await newPage('6-regression');
    const c = await micAt(page);
    await touch(page, 'pointerdown', c); await sleep(100); await touch(page, 'pointerup', c);
    check('a tap goes hands free', await waitFace(page, 'locked'));
    await sleep(1500);
    await shot(page, 'locked');
    await page.locator('[data-testid="pg-rec-cancel"]').click();
    check('Delete cancels it', await waitGone(page));
    check('the microphone is off after Delete', (await liveTracks(page)) === 0);
    check('nothing was sent', (await sentOrBubble(page)) === 0);

    await touch(page, 'pointerdown', c); await sleep(100); await touch(page, 'pointerup', c);
    await waitFace(page, 'locked');
    await sleep(1500);
    await page.locator('[data-testid="pg-rec-pause"]').click();
    check('Pause shows the preview', await waitFace(page, 'paused'));
    await shot(page, 'paused');
    await page.locator('[data-testid="pg-rec-cancel"]').click();
    check('Delete from the preview cancels it', await waitGone(page));

    await touch(page, 'pointerdown', c); await sleep(100); await touch(page, 'pointerup', c);
    await waitFace(page, 'locked');
    await sleep(2000);
    await page.locator('[data-testid="pg-rec-send"]').click();
    check('Send ends it', await waitGone(page));
    check('the microphone is off after Send', (await liveTracks(page)) === 0);
    check('his voice message is on screen', await page.waitForFunction(() => document.querySelectorAll('[data-testid="sent-message"], .pg-voice-bubble').length > 0, null, { timeout: 8000 }).then(() => true, () => false));
    await shot(page, 'sent');

    const { c: c2, up } = await hold(page);
    check('a hold opens the recorder again', up);
    await sleep(1500);
    await touch(page, 'pointerup', c2);
    check('letting go of a hold ends and sends it', await waitGone(page));
    check('the microphone is off after the hold', (await liveTracks(page)) === 0);
    await done(ctx);
  }

  // 7 ── the app goes to the background mid-take
  {
    const { ctx, page } = await newPage('7-background');
    const { up } = await hold(page);
    check('the hold opens the recorder', up);
    await sleep(1200);
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await sleep(300);
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    check('back on screen: paused, kept', await waitFace(page, 'paused', 2000), `face=${await face(page)}`);
    check('Delete and Send are on screen', (await page.locator('[data-testid="pg-rec-cancel"]').count()) === 1 && (await page.locator('[data-testid="pg-rec-send"]').count()) === 1);
    await page.locator('[data-testid="pg-rec-send"]').click();
    check('Send ends it', await waitGone(page));
    await done(ctx);
  }

  // 8 ── the chat is left mid-take
  {
    const { ctx, page } = await newPage('8-leave-chat');
    const c = await micAt(page);
    await touch(page, 'pointerdown', c); await sleep(100); await touch(page, 'pointerup', c);
    check('recording', await waitFace(page, 'locked'));
    await sleep(1500);
    await page.evaluate(() => window.__leaveChat());
    await sleep(500);
    check('leaving the chat stops every microphone track', (await liveTracks(page)) === 0, `${await liveTracks(page)} live`);
    // Under one piece's length (4 s): before the fix none of it had left the phone.
    await sleep(2500);
    await page.evaluate(() => window.__backToChat());
    const offered = await page.locator('[data-testid="pg-rec-recovered"]').waitFor({ timeout: 6000 }).then(() => true, () => false);
    check('back in the chat, the take is offered (never lost)', offered, (await page.locator('[data-testid="pg-rec-recovered"]').textContent().catch(() => '')) ?? '');
    check('all of it reached the stand-in Mac', await page.evaluate(() => (window.__bytes ?? 0) >= 32000), `${await page.evaluate(() => window.__bytes ?? 0)} bytes`);
    await shot(page, 'offered-again');
    await done(ctx);
  }

  // 9 ── the track ends mid-take and cannot be re-opened
  {
    const { ctx, page } = await newPage('9-track-ends');
    const c = await micAt(page);
    await touch(page, 'pointerdown', c); await sleep(100); await touch(page, 'pointerup', c);
    check('recording', await waitFace(page, 'locked'));
    await sleep(1500);
    await page.evaluate(() => {
      window.__gumHang = 99;
      for (const s of window.__streams) for (const t of s.getAudioTracks()) { t.stop(); t.dispatchEvent(new Event('ended')); }
    });
    await sleep(600);
    check('the recorder is still up and answers', (await face(page)) === 'locked');
    await page.locator('[data-testid="pg-rec-send"]').click();
    check('Send still ends it', await waitGone(page));
    await done(ctx);
  }
} finally {
  await browser.close();
  await server.close();
  writeFileSync(join(OUT, 'report.json'), JSON.stringify({ before: BEFORE, repo: REPO, results }, null, 2));
}
const total = results.reduce((n, r) => n + r.checks.length, 0);
console.log(`\n${BEFORE ? 'BEFORE' : 'AFTER'}: ${total - failed}/${total} checks passed · ${OUT}/report.json`);
process.exit(BEFORE ? 0 : (failed ? 1 : 0));
