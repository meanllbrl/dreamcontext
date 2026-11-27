#!/usr/bin/env node
/**
 * The Team window's six remaining gaps (task "AI Team üyesinin ekranı Jakob yasasına göre", run
 * ai-team-acikler). Each state is driven in the real dashboard and shot.
 *
 *   npm run build && dreamcontext builder heavy -- node scripts/verify/ekip-acikler.mjs [outDir]
 *
 * Real dashboard server from dist (scratch HOME), real Chromium, members and routines made with the
 * CLI. Fictional fixture: project acme-storefront; Philip (a daily routine and a biweekly one), Pera.
 *   (1) the routine list cannot be read: the routines section says so, never "no routine";
 *   (2) a biweekly routine opens with its saved first-week date, and an unchanged Save raises no
 *       "changed since" warning;
 *   (3) a kept every-project new-member draft opened where that choice is missing (classic shell)
 *       says it goes to this project;
 *   (4) a kept draft of a removed routine: the copy-only text shows the times in words, no row data;
 *   (5) the delete dialog keeps Tab inside itself;
 *   (6) Esc with the in-app confirm open closes the confirm only, the window stays.
 * Shots: <outDir>/result-<n>.png (1440, dark) and result-<n>-light.png.
 */

import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { applyTheme, cleanEnv, freePort, pageFetch, reporter, startServer, superStandin, until, watchPage } from './lib/super-scratch.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(tmpdir(), `dreamcontext-verify-ekip-acikler-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const VAULT = 'acme-storefront';
const PROJ = join(SCRATCH, VAULT);
const CLI = join(REPO, 'dist', 'index.js');
const OUT = resolve(process.argv[2] || join(REPO, 'tmp', 'verify', 'ekip-acikler'));
const REPORTS = join(SCRATCH, 'reports.ndjson');
const SLUG = 'philip';
const BIWEEKLY = 'biweekly-report';
const ANCHOR = '2026-11-06';

const STANDIN = superStandin({ reports: REPORTS, cli: CLI, main: "return 'ok';", member: "return 'ok';", headless: "return 'ok';" });
const env = () => cleanEnv(HOME);
const dc = (...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: PROJ, env: { ...env(), PATH: `${join(HOME, '.local', 'bin')}:/usr/bin:/bin:${dirname(process.execPath)}` }, encoding: 'utf-8', timeout: 120000 });
const { ok, summary, result } = reporter();
const EXPECTED = [/status of 409/, /^409 (POST|GET) \/api\/(super|agent)\//, /status of 403/, /^403 GET \/api\/super\/first-read\b/];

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
    ['philip', dc('agents', 'create', SLUG, '--title', 'Philip Ads', '--prompt', 'Runs the paid ads and keeps every budget inside its limit.')],
    ['pera', dc('agents', 'create', 'pera', '--title', 'Pera', '--prompt', 'Studies competitor prices.')],
    ['daily', dc('automations', 'create', 'ad-budget-check', '--title', 'Ad budget check', '--agent', SLUG, '--job', 'Check every ad set budget.', '--days', 'daily', '--at', '03:00')],
    ['biweekly', dc('automations', 'create', BIWEEKLY, '--title', 'Biweekly report', '--agent', SLUG, '--job', 'Send the two-week ad report.', '--slot', `2w/${ANCHOR}:fri@10:00`)],
  ];
  for (const [what, r] of steps) if (r.status !== 0) throw new Error(`${what} failed: ${r.stderr || r.stdout}`);
}

function findFile(dir, name) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isFile() && e.name === name) return p;
    if (e.isDirectory() && !e.isSymbolicLink()) { const hit = findFile(p, name); if (hit) return hit; }
  }
  return null;
}

const win = (page) => page.locator('[data-testid="manage-members-modal"]:visible');
const openTeam = async (page) => {
  await page.locator('[data-testid="drawer-team-row"]:visible').first().click();
  return until(page, async () => (await win(page).count()) === 1, 8000);
};
// The window's own landing (once drafts and the roster are in) can replace an early press: press again until it holds.
const pick = (page, slug) => until(page, async () => {
  await win(page).locator(`[data-testid="manage-members-member"][data-slug="${slug}"]`).click().catch(() => {});
  await page.waitForTimeout(700);
  // v2 (list + chat): the member's chat beside the list, or the kept text of a draft it can no longer take.
  return (await page.locator(`[data-testid="super-member-head"][data-slug="${slug}"]:visible`).count()) > 0 || (await win(page).getByTestId('tw-removed').count()) > 0;
}, 15000);
/** The member panel's tab (Overview · Tasks · Routines · Profile). */
const toTab = async (page, k) => { await page.locator(`[data-testid="member-tab-${k}"]:visible`).first().click(); await page.waitForTimeout(500); };
const calm = async (page, ms = 800) => { await page.mouse.move(5, 5); await page.waitForTimeout(ms); };
async function shot(page, n, { light = true, keepMouse = false } = {}) {
  if (!keepMouse) await calm(page, 600); else await page.waitForTimeout(600);
  await page.screenshot({ path: join(OUT, `result-${n}.png`) });
  if (light) {
    await applyTheme(page, 'light'); await page.waitForTimeout(500);
    await page.screenshot({ path: join(OUT, `result-${n}-light.png`) });
    await applyTheme(page, 'dark'); await page.waitForTimeout(300);
  }
}
const putDraft = (page, entry) => pageFetch(page, VAULT, 'PUT', '/team-draft', { settings: { entry } });
const ROWS = JSON.stringify([{ id: 1, cadence: 'weeks', days: ['fri'], at: '10:00', everyWeeks: 2, anchor: ANCHOR, monthText: '1', nthText: '1st mon', cron: '0 9 * * 1' }]);

async function newContext(browser, base, name) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' });
  await markAnnouncementsSeen(context, base);
  const page = await context.newPage();
  const watch = watchPage(page, name, { expected: EXPECTED });
  return { context, page, watch };
}
async function load(page, base) {
  await page.goto(`${base}/?vault=${VAULT}`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2500);
  for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(150); }
}

/** (1) The routine list read fails. */
async function readFails(browser, base) {
  const { context, page, watch } = await newContext(browser, base, 'read-fails');
  await page.route((url) => /\/api\/automations\/?$/.test(new URL(url).pathname), (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"boom"}' }));
  await load(page, base);
  ok('(1) Team opens', await openTeam(page));
  ok('(1) Philip\'s page', await pick(page, SLUG));
  await toTab(page, 'routines');
  const sect = page.locator('[data-testid="tw-routines"]:visible').first();
  await sect.scrollIntoViewIfNeeded().catch(() => {});
  ok('(1) the routines section says the read failed', await until(page, async () => (await sect.locator('[data-routines-failed]').count()) === 1, 10000), await sect.innerText().catch(() => ''));
  ok('(1) …and never says there is no routine', !(await sect.innerText()).includes('has no routine'));
  await sect.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await shot(page, 1);
  // Only the injected failure may be red.
  ok('(1) no console crash', watch.errors.filter((e) => !/500|boom/.test(e)).length === 0, watch.errors.slice(0, 4).join('\n'));
  await context.close();
}

/** (2) biweekly, (4) copy-only text, (5) delete dialog Tab, (6) Esc over the in-app confirm. */
async function desk(browser, base) {
  const { context, page, watch } = await newContext(browser, base, 'desk');
  await load(page, base);

  // (4) a draft kept from an earlier app run: the instance reads the store once, at load, so
  // seed it and load again.
  const seeded = await putDraft(page, {
    target: { slug: SLUG, section: 'routines', routine: 'gone-routine' },
    draft: { title: 'Weekend check', job: 'Pause any ad set that spent over its limit.', rows: ROWS, review: true },
    original: { title: 'Weekend check', job: 'Pause ad sets.', rows: ROWS, review: true },
    whenTouched: true,
    at: Date.now() - 120000,
  });
  ok('(4) setup: a kept draft for a removed routine', seeded.status === 200, JSON.stringify(seeded).slice(0, 200));
  await load(page, base);
  ok('(4) Team opens', await openTeam(page));
  await pick(page, SLUG);
  const removed = win(page).getByTestId('tw-removed');
  ok('(4) the copy-only page', await until(page, async () => (await removed.count()) === 1, 8000), (await win(page).innerText().catch(() => '')).slice(0, 300));
  const text = await removed.locator('textarea').inputValue().catch(() => '');
  ok('(4) the times read as words', text.includes(`every 2 weeks fri 10:00 from ${ANCHOR}`), text);
  ok('(4) no row data in the text', !/[[{"]/.test(text) && !text.includes('cadence'), text);
  await shot(page, 4);
  await removed.getByRole('button', { name: /Discard|Vazgeç|At/ }).first().click().catch(() => {});
  await page.waitForTimeout(600);

  // (2) The biweekly routine keeps its saved first-week date; an unchanged Save is no conflict.
  await pick(page, SLUG);
  await toTab(page, 'routines');
  const row = page.locator(`[data-routine="${BIWEEKLY}"]:visible`).first();
  await row.scrollIntoViewIfNeeded();
  await until(page, async () => !(await row.locator('.tw-rt-id').isDisabled().catch(() => true)), 8000);
  await row.locator('.tw-rt-id').click();
  const open = page.locator(`[data-routine="${BIWEEKLY}"][data-routine-open]:visible`);
  const date = open.locator('input[type="date"]');
  ok('(2) the routine opens with its first-week date', await until(page, async () => (await date.count()) === 1, 8000));
  ok('(2) …the saved date, not today', (await date.inputValue()) === ANCHOR, await date.inputValue().catch(() => '(none)'));
  await open.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await shot(page, 2);
  await open.locator('[data-save="routine"]').click();
  ok('(2) an unchanged Save closes with no "changed since" warning', await until(page, async () => (await open.count()) === 0, 8000) && (await page.locator('[data-conflict]:visible').count()) === 0);
  const manifest = findFile(join(PROJ, '_dream_context'), `${BIWEEKLY}.md`);
  const saved = manifest ? readFileSync(manifest, 'utf-8') : '';
  ok('(2) the saved date is still the first week', saved.includes(ANCHOR), manifest ?? '(manifest not found)');

  // (6) Esc while the in-app confirm is open: the confirm closes, the window stays.
  await row.locator('.tw-rt-id').click();
  await until(page, async () => (await open.count()) === 1, 8000);
  await open.getByTestId('tw-routine-delete').click();
  const confirm = page.locator('[data-confirm-dialog]');
  ok('(6) the in-app confirm opens', await until(page, async () => (await confirm.count()) === 1, 5000));
  await shot(page, 6, { light: false });
  await page.keyboard.press('Escape');
  ok('(6) Esc closes the confirm', await until(page, async () => (await confirm.count()) === 0, 4000));
  await page.waitForTimeout(600);
  ok('(6) …and the Team window stays open, routine kept', (await win(page).count()) === 1 && (await page.locator(`[data-routine="${BIWEEKLY}"]:visible`).count()) === 1);
  await shot(page, '6b', { light: false });
  await open.getByRole('button', { name: /Cancel|Vazgeç/ }).first().click().catch(() => {});

  // (5) The delete dialog keeps Tab inside itself.
  await pick(page, 'pera');
  await toTab(page, 'profile');
  await page.locator('[data-testid="tw-delete"]:visible').first().click();
  const del = page.locator('[data-testid="tw-delete-dialog"]:visible');
  ok('(5) the delete dialog', await until(page, async () => (await del.count()) === 1 && (await del.locator('[data-delete-confirm]').count()) === 1, 8000));
  const inside = [];
  for (let i = 0; i < 7; i++) {
    await page.keyboard.press(i === 5 ? 'Shift+Tab' : 'Tab');
    inside.push(await page.evaluate(() => !!document.activeElement?.closest('[data-testid="tw-delete-dialog"]')));
  }
  ok('(5) Tab and Shift+Tab never leave the dialog', inside.every(Boolean), JSON.stringify(inside));
  await shot(page, 5, { keepMouse: true });
  await page.keyboard.press('Escape');
  ok('(5) Esc closes the dialog only', await until(page, async () => (await del.count()) === 0, 4000) && (await win(page).count()) === 1);

  ok('desk: no console errors', watch.errors.length === 0, watch.errors.slice(0, 6).join('\n'));
  ok('desk: no failed requests', watch.failed.length === 0, watch.failed.slice(0, 8).join('\n'));
  await context.close();
}

/** (3) The classic shell offers no "Every project": a kept every-project draft says where it goes. */
async function classic(browser, base) {
  writeFileSync(join(HOME, '.dreamcontext', 'launcher-ui.json'), JSON.stringify({ view: 'list', shell: 'classic' }));
  const { context, page, watch } = await newContext(browser, base, 'classic');
  await load(page, base);
  const seeded = await putDraft(page, {
    target: { slug: 'new', section: 'new' },
    draft: { title: 'Ada İkinci', role: 'Bütçe gözcüsü', prompt: 'Her projede reklam bütçelerini izler.', scope: 'global', start: 'blank', whiteboard: '' },
    original: { title: '', role: '', prompt: '', scope: 'global', start: 'blank', whiteboard: '' },
    at: Date.now() - 60000,
  });
  ok('(3) setup: a kept every-project draft', seeded.status === 200, JSON.stringify(seeded).slice(0, 200));
  await load(page, base); // read at load, as after a relaunch
  ok('(3) Team opens in the classic shell', await openTeam(page));
  const newPage = win(page).getByTestId('tw-new-page');
  if (!(await until(page, async () => (await newPage.count()) === 1, 4000))) {
    await win(page).getByTestId('manage-members-new').first().click().catch(() => {});
  }
  ok('(3) the kept new-member draft is back', await until(page, async () => (await newPage.count()) === 1 && (await newPage.locator('input').first().inputValue().catch(() => '')) === 'Ada İkinci', 8000), (await win(page).innerText().catch(() => '')).slice(0, 300));
  ok('(3) it says the member goes to this project', (await newPage.locator('[data-scope-narrowed]').count()) === 1, await newPage.innerText().catch(() => ''));
  await shot(page, 3);
  ok('classic: no console errors', watch.errors.length === 0, watch.errors.slice(0, 6).join('\n'));
  await context.close();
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
      const base = `http://127.0.0.1:${port}`;
      await readFails(browser, base);
      await desk(browser, base);
      await classic(browser, base);
    } finally { await browser.close(); }
  } catch (e) {
    ok('ran to the end', false, e?.stack ?? e);
    try { console.log(readFileSync(join(SCRATCH, 'server.log'), 'utf-8').slice(-1500)); } catch { /* none */ }
  } finally { srv?.kill(); try { rmSync(SCRATCH, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch { /* a late writer */ } }
  console.log(`\nscreenshots: ${OUT}`);
  console.log(summary());
  process.exit(result.fails.length ? 1 : 0);
}

main();
