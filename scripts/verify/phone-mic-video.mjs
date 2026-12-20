#!/usr/bin/env node
/**
 * The phone's Safari microphone hint and a big video made smaller before it is sent (2026-12-13),
 * driven in the REAL Composer through the phone-composer harness (Vite dev, real CSS) at 390x844
 * and 1440x900. No build.
 *
 *   node scripts/verify/phone-mic-video.mjs <video over 20 MB> [outDir]
 *   BROWSER=webkit|chromium (default webkit: the iPhone's engine)
 *
 * MIC HINT: the page is made a Home Screen app (navigator.standalone) whose microphone permission
 * reads `prompt`; the first mic press shows the hint row once, "Got it" closes it, a reload and a
 * second press never show it again. A page whose permission reads `granted` never shows it.
 * VIDEO: the picked video's chip says "Making it smaller…", then its popover says "X MB → Y MB";
 * the file the stand-in Mac received is the smaller .mp4. No console error. Exit 0 iff every check passed.
 *
 * HONEST LIMIT: a desktop engine's encoder and fake microphone, not an iPhone (the iPhone Simulator
 * numbers are in the task).
 */
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium, webkit } from 'playwright';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DASH = join(REPO, 'dashboard');
const HARNESS = join(REPO, 'scripts', 'verify', 'harness', 'phone-composer');
const VIDEO = process.argv[2] ? resolve(process.argv[2]) : '';
const OUT = process.argv[3] ? resolve(process.argv[3]) : join(REPO, 'tmp', 'verify-phone-mic-video');
const ENGINE = process.env.BROWSER === 'chromium' ? chromium : webkit;
if (!VIDEO || statSync(VIDEO).size <= 20 * 1024 * 1024) { console.error('usage: phone-mic-video.mjs <video over 20 MB> [outDir]'); process.exit(78); }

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
      { find: /^mediabunny$/, replacement: join(DASH, 'node_modules', 'mediabunny') },
    ],
    dedupe: ['react', 'react-dom'],
  },
  server: { port: 0, host: '127.0.0.1', fs: { allow: [REPO] } },
  optimizeDeps: { entries: [join(HARNESS, 'index.html')] },
});
await server.listen();
const base = server.resolvedUrls.local[0];

const launchArgs = ENGINE === chromium ? { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] } : {};
const browser = await ENGINE.launch(launchArgs);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const report = [];
let failed = 0;
const check = (row, name, cond, detail = '') => {
  row.checks.push({ name, ok: !!cond, ...(detail ? { detail } : {}) });
  console.log(`    ${cond ? '✓' : '✗'} ${row.id}: ${name}${detail ? ` (${detail})` : ''}`);
  if (!cond) failed++;
};

/** Makes the page a Home Screen app whose microphone permission reads `state`, with a fake mic. */
const homeScreenApp = (state) => `
  Object.defineProperty(navigator, 'standalone', { get: () => true, configurable: true });
  const q = navigator.permissions && navigator.permissions.query ? navigator.permissions.query.bind(navigator.permissions) : null;
  Object.defineProperty(navigator, 'permissions', { configurable: true, value: { query: (d) => d && d.name === 'microphone' ? Promise.resolve({ state: ${JSON.stringify(state)} }) : (q ? q(d) : Promise.reject(new Error('no'))) } });
  if (!navigator.mediaDevices || ${JSON.stringify(ENGINE !== chromium)}) {
    const fake = async () => {
      const ctx = new AudioContext();
      const osc = ctx.createOscillator(); const dst = ctx.createMediaStreamDestination();
      osc.connect(dst); osc.start();
      return dst.stream;
    };
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: fake, enumerateDevices: async () => [{ kind: 'audioinput', deviceId: 'fake', label: 'Fake', groupId: '' }], addEventListener() {}, removeEventListener() {} } });
  }
`;

async function micCentre(page) {
  const b = await page.locator('.chat-cmp-mic').boundingBox();
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}
const pointer = (page, type, x, y) => page.locator('.chat-cmp-mic').dispatchEvent(type, {
  pointerId: 1, pointerType: 'touch', isPrimary: true, button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX: x, clientY: y,
});
async function tapMic(page) {
  const c = await micCentre(page);
  await pointer(page, 'pointerdown', c.x, c.y);
  await sleep(120);
  await pointer(page, 'pointerup', c.x, c.y);
}

/** The chip is drawn BEHIND the textarea (the mirror), so the tap lands on the field at its spot. */
async function tapChip(page, chip) {
  const b = await chip.boundingBox();
  if (b) await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
}

const SIZES = [{ w: 390, h: 844, scale: 2 }, { w: 1440, h: 900, scale: 1 }];
const videoBytes = readFileSync(VIDEO);

try {
  for (const size of SIZES) {
    // ── MIC HINT ───────────────────────────────────────────────────────────────────────
    {
      const id = `mic-${size.w}`;
      const row = { id, shots: {}, checks: [], errors: [] };
      const ctx = await browser.newContext({ viewport: { width: size.w, height: size.h }, deviceScaleFactor: size.scale, hasTouch: true, ...(ENGINE === chromium ? { permissions: ['microphone'] } : {}) });
      await ctx.addInitScript(homeScreenApp('prompt'));
      const page = await ctx.newPage();
      page.on('console', (m) => { if (m.type() === 'error') row.errors.push(m.text()); });
      page.on('pageerror', (e) => row.errors.push(String(e)));
      await page.goto(`${base}?theme=dark`);
      await page.waitForSelector('.chat-cmp-mic', { timeout: 20_000 });
      await page.evaluate(() => localStorage.removeItem('dc-phone-mic-hint'));
      await sleep(400);
      check(row, 'before the press: no hint', await page.locator('[data-testid="pg-mic-hint"]').count() === 0);
      await tapMic(page);
      const shown = await page.locator('[data-testid="pg-mic-hint"]').waitFor({ timeout: 6000 }).then(() => true, () => false);
      await sleep(500);
      check(row, 'Home Screen app, permission prompt: the press shows the Safari hint', shown);
      if (shown) {
        const text = (await page.locator('[data-testid="pg-mic-hint"]').textContent()) ?? '';
        check(row, 'the hint names the setting', /Settings › Apps › Safari › Microphone › Allow/.test(text), text.slice(0, 120));
        const box = await page.locator('[data-testid="pg-mic-hint"]').boundingBox();
        const onTop = await page.evaluate(() => {
          const b = document.querySelector('[data-testid="pg-mic-hint-ok"]').getBoundingClientRect();
          const hit = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
          return !!hit && !!hit.closest('[data-testid="pg-mic-hint"]');
        });
        check(row, 'the hint is seen while the take runs (not under the recorder)', onTop);
        check(row, 'the hint sits inside the screen',!!box && box.x >= 0 && box.x + box.width <= size.w + 1 && box.y >= 0 && box.y + box.height <= size.h + 1, box ? `${Math.round(box.x)},${Math.round(box.y)} ${Math.round(box.width)}x${Math.round(box.height)}` : 'none');
      }
      const shot = join(OUT, `${id}-01-hint.png`);
      await sleep(300);
      await page.screenshot({ path: shot });
      row.shots.hint = shot;
      if (shown) {
        await page.locator('[data-testid="pg-mic-hint-ok"]').click();
        await sleep(300);
        check(row, '"Got it" closes it', await page.locator('[data-testid="pg-mic-hint"]').count() === 0);
      }
      // Drop the take, reload, press again: once per install.
      if (await page.locator('[data-testid="pg-rec-cancel"]').count()) await page.locator('[data-testid="pg-rec-cancel"]').click().catch(() => {});
      await page.reload();
      await page.waitForSelector('.chat-cmp-mic', { timeout: 20_000 });
      await sleep(400);
      await tapMic(page);
      await sleep(1500);
      check(row, 'after a reload, a second press: no hint (once per install)', await page.locator('[data-testid="pg-mic-hint"]').count() === 0);
      await ctx.close();

      // Allowed in Safari's settings: never shown.
      const ctx2 = await browser.newContext({ viewport: { width: size.w, height: size.h }, deviceScaleFactor: size.scale, hasTouch: true, ...(ENGINE === chromium ? { permissions: ['microphone'] } : {}) });
      await ctx2.addInitScript(homeScreenApp('granted'));
      const page2 = await ctx2.newPage();
      page2.on('pageerror', (e) => row.errors.push(String(e)));
      await page2.goto(`${base}?theme=dark`);
      await page2.waitForSelector('.chat-cmp-mic', { timeout: 20_000 });
      await sleep(400);
      await tapMic(page2);
      await sleep(1500);
      check(row, 'permission granted: the hint never shows', await page2.locator('[data-testid="pg-mic-hint"]').count() === 0);
      await ctx2.close();
      check(row, 'no console error', row.errors.length === 0, row.errors.join(' | ').slice(0, 300));
      report.push(row);
    }

    // ── VIDEO ──────────────────────────────────────────────────────────────────────────
    {
      const id = `video-${size.w}`;
      const row = { id, shots: {}, checks: [], errors: [] };
      const ctx = await browser.newContext({ viewport: { width: size.w, height: size.h }, deviceScaleFactor: size.scale, hasTouch: true });
      const page = await ctx.newPage();
      page.on('console', (m) => { if (m.type() === 'error') row.errors.push(m.text()); });
      page.on('pageerror', (e) => row.errors.push(String(e)));
      row.uploads = [];
      await page.goto(`${base}?theme=dark`);
      await page.waitForSelector('.chat-cmp-mic', { timeout: 20_000 });
      await sleep(400);
      row.encoder = await page.evaluate(async () => {
        if (typeof VideoEncoder === 'undefined') return 'no VideoEncoder';
        const s = await VideoEncoder.isConfigSupported({ codec: 'avc1.640028', width: 1920, height: 1080, bitrate: 5_000_000 }).catch((e) => ({ supported: false, e: String(e) }));
        return s.supported ? 'avc ok' : 'avc unsupported';
      });
      console.log(`    · ${id}: encoder ${row.encoder}`);
      const t0 = Date.now();
      await page.locator('[data-testid="phone-photo-input"]').setInputFiles([{ name: basename(VIDEO).replace(/\.\w+$/, '.mov'), mimeType: 'video/quicktime', buffer: videoBytes }]);
      await sleep(600);
      const chip = page.locator('[data-testid="chat-cmp-hl-img"]').first();
      check(row, 'the video becomes a chip', await chip.waitFor({ timeout: 8000 }).then(() => true, () => false));
      // While it is being made smaller: the chip's popover note.
      await tapChip(page, chip);
      await sleep(400);
      row.shots.compressing = join(OUT, `${id}-01-compressing.png`);
      await page.screenshot({ path: row.shots.compressing });
      const compressingSeen = await page.getByText('Making it smaller…').count() > 0;
      check(row, 'while it works the chip says "Making it smaller…"', compressingSeen);
      await page.keyboard.press('Escape').catch(() => {});
      // Wait for the upload (the smaller file or, on a failure, the original).
      // Sent in parts: done once requests have come and then stopped for 3 s.
      const done = await (async () => {
        let last = -1, quietSince = 0;
        for (let i = 0; i < 800; i++) {
          row.uploads = await page.evaluate(() => window.__drops ?? []);
          if (row.uploads.length !== last) { last = row.uploads.length; quietSince = Date.now(); }
          else if (last > 0 && Date.now() - quietSince > 3000) return true;
          await sleep(250);
        }
        return false;
      })();
      row.seconds = Math.round((Date.now() - t0 - 3000) / 100) / 10;
      check(row, 'the video was sent', done, `${row.seconds} s`);
      if (row.uploads.length) row.uploads = [{ name: row.uploads[row.uploads.length - 1].name, bytes: row.uploads.reduce((s, u) => s + u.bytes, 0), parts: row.uploads.length }];
      await tapChip(page, chip);
      await sleep(500);
      const sizeText = (await page.locator('[data-testid="phone-file-size"]').first().textContent().catch(() => '')) ?? '';
      row.sizeText = sizeText;
      row.shots.after = join(OUT, `${id}-02-before-after.png`);
      await page.screenshot({ path: row.shots.after });
      const up = row.uploads[0];
      if (row.encoder === 'avc ok') {
        check(row, 'the chip says the size before and after', /→/.test(sizeText), sizeText);
        check(row, 'the Mac received the smaller .mp4', !!up && /\.mp4$/i.test(up.name) && up.bytes > 0 && up.bytes <= videoBytes.length * 0.8, up ? `${up.name} ${(up.bytes / 1048576).toFixed(1)} MB of ${(videoBytes.length / 1048576).toFixed(1)} MB` : 'none');
      } else {
        check(row, 'no encoder here: the original is sent unchanged, chip shows one size', !!up && !/→/.test(sizeText), up ? `${up.name} ${(up.bytes / 1048576).toFixed(1)} MB · ${sizeText}` : 'none');
      }
      check(row, 'no console error', row.errors.length === 0, row.errors.join(' | ').slice(0, 300));
      report.push(row);
      await ctx.close();
    }
  }
} finally {
  await browser.close();
  await server.close();
}
writeFileSync(join(OUT, 'report.json'), JSON.stringify(report, null, 2));
for (const r of report) console.log(`${r.id}: ${r.checks.filter((c) => c.ok).length}/${r.checks.length} checks${r.sizeText ? ` · ${r.sizeText}` : ''}`);
console.log(failed ? `FAILED: ${failed} check(s)` : `PASS: every check (${OUT})`);
process.exit(failed ? 1 : 0);
