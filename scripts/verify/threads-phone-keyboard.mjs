#!/usr/bin/env node
/**
 * Threads on the phone with the keyboard coming up (owner 2026-12-15: "Threads kısmı klavye
 * açılışında kompozör takibi bozuluyor"). The threads-phone harness (the real ThreadSendBox,
 * Composer and CSS inside `.threads-instance--phone`) at 390x844, with `<html>` carrying the box
 * `useAppViewport` writes in the moment iOS has already reported the keyboard (`--app-h` cut to
 * the visible area) while the layer's layout box is still the whole screen (`--app-bottom` ≈ 0):
 * the state the owner's recording shows. A panel the keyboard's size stands for the keys.
 *
 *   node scripts/verify/threads-phone-keyboard.mjs <outDir> [--prefix result] [--before]
 *
 * CHECK (not with --before): the composer card ends above the keyboard, on it (≤ 12 px gap).
 * HONEST LIMIT: Chromium at a phone width replaying iOS's numbers, not an iPhone.
 */
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DASH = join(REPO, 'dashboard');
const HARNESS = join(REPO, 'scripts', 'verify', 'harness', 'threads-phone');
const args = process.argv.slice(2);
const before = args.includes('--before');
const pi = args.indexOf('--prefix');
const PREFIX = pi >= 0 ? args[pi + 1] : 'result';
const positional = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--prefix');
const OUT = positional[0] ? resolve(positional[0]) : join(REPO, 'tmp', 'verify-threads-phone-keyboard');

const W = 390;
const H = 844;
const KEYS = 336; // the keyboard with its form bar, iPhone portrait
const GAP = 10; // iOS 26's form-bar gap (keyboardGapOf)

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
const browser = await chromium.launch();
let failed = 0;
try {
  // The reference picture is 1206 px wide: the shot is drawn at that width.
  const ctx = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1206 / W, hasTouch: true });
  const page = await ctx.newPage();
  await page.goto(`${base}?theme=dark&view=thread`);
  const wrap = '[data-testid="threads-composer"]';
  await page.waitForSelector(`${wrap} .chat-cmp-input`, { timeout: 30_000 });
  await page.locator(`${wrap} .chat-cmp-input`).first().focus();
  await page.evaluate(({ h, keys, gap }) => {
    const root = document.documentElement;
    root.style.setProperty('--app-top', '0px');
    root.style.setProperty('--app-h', `${h - keys + gap}px`);
    root.style.setProperty('--app-bottom', `${-gap}px`);
    root.dataset.keyboard = '';
    const kb = document.createElement('div');
    kb.id = 'fake-keyboard';
    kb.style.cssText = `position:fixed;left:0;right:0;bottom:0;height:${keys - gap}px;z-index:99999;background:#2b2b2e;border-top:1px solid #444;display:grid;place-items:center;color:#9a9aa0;font:600 15px system-ui`;
    kb.textContent = 'keyboard';
    document.body.appendChild(kb);
  }, { h: H, keys: KEYS, gap: GAP });
  await page.waitForTimeout(500);
  const file = join(OUT, `${PREFIX}.png`);
  await page.screenshot({ path: file });
  const card = await page.locator(`${wrap} .chat-cmp-card`).first().boundingBox();
  const kbTop = H - (KEYS - GAP);
  const bottom = card ? card.y + card.height : NaN;
  console.log(`composer card bottom ${Math.round(bottom)} px, keyboard top ${kbTop} px -> ${file}`);
  if (!before) {
    const ok = card && bottom <= kbTop + 1 && kbTop - bottom <= 12;
    console.log(`  ${ok ? '✓' : '✗'} the composer sits on the keyboard, not under it`);
    if (!ok) failed++;
  }
} finally {
  await browser.close();
  await server.close();
}
process.exit(failed ? 1 : 0);
