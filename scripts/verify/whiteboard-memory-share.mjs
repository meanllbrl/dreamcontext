/**
 * The Memory board opens and its Share window is a real window (owner, 2026-12-14). On a COPY of
 * a real board (its tombstones as they are, hours old, not aged on purpose):
 *   DC_VERIFY_DESKTOP=1800x1169 dreamcontext builder heavy --max-wait 1200 -- node scripts/verify/whiteboard-memory-share.mjs --board <dir> [--shots <dir>]
 *
 * 1. One save (an empty PUT, as any page or agent write) purges the tombstones older than
 *    TOMBSTONE_KEEP_MS: the file shrinks and every live element stays.
 * 2. The board opens on the Whiteboard page without having opened Apps first; screenshot.
 * 3. Share opens a modal sheet: its backdrop is `position: fixed` over the page; screenshot.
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
const shots = resolve(arg('shots', join('tmp', 'wb-memory-share')));
mkdirSync(shots, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const [W, H] = (process.env.DC_VERIFY_DESKTOP ?? '1800x1169').split('x').map(Number);

const app = await openApp({ suite: 'whiteboard-memory-share' });
const dest = join(app.proj, '_dream_context', 'whiteboards', slug);
cpSync(boardDir, dest, { recursive: true });
const file = join(dest, `${slug}.excalidraw.md`);
const FENCE = /```json\n([\s\S]*?)\n```/;
const scene = () => JSON.parse(FENCE.exec(readFileSync(file, 'utf8'))[1]);
const count = (els) => ({ live: els.filter((e) => e.isDeleted !== true).length, dead: els.filter((e) => e.isDeleted === true).length });

const before = { bytes: statSync(file).size, ...count(scene().elements) };
const errors = [];
let result = {};
try {
  const rev = (await (await fetch(`${app.base}/api/whiteboards/${slug}/rev?vault=proj`)).json()).rev;
  const put = await fetch(`${app.base}/api/whiteboards/${slug}?vault=proj`, {
    method: 'PUT', headers: { 'content-type': 'application/json', origin: app.base }, body: JSON.stringify({ elements: [], base: rev }),
  });
  if (!put.ok) errors.push(`purge write: ${put.status}`);
  const after = { bytes: statSync(file).size, ...count(scene().elements), ledger: Object.keys(scene().dreamcontextPurged ?? {}).length };

  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 2 });
  await markAnnouncementsSeen(context, app.base);
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(`page: ${e.message.slice(0, 200)}`));
  page.on('response', (r) => { if (r.status() >= 400 && r.url().includes('/api/whiteboards')) errors.push(`${r.status()} ${r.request().method()} ${new URL(r.url()).pathname}`); });
  page.on('console', (m) => { if (m.type() === 'error' && !/^Failed to load resource/.test(m.text())) errors.push(`console: ${m.text().slice(0, 200)}`); });
  const t0 = Date.now();
  await page.goto(`${app.base}/?vault=proj#wb=${slug}`, { waitUntil: 'load' });
  await page.locator('[aria-label*="hiteboard"], [title*="hiteboard"], .sidebar-item:has-text("Whiteboard")').first().click();
  await page.locator('.excalidraw canvas.static').first().waitFor({ state: 'visible', timeout: 60_000 });
  const openMs = Date.now() - t0;
  await sleep(4000);
  await page.screenshot({ path: join(shots, 'result-1.png') });

  await page.locator('.wbp-share-btn').first().click();
  const backdrop = page.locator('.share-sheet__backdrop').first();
  await backdrop.waitFor({ state: 'visible', timeout: 15_000 });
  await sleep(800);
  const sheet = await backdrop.evaluate((el) => {
    const cs = getComputedStyle(el);
    const box = el.querySelector('.share-sheet')?.getBoundingClientRect();
    return { position: cs.position, zIndex: cs.zIndex, sheetWidth: box ? Math.round(box.width) : 0 };
  });
  await page.screenshot({ path: join(shots, 'result-2.png') });
  await browser.close();

  result = {
    before, after, openMs, sheet,
    pass: after.live === before.live && after.dead < before.dead && sheet.position === 'fixed' && sheet.sheetWidth > 0 && sheet.sheetWidth <= 560 && errors.length === 0,
    errors,
  };
} catch (err) {
  result = { before, pass: false, errors: [...errors, `could not finish: ${err instanceof Error ? err.message : err}`] };
}
writeFileSync(join(shots, 'result.json'), `${JSON.stringify(result, null, 1)}\n`);
process.stdout.write(`${JSON.stringify(result, null, 1)}\n`);
await app.stop();
process.exit(result.pass ? 0 : 1);
