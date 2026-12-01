#!/usr/bin/env node
/**
 * `whiteboard mockup` on the open board (task tahta-parca, observed criterion):
 *
 *   dreamcontext builder heavy -- node scripts/verify/whiteboard-mockup.mjs [--out <dir>]
 *
 * Scratch vault, the built CLI and app (lib/app.mjs, build: true). Two screens are placed with
 * `whiteboard mockup`, the board is opened at 1440 px and screenshotted; then only b's stored
 * source is edited, `mockup --refresh <b>` runs, and a second screenshot WITHOUT a reload must show
 * the new picture (b's file changed, a's did not). Console errors and failed requests are findings.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { openApp } from './lib/app.mjs';
import { markAnnouncementsSeen } from './lib/measure.mjs';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? d : process.argv[i + 1]; };
const out = resolve(arg('out', join('tmp', 'whiteboard-mockup')));
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const REPO = resolve(new URL('../..', import.meta.url).pathname);
const CLI = join(REPO, 'dist', 'index.js');
const screen = (title, color, rows) => `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;font:16px -apple-system,sans-serif;width:390px;background:#fff}header{background:${color};color:#fff;padding:24px 20px;font-weight:700;font-size:24px}li{padding:16px 20px;border-bottom:1px solid #eee;font-size:18px}</style></head><body><header>${title}</header><ul style="list-style:none;margin:0;padding:0">${rows.map((r) => `<li>${r}</li>`).join('')}</ul></body></html>`;

const app = await openApp({ suite: 'whiteboard-mockup', build: true });
const finding = (s) => app.findings.push(s);
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(?:CLAUDE|DREAMCONTEXT_)/.test(k)));
const cli = (...args) => {
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd: app.proj, env: { ...env, HOME: app.home }, encoding: 'utf-8' });
  if (r.status !== 0) throw new Error(`dreamcontext ${args.join(' ')} failed: ${r.stderr}${r.stdout}`);
  return r.stdout;
};
// /super/first-read: the Chat landing asks an owner-only route; the scratch browser holds no owner key (403, not this change).
const NOISE = /favicon|hot-update|\/@vite|sockjs|ws:\/\/|\/super\/first-read|status of 403/;
const browser = await chromium.launch();
let page = null;
try {
  writeFileSync(join(app.proj, 'a.html'), screen('Bugün', '#2f6fde', ['Elif Yılmaz · 16:00', 'Kaan Vural · 17:00', 'Deniz Ak · 18:30']));
  writeFileSync(join(app.proj, 'b.html'), screen('Hafta', '#16a34a', ['Pazartesi · 4 ders', 'Salı · 2 ders', 'Çarşamba · 5 ders']));
  cli('whiteboard', 'create', 'Demo');
  const placed = JSON.parse(cli('whiteboard', 'mockup', 'demo', 'a.html', 'b.html', '--section', 'ekran', '--json'));
  const [a, b] = placed.pictures;
  const board = join(app.proj, '_dream_context', 'whiteboards', 'demo');
  const fileOf = (id) => JSON.parse(/```json\n([\s\S]*?)```/.exec(readFileSync(join(board, 'demo.excalidraw.md'), 'utf8'))[1]).elements.find((e) => e.id === id)?.fileId;
  const before = { a: fileOf(a.id), b: fileOf(b.id) };

  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await markAnnouncementsSeen(context, app.base);
  page = await context.newPage();
  page.on('console', (m) => { if (m.type() === 'error' && !NOISE.test(m.text())) finding(`console: ${m.text().slice(0, 200)}`); });
  page.on('pageerror', (e) => finding(`crash: ${String(e.message).slice(0, 200)}`));
  page.on('requestfailed', (r) => { if (!NOISE.test(r.url())) finding(`failed request: ${new URL(r.url()).pathname}`); });
  page.on('response', (r) => { if (r.status() >= 400 && !NOISE.test(r.url())) finding(`${r.status()}: ${new URL(r.url()).pathname}`); });
  await page.goto(`${app.base}/?vault=proj#wb=demo`, { waitUntil: 'load' });
  await page.getByText('Whiteboard', { exact: true }).first().click(); // the top bar tab
  await page.getByText('Demo', { exact: true }).first().click({ timeout: 15_000 }).catch(() => {}); // the board, when the list opens first
  await page.locator('.excalidraw canvas.static').first().waitFor({ state: 'visible', timeout: 90_000 }); // the app opens slowly under memory pressure
  await sleep(4000);
  await page.locator('.excalidraw canvas.interactive, .excalidraw canvas.static').first().click({ position: { x: 5, y: 5 } }).catch(() => {});
  await page.keyboard.press('Shift+1'); // zoom to fit the board
  await sleep(2500);
  await page.screenshot({ path: join(out, 'mockup-1-placed.png') });

  // Only b's stored copy changes; --refresh shoots it again and swaps it in place.
  const stored = join(board, 'mockups', 'ekran', 'b.html');
  writeFileSync(stored, screen('Hafta · güncel', '#dc2626', ['Pazartesi · 6 ders', 'Salı · 3 ders', 'Çarşamba · 5 ders', 'Perşembe · 1 ders']));
  const t0 = Date.now();
  cli('whiteboard', 'mockup', 'demo', '--refresh', b.id, '--json');
  const refreshMs = Date.now() - t0;
  const after = { a: fileOf(a.id), b: fileOf(b.id) };
  if (after.a !== before.a) finding('refresh changed a (only b was edited)');
  if (after.b === before.b) finding('refresh did not change b\'s picture');
  await sleep(6000); // the open board picks the change up by itself; no reload
  await page.screenshot({ path: join(out, 'mockup-2-refreshed.png') });
  console.log(JSON.stringify({ a: a.id, b: b.id, before, after, refreshMs, shots: [join(out, 'mockup-1-placed.png'), join(out, 'mockup-2-refreshed.png')] }));
  await context.close();
} catch (err) {
  if (page) await page.screenshot({ path: join(out, 'mockup-fail.png') }).catch(() => {});
  finding(`could not finish: ${err instanceof Error ? err.message : err}`);
} finally {
  await browser.close().catch(() => {});
}
process.exit(await app.finish());
