/**
 * Old tombstones leave a real board and nothing comes back. On a COPY of a real board whose
 * tombstones are aged two days (what the file looks like a day after an agent's redraw):
 *   dreamcontext builder heavy --max-wait 1200 -- node scripts/verify/whiteboard-tombstone-purge.mjs --board <dir> [--shots <dir>]
 *
 * 1. Two pages open the board (the second is the "stale" one: it loaded every tombstone).
 * 2. Page A draws a rectangle: that save purges the old tombstones (file shrinks, their ids go to
 *    the scene's `dreamcontextPurged` ledger).
 * 3. A stale copy of a purged element is PUT straight at the server: refused, the file lacks it.
 * 4. Page B, which still held the tombstones, draws too: its save sends no tombstone back
 *    (small body) and the file grows no tombstone.
 * 5. Page A reloads: every live element is there; screenshots at 1440 and 390 px.
 * Exit 0 only when all of it holds and the board's requests and the console are clean.
 */
import { cpSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { openApp } from './lib/app.mjs';
import { markAnnouncementsSeen } from './lib/measure.mjs';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? d : process.argv[i + 1]; };
const boardDir = resolve(arg('board', ''));
const slug = basename(boardDir);
const shots = resolve(arg('shots', join('tmp', 'wb-tombstone-purge')));
mkdirSync(shots, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DAY = 24 * 60 * 60 * 1000;

const app = await openApp({ suite: 'whiteboard-tombstone-purge' });
const dest = join(app.proj, '_dream_context', 'whiteboards', slug);
cpSync(boardDir, dest, { recursive: true });
const file = join(dest, `${slug}.excalidraw.md`);
const FENCE = /```json\n([\s\S]*?)\n```/;
const scene = () => JSON.parse(FENCE.exec(readFileSync(file, 'utf8'))[1]);

// Age every tombstone two days (only the copy): the board as it is the day after the redraw.
const raw = readFileSync(file, 'utf8');
const data = JSON.parse(FENCE.exec(raw)[1]);
const agedAt = Date.now() - 2 * DAY;
const deadBefore = data.elements.filter((e) => e.isDeleted === true);
const ghost = deadBefore.find((e) => e.type === 'rectangle') ?? deadBefore[0];
for (const el of deadBefore) el.updated = agedAt;
writeFileSync(file, raw.replace(FENCE, () => '```json\n' + JSON.stringify(data, null, '\t') + '\n```'));
const bytesBefore = statSync(file).size;
const liveIds = (els) => els.filter((e) => e.isDeleted !== true).map((e) => e.id);
const liveBefore = liveIds(data.elements);

const browser = await chromium.launch();
const errors = [];
const puts = { A: [], B: [] };
let code = 1;
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await markAnnouncementsSeen(context, app.base);
  const openPage = async (name) => {
    const page = await context.newPage();
    page.on('pageerror', (e) => errors.push(`${name}: ${e.message.slice(0, 200)}`));
    page.on('response', (r) => { if (r.status() >= 400 && r.url().includes('/api/whiteboards')) errors.push(`${name}: ${r.status()} ${r.request().method()} ${new URL(r.url()).pathname}`); });
    page.on('console', (m) => { if (m.type() === 'error' && !/^Failed to load resource/.test(m.text())) errors.push(`${name}: ${m.text().slice(0, 200)}`); });
    page.on('request', (r) => { if (r.method() === 'PUT' && r.url().includes(`/api/whiteboards/${slug}`)) puts[name].push(Buffer.byteLength(r.postData() ?? '')); });
    await page.goto(`${app.base}/?vault=proj#wb=${slug}`, { waitUntil: 'load' });
    await page.locator('[aria-label*="hiteboard"], [title*="hiteboard"], .sidebar-item:has-text("Whiteboard")').first().click();
    await page.locator('.excalidraw canvas.static').first().waitFor({ state: 'visible', timeout: 60_000 });
    await sleep(6000);
    return page;
  };
  const draw = async (page, dx) => {
    await page.bringToFront();
    const box = await page.locator('.excalidraw canvas.static').first().boundingBox();
    await page.locator('[data-testid="toolbar-rectangle"]').click({ force: true });
    await page.mouse.move(box.x + box.width / 2 - 60 + dx, box.y + box.height / 2 - 40);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 60 + dx, box.y + box.height / 2 + 40, { steps: 5 });
    await page.mouse.up();
    await sleep(8000); // past the save debounce and a poll
  };

  const A = await openPage('A');
  const B = await openPage('B');
  await draw(A, 0);
  const afterA = scene();
  const bytesAfterA = statSync(file).size;
  const ledgerSize = Object.keys(afterA.dreamcontextPurged ?? {}).length;

  // A stale copy of a purged element, straight at the server (a page or guest that never saw it go).
  const rev = (await (await fetch(`${app.base}/api/whiteboards/${slug}/rev?vault=proj`)).json()).rev;
  const stale = { ...ghost, isDeleted: false, version: Math.max(1, ghost.version - 1), updated: agedAt - 1000 };
  const put = await fetch(`${app.base}/api/whiteboards/${slug}?vault=proj`, {
    method: 'PUT', headers: { 'content-type': 'application/json', origin: app.base }, body: JSON.stringify({ elements: [stale], base: rev }),
  });
  const ghostStatus = put.status;
  const ghostAnswer = await put.json().catch(() => ({}));
  const ghostBack = scene().elements.some((e) => e.id === ghost.id);

  await sleep(3000);
  await draw(B, 200);
  const afterB = scene();

  await A.bringToFront();
  await A.reload({ waitUntil: 'load' });
  await A.locator('[aria-label*="hiteboard"], [title*="hiteboard"], .sidebar-item:has-text("Whiteboard")').first().click();
  await A.locator('.excalidraw canvas.static').first().waitFor({ state: 'visible', timeout: 60_000 });
  await sleep(6000);
  await A.screenshot({ path: join(shots, 'desktop-1440.png') });
  await A.setViewportSize({ width: 390, height: 844 });
  await sleep(2000);
  await A.screenshot({ path: join(shots, 'phone-390.png') });
  const notSaved = await A.getByText('Not saved', { exact: false }).count();

  const result = {
    elementsBefore: data.elements.length, tombstonesBefore: deadBefore.length, bytesBefore,
    elementsAfterA: afterA.elements.length, tombstonesAfterA: afterA.elements.filter((e) => e.isDeleted).length, bytesAfterA,
    ledgerSize, ghostGone: ghostAnswer.gone ?? null,
    liveKept: liveBefore.every((id) => liveIds(afterB.elements).includes(id)), liveAfterB: liveIds(afterB.elements).length, liveBefore: liveBefore.length,
    ghostStatus, ghostBack,
    tombstonesAfterB: afterB.elements.filter((e) => e.isDeleted).length,
    putBodyBytes: puts, bytesEnd: statSync(file).size, notSaved, errors: [...new Set(errors)], shots,
  };
  console.log(JSON.stringify(result, null, 1));
  code = result.tombstonesAfterA === 0 && ledgerSize === deadBefore.length && bytesAfterA < bytesBefore / 3
    && Array.isArray(ghostAnswer.gone) && ghostAnswer.gone.includes(ghost.id) && result.liveKept && result.liveAfterB === liveBefore.length + 2
    && ghostStatus === 200 && !ghostBack && result.tombstonesAfterB === 0 && puts.B.length > 0 && puts.B.every((n) => n < 20_000)
    && notSaved === 0 && result.errors.length === 0 ? 0 : 1;
} finally {
  await browser.close().catch(() => {});
  await app.stop?.();
}
process.exit(code);
