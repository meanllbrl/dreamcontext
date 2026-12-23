#!/usr/bin/env node
/**
 * The desktop's recorder row on the REAL `Composer` (harness/composer-voice), driven by mouse and
 * keys with Chromium's synthetic microphone, never this Mac's:
 *
 *   dreamcontext builder heavy -- node scripts/verify/composer-mac-recorder.mjs [tag]
 *
 * Every state is photographed in light and dark at 390, 460 and 1440 px, with overflow measured.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DASH = join(REPO, 'dashboard');
const HARNESS = join(REPO, 'scripts', 'verify', 'harness', 'composer-voice');
const OUT = join(REPO, 'tmp', 'verify-composer-mac-recorder', process.argv[2] || 'run');
mkdirSync(OUT, { recursive: true });

const fromDash = (p) => import(pathToFileURL(join(DASH, 'node_modules', p)).href);
const { createServer } = await fromDash('vite/dist/node/index.js');
const react = (await fromDash('@vitejs/plugin-react/dist/index.js')).default;
const mod = (n) => join(DASH, 'node_modules', n);
const server = await createServer({
  configFile: false, root: HARNESS, logLevel: 'error', plugins: [react()],
  define: { __DC_VERSION__: JSON.stringify('0.0.0-harness') },
  resolve: {
    alias: [
      { find: /^react$/, replacement: mod('react') }, { find: /^react\/(.*)$/, replacement: join(mod('react'), '$1') },
      { find: /^react-dom$/, replacement: mod('react-dom') }, { find: /^react-dom\/(.*)$/, replacement: join(mod('react-dom'), '$1') },
      { find: /^@tanstack\/react-query$/, replacement: join(mod('@tanstack'), 'react-query') },
    ],
    dedupe: ['react', 'react-dom'],
  },
  server: { port: 0, host: '127.0.0.1', fs: { allow: [REPO, DASH] } },
});
await server.listen();
const base = server.resolvedUrls.local[0];
const browser = await chromium.launch({
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
});

const results = [];
const check = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  results.push({ name, got, want, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`);
};

async function open(theme, width, chord = 'Shift%2BKeyV') {
  const ctx = await browser.newContext({ viewport: { width, height: 420 }, permissions: ['microphone'] });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(`${base}?mode=chat&theme=${theme}&lang=en&chord=${chord}`);
  await page.waitForSelector('.chat-cmp-mic', { timeout: 20_000 });
  await page.waitForTimeout(400);
  const face = () => page.evaluate(() => document.querySelector('.chat-cmp-card').dataset.take ?? null);
  const until = (want) => page.waitForFunction((w) => (document.querySelector('.chat-cmp-card').dataset.take ?? null) === w, want, { timeout: 5000 }).then(() => want, face);
  const mic = () => page.locator('.chat-cmp-mic').boundingBox().then((b) => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 }));
  const shot = async (state) => {
    await page.waitForTimeout(250);
    await page.screenshot({ path: join(OUT, `${state}-${theme}-${width}.png`) });
    check(`${theme} ${width} ${state}: nothing cut`, await page.evaluate(() => {
      const card = document.querySelector('.chat-cmp-card').getBoundingClientRect();
      const out = [...document.querySelectorAll('.chat-cmp-toolbar *')].filter((e) => {
        if (!e.checkVisibility({ visibilityProperty: true })) return false;
        const r = e.getBoundingClientRect();
        return r.width > 0 && (r.right > card.right + 0.5 || r.left < card.left - 0.5);
      });
      // Two parts of the row on top of each other.
      const parts = [...document.querySelectorAll('.chat-cmp-take-lead, .chat-cmp-take-line, .chat-cmp-right, .chat-cmp-take-acts')]
        .map((e) => e.getBoundingClientRect()).filter((r) => r.width > 0).sort((a, b) => a.left - b.left);
      return out.length + parts.filter((r, i) => i > 0 && r.left < parts[i - 1].right - 0.5).length;
    }), 0);
  };
  return { ctx, page, errors, face, until, mic, shot };
}

async function flow(theme, width) {
  const { ctx, page, errors, face, until, mic, shot } = await open(theme, width);
  const tag = `${theme} ${width}`;
  const h0 = await page.locator('.chat-cmp-card').evaluate((e) => e.offsetHeight);
  const at = await mic();
  // A hold: the mic stays under the pointer, up locks, letting go changes nothing.
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  check(`${tag} a press holds`, await until('holding'), 'holding');
  const now = await mic();
  check(`${tag} the mic does not move under the pointer`, [Math.round(now.x - at.x), Math.round(now.y - at.y)], [0, 0]);
  await page.waitForTimeout(700);
  await shot('holding');
  await page.mouse.move(at.x, at.y - 70, { steps: 4 });
  check(`${tag} up locks`, await until('locked'), 'locked');
  await page.mouse.up();
  await page.waitForTimeout(150);
  check(`${tag} letting go keeps recording`, await face(), 'locked');
  await shot('locked');
  check(`${tag} the card keeps its height`, await page.locator('.chat-cmp-card').evaluate((e) => e.offsetHeight), h0);
  await page.getByTestId('take-pause').click();
  check(`${tag} pause`, await until('paused'), 'paused');
  await shot('paused');
  check(`${tag} the paused take plays`, await page.getByTestId('take-play').isEnabled(), true);
  await page.getByTestId('take-more').click();
  check(`${tag} record more`, await until('locked'), 'locked');
  await page.getByTestId('take-cancel').click();
  check(`${tag} cancel`, await until(null), null);
  await shot('deleted');
  await page.getByTestId('take-deleted-act').click();
  check(`${tag} undo is the paused take`, await until('paused'), 'paused');
  await page.locator('body').press('Escape');
  check(`${tag} esc throws a paused take away`, await page.getByTestId('take-deleted').waitFor({ timeout: 2000 }).then(() => true, () => false), true);
  // Words in the box stay readable, and the take joins them.
  await page.locator('.chat-cmp-input').fill('Look at the pricing page and tell me what is missing');
  await page.keyboard.down('Shift');
  await page.keyboard.down('KeyV');
  check(`${tag} the chord holds, over an Undo`, await until('holding'), 'holding');
  await shot('keys');
  await page.keyboard.down('ArrowUp');
  await page.keyboard.down('ArrowUp');
  await page.keyboard.up('ArrowUp');
  await page.keyboard.up('KeyV');
  await page.keyboard.up('Shift');
  check(`${tag} the arrow locks and the release sends nothing`, await until('locked'), 'locked');
  check(`${tag} no key typed`, await page.locator('.chat-cmp-input').inputValue(), 'Look at the pricing page and tell me what is missing');
  check(`${tag} the button adds`, (await page.getByTestId('take-send').innerText()).trim().startsWith('Add'), true);
  await shot('words');
  check(`${tag} no console errors`, errors, []);
  await ctx.close();
}

/** The gestures whose look is the same everywhere: once. */
async function gestures() {
  const { ctx, page, until, mic, face } = await open('light', 1440);
  const at = await mic();
  await page.mouse.click(at.x, at.y);
  await page.mouse.click(at.x, at.y);
  check('a click is hands free, and a double click does not send', await until('locked'), 'locked');
  await page.waitForTimeout(700);
  await page.mouse.click(at.x, at.y);
  check('a second click in the same place ends it', await until(null), null);
  await page.reload();
  await page.waitForSelector('.chat-cmp-mic');
  await page.waitForTimeout(400);
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await until('holding');
  await page.mouse.move(at.x - 90, at.y, { steps: 4 });
  check('left throws it away', await page.getByTestId('take-deleted').waitFor({ timeout: 2000 }).then(() => true, () => false), true);
  await page.mouse.up();
  check('the lift after it does nothing', await face(), null);
  await page.waitForTimeout(6300);
  check('Undo is gone after six seconds', await page.getByTestId('take-deleted').count(), 0);
  await page.mouse.click(at.x, at.y, { button: 'right' });
  await page.waitForTimeout(400);
  check('the other button records nothing', await face(), null);
  await page.keyboard.down('Shift');
  await page.keyboard.down('KeyV');
  await until('holding');
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  check('a window blur under a held chord goes hands free', await until('locked'), 'locked');
  await page.keyboard.up('KeyV');
  await page.keyboard.up('Shift');
  check('the late release ends nothing', await face(), 'locked');
  await ctx.close();
}

/** Caps Lock as macOS sends it: a keydown when the light goes on, a keyup when it goes off. */
async function capsLock() {
  const { ctx, page, until, face } = await open('light', 1440, 'CapsLock');
  const light = async (on) => {
    await page.evaluate((lit) => window.dispatchEvent(new KeyboardEvent(lit ? 'keydown' : 'keyup', { key: 'CapsLock', code: 'CapsLock', modifierCapsLock: lit, bubbles: true, cancelable: true })), on);
    await page.waitForTimeout(400);
  };
  const shown = (on) => page.evaluate((x) => { document.querySelector('.chat-cmp').parentElement.style.display = x ? '' : 'none'; }, on);
  await shown(false);
  await light(false);
  await shown(true);
  await light(true);
  check('caps: a light that went off elsewhere does not swallow the next press', await until('locked'), 'locked');
  await page.waitForTimeout(500);
  await light(false);
  check('caps: the light off ends it', await until(null), null);
  await page.reload();
  await page.waitForSelector('.chat-cmp-mic');
  await page.waitForTimeout(400);
  await light(true);
  await until('locked');
  await page.keyboard.press('Escape');
  await until(null);
  await light(false);
  check('caps: after Esc the light going off starts nothing', await face(), null);
  await light(true);
  check('caps: and the next light on does', await until('locked'), 'locked');
  // He paused it and went to another chat, where the light goes on and off.
  await page.waitForTimeout(500);
  await page.click('[data-testid="take-pause"]');
  await until('paused');
  await shown(false);
  await light(false);
  await light(true);
  await light(false);
  await shown(true);
  check('caps: a light that goes off in another chat leaves the paused take', await face(), 'paused');
  await light(true);
  await light(false);
  check('caps: nor does the light end a paused take in its own chat', await face(), 'paused');
  await page.click('[data-testid="take-more"]');
  await until('locked');
  await light(true);
  check('caps: once it records again the key ends it', await until(null), null);
  await ctx.close();
}

try {
  await Promise.all([gestures(), capsLock(),...['light', 'dark'].flatMap((t) => [390, 460, 1440].map((w) => flow(t, w)))]);
} catch (err) {
  check(`the run itself: ${err}`, false, true);
} finally {
  writeFileSync(join(OUT, 'results.json'), JSON.stringify(results, null, 2));
  await browser.close();
  await server.close();
}
const bad = results.filter((r) => !r.ok);
console.log(`${results.length - bad.length}/${results.length} passed · ${OUT}`);
process.exit(bad.length ? 1 : 0);
