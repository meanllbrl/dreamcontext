/**
 * Studio: a new version settles only the comments it names (report of 2026-12-23). A scratch vault
 * with an image and four sent comments: one named by v2, one the agent asked a question on, two
 * nobody answered. After v2 and an unnamed v3 all four are open, only the named one reads Done, the
 * question reads "Waiting for you". The Super's track is put in the tab as a send leaves it (no
 * Super runs here).
 *   node scripts/verify/studio-version-settles-named.mjs [--out <dir>]
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openApp } from './lib/app.mjs';
import { goPage } from './lib/shell-nav.mjs';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? d : process.argv[i + 1]; };
const out = resolve(arg('out', join('tmp', 'studio-version-settles-named')));
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const app = await openApp({ suite: 'studio-version-settles-named', ownerKey: true });
const REPO = resolve('.');
const dc = (args) => execFileSync('npx', ['--yes', 'tsx', join(REPO, 'src', 'cli', 'index.ts'), ...args], {
  cwd: app.proj, env: { ...process.env, HOME: app.home }, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'],
});
const src = join(app.proj, '..', 'named-src');
mkdirSync(src, { recursive: true });
const picture = (name, color) => {
  const file = join(src, name);
  execFileSync(process.env.DREAMCONTEXT_FFMPEG_BIN || 'ffmpeg', ['-nostdin', '-y', '-loglevel', 'error', '-f', 'lavfi', '-i', `color=c=${color}:s=1000x700`, '-vf', 'drawbox=x=120:y=120:w=420:h=90:color=white:t=fill,drawbox=x=120:y=480:w=260:h=80:color=orange:t=fill', '-frames:v', '1', file]);
  return file;
};
dc(['studio', 'add', 'Spring poster', '--kind', 'image', '--import', picture('v1.png', '0x223355')]);
const BOARD = 'spring-poster';
for (const [text, x, y] of [['Make the title bigger', 130, 130], ['The button should be green', 140, 500], ['Can we have a new photo here?', 760, 200], ['Too much empty space at the bottom', 760, 600]]) {
  dc(['whiteboard', 'comments', 'add', BOARD, text, '--x', String(x), '--y', String(y), '--version', '1', '--as', 'Ayla']);
}
// The CLI writes as an agent; these are the owner's.
const file = join(app.proj, '_dream_context', 'whiteboards', BOARD, `${BOARD}.comments.json`);
const doc = JSON.parse(readFileSync(file, 'utf-8'));
for (const c of doc.comments) c.by = 'owner';
writeFileSync(file, JSON.stringify(doc, null, 2));
const ids = ['title', 'button', 'photo', 'space'].map((w) => doc.comments.find((c) => c.text.includes(w)).id);
const sentAt = Date.now();
dc(['whiteboard', 'comments', 'reply', BOARD, ids[2], 'A new photo costs about $2. Shall I make it?']);

await app.look('/?vault=proj', async (page, w) => {
  if (w.name !== 'desktop') return;
  page.setDefaultTimeout(20_000);
  const openAsset = async () => {
    await goPage(page, 'design', /Studio/);
    await page.locator('.dsn-page').first().waitFor({ state: 'visible', timeout: 30_000 });
    if (await page.locator('[data-testid="std-asset"]').isVisible().catch(() => false)) return;
    await page.locator('[data-testid="dsn-library"] button').first().click();
    const folder = page.locator('[data-testid="std-folder-Images"]').first();
    if (await folder.waitFor({ state: 'visible', timeout: 5000 }).then(() => true, () => false)) await folder.click();
    await page.locator(`[data-testid="std-tile-${BOARD}"]`).first().click();
    await page.locator('[data-testid="std-asset"]').waitFor({ state: 'visible' });
  };
  await page.evaluate(([board, list, at, texts]) => {
    sessionStorage.setItem(`dreamcontext.whiteboard.commentsTrack.${board}`, JSON.stringify({ target: { kind: 'super' }, ids: list, ref: 'verify', sentAt: at, turnSince: null }));
    sessionStorage.setItem(`dreamcontext.comments.sent.${board}`, JSON.stringify(Object.fromEntries(list.map((id, i) => [id, `${texts[i]}\u00000\u0000`]))));
  }, [BOARD, ids, sentAt, ids.map((id) => doc.comments.find((c) => c.id === id).text)]);
  await openAsset();
  const read = async () => ({
    open: await page.locator('[data-testid^="std-thread-c"]').count(),
    chips: await Promise.all(ids.map(async (id) => (await page.locator(`[data-testid="std-thread-${id}"] .std-thread-status`).innerText().catch(() => '')).replace('✓', '').trim())),
    foot: (await page.locator('[data-testid="std-send-comments-status"]').innerText().catch(() => '')).replace(/\s+/g, ' ').trim(),
  });
  const expectChips = (step, got, want) => {
    console.log(step, JSON.stringify(got));
    if (got.open !== 4) app.findings.push(`${step}: ${got.open} open threads, not 4`);
    if (JSON.stringify(got.chips) !== JSON.stringify(want)) app.findings.push(`${step}: chips ${JSON.stringify(got.chips)}, not ${JSON.stringify(want)}`);
    if (/All \d+ done/.test(got.foot)) app.findings.push(`${step}: the foot says "${got.foot}"`);
  };
  dc(['studio', 'version', 'add', BOARD, picture('v2.png', '0x224433'), '--from', '1', '--comment', ids[0]]);
  await page.reload();
  await openAsset();
  await sleep(3000);
  expectChips('v2 names the title', await read(), ['Done', 'Working', 'Waiting for you', 'Working']);
  await page.screenshot({ path: join(out, 'after-v2.png') });
  dc(['studio', 'version', 'add', BOARD, picture('v3.png', '0x553344')]);
  await page.reload();
  await openAsset();
  await sleep(3000);
  expectChips('v3 names none', await read(), ['Done', 'Working', 'Waiting for you', 'Working']);
  // The Super stopped: the named one is settled, the others are plainly open.
  await page.evaluate((board) => {
    const key = `dreamcontext.whiteboard.commentsTrack.${board}`;
    const t = JSON.parse(sessionStorage.getItem(key));
    sessionStorage.setItem(key, JSON.stringify({ ...t, sentAt: t.sentAt - 24 * 3600 * 1000 }));
  }, BOARD);
  await page.reload();
  await openAsset();
  await sleep(3000);
  const rest = await read();
  expectChips('the work ended', rest, ['Done', '', 'Waiting for you', '']);
  if (!/1 of 4 done · v3 is ready/.test(rest.foot)) app.findings.push(`the work ended: the foot says "${rest.foot}"`);
  await page.screenshot({ path: join(out, 'after-v3.png') });
}, { name: 'settles-named' });
process.exit(await app.finish());
