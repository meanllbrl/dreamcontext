/**
 * A picture on a board looks like its file in light AND dark (2026-11-26: a calendar screenshot
 * lost every pale fill in dark mode). Puts one picture on a board in a scratch vault and shoots
 * the board at 1440 px in light and dark, in Chromium and in WebKit (the Mac app's engine).
 *   node scripts/verify/whiteboard-dark-picture.mjs --picture <png> [--label after] [--out <dir>]
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, webkit } from 'playwright';
import { openApp } from './lib/app.mjs';
import { markAnnouncementsSeen } from './lib/measure.mjs';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? d : process.argv[i + 1]; };
const picture = resolve(arg('picture', ''));
const label = arg('label', 'run');
const out = resolve(arg('out', join('tmp', 'wb-dark-picture')));
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const app = await openApp({ suite: 'whiteboard-dark-picture' });
const REPO = resolve('.');
const dc = (args) => execFileSync('npx', ['--yes', 'tsx', join(REPO, 'src', 'cli', 'index.ts'), ...args], {
  cwd: app.proj, env: { ...process.env, HOME: app.home }, encoding: 'utf-8',
});
dc(['whiteboard', 'create', 'Koyu resim']);
dc(['whiteboard', 'add', 'koyu-resim', 'image', '--file', picture, '--at', '0,0']);

const errors = [];
const shots = [];
try {
  for (const [engineName, engine] of [['chromium', chromium], ['webkit', webkit]]) {
    const browser = await engine.launch();
    try {
      for (const theme of ['light', 'dark']) {
        const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: theme });
        await markAnnouncementsSeen(context, app.base);
        await context.addInitScript((t) => localStorage.setItem('dreamcontext-theme', t), theme);
        const page = await context.newPage();
        page.on('pageerror', (e) => errors.push(`${engineName}/${theme}: ${e.message.slice(0, 200)}`));
        await page.goto(`${app.base}/?vault=proj#wb=koyu-resim`, { waitUntil: 'load' });
        const canvas = page.locator('.excalidraw canvas.static').first();
        // The #wb= hash opens the board; a first-run modal or an older shell may need the rail.
        if (!(await canvas.waitFor({ state: 'visible', timeout: 20_000 }).then(() => true, () => false))) {
          await page.keyboard.press('Escape');
          await page.getByText('Whiteboard', { exact: true }).first().click({ timeout: 10_000 })
            .catch(async () => { await page.screenshot({ path: join(out, `${label}-${engineName}-${theme}-stuck.png`) }); throw new Error('the board did not open'); });
          await canvas.waitFor({ state: 'visible', timeout: 60_000 });
        }
        await sleep(3000);
        await page.locator('.excalidraw canvas.interactive').first().click({ position: { x: 5, y: 450 } }).catch(() => {});
        await page.keyboard.press('Shift+1'); // zoom to fit the picture
        await sleep(4000);
        const file = join(out, `${label}-${engineName}-${theme}.png`);
        await page.screenshot({ path: file });
        shots.push(file);
        await context.close();
      }
    } finally {
      await browser.close().catch(() => {});
    }
  }
} finally {
  await app.stop();
}
for (const f of shots) console.log(`screenshot: ${f}`);
for (const e of errors) console.log(`ERROR: ${e}`);
process.exit(errors.length ? 1 : 0);
