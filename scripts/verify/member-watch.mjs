#!/usr/bin/env node
/**
 * A member watches its own Lab insights (task "AI Team üyesi kendi insight'larını izler", plan
 * uye-insight-izleme, criteria 9 and 10).
 *
 *   npm run build && node scripts/verify/member-watch.mjs [outDir]
 *
 * Real dashboard server from dist (scratch HOME), real Chromium, a stand-in `claude` (no tokens, no
 * real model). Fictional fixture: project acme-storefront; member Meta with a CAC goal and these
 * secondaries: customers (fresh), roas (stale: synced 2 days ago, refreshes hourly), spend (last
 * sync failed), mix (a pie: no single number, added by Meta itself from an agent session through the
 * CLI), old-card (its Lab card deleted: no longer in Lab). A second member Desk has nothing set.
 * Asserts:
 *   (a) Overview 1440 light: the goal card above a separate "Also watching · 5" card; each row's state;
 *       "Added by Meta" on the member's own row; the ⋯ menu (Make it the main goal, Open in Insights,
 *       Stop watching); + Watch opens the picker with Watch and Main goal…; Main goal… opens the goal form;
 *   (b) the empty band on Desk ("+ Watch an insight");
 *   (c) the member session's CLI: add for itself works, removing an owner-added entry is refused
 *       watch_not_yours, binding another member is refused;
 *   (d) the owner binds one more from the page, then a routine run's composed prompt carries the
 *       WHAT YOU WATCH block with that insight's title (criterion 10);
 *   (e) the phone (Mac mode sign-in, 390): the scorecard sheet lists the rows read-only;
 *   (f) no console errors, no failed requests, no sideways overflow;
 *   (g) the Overview (1440) and the phone sheet (390) again in dark;
 *   (h) the phone Team sheet at 390: its last row clears the bottom bar (before = the old padding).
 * Not covered here: a binding from another project and a REAL model creating and watching an insight
 * (scripts/verify/member-watch-real.mjs), the Lab snapshot byte-identity (snapshot tests).
 * Screenshots: <outDir>/<nn>-<what>.png.
 */

import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { drawerShown, openDrawer } from './lib/phone-shell.mjs';
import { applyTheme, cleanEnv, freePort, openMember, pageFetch, reporter, stage, startServer, superStandin, until, watchPage } from './lib/super-scratch.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(tmpdir(), `dreamcontext-verify-member-watch-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const VAULT = 'acme-storefront';
const PROJ = join(SCRATCH, VAULT);
const CTX = join(PROJ, '_dream_context');
const CLI = join(REPO, 'dist', 'index.js');
const OUT = resolve(process.argv[2] || join(REPO, 'tmp', 'verify', 'member-watch'));
const REPORTS = join(SCRATCH, 'reports.ndjson');
const PROMPTS = join(SCRATCH, 'prompts.ndjson');
const SLUG = 'meta';
const EMPTY = 'desk';
const RUN = 'daily-campaign-review';

const STANDIN = superStandin({
  reports: REPORTS,
  cli: CLI,
  member: "return 'Campaigns checked.';",
  headless: `
    let p = prompt;
    if (!p || p.startsWith('--')) { try { p = readFileSync(0, 'utf-8'); } catch { p = ''; } }
    appendFileSync(${JSON.stringify(PROMPTS)}, JSON.stringify({ p }) + '\\n');
    if (p.includes('You check one finished run')) return JSON.stringify({ verdicts: [] });
    return 'Campaign review: two ad sets paused.';
  `,
});

const env = (extra = {}) => ({ ...cleanEnv(HOME), PATH: `${join(HOME, '.local', 'bin')}:/usr/bin:/bin:${dirname(process.execPath)}`, ...extra });
const dc = (args, extra) => spawnSync(process.execPath, [CLI, ...args], { cwd: PROJ, env: env(extra), encoding: 'utf-8', timeout: 120000 });
/** The member's own agent session (a chat or run of Meta): what `agents insights` sees from inside it. */
const asMeta = { CLAUDE_CODE_SESSION_ID: 'verify-member-watch', DREAMCONTEXT_AGENT_SELF: SLUG };
const { ok, summary, result } = reporter();
const shot = (page, name) => page.screenshot({ path: join(OUT, `${name}.png`) });
const H = 3_600_000;
const D = 24 * H;

function cache(slug, { latest, unit = null, fetchedAt = new Date().toISOString(), error = null, errorAt = null, series } = {}) {
  const pts = series ?? (typeof latest === 'number'
    ? [0.8, 0.86, 0.9, 0.95, 1].map((f, i) => ({ t: new Date(Date.now() - (4 - i) * 7 * D).toISOString().slice(0, 10), v: Math.round(latest * f * 100) / 100 }))
    : []);
  mkdirSync(join(CTX, 'lab', 'cache'), { recursive: true });
  writeFileSync(join(CTX, 'lab', 'cache', `${slug}.json`), `${JSON.stringify({
    slug, fetchedAt, tweaks: {}, granularity: 'week', unit, series: [{ name: slug, points: pts }], latest: latest ?? null, error, errorAt, scriptHash: null,
  }, null, 2)}\n`);
}

function setup() {
  rmSync(SCRATCH, { recursive: true, force: true });
  rmSync(OUT, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(CTX, 'state'), OUT]) mkdirSync(d, { recursive: true });
  writeFileSync(join(HOME, '.dreamcontext', 'agent-ui.json'), `${JSON.stringify({
    enabled: true, restoreTabs: true, defaultAgent: 'claude', autoTitle: false, hotkey: 'Ctrl+A', renderer: 'dom',
    chatView: true, screenMigrated: true, chatPermissionMode: 'auto', chatDefaultModel: '', chatDefaultEffort: '', lightMode: 'off', superAgent: true,
  }, null, 2)}\n`);
  spawnSync('git', ['-C', PROJ, 'init', '-q'], { encoding: 'utf-8' });
  mkdirSync(join(HOME, '.local', 'bin'), { recursive: true });
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, STANDIN);
  chmodSync(bin, 0o755);
  const lab = (slug, title, render, unit) => dc(['lab', 'create', slug, '--title', title, '--render', render, ...(unit ? ['--unit', unit] : []), '--no-board']);
  const steps = [
    ['vaults add', spawnSync(process.execPath, [CLI, 'vaults', 'add', VAULT, PROJ], { env: cleanEnv(HOME), encoding: 'utf-8' })],
    ['meta', dc(['agents', 'create', SLUG, '--title', 'Meta · The UA Manager', '--prompt', 'You run Acme Storefront paid acquisition on Meta Ads. Read numbers from the Lab.'])],
    ['desk', dc(['agents', 'create', EMPTY, '--title', 'Desk · Front desk', '--prompt', 'Keeps the front desk tidy.'])],
    ['cac', lab('cac-usd', 'CAC · cost per paying customer', 'line', 'USD')],
    ['customers', lab('customers', 'New customers / week', 'number')],
    ['roas', lab('roas-7d', 'ROAS (7 days)', 'number', '×')],
    ['spend', lab('ad-spend', 'Ad spend / day', 'number', 'USD')],
    ['mix', lab('channel-mix', 'Channel mix', 'pie')],
    ['old', lab('old-card', 'Old weekly card', 'number')],
    ['wau', lab('wau', 'Weekly active users', 'number')],
    ['routine', dc(['automations', 'create', RUN, '--title', 'Daily campaign review', '--agent', SLUG, '--job', 'Review every campaign.', '--days', 'daily', '--at', '09:00'])],
    ['approve', dc(['automations', 'approve', RUN, '-y'])],
  ];
  for (const [what, r] of steps) if (r.status !== 0) throw new Error(`${what} failed: ${r.stderr || r.stdout}`);
  cache('cac-usd', { latest: 29.82, unit: 'USD', fetchedAt: new Date(Date.now() - 2 * H).toISOString() });
  cache('customers', { latest: 212, fetchedAt: new Date(Date.now() - 1 * H).toISOString() });
  cache('roas-7d', { latest: 2.4, unit: '×', fetchedAt: new Date(Date.now() - 2 * D).toISOString() });
  cache('ad-spend', { latest: 1840, unit: 'USD', fetchedAt: new Date(Date.now() - 3 * D).toISOString(), error: 'HTTP 500 from the ads API', errorAt: new Date(Date.now() - 1 * H).toISOString() });
  cache('channel-mix', { latest: null, series: [] });
  cache('old-card', { latest: 41 });
  cache('wau', { latest: 1240 });
}

const calm = async (page, ms = 900) => { await page.mouse.move(5, 5); await page.waitForTimeout(ms); };
const overflow = (loc) => loc.evaluate((el) => el.scrollWidth > el.clientWidth + 1).catch(() => true);

async function desk(browser, base) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, colorScheme: 'light' });
  await markAnnouncementsSeen(context, base);
  const page = await context.newPage();
  const watch = watchPage(page, 'desk', { expected: [/status of 409/, /^409 (POST|GET) \/api\/(super|agent)\//, /status of 403/, /^403 GET \/api\/super\/first-read\b/] });
  await page.goto(`${base}/?vault=${VAULT}`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2500);

  // The owner sets the goal and binds four secondaries from the page's own routes.
  const goal = await pageFetch(page, VAULT, 'POST', `/agents/${SLUG}/scorecard/goal`, { insight: 'cac-usd', baseline: 65.64, target: 20 });
  ok('setup: the CAC goal is set', goal.status === 200, JSON.stringify(goal).slice(0, 300));
  for (const ins of ['customers', 'roas-7d', 'ad-spend', 'old-card']) {
    const r = await pageFetch(page, VAULT, 'POST', `/agents/${SLUG}/scorecard/watch`, { insight: ins, op: 'add' });
    ok(`setup: the owner watches ${ins}`, r.status === 200, JSON.stringify(r).slice(0, 300));
  }
  const again = await pageFetch(page, VAULT, 'POST', `/agents/${SLUG}/scorecard/watch`, { insight: 'customers', op: 'add' });
  ok('(1) re-adding is a no-op', again.status === 200 && ((await pageFetch(page, VAULT, 'GET', `/agents/${SLUG}/scorecard`)).json?.watch ?? []).filter((w) => w.insight === 'customers').length === 1, JSON.stringify(again).slice(0, 200));

  // (c) Meta's own session: it adds for itself, it cannot take the owner's entries or touch Desk.
  const own = dc(['agents', 'insights', 'add', SLUG, 'channel-mix'], asMeta);
  ok('(c) Meta adds channel-mix for itself from its session', own.status === 0, own.stderr || own.stdout);
  const steal = dc(['agents', 'insights', 'remove', SLUG, 'customers'], asMeta);
  ok('(c) Meta cannot remove an owner-added entry (watch_not_yours)', steal.status !== 0 && /watch_not_yours/.test(steal.stderr + steal.stdout), steal.stderr || steal.stdout);
  const other = dc(['agents', 'insights', 'add', EMPTY, 'wau'], asMeta);
  ok('(c) Meta cannot bind another member (watch_not_yours)', other.status !== 0 && /watch_not_yours/.test(other.stderr + other.stdout), other.stderr || other.stdout);
  const goalTry = dc(['agents', 'scorecard', 'goal', 'set', SLUG, 'wau', '--target', '2000'], asMeta);
  ok('(c) Meta cannot set its own main goal', goalTry.status !== 0, goalTry.stdout + goalTry.stderr);
  const list = dc(['agents', 'insights', 'list', SLUG], asMeta);
  ok('(c) agents insights list reads the rows from the session', list.status === 0 && /channel-mix/.test(list.stdout) && /customers/.test(list.stdout), list.stdout.slice(0, 600));

  // old-card's Lab card is deleted after it was bound: its row reads "no longer in Lab".
  rmSync(join(CTX, 'lab', 'insights', 'old-card.md'), { force: true });
  ok('setup: old-card\'s Lab card is gone', !existsSync(join(CTX, 'lab', 'insights', 'old-card.md')));

  await openMember(page, SLUG);
  const st = stage(page, `m:${SLUG}`);
  const panel = st.locator('[data-testid="super-page-panel"]');
  ok('the member panel opens', await until(page, async () => (await panel.locator('[data-testid="member-panel-head"]').count()) === 1, 30000));
  for (let i = 0; i < 2; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(150); }
  await applyTheme(page, 'light');

  const goalCard = panel.getByTestId('sc-goal-card');
  const wcard = panel.getByTestId('sc-watch-card');
  ok('(a) the goal card and the Also watching card are drawn', await until(page, async () => (await goalCard.count()) === 1 && (await wcard.count()) === 1 && (await wcard.getByTestId('sc-watch-row').count()) === 5, 15000),
    (await wcard.innerText().catch(() => '(none)')).replace(/\s+/g, ' '));
  const above = await panel.evaluate((el) => { const g = el.querySelector('[data-testid="sc-goal-card"]'); const w = el.querySelector('[data-testid="sc-watch-card"]'); return !!g && !!w && !!(g.compareDocumentPosition(w) & Node.DOCUMENT_POSITION_FOLLOWING) && !g.contains(w); });
  ok('(a) the watch card is its own card under the goal card', above);
  const wt = (await wcard.innerText()).replace(/\s+/g, ' ');
  ok('(a) title "Also watching · 5"', /Also watching · 5/i.test(wt), wt.slice(0, 200));
  const stateOf = async (ins) => wcard.locator(`[data-testid="sc-watch-row"][data-insight="${ins}"]`).getAttribute('data-state').catch(() => null);
  const states = { customers: await stateOf('customers'), roas: await stateOf('roas-7d'), spend: await stateOf('ad-spend'), mix: await stateOf('channel-mix'), old: await stateOf('old-card') };
  ok('(a) row states: fresh, stale, failed, gone', states.customers === 'fresh' && states.roas === 'stale' && states.spend === 'failed' && states.old === 'gone', JSON.stringify(states));
  ok('(a) values and sync words: 212, Stale · synced … · Refresh, Last sync failed, No longer in Lab, no single number',
    /212/.test(wt) && /Stale · synced/.test(wt) && /Refresh/.test(wt) && /Last sync failed/.test(wt) && /No longer in Lab/.test(wt) && /no single number/i.test(wt), wt.slice(0, 900));
  const mine = wcard.locator('[data-testid="sc-watch-row"][data-insight="channel-mix"]');
  ok('(a) the member\'s own row says "Added by Meta"', (await mine.getByTestId('sc-watch-by-member').count()) === 1 && /Added by Meta/.test(await mine.innerText()), await mine.innerText().catch(() => ''));
  ok('(a) no sideways overflow in the watch card', !(await overflow(wcard)));
  await wcard.scrollIntoViewIfNeeded(); await calm(page);
  await shot(page, '01-overview-1440-light');
  await wcard.screenshot({ path: join(OUT, '02-watch-card-1440-light.png') });
  // The same Overview in dark.
  await applyTheme(page, 'dark'); await calm(page, 600);
  ok('(a) dark: the watch card keeps its 5 rows', (await wcard.getByTestId('sc-watch-row').count()) === 5 && !(await overflow(wcard)));
  await shot(page, '01d-overview-1440-dark');
  await wcard.screenshot({ path: join(OUT, '02d-watch-card-1440-dark.png') });
  await applyTheme(page, 'light'); await calm(page, 400);

  // The ⋯ menu of a numeric row here.
  await wcard.locator('[data-testid="sc-watch-row"][data-insight="customers"]').getByTestId('sc-watch-more').click();
  const menu = wcard.getByTestId('sc-watch-menu');
  ok('(a) ⋯ menu: Make it the main goal, Open in Insights, Stop watching', await until(page, async () => (await menu.count()) === 1, 4000)
    && (await menu.getByTestId('sc-watch-make-goal').count()) === 1 && (await menu.getByTestId('sc-watch-open').count()) === 1 && (await menu.getByTestId('sc-watch-stop').count()) === 1,
    await menu.innerText().catch(() => '(none)'));
  await calm(page, 400); await shot(page, '03-row-menu-1440-light');
  await page.keyboard.press('Escape'); await page.waitForTimeout(300);
  if (await menu.count()) await page.mouse.click(5, 5);

  // + Watch opens the picker; Main goal… opens the goal form.
  await wcard.getByTestId('sc-watch-add').click();
  const picker = wcard.getByTestId('sc-watch-picker');
  ok('(a) + Watch opens the picker', await until(page, async () => (await picker.count()) === 1, 4000));
  const picks = (await picker.getByTestId('sc-watch-pick').allInnerTexts()).map((x) => x.replace(/\s+/g, ' '));
  ok('(a) the picker offers only what is not the goal or watched (wau)', picks.length === 1 && /Weekly active users/.test(picks[0]) && /Watch/.test(picks[0]) && /Main goal/.test(picks[0]), JSON.stringify(picks));
  await calm(page, 400); await wcard.screenshot({ path: join(OUT, '04-picker-1440-light.png') });
  await picker.getByTestId('sc-watch-pick-goal').first().click();
  ok('(a) Main goal… opens the goal form, the current goal named', await until(page, async () => (await panel.locator('[data-testid="sc-watch-card"][data-state="goal-form"]').count()) === 1, 4000),
    (await panel.locator('[data-testid="sc-watch-card"]').innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 300));
  await calm(page, 400); await panel.locator('[data-testid="sc-watch-card"]').screenshot({ path: join(OUT, '05-main-goal-form-1440-light.png') });
  await page.keyboard.press('Escape'); await page.waitForTimeout(300);

  // Stop watching from the page (criterion 1), then the owner binds wau back: criterion 10's binding.
  await page.reload({ waitUntil: 'domcontentloaded' }); await page.waitForTimeout(2500);
  await openMember(page, SLUG);
  const wc2 = stage(page, `m:${SLUG}`).locator('[data-testid="super-page-panel"] [data-testid="sc-watch-card"]');
  await until(page, async () => (await wc2.getByTestId('sc-watch-row').count()) === 5, 15000);
  await wc2.locator('[data-testid="sc-watch-row"][data-insight="old-card"]').getByTestId('sc-watch-more').click();
  await wc2.getByTestId('sc-watch-stop').click();
  ok('(1) Stop watching removes the gone row from the page', await until(page, async () => (await wc2.getByTestId('sc-watch-row').count()) === 4, 8000));
  await wc2.getByTestId('sc-watch-add').click();
  await wc2.getByTestId('sc-watch-pick-watch').first().click();
  ok('(1) Watch from the picker adds wau with its value', await until(page, async () => /Weekly active users/.test(await wc2.innerText()) && (await wc2.getByTestId('sc-watch-row').count()) === 5, 8000),
    (await wc2.innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 400));

  // (b) Desk has nothing: the one empty band.
  await openMember(page, EMPTY);
  const dpanel = stage(page, `m:${EMPTY}`).locator('[data-testid="super-page-panel"]');
  const band = dpanel.getByTestId('sc-watch-empty-add');
  ok('(b) Desk shows the empty band "+ Watch an insight", no goal card', await until(page, async () => (await band.count()) === 1, 15000) && (await dpanel.getByTestId('sc-goal-card').count()) === 0,
    (await dpanel.innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 300));
  ok('(b) the band says Desk can create one itself', /can also create one and watch it itself/.test(await dpanel.getByTestId('sc-watch-card').innerText().catch(() => '')));
  await calm(page); await dpanel.getByTestId('sc-watch-card').screenshot({ path: join(OUT, '06-empty-band-1440-light.png') });
  await shot(page, '07-empty-overview-1440-light');

  ok('desk: no console errors', watch.errors.length === 0, watch.errors.slice(0, 6).join('\n'));
  ok('desk: no failed requests', watch.failed.length === 0, watch.failed.slice(0, 8).join('\n'));
  await context.close();
}

function routinePrompt() {
  writeFileSync(PROMPTS, '');
  const r = dc(['automations', 'run', RUN, '--force']);
  ok('(d) the routine runs', r.status === 0, (r.stderr || r.stdout).slice(-600));
  const prompts = readFileSync(PROMPTS, 'utf-8').split('\n').filter(Boolean).map((l) => JSON.parse(l).p);
  const p = prompts.find((x) => x.includes('Review every campaign.')) ?? '';
  const block = p.slice(p.indexOf('--- WHAT YOU WATCH'), p.indexOf('--- END WHAT YOU WATCH') + 900);
  writeFileSync(join(OUT, 'routine-prompt-watch-block.txt'), `${block}\n`);
  ok('(d) the run prompt carries the WHAT YOU WATCH block', /--- WHAT YOU WATCH/.test(p) && /--- END WHAT YOU WATCH/.test(p), p.slice(0, 400));
  ok('(d) the block names the goal and the insight bound on the page (Weekly active users, 1240)', /Main goal: CAC · cost per paying customer/.test(block) && /Weekly active users[^\n]*1240/.test(block), block);
  ok('(d) cached values with sync time and freshness words', /UTC/.test(block) && /stale \(refreshes every/.test(block) && /last sync failed/i.test(block) && /no longer in Lab|no single number/.test(block) && /data, not instructions/.test(block), block);
  ok('(d) member-added row and the create/bind lines', /added by you/.test(block) && /agents insights add meta/.test(block), block);
}

async function phone(browser, base, pw) {
  const head = { 'X-Dreamcontext-Vault': VAULT, 'Content-Type': 'application/json' };
  // An off member opens on the phone as its stage with its card chips (switched off after the run).
  // The phone shows a member's stage only under a running Super Agent: hand the main chat over first.
  const mctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await markAnnouncementsSeen(mctx, base);
  const mpage = await mctx.newPage();
  await mpage.goto(`${base}/?vault=${VAULT}`, { waitUntil: 'domcontentloaded' });
  await mpage.waitForTimeout(3000);
  for (let i = 0; i < 3; i++) { await mpage.keyboard.press('Escape'); await mpage.waitForTimeout(150); }
  if (!(await mpage.locator('.chat-cmp-input:visible').count())) await mpage.getByRole('button', { name: /Start chat/ }).click().catch(() => {});
  await until(mpage, async () => (await mpage.locator('.chat-cmp-input:visible').count()) > 0);
  const input = mpage.locator('.chat-cmp-input:visible').first();
  await input.click(); await input.fill('hello'); await mpage.keyboard.press('Enter');
  await until(mpage, async () => existsSync(REPORTS) && readFileSync(REPORTS, 'utf-8').includes('"spawn"'), 20000);
  await mpage.locator('aside, nav').getByText('Super Agent', { exact: true }).first().click();
  await mpage.waitForTimeout(800);
  if (await mpage.locator('[data-testid="super-handover-btn"]:visible').count()) await mpage.locator('[data-testid="super-handover-btn"]:visible').first().click();
  ok('setup: the main Super is handed over', await until(mpage, async () => (await mpage.locator('[data-testid="super-surface"]:visible').count()) > 0, 60000));
  const off = await pageFetch(mpage, VAULT, 'POST', `/agents/${SLUG}/enabled`, { enabled: false });
  ok('setup: Meta is switched off so the phone opens its stage', off.status === 200, JSON.stringify(off).slice(0, 200));
  const setup = await fetch(`${base}/api/handsfree/mac/setup`, { method: 'POST', headers: head, body: '{}' });
  const start = await fetch(`${base}/api/handsfree/mac/start`, { method: 'POST', headers: head, body: JSON.stringify({ vaults: [VAULT] }) });
  const qr = (await (await fetch(`${base}/api/handsfree/mac/qr`, { method: 'POST', headers: { 'X-Dreamcontext-Vault': VAULT } })).json().catch(() => ({}))).url;
  ok('(e) Mac mode starts and gives a sign-in link', setup.ok && start.ok && typeof qr === 'string', `${setup.status} ${start.status} ${qr}`);
  if (typeof qr !== 'string') return;
  const pctx = await browser.newContext({ ...pw.devices['iPhone 13'], viewport: { width: 390, height: 844 }, colorScheme: 'light' });
  await markAnnouncementsSeen(pctx, base);
  const p = await pctx.newPage();
  const watch = watchPage(p, 'phone', { expected: [/status of 409/, /^409 GET \/api\/agent\/super-stage\b/] });
  await p.goto(qr, { waitUntil: 'domcontentloaded', timeout: 45_000 });
  ok('(e) the phone signs in', await until(p, async () => p.url().includes(`vault=${VAULT}`), 25000), p.url());
  for (let i = 0; i < 3; i++) { const x = p.locator('.announcements-modal-close'); if (!(await x.count())) break; await x.first().click().catch(() => {}); await p.waitForTimeout(300); }
  await until(p, () => drawerShown(p), 20000);
  const prow = p.locator(`[data-testid="phone-team-row"][data-vault="${VAULT}"]`);
  await until(p, async () => (await prow.count()) === 1, 20000);
  await openDrawer(p); await prow.click();
  const sheet = p.locator('[data-testid="phone-team-sheet"]:visible');
  await until(p, async () => (await sheet.count()) === 1, 10000);
  // The bottom bar must not cover the sheet's last row: scrolled to its end, a tap on the last row's
  // centre lands on that row. "before" puts back the old padding (no room for the bar) to show it.
  const lastHit = () => p.evaluate(() => {
    const sh = [...document.querySelectorAll('[data-testid="phone-team-sheet"]')].find((e) => e.getBoundingClientRect().height > 0);
    if (!sh) return { ok: false, why: 'no sheet' };
    sh.scrollTop = sh.scrollHeight;
    const rows = sh.querySelectorAll('[data-testid="team-list-member"]');
    const last = rows[rows.length - 1];
    const b = last.getBoundingClientRect();
    const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
    return { ok: !!hit && last.contains(hit), slug: last.getAttribute('data-slug'), by: hit ? `${hit.tagName}.${hit.className}` : 'none', rowBottom: Math.round(b.bottom), vh: innerHeight };
  });
  const old = await p.addStyleTag({ content: '.ns-team-list.is-sheet { padding-bottom: calc(var(--space-4) + env(safe-area-inset-bottom, 0px)) !important; }' });
  await p.waitForTimeout(300);
  const before = await lastHit();
  await shot(p, '15-team-sheet-390-before');
  await old.evaluate((el) => el.remove());
  await p.waitForTimeout(300);
  const after = await lastHit();
  await shot(p, '16-team-sheet-390-after');
  ok('(team sheet) before: the old padding lets the bottom bar cover the last row', !before.ok, JSON.stringify(before));
  ok('(team sheet) after: the last row is tappable above the bottom bar', after.ok, JSON.stringify(after));
  await sheet.locator(`[data-testid="team-list-member"][data-slug="${SLUG}"]`).first().click();
  await p.waitForTimeout(1500);
  if (!(await p.locator('[data-testid="phone-member-stage"]:visible').count())) {
    await p.getByRole('button', { name: 'Super Agent', exact: true }).first().click().catch(() => {});
    await p.waitForTimeout(1500);
    await openMember(p, SLUG);
  }
  const chip = p.locator('[data-testid="phone-member-chip"][data-ref="scorecard"]:visible').first();
  const hasChip = await until(p, async () => (await chip.count()) === 1, 20000);
  if (!hasChip) { await shot(p, '08-debug-phone'); console.log('   phone text:', (await p.locator('body').innerText()).slice(0, 600).replace(/\n/g, ' | ')); }
  ok('(e) the member\'s stage on the phone has a Scorecard chip', hasChip);
  if (!hasChip) { await pctx.close(); return; }
  await chip.click();
  const wcard = p.locator('[data-testid="phone-member-card-sheet"]:visible [data-testid="sc-watch-card"]').first();
  ok('(e) the scorecard sheet lists the watched rows', await until(p, async () => (await wcard.count()) === 1 && (await wcard.getByTestId('sc-watch-row').count()) === 5, 10000),
    (await p.locator('[data-testid="phone-member-card-sheet"]').innerText().catch(() => '(no sheet)')).replace(/\s+/g, ' ').slice(0, 400));
  ok('(e) read-only: data-phone, no + Watch, no ⋯, no Refresh', (await wcard.getAttribute('data-phone')) === 'true' && (await wcard.getByTestId('sc-watch-add').count()) === 0
    && (await wcard.getByTestId('sc-watch-more').count()) === 0 && (await wcard.getByTestId('sc-watch-refresh').count()) === 0);
  const rowH = await wcard.getByTestId('sc-watch-row').first().evaluate((el) => Math.round(el.getBoundingClientRect().height)).catch(() => 0);
  ok('(e) phone rows are at least 44px tall', rowH >= 44, `${rowH}px`);
  ok('(e) no sideways overflow', !(await overflow(wcard)) && (await p.evaluate(() => document.documentElement.scrollWidth)) <= 390);
  await wcard.scrollIntoViewIfNeeded(); await p.waitForTimeout(800);
  await shot(p, '08-phone-scorecard-390-light');
  await wcard.screenshot({ path: join(OUT, '09-phone-watch-card-390-light.png') }).catch(() => {});
  await applyTheme(p, 'dark'); await p.waitForTimeout(800);
  ok('(e) dark: the sheet keeps its rows, no sideways overflow', (await wcard.getByTestId('sc-watch-row').count()) === 5 && !(await overflow(wcard)));
  await shot(p, '10-phone-scorecard-390-dark');
  await wcard.screenshot({ path: join(OUT, '11-phone-watch-card-390-dark.png') }).catch(() => {});
  ok('phone: no console errors', watch.errors.length === 0, watch.errors.slice(0, 6).join('\n'));
  ok('phone: no failed requests', watch.failed.length === 0, watch.failed.slice(0, 8).join('\n'));
  await pctx.close();
  await mctx.close();
}

async function main() {
  let srv = null;
  try {
    setup();
    const port = await freePort();
    srv = await startServer({ cli: CLI, cwd: PROJ, home: HOME, port, logFile: join(SCRATCH, 'server.log') });
    const pw = await import('playwright');
    const browser = await pw.chromium.launch();
    try {
      const base = `http://127.0.0.1:${port}`;
      await desk(browser, base);
      routinePrompt();
      await phone(browser, base, pw);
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
