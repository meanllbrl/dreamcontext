#!/usr/bin/env node
/**
 * The phone's long voice take (owner 2026-12-05: "15 20 dk konuşuyorum", never lost), driven in
 * the REAL Composer through the phone-composer harness at 390x844 in Turkish, its take streamed
 * to a REAL scratch Mac (the dashboard server, real whisper) through a Vite proxy. No build.
 *
 *   node scripts/verify/phone-long-take.mjs <macBaseUrl> <fakeMic.wav> <keptTakeRef> [outDir]
 *
 * The Mac is a scratch dashboard (fake HOME, vault `proj`) started by hand; <keptTakeRef> is a
 * long take it already holds (the 20-minute proof), shown as the bubble a reloaded chat finds.
 * CHECKS: a locked take says "Saved on your Mac" with a running clock; offline it says so and
 * then catches up; Pause gives a preview; nothing reaches send() before the arrow; after Send
 * the words come back from the Mac; the kept take's bubble shows its audio (the Mac's file, its
 * full length) with the words under it. No console error. Exit 0 iff every check passed.
 *
 * HONEST LIMIT: Chromium's fake microphone and mouse-type pointer events, not an iPhone.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const [MAC, MIC, KEPT, outArg] = process.argv.slice(2);
if (!MAC || !MIC || !KEPT) { console.error('usage: phone-long-take.mjs <macBaseUrl> <fakeMic.wav> <keptTakeRef> [outDir]'); process.exit(78); }
const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DASH = join(REPO, 'dashboard');
const HARNESS = join(REPO, 'scripts', 'verify', 'harness', 'phone-composer');
const OUT = outArg ? resolve(outArg) : join(REPO, 'tmp', 'verify-phone-long-take');

const fromDash = (p) => import(pathToFileURL(join(DASH, 'node_modules', p)).href);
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
      { find: /^react$/, replacement: join(DASH, 'node_modules', 'react') },
      { find: /^react\/(.*)$/, replacement: join(DASH, 'node_modules', 'react', '$1') },
      { find: /^react-dom$/, replacement: join(DASH, 'node_modules', 'react-dom') },
      { find: /^react-dom\/(.*)$/, replacement: join(DASH, 'node_modules', 'react-dom', '$1') },
      { find: /^@tanstack\/react-query$/, replacement: join(DASH, 'node_modules', '@tanstack', 'react-query') },
    ],
    dedupe: ['react', 'react-dom'],
  },
  server: { port: 0, host: '127.0.0.1', fs: { allow: [REPO] }, proxy: {
    // The real phone page comes from the Mac itself; here it comes from Vite, so the Mac's
    // cross-site guard is shown the Mac's own origin.
    '/api/agent/voice/take': { target: MAC, changeOrigin: true, configure: (proxy) => proxy.on('proxyReq', (req) => { if (req.getHeader('origin')) req.setHeader('origin', MAC); }) },
  } },
  optimizeDeps: { entries: [join(HARNESS, 'index.html')] },
});
await server.listen();
const base = server.resolvedUrls.local[0];

const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${MIC}`, '--autoplay-policy=no-user-gesture-required'] });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const checks = [];
const errors = [];
let failed = 0;
const check = (name, cond, detail = '') => {
  checks.push({ name, ok: !!cond, ...(detail ? { detail } : {}) });
  console.log(`  ${cond ? '✓' : '✗'} ${name}${detail ? ` (${detail})` : ''}`);
  if (!cond) failed++;
};
const pointer = (page, sel, type, x, y) => page.locator(sel).dispatchEvent(type, {
  pointerId: 1, pointerType: 'touch', isPrimary: true, button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX: x, clientY: y,
});
let n = 0;
async function shot(page, what, full = false) {
  n += 1;
  const file = join(OUT, `result-uzun-${n}.png`);
  await page.screenshot({ path: file, ...(full ? {} : { clip: { x: 0, y: 844 - 420, width: 390, height: 420 } }) });
  console.log(`  shot ${file} (${what})`);
  return file;
}
const linkText = (page) => page.locator('[data-testid="pg-rec-link"]').textContent({ timeout: 1000 }).catch(() => '');

try {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, permissions: ['microphone'], hasTouch: true });
  const page = await ctx.newPage();
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e)));

  // 1 · a locked take, saved on the Mac as it goes
  await page.goto(`${base}?theme=dark&lang=tr&mac=1`);
  await page.waitForSelector('.chat-cmp-mic', { timeout: 20_000 });
  await sleep(500);
  const b = await page.locator('.chat-cmp-mic').boundingBox();
  const c = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  // Held, then slid up onto the lock: hands free from here.
  await pointer(page, '.chat-cmp-mic', 'pointerdown', c.x, c.y);
  await page.waitForSelector('[data-testid="pg-rec"][data-face="holding"]', { timeout: 15_000 }).catch(() => {});
  await sleep(800);
  await pointer(page, '.chat-cmp-mic', 'pointermove', c.x, c.y - 80);
  await sleep(100);
  await pointer(page, '.chat-cmp-mic', 'pointerup', c.x, c.y - 80);
  await page.waitForSelector('[data-testid="pg-rec"][data-face="locked"]', { timeout: 15_000 }).catch(async (err) => {
    await page.screenshot({ path: join(OUT, 'phone-long-take-debug.png') });
    const face = await page.locator('[data-testid="pg-rec"]').getAttribute('data-face', { timeout: 500 }).catch(() => 'none');
    const note = await page.locator('.chat-cmp-voice-note').allTextContents().catch(() => []);
    throw new Error(`no locked recorder: face ${face}, notes ${JSON.stringify(note)}, errors ${JSON.stringify(errors.slice(0, 3))} (${err.message.split('\n')[0]})`);
  });
  await page.waitForFunction(() => /Mac'e kaydedildi · 0:(0[89]|1\d)/.test(document.querySelector('[data-testid="pg-rec-link"]')?.textContent ?? ''), null, { timeout: 30_000 }).catch(() => {});
  const saved1 = await linkText(page);
  check('locked: "Mac\'e kaydedildi" with the saved clock', /Mac'e kaydedildi · \d+:\d\d/.test(saved1), saved1);
  // The line is whole: its full height, above the button row, inside the recorder.
  const geo = await page.evaluate(() => {
    const r = (s) => document.querySelector(s)?.getBoundingClientRect();
    const l = r('[data-testid="pg-rec-link"]'); const bar = r('.pg-rec-bar'); const rec = r('[data-testid="pg-rec"]');
    return l && bar && rec ? { h: Math.round(l.height), gap: Math.round(bar.top - l.bottom), inside: l.top >= rec.top } : null;
  });
  check('the status line is not clipped (>= 18 px tall, above the buttons)', !!geo && geo.h >= 18 && geo.gap >= 0 && geo.inside, JSON.stringify(geo));
  await shot(page, 'locked, saved on the Mac');

  // 2 · the connection drops: said, kept recording, then caught up
  await ctx.setOffline(true);
  await page.waitForFunction(() => /Bağlantı yok/.test(document.querySelector('[data-testid="pg-rec-link"]')?.textContent ?? ''), null, { timeout: 20_000 }).catch(() => {});
  const off = await linkText(page);
  check('offline: the line says no connection, the recorder keeps going', /Bağlantı yok/.test(off) && await page.locator('[data-testid="pg-rec"][data-face="locked"]').count() === 1, off);
  await shot(page, 'offline');
  await sleep(6000);
  await ctx.setOffline(false);
  await page.waitForFunction(() => /Mac'e kaydedildi/.test(document.querySelector('[data-testid="pg-rec-link"]')?.textContent ?? ''), null, { timeout: 30_000 }).catch(() => {});
  await sleep(5000);
  const back = await linkText(page);
  const secs = (s) => { const m = /(\d+):(\d\d)/.exec(s); return m ? Number(m[1]) * 60 + Number(m[2]) : -1; };
  check('back online: the Mac caught up past the drop', /Mac'e kaydedildi/.test(back) && secs(back) > secs(saved1) + 6, `${saved1} → ${back}`);

  // 3 · Pause: the preview; nothing sent
  await page.locator('[data-testid="pg-rec-pause"]').click();
  await page.waitForSelector('[data-testid="pg-rec"][data-face="paused"]', { timeout: 5000 });
  await sleep(1500);
  check('paused: preview with play and Record more', await page.locator('[data-testid="pg-rec-play"]').isEnabled() && await page.locator('[data-testid="pg-rec-more"]').isVisible());
  check('nothing reached send() before the arrow', (await page.evaluate(() => window.__sent.length)) === 0);
  await shot(page, 'paused preview');

  // 4 · Send: the Mac writes it out, the words come back
  await page.locator('[data-testid="pg-rec-send"]').click();
  await sleep(700);
  const note = await page.locator('.chat-cmp-voice-note').first().textContent({ timeout: 2000 }).catch(() => '');
  check('after Send: a transcribing line', /geçiriliyor|gönderiliyor/i.test(note ?? ''), note ?? '');
  await shot(page, 'transcribing');
  await page.waitForFunction(() => window.__sent.length > 0 || (document.querySelector('.chat-cmp-input')?.textContent ?? '').trim().length > 20, null, { timeout: 240_000 }).catch(() => {});
  const words = await page.evaluate(() => window.__sent[0] ?? document.querySelector('.chat-cmp-input')?.textContent ?? '');
  check('the words came back from the Mac', /Bölüm|konuştuk|ekip/i.test(words), words.slice(0, 120));
  await shot(page, 'words back');

  // 5 · the 20-minute take kept on the Mac, as a reloaded chat shows it
  for (const theme of ['dark', 'light']) {
    await page.goto(`${base}?theme=${theme}&lang=tr&mac=1&bubble=${KEPT}`);
    await page.waitForSelector('[data-testid="pg-voice-bubble"]', { timeout: 20_000 }).catch(() => {});
    await sleep(800);
    const len = await page.locator('.pg-voice-len').textContent({ timeout: 2000 }).catch(() => '');
    const text = await page.locator('[data-testid="pg-voice-text"]').textContent({ timeout: 2000 }).catch(() => '');
    // The audio plays through the app's one shared element: tap the middle of the wave, then play.
    const wave = page.locator('[data-testid="pg-voice-wave"]');
    const asked = page.waitForRequest((r) => /\/voice\/take\/.*\/audio/.test(r.url()), { timeout: 10_000 }).then((r) => r.url(), () => '');
    await wave.click({ timeout: 2000 }).catch(() => {});
    await page.locator('.pg-voice-play').click({ timeout: 2000 }).catch(() => {});
    const src = await asked;
    check(`${theme}: the bubble plays the Mac's file at its full length, the words under it`, len === '20:00' && /Bölüm 1/.test(text ?? '') && /\/api\/agent\/voice\/take\/vt_[0-9a-f]{32}\/audio/.test(src ?? ''), `${len} · ${src}`);
    const playing = await page.locator('[data-testid="pg-voice-bubble"][data-state="playing"]').waitFor({ timeout: 8000 }).then(() => true, () => false);
    const at = Number(await wave.getAttribute('aria-valuenow').catch(() => -1));
    check(`${theme}: the audio loads from the Mac and plays from minute 10`, playing && Math.abs(at - 600) < 30, `at ${at}s`);
    await shot(page, `bubble ${theme}`);
  }
} catch (err) {
  check(`finished without a crash: ${err instanceof Error ? err.message : err}`, false);
} finally {
  const realErrors = errors.filter((e) => !/Failed to load resource|ERR_INTERNET_DISCONNECTED|net::ERR/.test(e));
  check('no console error (offline fetch failures are the drop itself)', realErrors.length === 0, realErrors.slice(0, 3).join(' | '));
  writeFileSync(join(OUT, 'phone-long-take.json'), JSON.stringify({ checks, errors }, null, 2));
  await browser.close();
  await server.close();
}
console.log(failed ? `FAIL: ${failed} check(s)` : 'PASS');
process.exit(failed ? 1 : 0);
