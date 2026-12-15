/**
 * Studio viewer zoom, the comments' sent state and the Library's memory, in the real dashboard.
 *   DC_VERIFY_DESKTOP=1800x1169 DC_VERIFY_DSF=2 node scripts/verify/studio-zoom.mjs [--out <dir>]
 * A scratch vault with one image and two comments: Ctrl+wheel zooms around the pointer, the pins stay
 * on the same spot of the picture, Fit and 100% work, a comment placed while zoomed lands where it was
 * clicked, and back from the asset the Library keeps its search. Shots: result-1..4.png.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openApp } from './lib/app.mjs';
import { goPage } from './lib/shell-nav.mjs';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? d : process.argv[i + 1]; };
const out = resolve(arg('out', join('tmp', 'studio-zoom')));
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const app = await openApp({ suite: 'studio-zoom', ownerKey: true });
const REPO = resolve('.');
const dc = (args) => execFileSync('npx', ['--yes', 'tsx', join(REPO, 'src', 'cli', 'index.ts'), ...args], {
  cwd: app.proj, env: { ...process.env, HOME: app.home }, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'],
});
const src = join(app.proj, '..', 'zoom-src');
mkdirSync(src, { recursive: true });
const png = join(src, 'kapak.png');
execFileSync(process.env.DREAMCONTEXT_FFMPEG_BIN || 'ffmpeg', ['-nostdin', '-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=s=800x1200', '-frames:v', '1', png]);
dc(['studio', 'add', 'Kapak', '--kind', 'image', '--import', png]);
dc(['whiteboard', 'comments', 'add', 'kapak', 'sol ust', '--x', '200', '--y', '300']);
dc(['whiteboard', 'comments', 'add', 'kapak', 'orta', '--x', '400', '--y', '600']);

await app.look('/?vault=proj', async (page, w) => {
  if (w.name !== 'desktop') return;
  page.setDefaultTimeout(20_000);
  await goPage(page, 'design', /Studio/);
  await page.locator('.dsn-page').first().waitFor({ state: 'visible', timeout: 30_000 });
  await page.locator('[data-testid="dsn-library"] button').first().click().catch(() => {});
  // The Library keeps its search.
  await page.locator('[data-testid="std-search"]').fill('kapak');
  await sleep(600);
  await page.locator('[data-testid="std-tile-kapak"]').first().click();
  await page.locator('[data-testid="std-asset"]').waitFor({ state: 'visible' });
  await sleep(1200);
  const canvas = page.locator('[data-testid="std-canvas"]');
  const pinBox = async () => (await page.locator('.std-pin').first().boundingBox());
  const cBox = async () => canvas.boundingBox();
  const rel = async () => { const p = await pinBox(); const c = await cBox(); return { x: (p.x + p.width / 2 - c.x) / c.width, y: (p.y + p.height - c.y) / c.height }; };
  const r0 = await rel();
  await page.screenshot({ path: join(out, 'result-1.png') });
  // Ctrl + wheel zooms around the pointer.
  const c0 = await cBox();
  await page.mouse.move(c0.x + c0.width / 2, c0.y + c0.height / 3);
  for (let i = 0; i < 6; i += 1) { await page.keyboard.down('Control'); await page.mouse.wheel(0, -120); await page.keyboard.up('Control'); await sleep(60); }
  await sleep(300);
  const scale = Number(await canvas.getAttribute('data-scale'));
  if (!(scale > 1.5)) app.findings.push(`ctrl+wheel did not zoom (scale ${scale})`);
  const r1 = await rel().catch(() => null);
  if (r1 && (Math.abs(r1.x - r0.x) > 0.02 || Math.abs(r1.y - r0.y) > 0.02)) app.findings.push(`the pin moved on the picture: ${JSON.stringify(r0)} -> ${JSON.stringify(r1)}`);
  await page.screenshot({ path: join(out, 'result-2.png') });
  // Comment mode while zoomed places the comment where the click is.
  await page.keyboard.press('c');
  const c2 = await cBox();
  const px = c2.x + c2.width * 0.5; const py = c2.y + c2.height * 0.5;
  const ov = await page.locator('[data-testid="std-overlay"]').boundingBox();
  if (px > ov.x && px < ov.x + ov.width && py > ov.y && py < ov.y + ov.height) {
    await page.mouse.click(Math.min(Math.max(px, 40), 1700), Math.min(Math.max(py, 260), 1000));
    await sleep(400);
    await page.screenshot({ path: join(out, 'result-3.png') });
    await page.keyboard.press('Escape');
  }
  // Space held pans a picture even in comment mode: no comment box is drawn, the scale holds.
  await page.keyboard.press('c');
  const sBefore = await canvas.boundingBox();
  await page.keyboard.down(' ');
  await sleep(250);
  await page.mouse.move(900, 600); await page.mouse.down(); await page.mouse.move(800, 560, { steps: 5 }); await page.mouse.up();
  await page.keyboard.up(' ');
  await sleep(250);
  const sAfter = await canvas.boundingBox();
  if (Number(await canvas.getAttribute('data-scale')) !== scale) app.findings.push('Space-drag changed the zoom');
  if (Math.abs(sAfter.x - sBefore.x) < 4 && Math.abs(sAfter.y - sBefore.y) < 4) app.findings.push('Space-drag did not pan the picture');
  if (await page.locator('[data-testid="std-draft"]').count()) app.findings.push('Space-drag opened a comment draft');
  await page.keyboard.press('c');
  if (!(await page.locator('[data-testid="std-reveal"]').count())) app.findings.push('no Show in Finder button on the asset page');
  // Fit, 100%, keys.
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+0');
  await sleep(300);
  const fit = Number(await canvas.getAttribute('data-scale'));
  if (Math.abs(fit - 1) > 0.01) app.findings.push(`Ctrl+0 did not fit (scale ${fit})`);
  await page.locator('[data-testid="std-zoom-level"]').click();
  await sleep(300);
  const full = Number(await canvas.getAttribute('data-scale'));
  if (!(full > 1)) app.findings.push(`the percentage button did not go to 100% (scale ${full})`);
  await page.locator('[data-testid="std-zoom-fit"]').click();
  // Back to the Library: the search is still there.
  await page.getByText('All', { exact: true }).first().click();
  await page.locator('[data-testid="std-search"]').waitFor({ state: 'visible' });
  await sleep(500);
  const kept = await page.locator('[data-testid="std-search"]').inputValue();
  if (kept !== 'kapak') app.findings.push(`the Library lost its search: "${kept}"`);
  await page.screenshot({ path: join(out, 'result-4.png') });
  // Right-click a tile: the menu stays open for the click and the asset is not opened under it.
  await page.locator('[data-testid="std-tile-kapak"]').first().click({ button: 'right' });
  await page.locator('[data-testid="std-tile-reveal"]').click();
  await sleep(400);
  if (await page.locator('[data-testid="std-asset"]').count()) app.findings.push('the tile menu click opened the asset instead of revealing it');
}, { name: 'zoom' });
process.exit(await app.finish());
