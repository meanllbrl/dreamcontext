#!/usr/bin/env node
/**
 * The phone's wide composer card and its recorder (owner 2026-12-05), driven in the REAL Composer
 * through the phone-composer harness (Vite dev, real CSS, the phone glass face, Chromium's fake
 * microphone) at 390x844, dark and light. No build.
 *
 *   node scripts/verify/phone-composer-wide.mjs [outDir]
 *
 * States shot (01..06 per theme): idle, typing a long text, two attachments, recording expanded
 * (finger held), recording locked (a tap), preview before send (paused).
 * CHECKS: the text spans the card (>= 330 px at 390); the buttons sit on their own row under the
 * text; two photo chips stay inside the text field (no row above it); the held mic expands into
 * the recorder with the lock rail; a tap leaves it recording, locked (Delete, Pause, Send); a held
 * press let go pauses into the preview (play, Record more, the real waveform); nothing reached
 * /stt or send() before the arrow; Send then ends the take (one /stt). Busy: Stop is a pill in the
 * button row. No console error. Exit 0 iff every check passed.
 *
 * HONEST LIMIT: Chromium's fake microphone and mouse-type pointer events, not an iPhone's touch.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DASH = join(REPO, 'dashboard');
const HARNESS = join(REPO, 'scripts', 'verify', 'harness', 'phone-composer');
const OUT = process.argv[2] ? resolve(process.argv[2]) : join(REPO, 'tmp', 'verify-phone-composer-wide');
const THEMES = (process.env.THEMES || 'dark,light').split(',');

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
const report = [];
let failed = 0;
const check = (row, name, cond, detail = '') => {
  row.checks.push({ name, ok: !!cond, ...(detail ? { detail } : {}) });
  if (!cond) { failed++; console.log(`    ✗ ${row.id}: ${name}${detail ? ` (${detail})` : ''}`); }
};

/** The bottom of the phone: the last message, the card and anything rising above it. */
async function shot(page, name) {
  const file = join(OUT, `${name}.png`);
  await page.screenshot({ path: file, clip: { x: 0, y: 844 - 420, width: 390, height: 420 } });
  return file;
}
const pointer = (page, sel, type, x, y) => page.locator(sel).dispatchEvent(type, {
  pointerId: 1, pointerType: 'touch', isPrimary: true, button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX: x, clientY: y,
});
async function micCentre(page) {
  const b = await page.locator('.chat-cmp-mic').boundingBox();
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}
const LONG = 'The recording flow feels rough. While I talk I want to see a live waveform, hear it back before it goes, and never send by accident.';

/** A small real PNG for the photo picker. */
function png(color) {
  return Buffer.from(`iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==`, 'base64');
}

try {
  for (const theme of THEMES) {
    const id = `${theme}-390`;
    const row = { id, shots: {}, checks: [], errors: [] };
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, permissions: ['microphone'], hasTouch: true });
    const page = await ctx.newPage();
    page.on('console', (m) => { if (m.type() === 'error') row.errors.push(m.text()); });
    page.on('pageerror', (e) => row.errors.push(String(e)));
    const n = (i) => `${String(i).padStart(2, '0')}`;
    const go = async (q = '') => {
      await page.goto(`${base}?theme=${theme}${q}`);
      await page.waitForSelector('.chat-cmp-mic', { timeout: 20_000 });
      await sleep(400);
    };

    // 1 · idle
    await go();
    const field = await page.locator('.chat-cmp-input').boundingBox();
    const tool = await page.locator('.chat-cmp-toolbar').boundingBox();
    check(row, 'the text field spans the card (>= 330 px)', field.width >= 330, `${Math.round(field.width)} px`);
    check(row, 'the buttons sit on their own row under the text', tool.y >= field.y + field.height - 2, `field bottom ${Math.round(field.y + field.height)}, row top ${Math.round(tool.y)}`);
    check(row, 'idle: the mic is the filled button, no send arrow', await page.locator('.chat-cmp-mic').isVisible() && !(await page.locator('.chat-cmp-send:not(.is-stop)').isVisible()));
    row.shots.idle = await shot(page, `${id}-${n(1)}-idle`);

    // 2 · typing a long text
    await page.locator('.chat-cmp-input').click();
    await page.keyboard.type(LONG, { delay: 0 });
    await sleep(350);
    const typed = await page.locator('.chat-cmp-input').boundingBox();
    const lines = Math.round((typed.height - 15) / 22);
    check(row, 'typing: the send arrow replaces the mic', await page.locator('.chat-cmp-send.is-enabled').isVisible() && !(await page.locator('.chat-cmp-mic').isVisible()));
    check(row, 'typing: the long sentence takes few lines (<= 4)', lines <= 4, `${lines} lines, ${Math.round(typed.width)} px wide`);
    row.shots.typing = await shot(page, `${id}-${n(2)}-typing`);

    // 3 · two attachments, inside the text
    await go();
    await page.locator('[data-testid="phone-photo-input"]').setInputFiles([
      { name: 'screen-1.png', mimeType: 'image/png', buffer: png() },
      { name: 'screen-2.png', mimeType: 'image/png', buffer: png() },
    ]);
    await sleep(900);
    // Focused at the end of the text, not clicked: a click on a chip opens its popover.
    await page.locator('.chat-cmp-input').focus();
    await page.keyboard.press('End');
    await page.keyboard.type('Write about these two', { delay: 0 });
    await sleep(350);
    const chips = await page.locator('.chat-cmp-hl [data-ref-id]').count();
    const fieldA = await page.locator('.chat-cmp-field').boundingBox();
    const bodyA = await page.locator('.chat-cmp-body').boundingBox();
    check(row, 'attachments: chips sit inside the text, nothing stacked above the field', chips >= 2 && fieldA.y - bodyA.y < 12, `chips ${chips}, field ${Math.round(fieldA.y - bodyA.y)} px under the body top`);
    row.shots.attachments = await shot(page, `${id}-${n(3)}-attachments`);

    // 4 · recording expanded (finger held)
    await go();
    let c = await micCentre(page);
    await pointer(page, '.chat-cmp-mic', 'pointerdown', c.x, c.y);
    await page.waitForSelector('[data-testid="pg-rec"][data-face="holding"]', { timeout: 8000 });
    await sleep(1200);
    check(row, 'held: the mic expands into the recorder with the lock rail', await page.locator('.pg-rec-lock').isVisible() && await page.locator('.pg-rec-meter').isVisible());
    check(row, 'held: nothing under the recorder shows through (field, clip, voice note hidden)',
      await page.evaluate(() => ['.chat-cmp-body', '.chat-cmp-photobtn', '.chat-cmp-micsplit'].every((s) => { const e = document.querySelector(s); return !e || getComputedStyle(e).opacity === '0'; })));
    const recBox = await page.locator('[data-testid="pg-rec"]').boundingBox();
    check(row, 'held: the recorder spans the card', recBox.width >= 360, `${Math.round(recBox.width)} px`);
    row.shots.holding = await shot(page, `${id}-${n(4)}-recording-held`);
    // slide up onto the lock
    await pointer(page, '.chat-cmp-mic', 'pointermove', c.x, c.y - 80);
    await sleep(100);
    await pointer(page, '.chat-cmp-mic', 'pointerup', c.x, c.y - 80);
    await sleep(300);
    check(row, 'slide up then let go: still recording, locked (Delete, Pause, Send)', await page.locator('[data-testid="pg-rec"][data-face="locked"]').count() === 1);
    await page.locator('[data-testid="pg-rec-cancel"]').click();
    await sleep(300);
    check(row, 'Delete drops the take: back to the card, nothing sent', await page.locator('[data-testid="pg-rec"]').count() === 0 && await page.evaluate(() => window.__stt) === 0);

    // 5 · recording locked (a tap)
    c = await micCentre(page);
    await pointer(page, '.chat-cmp-mic', 'pointerdown', c.x, c.y);
    await sleep(120);
    await pointer(page, '.chat-cmp-mic', 'pointerup', c.x, c.y);
    await page.waitForSelector('[data-testid="pg-rec"][data-face="locked"]', { timeout: 8000 });
    await sleep(2300);
    check(row, 'a tap: the recorder stays open hands free, with Delete, Pause, Send',
      await page.locator('[data-testid="pg-rec-pause"]').isVisible() && await page.locator('[data-testid="pg-rec-send"]').isVisible() && await page.locator('[data-testid="pg-rec-cancel"]').isVisible());
    check(row, 'the clock runs while locked', (await page.locator('.pg-rec-time').textContent()) !== '0:00', await page.locator('.pg-rec-time').textContent());
    row.shots.locked = await shot(page, `${id}-${n(5)}-recording-locked`);

    // 6 · preview (pause)
    await page.locator('[data-testid="pg-rec-pause"]').click();
    await page.waitForSelector('[data-testid="pg-rec"][data-face="paused"]', { timeout: 5000 });
    await sleep(400);
    const bars = await page.locator('.pg-rec-peaks i').count();
    check(row, 'paused: the preview has play, Record more and the take\'s waveform', bars > 10 && await page.locator('[data-testid="pg-rec-play"]').isEnabled() && await page.locator('[data-testid="pg-rec-more"]').isVisible(), `${bars} bars`);
    const t1 = await page.locator('.pg-rec-time').textContent();
    await sleep(1200);
    check(row, 'paused: the clock holds', (await page.locator('.pg-rec-time').textContent()) === t1, t1);
    check(row, 'nothing reached /stt or send() before the arrow', await page.evaluate(() => window.__stt) === 0 && (await page.evaluate(() => window.__sent.length)) === 0);
    row.shots.preview = await shot(page, `${id}-${n(6)}-preview`);
    await page.locator('[data-testid="pg-rec-more"]').click();
    await sleep(500);
    check(row, 'Record more goes back to recording (locked)', await page.locator('[data-testid="pg-rec"][data-face="locked"]').count() === 1);
    await page.locator('[data-testid="pg-rec-send"]').click();
    await sleep(400);
    check(row, 'Send ends the take: one /stt, the recorder closes', await page.evaluate(() => window.__stt) === 1 && await page.locator('[data-testid="pg-rec"]').count() === 0);
    // a hold let go pauses straight into the preview
    await go();
    c = await micCentre(page);
    await pointer(page, '.chat-cmp-mic', 'pointerdown', c.x, c.y);
    await page.waitForSelector('[data-testid="pg-rec"][data-face="holding"]', { timeout: 8000 });
    await sleep(1500);
    await pointer(page, '.chat-cmp-mic', 'pointerup', c.x, c.y);
    await sleep(400);
    check(row, 'a hold let go pauses into the preview, nothing sent', await page.locator('[data-testid="pg-rec"][data-face="paused"]').count() === 1 && await page.evaluate(() => window.__stt) === 0);

    // busy: Stop is a pill in the row
    await go('&busy=1');
    const stop = await page.locator('.chat-cmp-send.is-stop').boundingBox();
    const stopText = (await page.locator('.chat-cmp-send.is-stop').textContent()) ?? '';
    const fieldB = await page.locator('.chat-cmp-input').boundingBox();
    check(row, 'busy: Stop is a labelled pill in the button row; the text keeps its width', /Stop/.test(stopText) && stop.y >= fieldB.y + fieldB.height - 2 && fieldB.width >= 330, `${stopText} · field ${Math.round(fieldB.width)} px`);
    row.shots.busy = await shot(page, `${id}-07-busy`);

    check(row, 'no console error', row.errors.length === 0, row.errors.join(' | ').slice(0, 300));
    report.push(row);
    await ctx.close();
  }
} finally {
  await browser.close();
  await server.close();
}
writeFileSync(join(OUT, 'report.json'), JSON.stringify(report, null, 2));
for (const r of report) {
  const ok = r.checks.filter((c) => c.ok).length;
  console.log(`${r.id}: ${ok}/${r.checks.length} checks`);
}
console.log(failed ? `FAILED: ${failed} check(s)` : `PASS: every check (${OUT})`);
process.exit(failed ? 1 : 0);
