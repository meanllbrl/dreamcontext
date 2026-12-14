/**
 * The Studio viewer's calm top bar, in the real dashboard.
 *   DC_VERIFY_DESKTOP=1800x1169 DC_VERIFY_DSF=2 node scripts/verify/studio-toolbar.mjs [--out <dir>]
 * A scratch vault with a Remotion-backed video: Render is an icon (no filled button), Finder and the
 * comments column are icons, the Edit bar button is gone from the top and its handle sits at the foot
 * of the stage and folds the version strip. Shot: toolbar-1.png (top + stage) .
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openApp } from './lib/app.mjs';
import { goPage } from './lib/shell-nav.mjs';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? d : process.argv[i + 1]; };
const out = resolve(arg('out', join('tmp', 'studio-toolbar')));
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const app = await openApp({ suite: 'studio-toolbar', ownerKey: true });
const REPO = resolve('.');
const FFMPEG = process.env.DREAMCONTEXT_FFMPEG_BIN || 'ffmpeg';
const dc = (args) => execFileSync('npx', ['--yes', 'tsx', join(REPO, 'src', 'cli', 'index.ts'), ...args], {
  cwd: app.proj, env: { ...process.env, HOME: app.home }, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'],
});
const src = join(app.proj, '..', 'toolbar-src');
mkdirSync(src, { recursive: true });
const mp4 = join(src, 'mavi.mp4');
execFileSync(FFMPEG, ['-nostdin', '-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=0x1e3a8a:s=360x640:d=3:r=30', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', mp4]);
const p = join(app.home, 'remotion', 'demo');
mkdirSync(join(p, 'src'), { recursive: true });
writeFileSync(join(p, 'src', 'index.ts'), '// entry\n');
writeFileSync(join(p, 'package.json'), '{"name":"demo","private":true}\n');
writeFileSync(join(p, 'timeline.json'), JSON.stringify({ version: 1, drives: true, fps: 30, size: [360, 640], durationInFrames: 90, layers: [{ id: 'bg', kind: 'video', name: 'Background', from: 0, dur: 90, src: 'bg.mp4' }] }));
dc(['studio', 'add', 'Demo', '--kind', 'video', '--repo', '~remotion', '--dir', 'demo', '--composition', 'Main', '--timeline', 'timeline.json', '--import', mp4]);

await app.look('/?vault=proj', async (page, w) => {
  if (w.name !== 'desktop') return;
  page.setDefaultTimeout(20_000);
  await goPage(page, 'design', /Studio/);
  await page.locator('.dsn-page').first().waitFor({ state: 'visible', timeout: 30_000 });
  await page.locator('[data-testid="dsn-library"] button').first().click().catch(() => {});
  await page.locator('[data-testid="std-search"]').fill('demo');
  await sleep(600);
  await page.locator('[data-testid="std-tile-demo"]').first().click();
  await page.locator('[data-testid="std-asset"]').waitFor({ state: 'visible' });
  await sleep(1200);
  if (await page.locator('[data-testid="std-fold-bar"]').count() !== 1) app.findings.push('the Edit bar handle is not at the foot of the stage');
  if (await page.locator('.dsn-bar [data-testid="std-fold-bar"], .dsn-head [data-testid="std-fold-bar"]').count()) app.findings.push('the Edit bar button is still on the top bar');
  const render = page.locator('[data-testid="std-render"]');
  if (await render.count() && (await render.getAttribute('class') ?? '').includes('primary')) app.findings.push('Render is still a filled button');
  if (await render.count() && ((await render.innerText()).trim() !== '')) app.findings.push('Render still carries a text label');
  await page.screenshot({ path: join(out, 'toolbar-1.png') });
  const strip = page.locator('[data-testid="std-versions"]');
  if (!(await strip.isVisible())) app.findings.push('the version strip is not shown by default');
  await page.locator('[data-testid="std-fold-bar"]').click();
  await sleep(300);
  if (await strip.count()) app.findings.push('the handle did not fold the version strip');
  await page.locator('[data-testid="std-fold-bar"]').click();
  await sleep(300);
  if (!(await strip.isVisible())) app.findings.push('the handle did not bring the version strip back');
}, { name: 'toolbar' });
process.exit(await app.finish());
