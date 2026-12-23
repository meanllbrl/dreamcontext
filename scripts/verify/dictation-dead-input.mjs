#!/usr/bin/env node
/**
 * Dictation with a dead microphone (a headset swap, a wake): the REAL composer in the
 * composer-voice harness, on the browser path, with synthetic streams (no microphone is opened).
 *
 *   dreamcontext builder heavy -- node scripts/verify/dictation-dead-input.mjs
 *
 * An input of only zeros is replaced once by the current default; a working one, also one that
 * falls silent, is kept. The desktop's own path is `cargo test mic::` (desktop/src-tauri).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DASH = join(REPO, 'dashboard');
const HARNESS = join(REPO, 'scripts', 'verify', 'harness', 'composer-voice');
const TAG = process.argv[2] || 'run';
const OUT = process.argv[3] ? resolve(process.argv[3]) : join(REPO, 'tmp', 'verify-mic-split', TAG);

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
  server: { port: 0, host: '127.0.0.1', fs: { allow: [REPO] } },
  optimizeDeps: { entries: [join(HARNESS, 'index.html')] },
});
await server.listen();
const base = server.resolvedUrls.local[0];

const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// No real or Chromium-fake device is asked for: every stream is synthesised in the page.
const fakeMic = (kinds) => {
  window.__gum = [];
  navigator.mediaDevices.getUserMedia = async () => {
    const kind = kinds[Math.min(window.__gum.length, kinds.length - 1)];
    const ctx = new AudioContext(); await ctx.resume();
    const osc = ctx.createOscillator(); const g = ctx.createGain(); const out = ctx.createMediaStreamDestination();
    g.gain.value = kind === 'zeros' ? 0 : 0.2;
    osc.connect(g); g.connect(out); osc.start();
    // A voice, not a drone: louder and quieter, as the speech gate expects.
    if (kind !== 'zeros') setInterval(() => { g.gain.value = g.gain.value > 0.1 ? 0.002 : 0.2; }, 200);
    if (kind === 'voice-then-zeros') setTimeout(() => { g.disconnect(); }, 900);
    window.__gum.push({ kind, stream: out.stream });
    return out.stream;
  };
};
const cases = [
  ['input opens but gives only zeros, the next one works', ['zeros', 'voice'], 4000, 2, true],
  ['a dead input that stays dead is re-opened once, not for ever', ['zeros'], 6000, 2, false],
  ['a working input is not touched', ['voice'], 4000, 1, true],
  ['a working input that falls silent is not touched', ['voice-then-zeros'], 5000, 1, true],
];
let failed = 0;
await Promise.all(cases.map(async ([name, kinds, hold, opens, sent], n) => {
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  const errors = []; page.on('pageerror', (e) => errors.push(String(e)));
  await page.addInitScript(fakeMic, kinds);
  await page.goto(`${base}?mode=chat&theme=light&perm=granted`);
  await page.waitForSelector('.chat-cmp-mic'); await sleep(800);
  const press = (t) => page.locator('.chat-cmp-mic').dispatchEvent(t, { pointerId: 1, pointerType: 'mouse', isPrimary: true, button: 0, buttons: t === 'pointerdown' ? 1 : 0 });
  await press('pointerdown'); await sleep(hold);
  const during = await page.evaluate(() => window.__gum.map((x) => `${x.kind}:${x.stream.getTracks()[0].readyState}`));
  await press('pointerup'); await sleep(700);
  const cls = await page.locator('.chat-cmp-mic').getAttribute('class');
  const label = `${await page.locator('.chat-cmp-mic').getAttribute('aria-label')} | ${await page.locator('.chat-cmp-mic').getAttribute('title')}`;
  const live = await page.evaluate(() => window.__gum.filter((x) => x.stream.getTracks().some((t) => t.readyState === 'live')).length);
  await page.screenshot({ path: join(OUT, `case${n}.png`) });
  const saysNoSound = label.includes('No sound reached');
  const ok = saysNoSound === !sent && during.length === opens && live === 0 && !errors.length;
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}\n   during=${JSON.stringify(during)} liveAfter=${live} expectSent=${sent} class=${cls} label=${label} ${errors.join(';')}`);
}));
await browser.close(); await server.close(); process.exit(failed ? 1 : 0);
