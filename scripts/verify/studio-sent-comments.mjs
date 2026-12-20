/**
 * Studio comments sent to an agent show what he sent (owner 14 Dec): a scratch vault with an image
 * (a point and a marked area) and a video (two seconds); "Send to Claude" on each, then his sent
 * message in the chat must be the card (title, version, the picture with numbered marks, his
 * words, a video's second), never the "board comments" chip or canned line; a click on the card
 * opens the asset in Studio.
 *   node scripts/verify/studio-sent-comments.mjs [--out <dir>] [--image <png>] [--video <mp4>]
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openApp } from './lib/app.mjs';
import { goPage } from './lib/shell-nav.mjs';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? d : process.argv[i + 1]; };
const out = resolve(arg('out', join('tmp', 'studio-sent-comments')));
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Imports sit inside the Images or Videos folder of the Library (studio-yapi): open theirs first.
const openFolderOf = async (page, slug) => {
  const folders = page.locator('[data-testid^="std-folder-"]');
  await folders.first().waitFor({ state: 'visible', timeout: 5000 }).catch(() => {});
  if (await page.locator(`[data-testid="std-tile-${slug}"]`).count()) return;
  for (const name of ['Images', 'Videos']) {
    const folder = page.locator(`[data-testid="std-folder-${name}"]`).first();
    if (!(await folder.count())) continue;
    await folder.click();
    if (await page.locator(`[data-testid="std-tile-${slug}"]`).first().waitFor({ state: 'visible', timeout: 5000 }).then(() => true, () => false)) return;
    await page.locator('[data-testid="dsn-library"]').first().click();
  }
};
const app = await openApp({ suite: 'studio-sent-comments', ownerKey: true, build: true });
const REPO = resolve('.');
const dc = (args) => execFileSync('npx', ['--yes', 'tsx', join(REPO, 'src', 'cli', 'index.ts'), ...args], {
  cwd: app.proj, env: { ...process.env, HOME: app.home }, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'],
});
const src = join(app.proj, '..', 'sent-src');
mkdirSync(src, { recursive: true });
const ff = process.env.DREAMCONTEXT_FFMPEG_BIN || 'ffmpeg';
const png = join(src, 'reklam.png');
const mp4 = join(src, 'reel.mp4');
if (arg('image', '')) copyFileSync(arg('image', ''), png);
else execFileSync(ff, ['-nostdin', '-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=0x111111:s=1024x1280', '-frames:v', '1', png]);
if (arg('video', '')) copyFileSync(arg('video', ''), mp4);
else execFileSync(ff, ['-nostdin', '-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=s=540x960:d=12', '-pix_fmt', 'yuv420p', mp4]);
dc(['studio', 'add', '25+ ozel ders ogretmeni Tilki kullaniyor', '--kind', 'image', '--import', png]);
dc(['studio', 'add', '18 Kasim reeli', '--kind', 'video', '--import', mp4]);
const assets = JSON.parse(dc(['studio', 'list', '--json']));
const slugOf = (re) => assets.find((a) => re.test(a.name ?? a.slug)).slug;
const IMG = slugOf(/ozel ders/);
const VID = slugOf(/Kasim/);
dc(['whiteboard', 'comments', 'add', IMG, '100+ demek lazım', '--x', '159', '--y', '55', '--version', '1', '--as', 'Mehmet']);
dc(['whiteboard', 'comments', 'add', IMG, 'Buton yazısı "Ücretsiz Dene" olsun, 30 gün alt satıra insin', '--region', '262,1195,500,85', '--version', '1', '--as', 'Mehmet']);
dc(['whiteboard', 'comments', 'add', VID, 'Bu sahne çok hızlı geçiyor, 1 saniye daha kalsın', '--x', '270', '--y', '380', '--t', '4', '--version', '1', '--as', 'Mehmet']);
dc(['whiteboard', 'comments', 'add', VID, 'Alt yazı burada logoya biniyor', '--region', '40,760,460,120', '--t', '11', '--version', '1', '--as', 'Mehmet']);

const DESK = { width: 1488, height: 918 };
const PHONE = { width: 390, height: 844 };

async function sendFrom(page, slug) {
  // Studio's library and send button are the Mac's: the send runs at the Mac width.
  await page.setViewportSize(DESK);
  await goPage(page, 'design', /Studio/);
  await page.locator('.dsn-page').first().waitFor({ state: 'visible', timeout: 30_000 });
  if (await page.locator('[data-testid="std-asset"]').isVisible().catch(() => false)) {
    await page.locator('.dsn-crumb button').first().click();
    await sleep(800);
  }
  await page.locator('[data-testid="dsn-library"]').first().click();
  await openFolderOf(page, slug);
  await page.locator(`[data-testid="std-tile-${slug}"]`).first().click();
  await page.locator('[data-testid="std-asset"]').waitFor({ state: 'visible' });
  await sleep(1500);
  await page.locator('[data-testid="std-send-comments"]').click();
  await sleep(4000);
}

async function checkCard(page, n, words) {
  for (const [name, size] of [['desktop', DESK], ['phone', PHONE]]) {
    await page.setViewportSize(size);
    const card = page.locator('[data-testid="chat-studio-comments"]:visible').last();
    const seen = await card.waitFor({ state: 'visible', timeout: 20_000 }).then(() => true, () => false);
    if (!seen) {
      await page.screenshot({ path: join(out, `debug-${n}-${name}.png`) });
      throw new Error(`card ${n} not shown; page text: ${(await page.locator('body').innerText()).slice(0, 1500)}`);
    }
    await card.scrollIntoViewIfNeeded();
    await sleep(1500);
    const text = await card.innerText();
    for (const s of words) if (!text.includes(s)) app.findings.push(`${name}: card ${n} lacks "${s}"`);
    const body = await page.locator('.chat-msg-user-row').last().innerText();
    if (/board comments/i.test(body)) app.findings.push(`${name}: card ${n} still says "board comments"`);
    // Every number on a picture stays whole inside it.
    const cut = await card.evaluate((el) => [...el.querySelectorAll('.ssc-thumb')].flatMap((t) => {
      const b = t.getBoundingClientRect();
      return [...t.querySelectorAll('.ssc-pin')].filter((p) => { const r = p.getBoundingClientRect(); return r.left < b.left - 0.5 || r.top < b.top - 0.5 || r.right > b.right + 0.5 || r.bottom > b.bottom + 0.5; }).map((p) => p.textContent);
    }));
    if (cut.length) app.findings.push(`${name}: card ${n} cuts mark(s) ${cut.join(',')} at the picture's edge`);
    if (/The asset is studio:/.test(body)) app.findings.push(`${name}: card ${n}'s bubble shows the agent's pointer line`);
    await page.screenshot({ path: join(out, `result-${n}-${name}.png`) });
  }
}

// One pass sends both (a sent comment stays sent) and shoots each card at both widths.
await app.look('/?vault=proj', async (page, w) => {
  if (w.name !== 'phone') return;
  page.setDefaultTimeout(20_000);
  // The owner's theme: dark.
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
  await sendFrom(page, IMG);
  await checkCard(page, 1, ['100+ demek lazım', 'Ücretsiz Dene', 'Marked area', 'Open in Studio', 'v1']);
  await sendFrom(page, VID);
  await checkCard(page, 2, ['Bu sahne çok hızlı', 'at 0:04', 'at 0:11']);
  // The card opens the asset in Studio.
  await page.setViewportSize(DESK);
  await page.locator('[data-testid="chat-studio-comments"]:visible').last().click();
  const opened = await page.locator('[data-testid="std-asset"]').waitFor({ state: 'visible', timeout: 15_000 }).then(() => true, () => false);
  if (!opened) app.findings.push('a click on the card did not open the asset');
  else { await sleep(2000); await page.screenshot({ path: join(out, 'result-open.png') }); }
}, { name: 'sent-card' });
process.exit(await app.finish());
