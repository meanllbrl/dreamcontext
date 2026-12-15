/**
 * Studio comments: "Send N open comments to Claude" sends once (owner, 2026-12-10). A scratch vault
 * with an image and two open comments; the button is clicked twice and the second click must do
 * nothing, the button then reads "Sent to Claude" and is disabled; a new comment wakes it again;
 * an agent's reply written through the CLI shows under its comment without a reload.
 *   node scripts/verify/studio-send-once.mjs [--out <dir>]
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openApp } from './lib/app.mjs';
import { goPage } from './lib/shell-nav.mjs';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? d : process.argv[i + 1]; };
const out = resolve(arg('out', join('tmp', 'studio-send-once')));
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Imported images sit inside the Images folder of the Library (studio-yapi): open it first.
const openImagesFolder = async (page) => {
  const folder = page.locator('[data-testid="std-folder-Images"]').first();
  if (await folder.waitFor({ state: 'visible', timeout: 5000 }).then(() => true, () => false)) await folder.click();
};
const app = await openApp({ suite: 'studio-send-once', ownerKey: true });
const REPO = resolve('.');
const dc = (args) => execFileSync('npx', ['--yes', 'tsx', join(REPO, 'src', 'cli', 'index.ts'), ...args], {
  cwd: app.proj, env: { ...process.env, HOME: app.home }, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'],
});
const src = join(app.proj, '..', 'send-src');
mkdirSync(src, { recursive: true });
const png = join(src, 'kapak.png');
execFileSync(process.env.DREAMCONTEXT_FFMPEG_BIN || 'ffmpeg', ['-nostdin', '-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=0xf8fafc:s=800x600', '-frames:v', '1', png]);
dc(['studio', 'add', 'Kapak', '--kind', 'image', '--import', png]);
dc(['whiteboard', 'comments', 'add', 'kapak', 'buradaki kare ne anlatiyor', '--x', '100', '--y', '100']);
dc(['whiteboard', 'comments', 'add', 'kapak', 'burada super agent daha iyi anlatilmali', '--x', '200', '--y', '200']);

await app.look('/?vault=proj', async (page, w) => {
  if (w.name !== 'desktop') return;
  page.setDefaultTimeout(20_000);
  await goPage(page, 'design', /Studio/);
  await page.locator('.dsn-page').first().waitFor({ state: 'visible', timeout: 30_000 });
  await page.locator('[data-testid="dsn-library"] button').first().click();
  await openImagesFolder(page);
  await page.locator('[data-testid="std-tile-kapak"]').first().click();
  await page.locator('[data-testid="std-asset"]').waitFor({ state: 'visible' });
  await sleep(1500);
  const btn = page.locator('[data-testid="std-send-comments"]');
  const before = (await btn.innerText()).trim();
  if (!/Send 2 open comments/.test(before)) app.findings.push(`before: button reads "${before}"`);
  await page.screenshot({ path: join(out, 'result-before.png') });
  await btn.click();
  await sleep(1500);
  // The hand-off opens a chat: come back to the asset as the owner would.
  await goPage(page, 'design', /Studio/);
  await page.locator('.dsn-page').first().waitFor({ state: 'visible', timeout: 30_000 });
  await page.locator('[data-testid="std-asset"]').waitFor({ state: 'visible', timeout: 5000 }).catch(async () => {
    await page.locator('[data-testid="dsn-library"] button').first().click();
    await openImagesFolder(page);
    await page.locator('[data-testid="std-tile-kapak"]').first().click();
    await page.locator('[data-testid="std-asset"]').waitFor({ state: 'visible' });
  });
  await sleep(1200);
  const after = (await btn.innerText()).trim();
  const disabled = await btn.isDisabled();
  if (!/Sent to Claude/.test(after) || !disabled) app.findings.push(`after the send: "${after}", disabled=${disabled}`);
  await btn.click({ force: true }).catch(() => {});
  await sleep(800);
  await page.locator('[data-testid="std-comments"]').screenshot({ path: join(out, 'result-sent.png') });
  // Claude's reply (CLI) shows without a reload and keeps the button sent; a new comment wakes it.
  dc(['whiteboard', 'comments', 'reply', 'kapak', '1', 'Tamam, duzelttim']);
  await sleep(6000);
  if (!(await page.locator('.dsn-reply').first().isVisible().catch(() => false))) app.findings.push('a CLI reply did not show under its comment');
  const afterReply = (await btn.innerText()).trim();
  if (!/Sent to Claude/.test(afterReply)) app.findings.push(`Claude's reply woke the button: "${afterReply}"`);
  dc(['whiteboard', 'comments', 'add', 'kapak', 'bir de bu', '--x', '300', '--y', '300']);
  await sleep(6000);
  const afterNew = (await btn.innerText()).trim();
  if (!/Send 1 open comment/.test(afterNew)) app.findings.push(`a new comment did not wake the button: "${afterNew}"`);
  await page.locator('[data-testid="std-comments"]').screenshot({ path: join(out, 'result-reply.png') });
}, { name: 'send-once' });
process.exit(await app.finish());
