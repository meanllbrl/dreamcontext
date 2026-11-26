#!/usr/bin/env node
/**
 * The Team window (plan ai-team-alt-ekranlar W3, task "AI Team üyesinin ekranı Jakob yasasına göre").
 *
 *   npm run build && dreamcontext builder heavy -- node scripts/verify/ekip-penceresi.mjs [outDir]
 *
 * Real dashboard server from dist (scratch HOME, DREAMCONTEXT_DESKTOP=1), real Chromium, members made
 * with `dreamcontext agents create`, a stand-in `claude` (lib/super-scratch.mjs, no tokens spent).
 * Fictional fixture: project acme-storefront; Philip (live, a routine run twice), Pera (off), Quill
 * (hand-edited: waits for approval), Ada (global).
 * Asserts, by plan criterion:
 *   (1) the project's Team row opens the window on that project; no member list expands in the menu;
 *   (2) "Global team N" in the side menu opens the window on the Global team page;
 *   (3) the list: project group, then Global team with its caption;
 *   (4) a member page: head, then its sections in order, one Open chat, no tabs;
 *   (5) Instructions in edit; a chat-row press closes the window and the draft is kept; Team reopens
 *       with "Unsaved changes" and the text;
 *   (6) relaunch on a NEW port (new origin, empty localStorage): the kept line and the text are there;
 *   (7) new member, approval card (Quill), delete dialog (cancelled), All work, org chart;
 *   (8) A's ⋯ Profile opens the window on the member;
 *   (9) 900 px: one column;
 *  (10) AA contrast on the list's role line and the section captions, both themes; no console errors.
 * Shots: <outDir>/<nn>-<what>-<width>-<theme>.png.
 */

import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { applyTheme, cleanEnv, freePort, openMember, pageFetch, readNd, reporter, stage, stageComposer, startServer, superStandin, until, watchPage } from './lib/super-scratch.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(tmpdir(), `dreamcontext-verify-ekip-penceresi-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const VAULT = 'acme-storefront';
const PROJ = join(SCRATCH, VAULT);
const CLI = join(REPO, 'dist', 'index.js');
const OUT = resolve(process.argv[2] || join(REPO, 'tmp', 'verify', 'ekip-penceresi'));
const REPORTS = join(SCRATCH, 'reports.ndjson');
const SLUG = 'philip';
const RUN = 'ad-budget-check';
const DRAFT = 'Bütçeyi bana sormadan artırma. İlk önce raporu gönder.';

const STANDIN = superStandin({
  reports: REPORTS,
  cli: CLI,
  main: "if (text.startsWith('[super handover]')) return 'arranged'; return 'ok';",
  member: "return 'Hello, I run the paid ads.';",
  headless: "return 'Budgets checked: three ad sets within limits, one paused.';",
});

const env = () => cleanEnv(HOME);
const dc = (...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: PROJ, env: { ...env(), PATH: `${join(HOME, '.local', 'bin')}:/usr/bin:/bin:${dirname(process.execPath)}` }, encoding: 'utf-8', timeout: 120000 });
const { ok, summary, result } = reporter();
const shot = (page, name) => page.screenshot({ path: join(OUT, `${name}.png`) });
const calm = async (page, ms = 900) => { await page.mouse.move(5, 5); await page.waitForTimeout(ms); };

function setup() {
  rmSync(SCRATCH, { recursive: true, force: true });
  rmSync(OUT, { recursive: true, force: true });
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
    ['philip', dc('agents', 'create', SLUG, '--title', 'Philip Ads', '--prompt', 'Runs the paid ads and keeps every budget inside its limit. Reports twice a day.')],
    ['pera', dc('agents', 'create', 'pera', '--title', 'Pera', '--prompt', 'Studies competitor prices.')],
    ['ada', dc('agents', 'create', 'ada', '--scope', 'global', '--title', 'Ada', '--prompt', 'Watches ad budgets in every project.')],
    ['routine', dc('automations', 'create', RUN, '--title', 'Ad budget check', '--agent', SLUG, '--job', 'Check every ad set budget.', '--days', 'daily', '--at', '03:00')],
    ['approve', dc('automations', 'approve', RUN, '-y')],
    ['run 1', dc('automations', 'run', RUN, '--force')],
    ['run 2', dc('automations', 'run', RUN, '--force')],
  ];
  for (const [what, r] of steps) if (r.status !== 0) throw new Error(`${what} failed: ${r.stderr || r.stdout}`);
  const agents = join(PROJ, '_dream_context', 'agents');
  const body = readFileSync(join(agents, 'pera.md'), 'utf-8');
  if (!body.includes('Studies competitor prices.')) throw new Error('pera.md: prompt line not found');
  writeFileSync(join(agents, 'quill.md'), body.replace(/^title: .*$/m, 'title: Quill').replace(/^enabled: false$/m, 'enabled: true').replace('Studies competitor prices.', 'Tests the checkout flows.'));
}

/** Shots of the current screen at 1280 and 1440, dark and light. */
async function shots(page, name, widths = [1280, 1440]) {
  for (const w of widths) {
    await page.setViewportSize({ width: w, height: 900 });
    for (const theme of ['dark', 'light']) {
      await applyTheme(page, theme);
      await calm(page, 700);
      await shot(page, `${name}-${w}-${theme}`);
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await applyTheme(page, 'dark');
}

/** WCAG contrast of every text node inside `sel` matching `pick`, on its nearest opaque background. */
const lowContrast = (page, sel, pick) => page.evaluate(([s, p]) => {
  const lum = (c) => { const m = c.match(/[\d.]+/g); if (!m) return null; const unit = /^color\(srgb/.test(c) ? 1 : 255; const [r, g, b] = m.slice(0, 3).map((v) => { const x = Number(v) / unit; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); return { l: 0.2126 * r + 0.7152 * g + 0.0722 * b, a: m[3] === undefined ? 1 : Number(m[3]) }; };
  const bgOf = (el) => { for (let e = el; e; e = e.parentElement) { const v = lum(getComputedStyle(e).backgroundColor); if (v && v.a > 0.9) return v.l; } return 1; };
  const root = document.querySelector(s); if (!root) return ['(no window)'];
  const bad = [];
  let seen = 0;
  for (const el of root.querySelectorAll(p)) {
    if (!el.getClientRects().length || !el.textContent.trim() || Number(getComputedStyle(el).opacity) < 0.5) continue;
    seen++;
    const cs = getComputedStyle(el);
    const fg = lum(cs.color); if (!fg) continue;
    const bg = bgOf(el); const ratio = (Math.max(fg.l, bg) + 0.05) / (Math.min(fg.l, bg) + 0.05);
    const big = parseFloat(cs.fontSize) >= 18.66 || (parseFloat(cs.fontSize) >= 14 && Number(cs.fontWeight) >= 700);
    if (ratio < (big ? 3 : 4.5)) bad.push(`${el.textContent.trim().slice(0, 30)} ${ratio.toFixed(2)}`);
  }
  return seen ? bad : [`(nothing matched ${p})`];
}, [sel, pick]);

const win = (page) => page.locator('[data-testid="manage-members-modal"]:visible');
const teamRow = (page) => page.locator('[data-testid="drawer-team-row"]:visible').first();
const openTeam = async (page) => { await teamRow(page).click(); return until(page, async () => (await win(page).count()) === 1, 8000); };
const closeWin = async (page) => { await win(page).getByTestId('tw-close').first().click().catch(() => {}); return until(page, async () => (await win(page).count()) === 0, 5000); };
const pick = async (page, slug) => { await win(page).locator(`[data-testid="manage-members-member"][data-slug="${slug}"]`).click(); return until(page, async () => (await win(page).getByTestId('tw-member-head').innerText().catch(() => '')).length > 0, 8000); };

async function startChat(page) {
  for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(150); }
  if (!(await page.locator('.chat-cmp-input:visible').count())) await page.getByRole('button', { name: /Start chat/ }).click().catch(() => {});
  await until(page, async () => (await page.locator('.chat-cmp-input:visible').count()) > 0);
  const input = page.locator('.chat-cmp-input:visible').first();
  await input.click(); await input.fill('hello'); await page.keyboard.press('Enter');
  return until(page, async () => readNd(REPORTS).some((r) => r.kind === 'spawn'), 20000);
}

async function desk(browser, base) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' });
  await markAnnouncementsSeen(context, base);
  const page = await context.newPage();
  const watch = watchPage(page, 'desk', { expected: [/status of 409/, /^409 (POST|GET) \/api\/(super|agent)\//, /status of 403/, /^403 GET \/api\/super\/first-read\b/] });
  await page.goto(`${base}/?vault=${VAULT}`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2500);
  const off = await pageFetch(page, VAULT, 'POST', '/agents/pera/enabled', { enabled: false });
  ok('setup: Pera off', off.status === 200, JSON.stringify(off).slice(0, 200));
  ok('setup: a chat to press later', await startChat(page));
  await calm(page, 1200);

  // (2) The side menu: Team row with one end mark, Global team N.
  const glob = page.locator('[data-testid="drawer-global-team"]:visible');
  ok('(2) the side menu shows Global team with its count', await until(page, async () => (await glob.count()) === 1 && (await glob.getByTestId('drawer-global-team-count').innerText().catch(() => '')) === '1', 10000), await glob.innerText().catch(() => '(none)'));
  ok('(1) the Team row keeps one end mark', (await teamRow(page).locator('[data-testid="team-row-mark"], [data-testid="team-empty-slot"]').count()) <= 1);
  await shots(page, '01-side-menu');

  // (1) Team row -> the window; nothing expands in the menu.
  ok('(1) the Team row opens the Team window', await openTeam(page));
  const sec = page.locator('[data-testid="drawer-team-row-section"]').first();
  ok('(1) no member list expands in the side menu', (await sec.locator('.ns-team-mrow, [data-testid="team-list-member"]').count()) === 0);

  // (3) The list.
  const groups = await win(page).evaluate((el) => {
    const list = [...el.querySelectorAll('[data-testid="manage-members-member"]')].map((b) => b.getAttribute('data-slug'));
    const g = el.querySelector('[data-testid="tw-global-group"]');
    // The Global team header and its caption come before its members in document order.
    const inGlobal = g ? [...el.querySelectorAll('[data-testid="manage-members-member"]')].filter((b) => g.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING).map((b) => b.getAttribute('data-slug')) : [];
    return { list, inGlobal, caption: g?.parentElement?.nextElementSibling?.textContent?.trim().slice(0, 120) ?? null };
  });
  ok('(3) the project group, then Global team with Ada', groups.inGlobal.join() === 'ada' && groups.list.indexOf('ada') === groups.list.length - 1 && ['philip', 'pera', 'quill'].every((s) => groups.list.includes(s)), JSON.stringify(groups));
  const find = win(page).getByTestId('tw-find');
  if (await find.count()) {
    await find.fill('PHİL'); await page.waitForTimeout(300);
    const hits = await win(page).locator('[data-testid="manage-members-member"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-slug')));
    ok('(3) search with Turkish case rules', hits.join() === 'philip', JSON.stringify(hits));
    await find.fill(''); await page.waitForTimeout(300);
  }

  // (4) Philip's page.
  ok('(4) Philip\'s page opens', await pick(page, SLUG));
  const pg = win(page).getByTestId('tw-member-page');
  const order = await pg.evaluate((el) => [...el.querySelectorAll('[data-section]')].map((n) => n.getAttribute('data-section')));
  const want = ['instructions', 'soul', 'model', 'routines', 'learned', 'place', 'telegram', 'learning', 'files', 'delete'];
  const pos = want.map((w) => order.indexOf(w));
  ok('(4) sections in order', pos.every((p, i) => p >= 0 && (!i || p > pos[i - 1])), JSON.stringify(order));
  ok('(4) one Open chat, no tabs', (await win(page).getByTestId('manage-members-open-chat').count()) === 1 && (await pg.locator('[role="tablist"]').count()) === 0);
  await shots(page, '02-member-top');
  await pg.evaluate((el) => { const s = el.closest('.tw-col, .tw-page') ?? el; s.scrollTop = s.scrollHeight / 2; el.querySelector('[data-section="learned"]')?.scrollIntoView({ block: 'start' }); });
  await shots(page, '03-member-scrolled', [1440]);

  // (10) Contrast on the list's role line and the section captions.
  for (const theme of ['dark', 'light']) {
    await applyTheme(page, theme); await calm(page, 500);
    const bad = await lowContrast(page, '[data-testid="manage-members-modal"]', '.tw-who-n, .tw-who-r, .tw-h, .tw-lede, .tw-a, .tw-textbtn, .tw-btn:not(:disabled), .tw-gcap, .tw-note, .tw-grp-t, .tw-n, .tw-rt-t, .tw-rt-s');
    ok(`(10) AA contrast: every label, link, button and caption of the window (${theme})`, bad.length === 0, bad.slice(0, 8).join(' | '));
  }
  await applyTheme(page, 'dark');

  // (5) Instructions in edit, then a chat-row press with it dirty.
  const ins = pg.getByTestId('tw-instructions');
  await ins.scrollIntoViewIfNeeded();
  await ins.locator('[data-edit="instructions"]').click();
  const box = ins.locator('textarea').first();
  ok('(5) Instructions opens in edit', await until(page, async () => (await box.count()) === 1, 6000));
  await box.fill(DRAFT);
  await page.waitForTimeout(900);
  await shots(page, '04-instructions-edit');
  const chatRow = page.locator('[data-testid="drawer-chat-row"]:visible, [data-testid="drawer-window-row"]:visible').first();
  ok('(5) a chat row is in the side menu', (await chatRow.count()) === 1);
  await chatRow.click();
  ok('(5) a chat-row press closes the window', await until(page, async () => (await win(page).count()) === 0, 6000));
  ok('(5) …and the chat shows', await until(page, async () => (await page.locator('.chat-cmp-input:visible').count()) > 0, 8000));
  await shot(page, '05-chat-after-press-1440-dark');
  ok('(5) Team reopens', await openTeam(page));
  const kept = win(page).locator('[data-kept-line]');
  const keptOk = await until(page, async () => (await kept.count()) === 1 || (await win(page).locator('[data-unsaved]').count()) >= 1, 8000);
  if (!(await kept.count())) await pick(page, SLUG);
  ok('(5) "Unsaved changes" kept, with the text byte for byte', keptOk && await until(page, async () => (await win(page).locator('textarea').first().inputValue().catch(() => '')) === DRAFT, 8000), await win(page).innerText().catch(() => '').then?.((x) => x.slice(0, 300)));
  await shots(page, '06-kept-draft', [1440]);

  ok('desk: no console errors', watch.errors.length === 0, watch.errors.slice(0, 6).join('\n'));
  ok('desk: no failed requests', watch.failed.length === 0, watch.failed.slice(0, 8).join('\n'));
  await context.close();
}

/** (6) A new port is a new origin with an empty localStorage: the draft comes from the server. */
async function relaunch(browser, base) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' });
  await markAnnouncementsSeen(context, base);
  const page = await context.newPage();
  const watch = watchPage(page, 'relaunch', { expected: [/status of 409/, /^409 (POST|GET) \/api\/(super|agent)\//, /status of 403/, /^403 GET \/api\/super\/first-read\b/] });
  await page.goto(`${base}/?vault=${VAULT}`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(3000);
  for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(150); }
  ok('(6) relaunch on a new port: Team opens', await openTeam(page));
  const unsaved = await until(page, async () => (await win(page).locator('[data-kept-line], [data-unsaved]').count()) >= 1, 10000);
  if (!(await win(page).locator('[data-kept-line]').count())) await pick(page, SLUG);
  ok('(6) the kept line and the text survive the relaunch', unsaved && await until(page, async () => (await win(page).locator('textarea').first().inputValue().catch(() => '')) === DRAFT, 8000));
  await shots(page, '07-relaunch-kept', [1440]);
  // Discard, so the rest of the run moves freely.
  await win(page).locator('[data-discard]').first().click().catch(() => {});
  await page.waitForTimeout(600);

  // (2) Global team page.
  await closeWin(page);
  await page.locator('[data-testid="drawer-global-team"]:visible').click();
  ok('(2) Global team opens its page', await until(page, async () => (await win(page).getByTestId('tw-global-page').count()) === 1, 8000));
  await shots(page, '08-global-page');

  // (7) New member, approval card, delete dialog, All work, org chart.
  await win(page).getByTestId('manage-members-new').first().click();
  ok('(7) New member page', await until(page, async () => (await win(page).getByTestId('tw-new-page').count()) === 1, 6000));
  await shots(page, '09-new-member', [1440]);
  await pick(page, 'quill');
  ok('(7) Quill: the approval card on his page', await until(page, async () => (await win(page).locator('[data-section="approval"], [data-testid="member-approval-band"], [data-testid^="team-approval"]').count()) >= 1, 8000), (await win(page).innerText()).slice(0, 300));
  await shots(page, '10-approval', [1440]);
  await pick(page, 'pera');
  await win(page).getByTestId('tw-member-more').click();
  await win(page).getByTestId('tw-member-delete').click().catch(() => {});
  const del = page.locator('[data-testid="tw-delete-dialog"]:visible');
  ok('(7) the delete dialog', await until(page, async () => (await del.count()) === 1, 6000));
  await shots(page, '11-delete-dialog', [1440]);
  await del.getByRole('button', { name: /Cancel|Vazgeç/ }).first().click().catch(() => page.keyboard.press('Escape'));
  ok('(7) cancelled: Pera is still there', await until(page, async () => (await del.count()) === 0, 4000) && (await win(page).locator('[data-testid="manage-members-member"][data-slug="pera"]').count()) === 1);
  await pick(page, SLUG);
  const all = win(page).getByTestId('sc-all-work');
  if (await all.count()) {
    await all.first().click();
    ok('(7) All work page', await until(page, async () => (await win(page).getByTestId('tw-work-page').count()) === 1 && (await win(page).getByTestId('sc-filters').count()) === 1, 8000));
    await shots(page, '12-all-work');
    await win(page).getByTestId('tw-work-back').click();
  } else ok('(7) All work › on the Learned section', false, (await win(page).innerText()).slice(0, 400));
  await win(page).getByTestId('manage-members-org').click();
  ok('(7) org chart', await until(page, async () => (await win(page).locator('.org-chart, [data-testid^="org-"]').count()) >= 1, 8000));
  await shots(page, '13-org-chart', [1440]);

  // (9) 900 px: one column.
  await pick(page, SLUG);
  await page.setViewportSize({ width: 900, height: 900 }); await calm(page, 800);
  const cols = await win(page).evaluate((el) => [...el.querySelectorAll('.tw-col')].filter((c) => c.getClientRects().length && getComputedStyle(c).display !== 'none').length);
  ok('(9) 900 px: one column', cols === 1, `visible columns ${cols}`);
  await shot(page, '14-narrow-900-dark');
  await page.setViewportSize({ width: 1440, height: 900 });
  await closeWin(page);

  // (8) A's ⋯ Profile opens the window on the member.
  await openMember(page, SLUG);
  const st = stage(page, `m:${SLUG}`);
  await until(page, async () => (await st.count()) > 0 && (await (await stageComposer(page, `m:${SLUG}`)).isVisible().catch(() => false)), 30000);
  for (let i = 0; i < 2; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(150); }
  await st.locator('[data-testid="super-head-more"]:visible').first().click();
  await page.locator('[data-testid="super-head-profile"]:visible').click();
  ok('(8) ⋯ Profile opens the window', await until(page, async () => (await win(page).count()) === 1, 8000));
  ok('(8) …on Philip', (await win(page).locator('[data-testid="manage-members-member"].is-cur').getAttribute('data-slug').catch(() => null)) === SLUG);
  await shot(page, '15-profile-from-member-1440-dark');

  ok('relaunch: no console errors', watch.errors.length === 0, watch.errors.slice(0, 6).join('\n'));
  ok('relaunch: no failed requests', watch.failed.length === 0, watch.failed.slice(0, 8).join('\n'));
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
      await desk(browser, `http://127.0.0.1:${port}`);
      srv.kill(); srv = null;
      await new Promise((r) => setTimeout(r, 1500));
      let port2 = await freePort();
      while (port2 === port) port2 = await freePort();
      srv = await startServer({ cli: CLI, cwd: PROJ, home: HOME, port: port2, logFile: join(SCRATCH, 'server2.log') });
      await relaunch(browser, `http://127.0.0.1:${port2}`);
    } finally { await browser.close(); }
  } catch (e) {
    ok('ran to the end', false, e?.stack ?? e);
    for (const f of ['server.log', 'server2.log']) { try { console.log(readFileSync(join(SCRATCH, f), 'utf-8').slice(-1500)); } catch { /* none */ } }
  } finally { srv?.kill(); try { rmSync(SCRATCH, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch { /* a late writer */ } }
  console.log(`\nscreenshots: ${OUT}`);
  console.log(summary());
  process.exit(result.fails.length ? 1 : 0);
}

main();
