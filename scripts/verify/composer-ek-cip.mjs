#!/usr/bin/env node
/**
 * Attachments sit on a chip row above his words, and a voice note with anything in the box lands
 * there as a chip at once (owner 2026-12-12: "Çipler üstte, yazı altta"; "ses kaydı da chip olarak
 * gelsin gönderdiğimde gitsin"). The REAL Composer, held-message bubble and sent bubble
 * (`ItemView`) through scripts/verify/harness/composer-ek-cip, with a stand-in Mac whose words take
 * `--ms` (default 3000) to come out.
 *
 *   node scripts/verify/composer-ek-cip.mjs <fakeMic.wav> <photo.png> <video.webm> [outDir] [--ms 3000]
 *
 * Each of phone 402x874 @3x (glass face, picked from the photo sheet, streamed take) and Mac
 * 760x900 @2 (pasted, hold-to-talk take), dark and light: he writes words, attaches a photo and a
 * video (chips on the row within 1 s: photo thumbnail, video first frame + play mark + length, never
 * the file icon, no count line), records a voice note (a voice chip within 300 ms of letting go,
 * nothing typed into the box, the mic free again), presses send while its words are on their way
 * (the box empties and his held bubble is on screen within 1 s; nothing reaches the agent yet),
 * then ONE message reaches the agent: his words first, then [Picture 1], [Video 1], [Voice 1] with
 * the spoken words; the sent bubble draws the same row. No console error. Exit 0 iff all pass.
 *
 * HONEST LIMIT: Chromium's fake microphone and a stand-in Mac, not an iPhone and not whisper.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const argv = process.argv.slice(2);
const flag = (name) => { const i = argv.indexOf(name); if (i < 0) return null; const v = argv[i + 1]; argv.splice(i, 2); return v; };
const STUB_MS = Number(flag('--ms') ?? 3000);
// --shim-mic: a synthetic microphone where Chromium's fake device does not open (see stubs.ts).
const SHIM = argv.includes('--shim-mic') ? (argv.splice(argv.indexOf('--shim-mic'), 1), true) : false;
const [MIC, PHOTO, VIDEO, outArg] = argv;
if (!MIC || !PHOTO || !VIDEO) { console.error('usage: composer-ek-cip.mjs <fakeMic.wav> <photo.png> <video.webm> [outDir] [--ms 3000]'); process.exit(78); }
const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DASH = join(REPO, 'dashboard');
const HARNESS = join(REPO, 'scripts', 'verify', 'harness', 'composer-ek-cip');
const OUT = outArg ? resolve(outArg) : join(REPO, 'tmp', 'verify-composer-ek-cip');
const MEDIA = { [basename(PHOTO)]: { file: resolve(PHOTO), type: 'image/png' }, [basename(VIDEO)]: { file: resolve(VIDEO), type: 'video/webm' } };
const WORDS = 'Bu videodaki hatayı düzelt, fotoğraftaki gibi olsun';

const fromDash = (p) => import(pathToFileURL(join(DASH, 'node_modules', p)).href);
const { createServer } = await fromDash('vite/dist/node/index.js');
const react = (await fromDash('@vitejs/plugin-react/dist/index.js')).default;
const NM = join(DASH, 'node_modules');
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
    ],
    dedupe: ['react', 'react-dom'],
  },
  server: { port: 0, host: '127.0.0.1', fs: { allow: [REPO, DASH] } },
  optimizeDeps: { entries: [join(HARNESS, 'index.html')] },
});
await server.listen();
const base = server.resolvedUrls.local[0];

const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${MIC}`, '--autoplay-policy=no-user-gesture-required'] });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const checks = [];
const shots = [];
let failed = 0;
let lastErrors = [];
let lastPage = null;
let lastCtx = null;
const check = (name, cond, detail = '') => {
  checks.push({ name, ok: !!cond, ...(detail ? { detail } : {}) });
  console.log(`  ${cond ? '✓' : '✗'} ${name}${detail ? ` (${detail})` : ''}`);
  if (!cond) failed++;
};

async function run(face, theme) {
  const phone = face === 'phone';
  const tag = `${face}-${theme}`;
  console.log(`\n${tag}`);
  const errors = [];
  lastErrors = errors;
  const ctx = await browser.newContext(phone
    ? { viewport: { width: 402, height: 874 }, deviceScaleFactor: 3, permissions: ['microphone'], hasTouch: true }
    : { viewport: { width: 760, height: 900 }, deviceScaleFactor: 2, permissions: ['microphone'] });
  // The Mac serves what was dropped by its path (`/api/agent/file?path=…&raw=1`).
  await ctx.route('**/api/agent/file**', (route) => {
    const p = new URL(route.request().url()).searchParams.get('path') ?? '';
    // By stem: the phone sends a picked photo as JPEG (ekran.png arrives as ekran.jpg).
    const stem = (n) => n.replace(/\.[^.]+$/, "");
    const m = MEDIA[basename(p)] ?? Object.entries(MEDIA).find(([k]) => stem(k) === stem(basename(p)))?.[1];
    return m ? route.fulfill({ status: 200, contentType: m.type, body: readFileSync(m.file) }) : route.fulfill({ status: 404, body: '' });
  });
  lastCtx = ctx;
  // …and a voice take's audio by its ref (`/api/agent/voice/take/<ref>/audio`).
  await ctx.route(/\/api\/agent\/voice\/take\/vt_[0-9a-f]{32}\/audio/, (route) => route.fulfill({ status: 200, contentType: 'audio/wav', body: readFileSync(resolve(MIC)) }));
  const page = await ctx.newPage();
  lastPage = page;
  const fileReqs = [];
  page.on('response', (r) => { if (/agent\/file/.test(r.url())) fileReqs.push(r.status() + ' ' + r.url().replace(/^https?:\/\/[^\/]+/, '').slice(0, 110)); });
  page.on('requestfailed', (r) => { if (/agent\/file/.test(r.url())) fileReqs.push('FAILED ' + r.url().slice(0, 110)); });
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e.stack ?? e)));
  let n = 0;
  const shot = async (what) => {
    n += 1;
    const file = join(OUT, `${tag}-${n}.png`);
    await page.screenshot({ path: file });
    shots.push({ file, what });
    console.log(`  shot ${file} (${what})`);
  };
  const rowCount = () => page.locator('[data-testid="chat-cmp-chip-row"] [data-row-id]').count();

  await page.goto(`${base}?face=${face}&theme=${theme}&lang=tr&stub=${STUB_MS}${SHIM ? "&shimMic=1" : ""}`);
  await page.waitForSelector('.chat-cmp-input', { timeout: 30_000 });
  await sleep(400);
  await page.locator('.chat-cmp-input').click();
  await page.keyboard.type(WORDS);

  // 1 · a photo and a video
  const t0 = Date.now();
  if (phone) {
    await page.locator('[data-testid="phone-photo-input"]').setInputFiles([resolve(PHOTO), resolve(VIDEO)]);
  } else {
    const files = Object.entries(MEDIA).map(([name, m]) => ({ name, type: m.type, b64: readFileSync(m.file).toString('base64') }));
    await page.evaluate((list) => {
      const dt = new DataTransfer();
      for (const f of list) dt.items.add(new File([Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0))], f.name, { type: f.type }));
      document.querySelector('.chat-cmp-input').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    }, files);
  }
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="chat-cmp-chip-row"] [data-row-id] .chat-chip-thumb-img').length >= 2, null, { timeout: 5000 }).catch(() => {});
  const mediaMs = Date.now() - t0;
  const look = await page.evaluate(() => {
    const row = document.querySelector('[data-testid="chat-cmp-chip-row"]');
    const chips = [...(row?.querySelectorAll('[data-row-id]') ?? [])].map((s) => ({
      img: !!s.querySelector('.chat-chip-thumb-img'),
      play: !!s.querySelector('.chat-chip-play'),
      icon: s.querySelector('.chat-chip-thumb')?.getAttribute('data-icon') ?? null,
      label: s.querySelector('.chat-chip-label')?.textContent ?? '',
    }));
    const box = document.querySelector('.chat-cmp-input');
    const rowAbove = !!row && !!box && row.getBoundingClientRect().bottom <= box.getBoundingClientRect().top + 1;
    return { chips, rowAbove, text: document.querySelector('.chat-cmp-body, .chat-cmp')?.textContent ?? '' };
  });
  check('photo and video are chips on the row within 1 s', look.chips.length === 2 && mediaMs < 1000 + 300, `${look.chips.length} chips, ${mediaMs} ms (incl. driver)`);
  check('the row sits above his words', look.rowAbove);
  check('photo chip: its thumbnail, no file name', look.chips[0]?.img && !/ekran\.png/.test(look.chips[0]?.label ?? ''), JSON.stringify(look.chips[0]));
  check('video chip: first frame, play mark and its length, never the file icon', look.chips[1]?.img && look.chips[1]?.play && /\d:\d\d/.test(look.chips[1]?.label ?? '') && look.chips[1]?.icon !== '📄', JSON.stringify(look.chips[1]));
  check('no count line ("1 fotoğraf · 1 dosya")', !/\d+\s+(fotoğraf|dosya|photo|file)/i.test(look.text));
  await shot('photo + video on the row above his words');

  // 2 · a voice note with the box holding something
  // Hold, speak, let go (both faces): the box holds something, so the take becomes a chip.
  const mic = await page.locator('.chat-cmp-mic').boundingBox();
  const at = { x: mic.x + mic.width / 2, y: mic.y + mic.height / 2 };
  const ptr = (type) => page.locator('.chat-cmp-mic').dispatchEvent(type, { pointerId: 1, pointerType: phone ? 'touch' : 'mouse', isPrimary: true, button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX: at.x, clientY: at.y }, { timeout: 5000 });
  await ptr('pointerdown');
  await page.waitForFunction(() => !!document.querySelector('.chat-cmp-mic.is-recording, [data-testid="pg-rec"]'), null, { timeout: 8000 });
  await sleep(2500);
  let released = Date.now();
  await ptr('pointerup');
  // The phone keeps its recorder open on letting go (paused); its own send puts the take in the
  // message ('Mesaja ekle' while the box holds something), unchanged by this work.
  if (phone) {
    await page.waitForSelector('[data-testid="pg-rec-send"]', { timeout: 5000 });
    const label = await page.locator('[data-testid="pg-rec-send"]').getAttribute('aria-label');
    check('the phone recorder offers to add the take to the message', /ekle/i.test(label ?? ''), label ?? '');
    released = Date.now();
    await page.locator('[data-testid="pg-rec-send"]').click();
  }
  await page.waitForFunction(() => !!document.querySelector('[data-testid="chat-cmp-chip-row"] .is-voice, [data-testid="chat-cmp-chip-row"] .chat-chip-wave'), null, { timeout: 5000 }).catch(() => {});
  const voiceMs = Date.now() - released;
  await sleep(150);
  const afterVoice = await page.evaluate(() => ({
    value: document.querySelector('.chat-cmp-input')?.value ?? '',
    composer: document.querySelector('.chat-cmp')?.textContent ?? '',
    micDisabled: !!document.querySelector('.chat-cmp-mic')?.disabled,
  }));
  check('a voice chip is on the row soon after letting go', (await rowCount()) === 3 && voiceMs < 300 + 250, `${await rowCount()} chips, ${voiceMs} ms incl. driver round trip`);
  check('nothing was typed into the box', afterVoice.value === WORDS, afterVoice.value.slice(0, 80));
  check('the box never says "Yazıya geçiriliyor…" and the mic stays free', !/Yazıya geçiriliyor/.test(afterVoice.composer) && !afterVoice.micDisabled);
  await shot('voice chip on the row, words still on their way');

  // 3 · send while the voice note's words are on their way
  const sendAt = Date.now();
  await page.locator('.chat-cmp-send.is-enabled').last().click();
  await page.waitForFunction(() => !!document.querySelector('[data-testid="pending-voice"][data-held]') && !(document.querySelector('.chat-cmp-input')?.value ?? ''), null, { timeout: 3000 }).catch(() => {});
  const heldMs = Date.now() - sendAt;
  const early = await page.evaluate(() => ({ sent: window.__sent.length, rows: document.querySelectorAll('[data-testid="chat-cmp-chip-row"] [data-row-id]').length }));
  check('the box empties and his held bubble is on screen within 1 s', heldMs < 1000, `${heldMs} ms`);
  check('nothing reached the agent while the words were on their way', early.sent === 0);
  check('the box row is empty after send', early.rows === 0);
  await shot('held bubble: his words and chips, the voice note being written out');

  // 4 · the words come: ONE message, his words first, then each marker with its note
  await page.waitForFunction(() => window.__sent.length > 0, null, { timeout: STUB_MS + 15_000 }).catch(() => {});
  await sleep(500);
  const wire = await page.evaluate(() => window.__sent.slice());
  const msg = wire[0] ?? '';
  const order = ['[Picture 1:', '[Video 1:', '[Voice 1:'].map((m) => msg.indexOf(m));
  check('ONE message reached the agent', wire.length === 1, `${wire.length}`);
  check('his words first, then Picture 1, Video 1, Voice 1 in row order', msg.startsWith(WORDS) && order.every((i) => i > 0) && order[0] < order[1] && order[1] < order[2], JSON.stringify(msg.slice(0, 400)));
  check('the voice note\'s words follow its marker', /\[Voice 1: [^\]]+\]\n+Menüdeki boşluk fazla/.test(msg));
  const sentRow = await page.evaluate(() => {
    const row = document.querySelector('[data-testid="sent-message"] [data-testid="chat-msg-chip-row"]');
    return { chips: row ? row.querySelectorAll('[data-row-id], .chat-chip').length : 0, held: document.querySelectorAll('[data-testid="pending-voice"]').length };
  });
  check('the sent bubble draws the same row (photo, video, voice)', sentRow.chips >= 3, `${sentRow.chips}`);
  await sleep(800);
  const sentLook = await page.evaluate(() => {
    const row = document.querySelector('[data-testid="sent-message"] [data-testid="chat-msg-chip-row"]');
    const slots = [...(row?.querySelectorAll('[data-row-id]') ?? row?.querySelectorAll('.chat-chip') ?? [])];
    return slots.map((s) => ({ img: s.querySelector('img')?.naturalWidth ?? null, src: s.querySelector('img')?.getAttribute('src')?.slice(0, 90) ?? null, icon: s.querySelector('.chat-chip-thumb')?.getAttribute('data-icon') ?? null, label: s.querySelector('.chat-chip-label')?.textContent ?? '' }));
  });
  check('sent photo chip shows its picture', (sentLook[0]?.img ?? 0) > 0, JSON.stringify(sentLook[0]));
  if (!((sentLook[0]?.img ?? 0) > 0)) console.log('  file requests:', fileReqs.join(' | '));
  check('sent voice chip shows its length', /\d:\d\d/.test(sentLook[2]?.label ?? ''), JSON.stringify(sentLook[2]));
  check('the held bubble gave way to the sent message', sentRow.held === 0);
  await shot('sent: his words and the same row');

  const real = errors.filter((e) => !/Failed to load resource|net::ERR/.test(e));
  check(`${tag}: no console error`, real.length === 0, real.slice(0, 3).join(' | '));
}

try {
  for (const face of ['phone', 'mac']) for (const theme of ['dark', 'light']) {
    try { await run(face, theme); } catch (err) { console.log("  page errors:", lastErrors.slice(0, 3).join(" || ").slice(0, 2500)); console.log("  dom:", await lastPage?.evaluate(() => JSON.stringify({ mics: document.querySelectorAll(".chat-cmp-mic").length, btns: [...document.querySelectorAll(".chat-cmp button")].map((b) => b.className.split(" ").slice(0, 2).join(".")).slice(0, 14), rec: document.querySelector("[data-testid=pg-rec]")?.outerHTML.slice(0, 200) ?? null })).catch((e) => String(e))); check(`${face}-${theme} finished without a crash: ${err instanceof Error ? err.message : err}`, false); } finally { await lastCtx?.close().catch(() => {}); }
  }
} finally {
  writeFileSync(join(OUT, 'composer-ek-cip.json'), JSON.stringify({ stubMs: STUB_MS, checks, shots }, null, 2));
  await browser.close();
  await server.close();
}
console.log(failed ? `FAIL: ${failed} check(s)` : 'PASS');
process.exit(failed ? 1 : 0);
