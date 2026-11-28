#!/usr/bin/env node
/**
 * The Team list is resizable and folds to photos only (super/uye-listesi-daralt).
 *
 *   npm run build && dreamcontext builder heavy -- node scripts/verify/uye-listesi-daralt.mjs [outDir]
 *
 * Real dashboard server from dist (scratch HOME, new shell), real Chromium, dark, 1440 x 900.
 * Fictional fixture: project acme-storefront; Philip, Pera, Quill (hand-edited: waits for
 * approval, so his face carries the red count); global Ada.
 * Asserts:
 *   (1) the list's right edge drags the width live, the chat starts where the list ends;
 *   (2) a drag under the snap folds to photos only: no names, faces centred, Quill's count on
 *       his face, the current member still marked, a line per group, no "+", the magnifier;
 *   (3) a row's name shows on hover (title) and pressing a face opens that member;
 *   (4) the width is kept across a reload (the app layout file), photos only included;
 *   (5) the magnifier opens the list at its last width with the search focused;
 *   (6) the edge steps with the arrow keys;
 *   (7) no console error, no failed request.
 * Shots: result-1.png (wide), result-2.png (photos only), result-3.png (in between).
 */

import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { cleanEnv, freePort, reporter, startServer, superStandin, until, watchPage } from './lib/super-scratch.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(tmpdir(), `dreamcontext-verify-uye-listesi-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const VAULT = 'acme-storefront';
const PROJ = join(SCRATCH, VAULT);
const CLI = join(REPO, 'dist', 'index.js');
const OUT = resolve(process.argv[2] || join(REPO, 'tmp', 'verify', 'uye-listesi-daralt'));
const REPORTS = join(SCRATCH, 'reports.ndjson');

const STANDIN = superStandin({
  reports: REPORTS,
  cli: CLI,
  main: "return 'ok';",
  member: "return 'Hello from ' + slug + '.';",
  headless: "return 'done';",
});

const env = () => cleanEnv(HOME);
const dc = (...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: PROJ, env: { ...env(), PATH: `${join(HOME, '.local', 'bin')}:/usr/bin:/bin:${dirname(process.execPath)}` }, encoding: 'utf-8', timeout: 120000 });
const { ok, summary, result } = reporter();

function setup() {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(PROJ, '_dream_context', 'state'), OUT]) mkdirSync(d, { recursive: true });
  writeFileSync(join(HOME, '.dreamcontext', 'agent-ui.json'), `${JSON.stringify({
    enabled: true, restoreTabs: true, defaultAgent: 'claude', autoTitle: false, hotkey: 'Ctrl+A', renderer: 'dom',
    chatView: true, screenMigrated: true, chatPermissionMode: 'auto', chatDefaultModel: '', chatDefaultEffort: '', lightMode: 'off', superAgent: true,
  }, null, 2)}\n`);
  spawnSync('git', ['-C', PROJ, 'init', '-q'], { encoding: 'utf-8' });
  mkdirSync(join(HOME, '.local', 'bin'), { recursive: true });
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, STANDIN);
  chmodSync(bin, 0o755);
  const steps = [
    ['vaults add', spawnSync(process.execPath, [CLI, 'vaults', 'add', VAULT, PROJ], { env: env(), encoding: 'utf-8' })],
    ['philip', dc('agents', 'create', 'philip', '--title', 'Philip · Ads lead', '--prompt', 'Runs the paid ads and keeps every budget inside its limit.')],
    ['pera', dc('agents', 'create', 'pera', '--title', 'Pera · Pricing', '--prompt', 'Studies competitor prices.')],
    ['ada', dc('agents', 'create', 'ada', '--scope', 'global', '--title', 'Ada · Budgets', '--prompt', 'Watches ad budgets in every project.')],
  ];
  for (const [what, r] of steps) if (r.status !== 0) throw new Error(`${what} failed: ${r.stderr || r.stdout}`);
  const agents = join(PROJ, '_dream_context', 'agents');
  const body = readFileSync(join(agents, 'pera.md'), 'utf-8');
  writeFileSync(join(agents, 'quill.md'), body.replace(/^title: .*$/m, 'title: Quill · QA').replace('Studies competitor prices.', 'Tests the checkout flows.'));
}

const win = (page) => page.locator('[data-testid="manage-members-modal"]:visible');
const teamRow = (page) => page.locator('[data-testid="drawer-team-row"]:visible').first();
const rowOf = (page, slug) => win(page).locator(`[data-testid="manage-members-member"][data-slug="${slug}"]`);
const head = (page) => page.locator('[data-testid="super-member-head"]:visible').first();
const shownSlug = async (page) => head(page).getAttribute('data-slug').catch(() => null);
const escape = async (page, n = 2) => { for (let i = 0; i < n; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(150); } };
const calm = async (page, ms = 900) => { await page.mouse.move(700, 5); await page.waitForTimeout(ms); };

/** The list's box, the chat's left edge, and what a row shows. */
const geo = (page) => page.evaluate(() => {
  const vis = (e) => e && e.getClientRects().length > 0;
  const list = [...document.querySelectorAll('.tw-dock-list')].find(vis);
  const surf = [...document.querySelectorAll('.agent-surface.expanded')].find(vis);
  if (!list) return { err: 'no list' };
  const l = list.getBoundingClientRect();
  const s = surf?.getBoundingClientRect();
  const names = [...list.querySelectorAll('.tw-who-n')].filter(vis).length;
  const plus = [...list.querySelectorAll('.tw-plus')].filter(vis).length;
  const find = [...list.querySelectorAll('.tw-find')].filter(vis).length;
  const magnifier = [...list.querySelectorAll('[data-testid="tw-find-open"]')].filter(vis).length;
  const lines = [...list.querySelectorAll('.tw-grp')].filter((g) => vis(g) && parseFloat(getComputedStyle(g).borderTopWidth) >= 1).length;
  const cur = list.querySelector('.tw-mrow.is-cur')?.getAttribute('data-slug') ?? null;
  return { left: Math.round(l.left), width: Math.round(l.width), right: Math.round(l.right), surfLeft: s ? Math.round(s.left) : null, names, plus, find, magnifier, lines, cur, compact: list.classList.contains('tw-tl--compact') };
});

async function dragEdge(page, toX) {
  const edge = page.locator('[data-testid="tw-edge"]:visible').first();
  const b = await edge.boundingBox();
  await page.mouse.move(b.x + b.width / 2, b.y + 200);
  await page.mouse.down();
  const from = b.x + b.width / 2;
  for (let i = 1; i <= 8; i++) { await page.mouse.move(from + ((toX - from) * i) / 8, b.y + 200); await page.waitForTimeout(30); }
  await page.mouse.up();
  await page.waitForTimeout(700);
}

async function desk(browser, base) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' });
  await markAnnouncementsSeen(context, base);
  const page = await context.newPage();
  const watch = watchPage(page, 'desk', { expected: [/status of 409/, /^409 (POST|GET) \/api\/(super|agent)\//] });
  await page.goto(`${base}/?vault=${VAULT}`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2500);
  await escape(page, 3);

  await teamRow(page).click();
  ok('setup: Team opens the list beside a chat', await until(page, async () => (await win(page).count()) === 1 && (await rowOf(page, 'philip').count()) === 1, 15000));
  await rowOf(page, 'philip').click();
  ok('setup: Philip\'s chat on screen', await until(page, async () => (await shownSlug(page)) === 'philip', 15000));
  await page.waitForTimeout(1500);

  // (1) Drag wide.
  const g0 = await geo(page);
  await dragEdge(page, g0.left + 380);
  const g1 = await geo(page);
  ok('(1) dragging the edge widens the list', Math.abs(g1.width - 380) <= 2, JSON.stringify(g1));
  ok('(1) …and the chat starts where the list ends', g1.surfLeft !== null && g1.surfLeft >= g1.right - 1, JSON.stringify(g1));
  ok('(1) names, search and + show while open', g1.names >= 4 && g1.find === 1 && g1.plus >= 1 && !g1.compact, JSON.stringify(g1));
  await calm(page);
  await page.screenshot({ path: join(OUT, 'result-1.png') });

  // In between.
  await dragEdge(page, g0.left + 236);
  const g3 = await geo(page);
  ok('(1) a narrower drag holds its width', Math.abs(g3.width - 236) <= 2 && !g3.compact, JSON.stringify(g3));
  await calm(page);
  await page.screenshot({ path: join(OUT, 'result-3.png') });

  // (2) Fold.
  await dragEdge(page, g0.left + 110);
  const g2 = await geo(page);
  ok('(2) a drag under the snap folds to photos only (72 px)', g2.compact && g2.width === 72, JSON.stringify(g2));
  ok('(2) …no names, no +, no search box, a magnifier, a line per group', g2.names === 0 && g2.plus === 0 && g2.find === 0 && g2.magnifier === 1 && g2.lines >= 2, JSON.stringify(g2));
  ok('(2) …the current member stays marked, the chat starts where the list ends', g2.cur === 'philip' && g2.surfLeft >= g2.right - 1, JSON.stringify(g2));
  const mark = await rowOf(page, 'quill').locator('.tw-mface-mark .ns-mark--ask').count();
  ok('(2) …Quill\'s waiting count sits on his face', mark === 1, `marks ${mark}`);
  ok('(3) a face names its member on hover', (await rowOf(page, 'pera').getAttribute('title')) === 'Pera · Pricing');
  await calm(page);
  await page.screenshot({ path: join(OUT, 'result-2.png') });
  await rowOf(page, 'pera').click();
  ok('(3) pressing a face opens that member, still folded', await until(page, async () => (await shownSlug(page)) === 'pera', 15000) && (await geo(page)).compact);

  // (4) Kept across a reload.
  await page.waitForTimeout(1200);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2500);
  await escape(page, 3);
  await teamRow(page).click();
  await until(page, async () => (await win(page).count()) === 1, 15000);
  await page.waitForTimeout(1200);
  const g4 = await geo(page);
  ok('(4) after a reload the list is still photos only', g4.compact && g4.width === 72, JSON.stringify(g4));

  // (5) The magnifier opens the list, search focused. After a relaunch with photos only kept, the
  // last open width is not known, so it opens at the default (264).

  await page.locator('[data-testid="tw-find-open"]:visible').click();
  await page.waitForTimeout(700);
  const g5 = await geo(page);
  const focused = await page.evaluate(() => document.activeElement?.classList.contains('tw-find') ?? false);
  ok('(5) the magnifier opens the list (264 after a relaunch)', !g5.compact && g5.width === 264, JSON.stringify(g5));
  ok('(5) …with the search focused', focused);

  // (6) Arrow keys on the edge.
  await page.locator('[data-testid="tw-edge"]:visible').focus();
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(300);
  const g6 = await geo(page);
  ok('(6) ArrowRight widens by one step (16 px)', g6.width === 280, JSON.stringify(g6));
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowLeft');
  await page.waitForTimeout(300);
  ok('(6) stepping under the minimum folds', (await geo(page)).compact);
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(300);
  ok('(6) a step out of the fold opens at the minimum', (await geo(page)).width === 220);

  ok('(7) no console error', watch.errors.length === 0, watch.errors.slice(0, 6).join('\n'));
  ok('(7) no failed request', watch.failed.length === 0, watch.failed.slice(0, 6).join('\n'));
  const stored = JSON.parse(readFileSync(join(HOME, '.dreamcontext', 'launcher-ui.json'), 'utf-8'));
  ok('(4) the app layout file holds the width', typeof stored.teamListWidth === 'number', JSON.stringify(stored));
}

async function main() {
  let srv = null;
  try {
    setup();
    const pw = await import('playwright');
    const browser = await pw.chromium.launch();
    try {
      const port = await freePort();
      srv = await startServer({ cli: CLI, cwd: PROJ, home: HOME, port, logFile: join(SCRATCH, 'server.log') });
      await desk(browser, `http://127.0.0.1:${port}`);
    } finally { await browser.close(); }
  } catch (e) {
    ok('ran to the end', false, e?.stack ?? e);
    try { console.log(readFileSync(join(SCRATCH, 'server.log'), 'utf-8').slice(-2000)); } catch { /* none */ }
  } finally { srv?.kill(); try { rmSync(SCRATCH, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch { /* a late writer */ } }
  console.log(`\nscreenshots: ${OUT}`);
  console.log(summary());
  process.exit(result.fails.length ? 1 : 0);
}

main();
