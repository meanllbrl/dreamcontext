#!/usr/bin/env node
/**
 * The Team window v2: list + chat (plan ekip-penceresi-v2, W2; task "AI Team üyesinin ekranı
 * Jakob yasasına göre").
 *
 *   npm run build && dreamcontext builder heavy -- node scripts/verify/ekip-penceresi.mjs [outDir]
 *
 * Real dashboard server from dist (scratch HOME, new shell), real Chromium, members made with
 * `dreamcontext agents create`, a stand-in `claude` (lib/super-scratch.mjs, no tokens spent).
 * Fictional fixture: project acme-storefront; Philip (live, a routine, long instructions), Pera,
 * Quill (hand-edited: waits for approval); global Ada and Bora.
 * Asserts, by acceptance criterion:
 *   (1) side menu Team -> a member row = 2 presses, list still on the left; Team again later = 1
 *       press, on the member last talked to;
 *   (2) rows: face, name, last line, time; selected row a neutral surface; search filters both groups;
 *   (3) no management page: no "applies in every project" band, no sync foot, Org chart in ⋯;
 *   (4) landings: Instructions Edit, a routine Edit, "+ New" from a board, All work, Org chart,
 *       Global team;
 *   (5) panel tabs Overview · Tasks · Routines · Profile; Profile sections in order, folded
 *       instructions "Show all · N lines";
 *   (6) a member switch with unsaved text asks "Discard changes", Keep editing keeps it;
 *   (7) the info button opens/closes the panel; at 1280 with the list the chat keeps >= 440 px;
 *   (8) Global team -> a global member: title "Global team", no project tabs, head "Global team ›",
 *       "No project", panel tabs Overview · Profile, an answer, cwd the home, no project MCP file;
 *   (9) the Global window makes no refused request and logs no console error (Overview + Profile);
 *  (10) a global member pressed in a project's list opens its project chat; turning it off there
 *       stops its general chat;
 *  (11) under the fit rule the list and the chat take turns (‹ Team);
 *  (12) shots at 1280 and 1440, dark and light: result-<n>[-<w>-<theme>].png.
 */

import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { applyTheme, cleanEnv, freePort, pageFetch, readNd, reporter, sayOnStage, stage, startServer, superStandin, toMainStage, until, watchPage } from './lib/super-scratch.mjs';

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
const PROMPT = [
  'Runs the paid ads and keeps every budget inside its limit.',
  ...Array.from({ length: 15 }, (_, i) => `- Rule ${i + 1}: check ad set ${i + 1} before noon and report.`),
].join('\n');

// The member's turn reports where it runs and which MCP file it was handed (AC 8).
const STANDIN = superStandin({
  reports: REPORTS,
  cli: CLI,
  main: "if (text.startsWith('[super handover]')) return 'arranged'; return 'ok';",
  member: "report({ kind: 'member-where', slug, cwd: process.cwd(), mcp: at('--mcp-config') }); return slug === 'philip' ? 'Hello, I run the paid ads.' : 'Hello from ' + slug + ', no project here.';",
  headless: "return 'Budgets checked: three ad sets within limits, one paused.';",
});

const env = () => cleanEnv(HOME);
const dc = (...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: PROJ, env: { ...env(), PATH: `${join(HOME, '.local', 'bin')}:/usr/bin:/bin:${dirname(process.execPath)}` }, encoding: 'utf-8', timeout: 120000 });
const { ok, summary, result } = reporter();
const calm = async (page, ms = 900) => { await page.mouse.move(5, 5); await page.waitForTimeout(ms); };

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
    ['philip', dc('agents', 'create', SLUG, '--title', 'Philip Ads', '--prompt', PROMPT)],
    ['pera', dc('agents', 'create', 'pera', '--title', 'Pera', '--prompt', 'Studies competitor prices.')],
    ['ada', dc('agents', 'create', 'ada', '--scope', 'global', '--title', 'Ada', '--prompt', 'Watches ad budgets in every project.')],
    ['bora', dc('agents', 'create', 'bora', '--scope', 'global', '--title', 'Bora', '--prompt', 'Writes release notes for every project.')],
    ['routine', dc('automations', 'create', RUN, '--title', 'Ad budget check', '--agent', SLUG, '--job', 'Check every ad set budget.', '--days', 'daily', '--at', '03:00')],
    ['approve', dc('automations', 'approve', RUN, '-y')],
  ];
  for (const [what, r] of steps) if (r.status !== 0) throw new Error(`${what} failed: ${r.stderr || r.stdout}`);
  const agents = join(PROJ, '_dream_context', 'agents');
  const body = readFileSync(join(agents, 'pera.md'), 'utf-8');
  if (!body.includes('Studies competitor prices.')) throw new Error('pera.md: prompt line not found');
  writeFileSync(join(agents, 'quill.md'), body.replace(/^title: .*$/m, 'title: Quill').replace('Studies competitor prices.', 'Tests the checkout flows.'));
}

/** Shots of the current screen: result-<n>-<w>-<theme>.png at each width and theme. */
async function shots(page, n, widths = [1280, 1440]) {
  for (const w of widths) {
    await page.setViewportSize({ width: w, height: 900 });
    for (const theme of ['dark', 'light']) {
      await applyTheme(page, theme);
      await calm(page, 800);
      await page.screenshot({ path: join(OUT, `result-${n}-${w}-${theme}.png`) });
    }
    const shifted = await sideScrolled(page);
    ok(`(12) shot ${n} at ${w}: the chat is not scrolled sideways`, shifted.length === 0, shifted.join('; '));
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await applyTheme(page, 'dark');
  await calm(page, 500);
}

const win = (page) => page.locator('[data-testid="manage-members-modal"]:visible');
const teamRow = (page) => page.locator('[data-testid="drawer-team-row"]:visible').first();
const rowOf = (page, slug) => win(page).locator(`[data-testid="manage-members-member"][data-slug="${slug}"]`);
const head = (page) => page.locator('[data-testid="super-member-head"]:visible').first();
const shownSlug = async (page) => head(page).getAttribute('data-slug').catch(() => null);
const onStage = (page, slug) => until(page, async () => (await shownSlug(page)) === slug && (await win(page).count()) === 1, 15000);
const tab = (page, k) => page.locator(`[data-testid="member-tab-${k}"]:visible`).first();
const tabNames = (page) => page.locator('[data-testid="member-tabs"]:visible [role="tab"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid').replace('member-tab-', '')));
const selectedTab = (page) => page.locator('[data-testid="member-tabs"]:visible [role="tab"][aria-selected="true"]').first().getAttribute('data-testid').then((s) => s?.replace('member-tab-', '') ?? null).catch(() => null);
const confirmBox = (page) => page.locator('[data-confirm-dialog]:visible');
const escape = async (page, n = 2) => { for (let i = 0; i < n; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(150); } };
const memberTurns = (slug) => readNd(REPORTS).filter((r) => r.kind === 'member-turn' && r.slug === slug);
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
/** The list sits BESIDE the chat, never over it: the visible list's right edge vs the visible
 *  expanded surface's left edge, inside `scope` (the Global window) or the whole page. */
const besideGeo = (page, scope = null) => page.evaluate((sel) => {
  const root = sel ? document.querySelector(sel) : document;
  if (!root) return { err: 'no scope' };
  const vis = (e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
  const list = [...root.querySelectorAll('.tw-dock-list')].find(vis);
  const surf = [...root.querySelectorAll('.agent-surface.expanded')].find(vis);
  if (!list || !surf) return { err: `list ${!!list} surface ${!!surf}` };
  const l = list.getBoundingClientRect(); const s = surf.getBoundingClientRect();
  return { listRight: Math.round(l.right), surfLeft: Math.round(s.left), surfWidth: Math.round(s.width) };
}, scope);
const beside = (g) => !g.err && g.listRight <= g.surfLeft + 1;
/** Nothing inside the visible chat surface is scrolled sideways (a focus scroll in an
 *  overflow-hidden box shifts the whole chat and panel left, cutting the head). */
const sideScrolled = (page, scope = null) => page.evaluate((sel) => {
  const root = sel ? document.querySelector(sel) : document;
  const surf = root && [...root.querySelectorAll('.agent-surface.expanded')].find((e) => e.getClientRects().length > 0);
  if (!surf) return ['no surface'];
  return [surf, ...surf.querySelectorAll('*')].filter((e) => e.scrollLeft > 0)
    .map((e) => `${e.getAttribute('data-testid') || String(e.className).slice(0, 50)} scrollLeft ${e.scrollLeft}`);
}, scope);

/** Press counts (AC 1): every press the owner makes goes through here. */
let presses = 0;
const press = async (loc) => { presses += 1; await loc.click(); };

async function desk(browser, base) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' });
  await markAnnouncementsSeen(context, base);
  const page = await context.newPage();
  const watch = watchPage(page, 'desk', { expected: [/status of 409/, /^409 (POST|GET) \/api\/(super|agent)\//, /status of 403/, /^403 GET \/api\/super\/first-read\b/] });
  await page.goto(`${base}/?vault=${VAULT}`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2500);
  await escape(page, 3);

  // (1) Team -> Pera's row: two presses, the list stays on the left.
  presses = 0;
  await press(teamRow(page));
  ok('(1) Team opens the list beside a chat', await until(page, async () => (await win(page).count()) === 1 && !!(await shownSlug(page)), 15000), await page.locator('body').innerText().then((s) => s.slice(0, 300)));
  await until(page, async () => (await rowOf(page, 'pera').count()) === 1, 8000);
  await press(rowOf(page, 'pera'));
  ok('(1) a member row opens that member\'s chat, list still there', await onStage(page, 'pera'));
  ok('(1) …in 2 presses', presses === 2, `presses ${presses}`);
  const geo1 = await besideGeo(page);
  ok('(1) the list sits beside the chat, not over it', beside(geo1), JSON.stringify(geo1));

  // Philip: a turn, so he is the one last talked to and his row gets a line.
  await rowOf(page, SLUG).click();
  ok('(1) Philip\'s chat', await onStage(page, SLUG));
  const st = stage(page, `m:${SLUG}`);
  ok('(1) Philip\'s stage has a composer', await until(page, async () => (await st.locator('.chat-cmp-input').count()) > 0, 30000));
  await sayOnStage(page, `m:${SLUG}`, 'hello');
  ok('(8) setup: Philip answers', await until(page, async () => memberTurns(SLUG).length > 0 && (await st.innerText().catch(() => '')).includes('I run the paid ads'), 30000));

  // Away to the main Super, then Team again: one press, on Philip.
  await toMainStage(page);
  await page.waitForTimeout(800);
  presses = 0;
  await press(teamRow(page));
  ok('(1) Team again lands on the member last talked to, in 1 press', await onStage(page, SLUG) && presses === 1, `on ${await shownSlug(page)}, presses ${presses}`);

  // (2) Rows.
  await page.waitForTimeout(1500);
  const rows = await win(page).locator('[data-testid="manage-members-member"]').evaluateAll((els) => els.map((e) => ({
    slug: e.getAttribute('data-slug'),
    face: !!e.querySelector('img, svg, .agent-avatar, [class*="avatar"]'),
    name: e.querySelector('.tw-who-n')?.textContent?.trim() ?? '',
    line: e.querySelector('[data-line]')?.textContent?.trim() ?? '',
    time: e.querySelector('.tw-who-t')?.textContent?.trim() ?? '',
    cur: e.classList.contains('is-cur'),
    bg: getComputedStyle(e).backgroundColor,
  })));
  const ph = rows.find((r) => r.slug === SLUG);
  ok('(2) every row has a face, a name and a line', rows.length >= 5 && rows.every((r) => r.face && r.name && r.line), JSON.stringify(rows));
  ok('(2) Philip\'s line is his last reply, with its time', !!ph && ph.line.includes('I run the paid ads') && !!ph.time, JSON.stringify(ph));
  const neutral = (c) => { const m = c.match(/[\d.]+/g)?.map(Number) ?? []; if (m.length < 3 || m[3] === 0) return false; return Math.max(m[0], m[1], m[2]) - Math.min(m[0], m[1], m[2]) <= 24; };
  ok('(2) the selected row is a neutral surface', !!ph?.cur && neutral(ph.bg), ph?.bg);
  const find = win(page).getByTestId('tw-find');
  await find.fill('PHİL'); await page.waitForTimeout(400);
  const hitsA = await win(page).locator('[data-testid="manage-members-member"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-slug')));
  await find.fill('bor'); await page.waitForTimeout(400);
  const hitsB = await win(page).locator('[data-testid="manage-members-member"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-slug')));
  await find.fill(''); await page.waitForTimeout(400);
  ok('(2) search filters both groups (Turkish case rules)', hitsA.join() === SLUG && hitsB.join() === 'bora', JSON.stringify({ hitsA, hitsB }));

  // (3) No management page.
  const text = await page.locator('body').innerText();
  ok('(3) no "applies in every project" band, no sync foot', !/applies in every project/i.test(text) && !/ride the brain sync/i.test(text));
  await win(page).getByTestId('tw-more').click();
  ok('(3) Org chart is in the list\'s ⋯ menu', await until(page, async () => (await win(page).getByTestId('manage-members-org').count()) === 1, 4000));
  await escape(page, 1);

  // (5) Panel tabs and Profile.
  ok('(5) panel tabs Overview · Tasks · Routines · Profile', (await tabNames(page)).join() === 'overview,tasks,routines,profile', JSON.stringify(await tabNames(page)));
  await shots(page, 1);
  await tab(page, 'profile').click();
  const prof = page.locator('[data-testid="member-profile"]:visible').first();
  ok('(5) Profile opens', await until(page, async () => (await prof.count()) === 1 && (await prof.locator('[data-section="instructions"]').count()) === 1, 10000));
  const order = await prof.evaluate((el) => [...el.querySelectorAll('[data-section]')].map((n) => n.getAttribute('data-section')));
  const want = ['instructions', 'soul', 'model', 'place', 'telegram', 'permissions', 'learning', 'files', 'delete']; // C3's table order
  const pos = want.map((w) => order.indexOf(w));
  ok('(5) Profile sections in order', pos.every((p, i) => p >= 0 && (!i || p > pos[i - 1])), JSON.stringify(order));
  const fold = await prof.getByTestId('tw-fold-toggle').first().innerText().catch(() => '');
  ok('(5) instructions folded with "Show all · N lines"', /Show all · 16 lines/.test(fold), fold);
  await shots(page, 2);

  // (7) The info button closes and opens the panel.
  const info = page.locator('[data-testid="super-member-info"]:visible').first();
  await info.click(); await page.waitForTimeout(700);
  const closed = (await page.locator('[data-testid="member-tabs"]:visible').count()) === 0;
  await info.click(); await page.waitForTimeout(700);
  ok('(7) the info button closes and opens the panel', closed && (await page.locator('[data-testid="member-tabs"]:visible').count()) === 1);
  await page.setViewportSize({ width: 1280, height: 900 }); await calm(page, 900);
  const chatW = await st.evaluate((el) => { const c = el.querySelector('[data-super-slot="centre"]') ?? el.querySelector('.chat-cmp-input')?.closest('[class*="chat"]'); return c ? Math.round(c.getBoundingClientRect().width) : 0; });
  ok('(7) at 1280 with the list the chat keeps >= 440 px', (await win(page).locator('.tw-dock-list').count()) === 1 && chatW >= 440, `chat ${chatW}px`);
  await page.setViewportSize({ width: 1440, height: 900 }); await calm(page, 600);

  // (4) + (6) Instructions Edit lands on Profile in edit; a switch with unsaved text asks.
  await page.evaluate((s) => window.dispatchEvent(new CustomEvent('dreamcontext-manage-members', { detail: { slug: s, section: 'instructions' } })), SLUG);
  const box = page.locator('[data-testid="member-profile"]:visible [data-section="instructions"] textarea').first();
  ok('(4) Instructions Edit: Profile, the instructions in edit', await until(page, async () => (await selectedTab(page)) === 'profile' && (await box.count()) === 1, 10000), `tab ${await selectedTab(page)}`);
  await box.fill(DRAFT); await page.waitForTimeout(900);
  await rowOf(page, 'pera').click();
  ok('(6) switching member with unsaved text asks "Discard changes"', await until(page, async () => (await confirmBox(page).count()) === 1 && /Discard changes/i.test(await confirmBox(page).innerText()), 6000), await confirmBox(page).innerText().catch(() => '(no ask)'));
  await shots(page, 3, [1440]);
  await confirmBox(page).getByRole('button', { name: /Keep editing/ }).click();
  ok('(6) Keep editing keeps the form and the member', await until(page, async () => (await confirmBox(page).count()) === 0, 4000) && (await shownSlug(page)) === SLUG && (await box.inputValue().catch(() => '')) === DRAFT);
  await rowOf(page, 'pera').click();
  await until(page, async () => (await confirmBox(page).count()) === 1, 6000);
  await confirmBox(page).getByRole('button', { name: /Discard/ }).click();
  ok('(6) Discard moves on to Pera', await onStage(page, 'pera'));

  // (4) A routine Edit lands on Routines with that routine open.
  await page.evaluate(([s, r]) => window.dispatchEvent(new CustomEvent('dreamcontext-manage-members', { detail: { slug: s, section: 'routines', routine: r } })), [SLUG, RUN]);
  ok('(4) a routine Edit: Routines, that routine open', await until(page, async () => (await shownSlug(page)) === SLUG && (await selectedTab(page)) === 'routines' && (await page.locator(`[data-routine="${RUN}"][data-routine-open]:visible`).count()) === 1, 12000), `on ${await shownSlug(page)} tab ${await selectedTab(page)}`);
  await page.locator(`[data-routine="${RUN}"][data-routine-open]:visible`).getByRole('button', { name: /Cancel/ }).first().click().catch(() => {});
  await page.waitForTimeout(500);

  // (4) All work lands on Overview.
  await page.evaluate((s) => window.dispatchEvent(new CustomEvent('dreamcontext-manage-members', { detail: { slug: s, section: 'work' } })), SLUG);
  ok('(4) All work: Overview', await until(page, async () => (await shownSlug(page)) === SLUG && (await selectedTab(page)) === 'overview', 8000), `tab ${await selectedTab(page)}`);

  // (4) "+ New" from a board: the new-member form in the slot.
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('dreamcontext-manage-members', { detail: { create: true, whiteboard: 'launch-plan' } })));
  ok('(4) "+ New" from a board: the new-member form', await until(page, async () => (await win(page).getByTestId('tw-new-page').count()) === 1, 8000));
  await shots(page, 4, [1440]);

  // (4) Org chart from the ⋯ menu.
  await win(page).getByTestId('tw-more').click();
  await win(page).getByTestId('manage-members-org').click();
  const leaveNew = await until(page, async () => (await confirmBox(page).count()) === 1, 2500);
  if (leaveNew) await confirmBox(page).getByRole('button', { name: /Discard/ }).click();
  ok('(4) Org chart', await until(page, async () => (await win(page).locator('.aiteam-org').count()) >= 1, 8000), `slot ${await win(page).getAttribute('data-slot')}, asked ${leaveNew}, menu ${await win(page).getByTestId('tw-menu').count()}`);
  await shots(page, 5, [1440]);

  // (10) A global member pressed in the project's list: its project chat.
  await rowOf(page, 'ada').click();
  ok('(10) Ada from the project list opens her project chat', await onStage(page, 'ada'));
  const projHead = await head(page).innerText().catch(() => '');
  ok('(10) …headed "<project> › Ada"', (await head(page).getAttribute('data-place')) !== 'global' && projHead.includes(VAULT) && projHead.includes('Ada'), projHead);

  // (11) Narrow: the list and the chat take turns.
  await page.setViewportSize({ width: 960, height: 900 }); await calm(page, 900);
  const turnChat = await win(page).getAttribute('data-turn');
  const back = win(page).getByTestId('tw-back');
  const backText = ((await back.innerText().catch(() => '')) || '').replace(/\s+/g, ' ').trim();
  const backFits = await back.evaluate((e) => e.scrollWidth <= e.clientWidth + 1).catch(() => false);
  ok('(11) narrow: the chat with "‹ Team"', (await win(page).getAttribute('data-fits')) === 'false' && turnChat === 'chat' && (await back.count()) === 1 && /‹\s*Team/.test(backText) && backFits, `fits ${await win(page).getAttribute('data-fits')} turn ${turnChat} back "${backText}" fits ${backFits}`);
  await page.screenshot({ path: join(OUT, 'result-6-960-dark.png') });
  await back.click();
  ok('(11) "‹ Team" shows the list', await until(page, async () => (await win(page).getAttribute('data-turn')) === 'list' && (await win(page).locator('.tw-dock-list').count()) === 1, 4000));
  await page.screenshot({ path: join(OUT, 'result-7-960-dark.png') });
  await rowOf(page, SLUG).click();
  ok('(11) a row press gives the turn back to the chat', await until(page, async () => (await win(page).getAttribute('data-turn')) === 'chat' && (await shownSlug(page)) === SLUG, 8000));
  await page.setViewportSize({ width: 1440, height: 900 }); await calm(page, 600);

  ok('desk: no console errors', watch.errors.length === 0, watch.errors.slice(0, 6).join('\n'));
  ok('desk: no failed requests', watch.failed.length === 0, watch.failed.slice(0, 8).join('\n'));

  await globalWindow(page);
  await context.close();
}

/** (8) (9) (10) The Global team window. */
async function globalWindow(page) {
  // Strict from here: every 4xx/5xx and every console error of the Global window counts.
  const refused = [];
  const errors = [];
  const onResp = (r) => { if (r.status() >= 400) refused.push(`${r.status()} ${r.request().method()} ${r.url().replace(/^https?:\/\/[^/]+/, '')}`); };
  const onErr = (m) => { if (m.type() === 'error') errors.push(m.text()); };
  page.on('response', onResp);
  page.on('console', onErr);

  presses = 0;
  await press(page.locator('[data-testid="drawer-global-team"]:visible').first());
  const gwin = page.locator('[data-testid="global-team-instance"]:visible');
  ok('(8) Global team opens its window', await until(page, async () => (await gwin.count()) === 1 && (await gwin.locator('[data-testid="manage-members-modal"]').count()) === 1, 20000), await page.locator('[data-testid="global-team-prep"]').innerText().catch(() => ''));
  ok('(8) the title bar reads "Global team"', (await page.getByTestId('ns-global-title').innerText().catch(() => '')) === 'Global team');
  const tabsSlot = await page.locator('.ns-tb-tabs').evaluate((el) => el.children.length).catch(() => 0);
  ok('(8) no project tabs in the title bar', tabsSlot === 0, `tabs slot children ${tabsSlot}`);
  const grows = gwin.locator('[data-testid="manage-members-member"]');
  await until(page, async () => (await grows.count()) === 2, 10000);
  const gslugs = await grows.evaluateAll((els) => els.map((e) => e.getAttribute('data-slug')));
  ok('(8) the list holds the global members only', gslugs.sort().join() === 'ada,bora', JSON.stringify(gslugs));
  // Org chart and brain sync are a project's: the Global list draws no ⋯ (its writes would be refused).
  ok('(8) the Global list has no ⋯ menu (no org chart, no brain sync)', (await gwin.getByTestId('tw-more').count()) === 0 && (await gwin.getByTestId('tw-menu-sync').count()) === 0);
  // ONE side-menu row reads as the place on screen: the Global team row, not the project.
  const lit = await page.evaluate(() => [...document.querySelectorAll('.ns-drawer .ns-dr-row.is-sel, .ns-drawer .ns-dr-row.is-cur, .ns-drawer [aria-current]')]
    .filter((e) => e.getClientRects().length > 0).map((e) => e.getAttribute('data-testid') || e.className));
  const globalLit = await page.locator('[data-testid="drawer-global-team"]:visible').first().evaluate((e) => e.classList.contains('is-sel') && getComputedStyle(e).backgroundColor !== 'rgba(0, 0, 0, 0)').catch(() => false);
  ok('(8) the side menu lights the Global team row only', globalLit && lit.every((x) => x === 'drawer-global-team'), JSON.stringify(lit));
  await press(gwin.locator('[data-testid="manage-members-member"][data-slug="bora"]'));
  const ghead = gwin.locator('[data-testid="super-member-head"]');
  ok('(8) Bora\'s general chat in 2 presses', await until(page, async () => (await ghead.getAttribute('data-slug').catch(() => null)) === 'bora', 15000) && presses === 2, `presses ${presses}`);
  const geo8 = await besideGeo(page, '[data-testid="global-team-instance"]');
  ok('(8) in the Global window the list sits beside the chat', beside(geo8), JSON.stringify(geo8));
  const ht = await ghead.innerText().catch(() => '');
  ok('(8) head "Global team › Bora" with "No project"', (await ghead.getAttribute('data-place')) === 'global' && /Global team/.test(ht) && ht.includes('Bora') && (await ghead.getByTestId('super-member-noproject').count()) === 1, ht);
  // "No project" must be SEEN at every width the head fits, not only counted (it hid at 1280).
  for (const w of [1280, 1440]) {
    await page.setViewportSize({ width: w, height: 900 }); await calm(page, 600);
    const np = ghead.getByTestId('super-member-noproject');
    ok(`(8) "No project" is visible in the Global head at ${w}`, (await np.isVisible().catch(() => false)) && ((await np.boundingBox().catch(() => null))?.width ?? 0) > 24, '');
  }
  // The panel draws a beat after the head: read the tabs once they are there.
  let gtabs = [];
  await until(page, async () => { gtabs = await gwin.locator('[data-testid="member-tabs"] [role="tab"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid').replace('member-tab-', ''))); return gtabs.length > 0; }, 10000);
  ok('(8) panel tabs Overview · Profile', gtabs.join() === 'overview,profile', JSON.stringify(gtabs));
  const gst = gwin.locator('[data-testid="super-surface"]').first();
  await until(page, async () => (await gst.locator('.chat-cmp-input').count()) > 0, 30000);
  ok('(8) the composer chip reads "No project"', await until(page, async () => (await gwin.getByTestId('composer-noproject').count()) >= 1, 8000));
  const input = gst.locator('.chat-cmp-input').first();
  await input.click(); await input.fill('hello'); await page.keyboard.press('Enter');
  ok('(8) a message gets an answer', await until(page, async () => (await gst.innerText().catch(() => '')).includes('no project here'), 30000));
  const where = readNd(REPORTS).filter((r) => r.kind === 'member-where' && r.slug === 'bora').at(-1);
  const homeDir = realpathSync(join(HOME, '.dreamcontext', 'global-team'));
  ok('(8) the general chat runs in ~/.dreamcontext/global-team', !!where && realpathSync(where.cwd) === homeDir, JSON.stringify(where));
  let mcpText = '';
  try { mcpText = where?.mcp ? (where.mcp.trim().startsWith('{') ? where.mcp : readFileSync(where.mcp, 'utf-8')) : ''; } catch { mcpText = '(unreadable)'; }
  ok('(8) its MCP list names no project file', !mcpText.includes(PROJ) && !mcpText.includes('.mcp.json'), mcpText.slice(0, 300) || '(none handed)');
  await shots(page, 8);
  await gwin.locator('[data-testid="member-tab-profile"]').click();
  ok('(8) the Global Profile', await until(page, async () => (await gwin.locator('[data-testid="member-profile"][data-place="global"]').count()) === 1, 10000));
  await page.waitForTimeout(1500);
  await shots(page, 9);
  await gwin.locator('[data-testid="member-tab-overview"]').click();
  await page.waitForTimeout(1500);

  // A press in the global list never opens a project chat.
  await gwin.locator('[data-testid="manage-members-member"][data-slug="ada"]').click();
  ok('(8) a global-list press stays in the Global window', await until(page, async () => (await ghead.getAttribute('data-slug').catch(() => null)) === 'ada' && (await ghead.getAttribute('data-place')) === 'global' && (await gwin.count()) === 1, 15000));
  const ast = gwin.locator('[data-testid="super-surface"]').first();
  await until(page, async () => (await ast.locator('.chat-cmp-input').count()) > 0, 30000);
  const ainput = ast.locator('.chat-cmp-input').first();
  await ainput.click(); await ainput.fill('hello'); await page.keyboard.press('Enter');
  ok('(10) setup: Ada\'s general chat answers', await until(page, async () => (await ast.innerText().catch(() => '')).includes('Hello from ada'), 30000));
  const adaPid = readNd(REPORTS).filter((r) => r.kind === 'spawn' && r.role === 'member' && r.slug === 'ada').at(-1)?.pid;
  page.off('response', onResp);
  page.off('console', onErr);
  ok('(9) the Global window made no refused request', refused.length === 0, refused.slice(0, 8).join('\n'));
  ok('(9) …and logged no console error', errors.length === 0, errors.slice(0, 6).join('\n'));

  // (10) Ada off in the project stops her general chat.
  const offR = await pageFetch(page, VAULT, 'POST', '/agents/ada/enabled', { enabled: false });
  ok('(10) Ada turned off through the project', offR.status === 200, JSON.stringify(offR).slice(0, 200));
  ok('(10) …her general chat stops', !!adaPid && await until(page, async () => !alive(adaPid), 15000), `pid ${adaPid}`);

  // A project press brings the project back.
  await teamRow(page).click();
  ok('(8) the project\'s Team press leaves the Global window', await until(page, async () => (await gwin.count()) === 0 && (await win(page).count()) === 1, 10000), `global shown ${await gwin.count()}, windows ${await win(page).count()}, title ${await page.getByTestId('ns-global-title').count()}`);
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
