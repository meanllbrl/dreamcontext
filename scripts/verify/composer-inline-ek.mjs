#!/usr/bin/env node
/**
 * Every attachment is a chip IN his words, at the caret (owner 2026-12-12 z6ksi9: "tüm dosyalar
 * composer'da inline olacak"), and a voice note with anything in the box lands there as a chip at
 * once and goes with Send (rule 3z5qfkqose). The REAL Composer, held-message bubble and sent
 * bubble (`ItemView`) through scripts/verify/harness/composer-inline-ek, with a stand-in Mac whose
 * words take `--ms` (default 3000) to come out.
 *
 *   node scripts/verify/composer-inline-ek.mjs <fakeMic.wav> <photo.png> <video.webm> [outDir] [--ms 3000] [--shim-mic] [--engine chromium|webkit] [--faces phone,mac]
 *
 * Each face (phone 402x874 @3, glass face, picked from the photo sheet, streamed take; Mac 760x900
 * @2, pasted, hold-to-talk take), dark and light: he writes words, adds a photo, writes, adds a
 * video, writes, records a voice note. Checks: no chip row anywhere; each chip sits in the field
 * where he put it (photo thumbnail labelled Fotoğraf, video first frame + play mark + its length,
 * voice its length within 300 ms of letting go); nothing typed into the box by the voice note; Send
 * empties the box and draws his held bubble with the three chips within 1 s; then ONE message
 * reaches the agent, interleaved in his order, each marker followed by the words after it (the
 * voice note's spoken words first); the sent bubble draws photo, video, voice in that order. The
 * wire is written to OUT/payload-<face>-<theme>.txt. Mac also: cut and paste of the whole box keeps
 * the three chips. No console error. Exit 0 iff all pass.
 *
 * HONEST LIMIT: a browser engine's microphone (or the synthetic one) and a stand-in Mac, not an
 * iPhone and not whisper.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium, webkit } from 'playwright';

const argv = process.argv.slice(2);
const flag = (name) => { const i = argv.indexOf(name); if (i < 0) return null; const v = argv[i + 1]; argv.splice(i, 2); return v; };
const STUB_MS = Number(flag('--ms') ?? 3000);
const ENGINE = flag('--engine') ?? 'chromium';
const FACES = (flag('--faces') ?? 'phone,mac').split(',');
// --shim-mic: a synthetic microphone where the engine's fake device does not open (see stubs.ts).
const SHIM = argv.includes('--shim-mic') ? (argv.splice(argv.indexOf('--shim-mic'), 1), true) : false;
const [MIC, PHOTO, VIDEO, outArg] = argv;
if (!MIC || !PHOTO || !VIDEO) { console.error('usage: composer-inline-ek.mjs <fakeMic.wav> <photo.png> <video.webm> [outDir] [--ms 3000] [--shim-mic] [--engine chromium|webkit]'); process.exit(78); }
const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DASH = join(REPO, 'dashboard');
const HARNESS = join(REPO, 'scripts', 'verify', 'harness', 'composer-inline-ek');
const OUT = outArg ? resolve(outArg) : join(REPO, 'tmp', 'verify-composer-inline-ek');
const MEDIA = { [basename(PHOTO)]: { file: resolve(PHOTO), type: 'image/png' }, [basename(VIDEO)]: { file: resolve(VIDEO), type: 'video/webm' } };
const W1 = 'Bu videodaki hatayı düzelt';
const W2 = 'şu kısım taşıyor';
const W3 = 'bunu da kontrol et';
const SPOKEN = 'Menüdeki boşluk fazla, onu da düzelt.';

const fromDash = (p) => import(pathToFileURL(join(DASH, 'node_modules', p)).href);
const { createServer } = await fromDash('vite/dist/node/index.js');
const react = (await fromDash('@vitejs/plugin-react/dist/index.js')).default;
const NM = join(DASH, 'node_modules');
mkdirSync(OUT, { recursive: true });

// The Mac serves what was dropped by its path (`/api/agent/file?path=…&raw=1`) and a voice take's
// audio by its ref; a middleware (not a page route) so any browser, the iOS Simulator too, gets it.
const stem = (n) => n.replace(/\.[^.]+$/, '');
const macFiles = {
  name: 'mac-files',
  configureServer(srv) {
    srv.middlewares.use((req, res, next) => {
      const url = new URL(req.url ?? '/', 'http://x');
      if (url.pathname.startsWith('/api/agent/file')) {
        const p = basename(url.searchParams.get('path') ?? '');
        // By stem: the phone sends a picked photo as JPEG (ekran.png arrives as ekran.jpg).
        const m = MEDIA[p] ?? Object.entries(MEDIA).find(([k]) => stem(k) === stem(p))?.[1];
        if (!m || !existsSync(m.file)) { res.statusCode = 404; return res.end(); }
        res.setHeader('Content-Type', m.type);
        return res.end(readFileSync(m.file));
      }
      if (/^\/api\/agent\/voice\/take\/vt_[0-9a-f]{32}\/audio/.test(url.pathname)) {
        res.setHeader('Content-Type', 'audio/wav');
        return res.end(readFileSync(resolve(MIC)));
      }
      return next();
    });
  },
};
const server = await createServer({
  configFile: false,
  root: HARNESS,
  logLevel: 'error',
  plugins: [react(), macFiles],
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

const browser = ENGINE === 'webkit'
  ? await webkit.launch()
  : await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${MIC}`, '--autoplay-policy=no-user-gesture-required'] });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const checks = [];
const shots = [];
let failed = 0;
let lastErrors = [];
let lastCtx = null;
const check = (name, cond, detail = '') => {
  checks.push({ name, ok: !!cond, ...(detail ? { detail } : {}) });
  console.log(`  ${cond ? '✓' : '✗'} ${name}${detail ? ` (${detail})` : ''}`);
  if (!cond) failed++;
};

/** The chips in the field, in order. */
const boxChips = (page) => page.evaluate(() => [...document.querySelectorAll('.chat-cmp mark.chat-cmp-hl-img')].map((s) => ({
  kind: s.getAttribute('data-kind') ?? 'picture',
  img: !!s.querySelector('img.chat-cmp-hl-thumb-img'),
  play: !!s.querySelector('.chat-cmp-hl-play'),
  icon: s.querySelector('.chat-cmp-hl-thumb')?.getAttribute('data-icon') ?? null,
  text: (s.textContent ?? '').replace(/\s+/g, ' ').trim(),
  state: s.getAttribute('data-state'),
})));

async function run(face, theme) {
  const phone = face === 'phone';
  const tag = `${ENGINE === 'webkit' ? 'webkit-' : ''}${face}-${theme}`;
  console.log(`\n${tag}`);
  const errors = [];
  lastErrors = errors;
  const ctx = await browser.newContext(phone
    ? { viewport: { width: 402, height: 874 }, deviceScaleFactor: 3, hasTouch: true, ...(ENGINE === 'chromium' ? { permissions: ['microphone'] } : {}) }
    : { viewport: { width: 760, height: 900 }, deviceScaleFactor: 2, ...(ENGINE === 'chromium' ? { permissions: ['microphone', 'clipboard-read', 'clipboard-write'] } : {}) });
  lastCtx = ctx;
  const page = await ctx.newPage();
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
  const input = page.locator('.chat-cmp-input');
  const typeEnd = async (words) => {
    await input.focus();
    await page.evaluate(() => { const el = document.querySelector('.chat-cmp-input'); el.setSelectionRange(el.value.length, el.value.length); });
    await page.keyboard.type(words);
  };
  const add = async (file, type) => {
    if (phone) {
      await page.locator('[data-testid="phone-photo-input"]').setInputFiles([resolve(file)]);
    } else {
      const f = { name: basename(file), type, b64: readFileSync(file).toString('base64') };
      await page.evaluate((one) => {
        const dt = new DataTransfer();
        dt.items.add(new File([Uint8Array.from(atob(one.b64), (c) => c.charCodeAt(0))], one.name, { type: one.type }));
        document.querySelector('.chat-cmp-input').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      }, f);
    }
  };

  await page.goto(`${base}?face=${face}&theme=${theme}&lang=tr&stub=${STUB_MS}${SHIM ? '&shimMic=1' : ''}`);
  await page.waitForSelector('.chat-cmp-input', { timeout: 30_000 });
  await sleep(400);
  await input.click();
  await typeEnd(`${W1} `);

  // 1 · a photo at the caret
  let t0 = Date.now();
  await add(PHOTO, 'image/png');
  await page.waitForFunction(() => [...document.querySelectorAll('.chat-cmp mark.chat-cmp-hl-img')].some((m) => m.querySelector('img.chat-cmp-hl-thumb-img')), null, { timeout: 5000 }).catch(() => {});
  const photoMs = Date.now() - t0;
  await typeEnd(` ${W2} `);

  // 2 · a video at the caret
  t0 = Date.now();
  await add(VIDEO, 'video/webm');
  await page.waitForFunction(() => !!document.querySelector('.chat-cmp mark.chat-cmp-hl-img.is-video img.chat-cmp-hl-thumb-img'), null, { timeout: 5000 }).catch(() => {});
  const videoMs = Date.now() - t0;
  await typeEnd(` ${W3} `);
  await sleep(300);

  const look = await page.evaluate(() => ({
    row: document.querySelectorAll('[data-testid="chat-cmp-chip-row"]').length,
    value: document.querySelector('.chat-cmp-input')?.value ?? '',
    text: document.querySelector('.chat-cmp')?.textContent ?? '',
  }));
  const media = await boxChips(page);
  check('no chip row anywhere', look.row === 0);
  check('photo is a chip in his words within 1 s', media[0]?.kind === 'picture' && media[0]?.img && photoMs < 1300, `${photoMs} ms incl. driver, ${JSON.stringify(media[0])}`);
  check('photo chip reads "Fotoğraf", never the file name', /Fotoğraf/.test(media[0]?.text ?? '') && !/ekran/.test(media[0]?.text ?? ''), media[0]?.text);
  check('video chip in his words within 1 s: first frame, play mark, its length, never the file icon', media[1]?.kind === 'video' && media[1]?.img && media[1]?.play && /\d:\d\d/.test(media[1]?.text ?? '') && media[1]?.icon !== '📄' && videoMs < 1300, `${videoMs} ms, ${JSON.stringify(media[1])}`);
  const order = [W1, W2, W3].map((w) => look.value.indexOf(w));
  check('his words stand around the chips in his order', order.every((i) => i >= 0) && order[0] < order[1] && order[1] < order[2], JSON.stringify(look.value));
  check('no count line ("1 fotoğraf · 1 dosya")', !/\d+\s+(fotoğraf|dosya|photo|file)/i.test(look.text));
  await shot('photo and video inside his words');

  // 3 · a voice note with the box holding something: a chip at the caret at once
  const mic = await page.locator('.chat-cmp-mic').boundingBox();
  const at = { x: mic.x + mic.width / 2, y: mic.y + mic.height / 2 };
  const ptr = (type) => page.locator('.chat-cmp-mic').dispatchEvent(type, { pointerId: 1, pointerType: phone ? 'touch' : 'mouse', isPrimary: true, button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX: at.x, clientY: at.y }, { timeout: 5000 });
  await ptr('pointerdown');
  await page.waitForFunction(() => !!document.querySelector('.chat-cmp-mic.is-recording, [data-testid="pg-rec"]'), null, { timeout: 8000 });
  await sleep(2500);
  const released = Date.now();
  await ptr('pointerup');
  // Letting go adds the take to the message on both faces (owner d3exfa 12 Dec: no paused step,
  // no second send); the phone's recorder closes by itself.
  await page.waitForFunction(() => !!document.querySelector('.chat-cmp mark.chat-cmp-hl-img.is-voice'), null, { timeout: 5000 }).catch(() => {});
  const voiceMs = Date.now() - released;
  await sleep(150);
  const afterVoice = await page.evaluate(() => ({
    value: document.querySelector('.chat-cmp-input')?.value ?? '',
    composer: document.querySelector('.chat-cmp')?.textContent ?? '',
    micDisabled: !!document.querySelector('.chat-cmp-mic')?.disabled,
    recorder: !!document.querySelector('[data-testid="pg-rec-send"]'),
  }));
  const all = await boxChips(page);
  check('a voice chip is in his words soon after letting go, showing its length', all.length === 3 && all[2]?.kind === 'voice' && /\d:\d\d/.test(all[2]?.text ?? '') && voiceMs < 300 + 250, `${all.length} chips, ${voiceMs} ms incl. driver round trip, ${JSON.stringify(all[2])}`);
  check('nothing spoken was typed into the box', !afterVoice.value.includes('Menüdeki'), afterVoice.value.slice(0, 120));
  check('the box never says "Yazıya geçiriliyor…", the mic stays free, no recorder left open', !/Yazıya geçiriliyor/.test(afterVoice.composer) && !afterVoice.micDisabled && !afterVoice.recorder, afterVoice.recorder ? 'recorder still open' : '');
  await shot('voice chip in his words, its words still on their way');

  // 3b (Mac) · cut and paste of the whole box keeps the three chips
  if (!phone) {
    const before = afterVoice.value;
    await input.focus();
    await page.keyboard.press('Meta+A');
    await page.keyboard.press('Meta+X');
    await sleep(200);
    const emptied = await page.evaluate(() => document.querySelector('.chat-cmp-input')?.value ?? '');
    await page.keyboard.press('Meta+V');
    await sleep(500);
    const back = await boxChips(page);
    const backValue = await page.evaluate(() => document.querySelector('.chat-cmp-input')?.value ?? '');
    check('cut and paste of the whole box keeps photo, video and voice chips', emptied === '' && back.length === 3 && back.map((c) => c.kind).join(',') === 'picture,video,voice' && backValue.includes(W3), `${back.map((c) => c.kind).join(',')} | ${backValue.length}/${before.length} chars`);
  }

  // 4 · send while the voice note's words are on their way
  const sendAt = Date.now();
  await page.locator('.chat-cmp-send.is-enabled').last().click();
  await page.waitForFunction(() => !!document.querySelector('[data-testid="pending-voice"][data-held]') && !(document.querySelector('.chat-cmp-input')?.value ?? ''), null, { timeout: 3000 }).catch(() => {});
  const heldMs = Date.now() - sendAt;
  const early = await page.evaluate(() => ({
    sent: window.__sent.length,
    inBox: document.querySelectorAll('.chat-cmp mark.chat-cmp-hl-img').length,
    held: [...document.querySelectorAll('[data-testid="held-words"] mark.chat-cmp-hl-img')].map((m) => m.getAttribute('data-kind') ?? 'picture'),
    heldText: document.querySelector('[data-testid="held-words"]')?.textContent ?? '',
  }));
  check('the box empties and his held bubble is on screen within 1 s', heldMs < 1000 && early.inBox === 0, `${heldMs} ms`);
  check('the held bubble shows his words with photo, video and voice where he put them', early.held.join(',') === 'picture,video,voice' && early.heldText.includes(W2), early.held.join(','));
  check('nothing reached the agent while the words were on their way', early.sent === 0);
  await shot('held bubble: his words and chips, the voice note being written out');

  // 5 · the words come: ONE message, interleaved in his order
  await page.waitForFunction(() => window.__sent.length > 0, null, { timeout: STUB_MS + 15_000 }).catch(() => {});
  await sleep(500);
  const wire = await page.evaluate(() => window.__sent.slice());
  const msg = wire[0] ?? '';
  writeFileSync(join(OUT, `payload-${tag}.txt`), msg);
  check('ONE message reached the agent', wire.length === 1, `${wire.length}`);
  const shape = new RegExp(
    `^${W1}\\s*\\n+\\[Picture 1: [^\\]]+\\]\\s*\\n?\\s*${W2}\\s*\\n+\\[Video 1: [^\\]]+\\]\\s*\\n?\\s*${W3}\\s*\\n+\\[Voice 1: vt_[0-9a-f]{32}\\]\\s*\\n?\\s*${SPOKEN.replace(/[.]/g, '\\.')}\\s*$`,
  );
  check('his words first, each marker followed by the words after it, the voice note\'s spoken words after its marker', shape.test(msg), JSON.stringify(msg));
  await sleep(800);
  const sent = await page.evaluate(() => {
    const b = document.querySelector('[data-testid="sent-message"]');
    const chips = [...(b?.querySelectorAll('mark.chat-cmp-hl-img') ?? [])];
    return {
      held: document.querySelectorAll('[data-testid="pending-voice"]').length,
      chips: chips.map((s) => ({ id: s.getAttribute('data-testid'), img: s.querySelector('img')?.naturalWidth ?? 0, text: (s.textContent ?? '').trim() })),
      text: b?.textContent ?? '',
    };
  });
  check('the sent bubble draws photo, video, voice in his order', sent.chips.map((c) => c.id).join(',') === 'chat-msg-picture,chat-msg-video,chat-msg-voice', JSON.stringify(sent.chips));
  check('sent photo shows its picture, the video its first frame', (sent.chips[0]?.img ?? 0) > 0 && (sent.chips[1]?.img ?? 0) > 0, JSON.stringify(sent.chips.slice(0, 2)));
  check('sent voice chip shows its length', /\d:\d\d/.test(sent.chips[2]?.text ?? ''), JSON.stringify(sent.chips[2]));
  check('the sent bubble keeps his words between the chips', [W1, W2, W3].every((w) => sent.text.includes(w)));
  check('the held bubble gave way to the sent message', sent.held === 0);
  await shot('sent: his words with photo, video and voice where he put them');

  const real = errors.filter((e) => !/Failed to load resource|net::ERR/.test(e));
  check(`${tag}: no console error`, real.length === 0, real.slice(0, 3).join(' | '));
}

try {
  for (const face of FACES) for (const theme of ['dark', 'light']) {
    try { await run(face, theme); } catch (err) {
      console.log('  page errors:', lastErrors.slice(0, 3).join(' || ').slice(0, 2500));
      check(`${face}-${theme} finished without a crash: ${err instanceof Error ? err.message : err}`, false);
    } finally { await lastCtx?.close().catch(() => {}); }
  }
} finally {
  writeFileSync(join(OUT, `composer-inline-ek${ENGINE === 'webkit' ? '-webkit' : ''}.json`), JSON.stringify({ engine: ENGINE, stubMs: STUB_MS, checks, shots }, null, 2));
  await browser.close();
  await server.close();
}
console.log(failed ? `FAIL: ${failed} check(s)` : 'PASS');
process.exit(failed ? 1 : 0);
