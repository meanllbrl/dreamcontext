/**
 * A board far over the old 5 MB save cap saves from the page and opens again with the change
 * (owner, 2026-11-28: "isterse 10 gb olsun"). On a COPY of a real board:
 *   dreamcontext builder heavy --max-wait 1200 -- node scripts/verify/whiteboard-big-save.mjs --board <dir> [--shot <png>]
 * Draws one rectangle, waits past the debounce, checks the file holds it with every picture
 * untouched, reloads, and screenshots the reopened board. Prints the PUT body sizes (a delta).
 */
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { openApp } from './lib/app.mjs';
import { markAnnouncementsSeen } from './lib/measure.mjs';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? d : process.argv[i + 1]; };
const boardDir = resolve(arg('board', ''));
const slug = basename(boardDir);
const shot = resolve(arg('shot', join('tmp', 'wb-big-save', 'reopened.png')));
mkdirSync(dirname(shot), { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const app = await openApp({ suite: 'whiteboard-big-save' });
const dest = join(app.proj, '_dream_context', 'whiteboards', slug);
cpSync(boardDir, dest, { recursive: true });
const file = join(dest, `${slug}.excalidraw.md`);
const du = (dir) => { let n = 0; for (const f of readdirSync(dir)) n += statSync(join(dir, f)).size; return n; };
const sizes = { board: statSync(file).size, pictures: du(join(dest, 'files')) };
const hash = () => createHash('sha1').update(readFileSync(file)).digest('hex');
const before = hash();
const parse = () => JSON.parse(/```json\n([\s\S]*?)```/.exec(readFileSync(file, 'utf8'))[1]).elements;
const live = (els) => els.filter((e) => !e.isDeleted);
const pics = (l) => l.filter((e) => e.type === 'image').map((e) => `${e.id}:${e.fileId}:${e.version}`).sort().join();
const browser = await chromium.launch();
const errors = [];
const puts = [];
let code = 1;
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await markAnnouncementsSeen(context, app.base);
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(e.message.slice(0, 200)));
  // Only the board's own requests count: the scratch server has no Super (403 on /api/super/*).
  page.on('response', (r) => { if (r.status() >= 400 && r.url().includes('/api/whiteboards')) errors.push(`${r.status()} ${r.request().method()} ${new URL(r.url()).pathname}`); });
  page.on('console', (m) => { if (m.type() === 'error' && !/^Failed to load resource/.test(m.text())) errors.push(m.text().slice(0, 200)); });
  page.on('request', (r) => { if (r.method() === 'PUT' && r.url().includes(`/api/whiteboards/${slug}`)) puts.push(Buffer.byteLength(r.postData() ?? '')); });
  const statuses = [];
  page.on('response', (r) => { if (r.request().method() === 'PUT' && r.url().includes(`/api/whiteboards/${slug}`)) statuses.push(r.status()); });
  const open = async () => {
    await page.goto(`${app.base}/?vault=proj#wb=${slug}`, { waitUntil: 'load' });
    await page.locator('[aria-label*="hiteboard"], [title*="hiteboard"], .sidebar-item:has-text("Whiteboard")').first().click();
    await page.locator('.excalidraw canvas.static').first().waitFor({ state: 'visible', timeout: 60_000 });
    await sleep(8000);
  };
  await open();
  const was = parse();
  const box = await page.locator('.excalidraw canvas.static').first().boundingBox();
  await page.locator('[data-testid="toolbar-rectangle"]').click({ force: true });
  await page.mouse.move(box.x + box.width / 2 - 80, box.y + box.height / 2 - 60);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 80, box.y + box.height / 2 + 60, { steps: 5 });
  await page.mouse.up();
  await sleep(8000); // past the save debounce
  const notSavedAfterEdit = await page.getByText('Not saved', { exact: false }).count();
  const now = parse();
  await page.goto("about:blank");
  await open();
  const notSavedReopened = await page.getByText('Not saved', { exact: false }).count();
  await page.screenshot({ path: shot });
  const result = {
    boardBytes: sizes.board, pictureBytes: sizes.pictures, totalMB: +((sizes.board + sizes.pictures) / 1048576).toFixed(1),
    elements: was.length, liveBefore: live(was).length, liveAfter: live(now).length,
    picturesIntact: pics(live(now)) === pics(live(was)), fileChanged: hash() !== before,
    putBodyBytes: puts, putStatuses: statuses, notSavedAfterEdit, notSavedReopened, errors: [...new Set(errors)], shot,
  };
  console.log(JSON.stringify(result, null, 1));
  code = result.liveAfter === result.liveBefore + 1 && result.picturesIntact && result.fileChanged
    && statuses.length > 0 && statuses.every((s) => s === 200) && notSavedAfterEdit === 0 && notSavedReopened === 0 && result.errors.length === 0 ? 0 : 1;
} finally {
  await browser.close().catch(() => {});
  await app.stop?.();
}
process.exit(code);
