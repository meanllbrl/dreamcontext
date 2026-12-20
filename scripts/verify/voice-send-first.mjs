#!/usr/bin/env node
/**
 * A voice message goes first and is written out where it went (owner 2026-12-07: "önce
 * gitmeli, orada çevrilmeye çalışılmalı"), driven in the REAL Composer through the
 * phone-composer harness at 390x844 in Turkish. The Mac is a stand-in (`?stub=<ms>` in the
 * harness stubs): a streamed take whose words take <ms> to come out, as a real Mac's whisper.
 *
 *   node scripts/verify/voice-send-first.mjs <fakeMic.wav> [outDir] [--repo <checkout>] [--ms 4000]
 *
 * MEASURES, from the press on the send arrow: when his message is first on screen (the voice
 * bubble), and when its words reach the agent (`send`). `--repo` runs the same steps against
 * another checkout (the code before the change) for the before number.
 * CHECKS (this checkout): the bubble is on screen within 1 s of the arrow while the words are
 * still on their way, says it is being written out, then is the sent message with its words; a
 * take nobody understood keeps its bubble with Try again and Remove, nothing is sent, Remove
 * takes it away. No console error. Exit 0 iff every check passed.
 *
 * HONEST LIMIT: Chromium's fake microphone and a stand-in Mac (its delay is the real median
 * from this Mac's voice log), not an iPhone and not real whisper.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const argv = process.argv.slice(2);
const flag = (name) => { const i = argv.indexOf(name); if (i < 0) return null; const v = argv[i + 1]; argv.splice(i, 2); return v; };
const repoArg = flag('--repo');
const STUB_MS = Number(flag('--ms') ?? 4000);
const [MIC, outArg] = argv;
if (!MIC) { console.error('usage: voice-send-first.mjs <fakeMic.wav> [outDir] [--repo <checkout>] [--ms 4000]'); process.exit(78); }
const HERE = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const REPO = repoArg ? resolve(repoArg) : HERE;
const BEFORE = !!repoArg;
const DASH = join(REPO, 'dashboard');
const HARNESS = join(REPO, 'scripts', 'verify', 'harness', 'phone-composer');
const OUT = outArg ? resolve(outArg) : join(HERE, 'tmp', 'verify-voice-send-first');
const tag = BEFORE ? 'once' : 'sonra';

const fromDash = (p) => import(pathToFileURL(join(HERE, 'dashboard', 'node_modules', p)).href);
const { createServer } = await fromDash('vite/dist/node/index.js');
const react = (await fromDash('@vitejs/plugin-react/dist/index.js')).default;
const NM = join(HERE, 'dashboard', 'node_modules');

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
  server: { port: 0, host: '127.0.0.1', fs: { allow: [REPO, HERE, DASH] } },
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
async function shot(page, what) {
  n += 1;
  const file = join(OUT, `${tag}-${n}.png`);
  await page.screenshot({ path: file });
  console.log(`  shot ${file} (${what})`);
  return file;
}

/** Record a locked take for `ms`, then press the send arrow; returns when the arrow was pressed. */
async function recordAndSend(page, ms) {
  await page.waitForSelector('.chat-cmp-mic', { timeout: 30_000 });
  await sleep(500);
  const b = await page.locator('.chat-cmp-mic').boundingBox();
  const c = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  await pointer(page, '.chat-cmp-mic', 'pointerdown', c.x, c.y);
  await sleep(800);
  await pointer(page, '.chat-cmp-mic', 'pointermove', c.x, c.y - 80);
  await sleep(100);
  await pointer(page, '.chat-cmp-mic', 'pointerup', c.x, c.y - 80);
  await page.waitForSelector('[data-testid="pg-rec"][data-face="locked"]', { timeout: 15_000 });
  await sleep(ms);
  // Every piece on the (stand-in) Mac before the arrow, as in a take that streamed: the wait
  // measured is the words', not the upload's.
  await page.waitForFunction(() => /Mac'e kaydedildi/.test(document.querySelector('[data-testid="pg-rec-link"]')?.textContent ?? ''), null, { timeout: 15_000 }).catch(() => {});
  // First sight of each, in page time, from the press on the arrow.
  await page.evaluate(() => {
    const w = window;
    w.__seen = {};
    const look = () => {
      const now = performance.now();
      if (w.__seen.bubble == null && document.querySelector('[data-testid="pending-voice"]')) w.__seen.bubble = now;
      if (w.__seen.sent == null && document.querySelector('[data-testid="sent-message"]')) w.__seen.sent = now;
      if (w.__seen.garbled == null && document.querySelector('[data-testid="pending-voice"][data-status="garbled"]')) w.__seen.garbled = now;
    };
    new MutationObserver(look).observe(document.body, { subtree: true, childList: true, attributes: true });
    document.querySelector('[data-testid="pg-rec-send"]').addEventListener('pointerdown', () => { w.__seen.click = performance.now(); }, { capture: true });
    document.querySelector('[data-testid="pg-rec-send"]').addEventListener('click', () => { w.__seen.click ??= performance.now(); }, { capture: true });
  });
  await page.locator('[data-testid="pg-rec-send"]').click();
}
const seen = (page) => page.evaluate(() => {
  const s = window.__seen ?? {};
  const at = (k) => (s[k] != null && s.click != null ? Math.round(s[k] - s.click) : null);
  return { bubbleMs: at('bubble'), sentMs: at('sent'), garbledMs: at('garbled'), sent: window.__sent.slice() };
});

const result = { tag, stubMs: STUB_MS, repo: REPO };
try {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, permissions: ['microphone'], hasTouch: true });
  const page = await ctx.newPage();
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e)));

  // 1 · a take sent: when is it on screen, when do its words reach the agent
  await page.goto(`${base}?theme=dark&lang=tr&stub=${STUB_MS}`);
  await recordAndSend(page, 3000);
  await sleep(600);
  const early = await seen(page);
  await shot(page, BEFORE ? '0.6 s after the arrow' : 'the bubble, 0.6 s after the arrow');
  await page.waitForFunction(() => window.__sent.length > 0, null, { timeout: STUB_MS + 20_000 }).catch(() => {});
  await sleep(400);
  const done = await seen(page);
  await shot(page, 'the words are there');
  result.send = { bubbleMs: done.bubbleMs, sentMs: done.sentMs, sent: done.sent };
  console.log(`  ${tag}: on screen ${done.bubbleMs ?? done.sentMs} ms after the arrow (bubble ${done.bubbleMs}), words to the agent at ${done.sentMs} ms`);
  if (!BEFORE) {
    check('the bubble is on screen within 1 s of the arrow', early.bubbleMs != null && early.bubbleMs < 1000, `${early.bubbleMs} ms`);
    check('nothing reached the agent while the words were on their way', early.sent.length === 0);
    const note = await page.locator('[data-testid="pending-voice-note"]').count();
    check('the words came and went as the message (the bubble gave way to it)', done.sent.length === 1 && /Ses kaydı önce gitsin/.test(done.sent[0]) && note === 0, done.sent[0]?.slice(0, 80));
    check('the words reached the agent only after the Mac wrote them out', done.sentMs != null && done.sentMs >= STUB_MS - 200, `${done.sentMs} ms`);
    const sentBubble = await page.locator('[data-testid="sent-message"] [data-testid="pg-voice-text"]').textContent({ timeout: 2000 }).catch(() => '');
    check('the sent message is his voice bubble with its words', /Ses kaydı önce gitsin/.test(sentBubble ?? ''), sentBubble ?? '');
  }

  // 2 · a take nobody understood (after only)
  if (!BEFORE) {
    await page.goto(`${base}?theme=dark&lang=tr&stub=1500&garble=1`);
    await recordAndSend(page, 2500);
    await sleep(500);
    const midNote = await page.locator('[data-testid="pending-voice-note"]').textContent({ timeout: 2000 }).catch(() => '');
    check('while written out the bubble says so', /geçiriliyor/i.test(midNote ?? ''), midNote ?? '');
    await page.waitForSelector('[data-testid="pending-voice"][data-status="garbled"]', { timeout: 20_000 }).catch(() => {});
    await sleep(300);
    const g = await seen(page);
    const gNote = await page.locator('[data-testid="pending-voice-note"]').textContent({ timeout: 2000 }).catch(() => '');
    check('not understood: the bubble stays with its recording and says so', g.garbledMs != null && /Anlayamadım/.test(gNote ?? '') && await page.locator('[data-testid="pending-voice"] .pg-voice-play').count() === 1, gNote ?? '');
    check('not understood: nothing was sent to the agent', g.sent.length === 0);
    check('not understood: Try again and Remove are offered', await page.locator('[data-testid="pending-voice-retry"]').isVisible() && await page.locator('[data-testid="pending-voice-remove"]').isVisible());
    await shot(page, 'not understood: kept, Try again / Remove');
    await page.locator('[data-testid="pending-voice-remove"]').click();
    await sleep(300);
    check('Remove takes the bubble away', await page.locator('[data-testid="pending-voice"]').count() === 0);
    // Light theme, the bubble while written out.
    await page.goto(`${base}?theme=light&lang=tr&stub=${STUB_MS}`);
    await recordAndSend(page, 2000);
    await sleep(600);
    await shot(page, 'light: the bubble while written out');
  }
} catch (err) {
  check(`finished without a crash: ${err instanceof Error ? err.message : err}`, false);
} finally {
  const realErrors = errors.filter((e) => !/Failed to load resource|net::ERR/.test(e));
  check('no console error', realErrors.length === 0, realErrors.slice(0, 3).join(' | '));
  writeFileSync(join(OUT, `voice-send-first-${tag}.json`), JSON.stringify({ ...result, checks, errors }, null, 2));
  await browser.close();
  await server.close();
}
console.log(failed ? `FAIL: ${failed} check(s)` : 'PASS');
process.exit(failed ? 1 : 0);
