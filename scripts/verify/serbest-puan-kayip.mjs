#!/usr/bin/env node
/**
 * The free Rate entry on every member surface (owner 3 Dec 2026: "normal bir rate bırakayım dediğim
 * bir UI yok"). A GLOBAL member with no finished jobs, so the panel shows no "Recent jobs" and no
 * "All work" (the owner's case):
 *
 *   npm run build && node scripts/verify/serbest-puan-kayip.mjs [outDir]
 *
 *   (1) desk 1440 dark: the member panel's Overview has the Rate row; Rate opens the window with
 *       General chosen; 2 stars + a note store a general rating;
 *   (2) the Learned tab has the same Rate row and window;
 *   (3) phone 390 (Mac mode sign-in): the member's chat head (or its Scorecard sheet) has Rate, the
 *       window opens as a sheet with General chosen.
 * Scratch HOME, real server from dist, `claude` is the scripted stand-in. Console errors and failed
 * requests are a FAIL. Fixture names are fictional (acme-storefront, Ada).
 */
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { drawerShown, openDrawer } from './lib/phone-shell.mjs';
import { applyTheme, cleanEnv, freePort, openMember, pageFetch, readNd, reporter, stage, startServer, superStandin, until, watchPage } from './lib/super-scratch.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(tmpdir(), `dreamcontext-verify-serbest-puan-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const VAULT = 'acme-storefront';
const PROJ = join(SCRATCH, VAULT);
const CLI = join(REPO, 'dist', 'index.js');
const OUT = resolve(process.argv[2] || join(REPO, 'tmp', 'verify', 'serbest-puan-kayip'));
const REPORTS = join(SCRATCH, 'reports.ndjson');
const SLUG = 'ada';
const NOTE = 'Raporların kısa ama aksiyon önermiyorsun.';

const STANDIN = superStandin({
  reports: REPORTS,
  cli: CLI,
  main: "if (text.startsWith('[super handover]')) return 'arranged'; return 'ok';",
  member: "return 'Tamam.';",
  headless: `
    let p = prompt;
    if (!p || p.startsWith('--')) { try { p = readFileSync(0, 'utf-8'); } catch { p = ''; } }
    if (p.includes('Turn the note into ONE instruction')) return JSON.stringify({ lesson: 'Suggest one action in every report.' });
    if (p.includes('You check one finished run')) return JSON.stringify({ verdicts: [] });
    return 'ok';
  `,
});

const env = () => cleanEnv(HOME);
const dc = (...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: PROJ, env: { ...env(), PATH: `${join(HOME, '.local', 'bin')}:/usr/bin:/bin:${dirname(process.execPath)}` }, encoding: 'utf-8', timeout: 120000 });
const { ok, summary, result } = reporter();
const shot = (page, name) => page.screenshot({ path: join(OUT, `${name}.png`) });
const calm = async (page, ms = 900) => { await page.mouse.move(5, 5); await page.waitForTimeout(ms); };
const aboutOf = (dlg) => dlg.getByTestId('sc-rate-about').evaluate((el) => (el.tagName === 'SELECT' ? el.options[el.selectedIndex]?.textContent : el.textContent) ?? '').catch(() => '');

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
    ['ada', dc('agents', 'create', SLUG, '--scope', 'global', '--title', 'Ada', '--prompt', 'Watches ad budgets in every project.')],
  ];
  for (const [what, r] of steps) if (r.status !== 0) throw new Error(`${what} failed: ${r.stderr || r.stdout}`);
}

async function handOver(page, base) {
  await page.goto(`${base}/?vault=${VAULT}`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(3000);
  for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(150); }
  if (!(await page.locator('.chat-cmp-input:visible').count())) await page.getByRole('button', { name: /Start chat/ }).click().catch(() => {});
  await until(page, async () => (await page.locator('.chat-cmp-input:visible').count()) > 0);
  const input = page.locator('.chat-cmp-input:visible').first();
  await input.click(); await input.fill('hello'); await page.keyboard.press('Enter');
  await until(page, async () => readNd(REPORTS).some((r) => r.kind === 'spawn'), 20000);
  await page.locator('aside, nav').getByText('Super Agent', { exact: true }).first().click();
  await page.waitForTimeout(800);
  if (await page.locator('[data-testid="super-handover-btn"]:visible').count()) await page.locator('[data-testid="super-handover-btn"]:visible').first().click();
  return until(page, async () => (await page.locator('[data-testid="super-surface"]:visible').count()) > 0, 60000);
}

const ratingsOf = async (page) => Object.entries((await pageFetch(page, VAULT, 'GET', `/agents/${SLUG}/scorecard`)).json?.card?.ratings ?? {});

async function desk(browser, base) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' });
  await markAnnouncementsSeen(context, base);
  const page = await context.newPage();
  const watch = watchPage(page, 'desk', { expected: [/status of 409/, /^409 (POST|GET) \/api\/(super|agent)\//, /status of 403/, /^403 GET \/api\/super\/first-read\b/] });
  ok('setup: main Super handed over', await handOver(page, base));
  await applyTheme(page, 'dark');
  await openMember(page, SLUG);
  const st = stage(page, `m:${SLUG}`);
  const panel = st.locator('[data-testid="super-page-panel"]');
  ok('the global member\'s panel opens', await until(page, async () => (await panel.count()) > 0, 30000));
  for (let i = 0; i < 2; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(150); }

  // (1) Overview.
  ok('(1) no Recent jobs / All work (the owner\'s case)', (await panel.getByTestId('sc-all-work').count()) === 0);
  const row = panel.getByTestId('sc-rate-row');
  ok('(1) Overview has the Rate row', await until(page, async () => (await row.count()) === 1, 10000));
  await calm(page);
  await shot(page, 'desk-1440-overview');
  await row.getByTestId('sc-rate-open').click();
  const dlg = page.locator('[data-testid="sc-rate-dialog"]:visible');
  ok('(1) Rate opens the window', await until(page, async () => (await dlg.count()) === 1, 5000));
  ok('(1) …General chosen by default', /General|Genel/.test(await aboutOf(dlg)), await aboutOf(dlg));
  await dlg.getByTestId('sc-star-2').click();
  await dlg.getByTestId('sc-rate-note').fill(NOTE);
  await calm(page, 500);
  await shot(page, 'desk-1440-rate-dialog');
  await dlg.getByTestId('sc-rate-submit').click();
  ok('(1) a general rating is stored (scratch vault)', await until(page, async () => (await ratingsOf(page)).some(([, r]) => r.stars === 2 && r.note === NOTE), 10000));
  ok('(1) the window closes on Submit', await until(page, async () => (await dlg.count()) === 0, 5000));

  // (2) Learned.
  await panel.getByTestId('member-tab-learned').click();
  const lrow = panel.locator('[data-testid="member-learned"] [data-testid="sc-rate-row"]');
  ok('(2) Learned has the Rate row', await until(page, async () => (await lrow.count()) === 1, 10000));
  await lrow.getByTestId('sc-rate-open').click();
  ok('(2) Rate opens the window there too', await until(page, async () => (await dlg.count()) === 1, 5000));
  await calm(page, 500);
  await shot(page, 'desk-1440-learned-rate');
  await page.keyboard.press('Escape');

  ok('desk: no console errors', watch.errors.length === 0, watch.errors.slice(0, 6).join('\n'));
  ok('desk: no failed requests', watch.failed.length === 0, watch.failed.slice(0, 8).join('\n'));
  await page.close();
  return context;
}

async function phone(browser, base, pw) {
  const head = { 'X-Dreamcontext-Vault': VAULT, 'Content-Type': 'application/json' };
  const setupR = await fetch(`${base}/api/handsfree/mac/setup`, { method: 'POST', headers: head, body: '{}' });
  const start = await fetch(`${base}/api/handsfree/mac/start`, { method: 'POST', headers: head, body: JSON.stringify({ vaults: [VAULT] }) });
  const qr = (await (await fetch(`${base}/api/handsfree/mac/qr`, { method: 'POST', headers: { 'X-Dreamcontext-Vault': VAULT } })).json().catch(() => ({}))).url;
  ok('(3) Mac mode gives a sign-in link', setupR.ok && start.ok && typeof qr === 'string', `${setupR.status} ${start.status} ${qr}`);
  if (typeof qr !== 'string') return;
  const pctx = await browser.newContext({ ...pw.devices['iPhone 13'], viewport: { width: 390, height: 844 }, colorScheme: 'dark' });
  await markAnnouncementsSeen(pctx, base);
  const p = await pctx.newPage();
  const watch = watchPage(p, 'phone', { expected: [/status of 409/, /^409 GET \/api\/agent\/super-stage\b/] });
  await p.goto(qr, { waitUntil: 'domcontentloaded', timeout: 45_000 });
  ok('(3) the phone signs in', await until(p, async () => p.url().includes(`vault=${VAULT}`), 25000), p.url());
  for (let i = 0; i < 3; i++) { const x = p.locator('.announcements-modal-close'); if (!(await x.count())) break; await x.first().click().catch(() => {}); await p.waitForTimeout(300); }
  await until(p, () => drawerShown(p), 20000);
  await p.getByRole('button', { name: 'Super Agent', exact: true }).first().click().catch(() => {});
  await p.waitForTimeout(1500);
  await openMember(p, SLUG).catch(() => {});
  if (!(await p.locator('[data-testid="phone-member-stage"]:visible').count())) {
    await openDrawer(p).catch(() => {});
    await p.getByText('Ada', { exact: true }).first().click().catch(() => {});
    await p.waitForTimeout(1500);
  }
  // The glass phone opens on All chats, which covers the stage: tap the member's row first.
  const home = p.locator('.pg-home-host:visible');
  if (await home.count()) {
    await home.getByText('Ada').last().click();
    await p.waitForTimeout(1500);
  }
  // The phone reaches a member two ways: its mirror chat (head: face, name, Rate) or, while no
  // chat is up, the member stage (the Scorecard chip's sheet has Rate). Whichever is on screen.
  const headRate = p.locator('[data-testid="sc-rate-head"]:visible').first();
  const chip = p.locator('[data-testid="phone-member-chip"][data-ref="scorecard"]:visible').first();
  // The glass phone (pwa-liquid-glass) lands on its chat list, which covers the chat: open Ada's
  // row whose head carries Rate (her mirror chat; another row named Ada is a plain chat).
  const home = p.locator('[data-testid="pg-home"]');
  if (await home.isVisible().catch(() => false)) {
    const rows = p.locator('[data-testid="pg-list"] [data-testid^="pg-row-"]').filter({ hasText: 'Ada' });
    for (let i = 0; i < await rows.count(); i++) {
      await rows.nth(i).locator('.pg-chat-row').click().catch(() => {});
      await p.waitForTimeout(1200);
      if (!(await home.isVisible().catch(() => false)) && (await headRate.count()) === 1) break;
      await p.locator('[data-testid="pg-nav-back"]:visible').first().click().catch(() => {});
      await until(p, () => home.isVisible().catch(() => false), 5000);
    }
  }
  const which = await until(p, async () => (await headRate.count()) === 1 || (await chip.count()) === 1, 20000);
  ok('(3) the phone shows the member with a way to Rate', which);
  if (!which) { await shot(p, 'debug-phone'); await pctx.close(); return; }
  let rateBtn = headRate;
  if (await headRate.count()) {
    ok('(3) the member chat head has Rate', true);
    await p.waitForTimeout(800);
    await shot(p, 'phone-390-head');
    // (3b) The head's Rate is one of the head's glass buttons: Search's size, shape and centre
    // line, in both themes (kesim F: it sat higher, a bordered box among round glass).
    const search = p.locator('[data-testid="pg-nav-header"] .pg-glass-btn:not([data-testid="sc-rate-head"]):visible').last();
    for (const theme of ['dark', 'light']) {
      await applyTheme(p, theme);
      await calm(p, 700);
      await shot(p, `phone-390-head-${theme}`);
      const boxOf = (loc) => loc.evaluate((el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return { w: r.width, h: r.height, mid: r.top + r.height / 2, radius: s.borderTopLeftRadius, bg: s.backgroundColor, filter: s.backdropFilter || s.webkitBackdropFilter || '' }; });
      const r = await boxOf(headRate);
      const s = await boxOf(search);
      ok(`(3b) ${theme}: Rate is Search's size`, Math.abs(r.w - s.w) < 0.5 && Math.abs(r.h - s.h) < 0.5, JSON.stringify({ r, s }));
      ok(`(3b) ${theme}: Rate sits on Search's centre line`, Math.abs(r.mid - s.mid) < 0.5, JSON.stringify({ r: r.mid, s: s.mid }));
      ok(`(3b) ${theme}: Rate is the same glass (radius, fill, blur)`, r.radius === s.radius && r.bg === s.bg && r.filter === s.filter, JSON.stringify({ r, s }));
    }
    await applyTheme(p, 'dark');
  } else {
    await chip.click();
    const card = p.locator('[data-testid="phone-member-card-sheet"]:visible [data-testid="sc-full"]').first();
    ok('(3) the Scorecard sheet opens', await until(p, async () => (await card.count()) === 1, 10000));
    await p.waitForTimeout(1000);
    await shot(p, 'phone-390-card');
    rateBtn = card.getByTestId('sc-rate-open');
    ok('(3) the Scorecard sheet has Rate', (await rateBtn.count()) === 1);
  }
  if (await rateBtn.count()) {
    await rateBtn.click();
    const dlg = p.locator('[data-testid="sc-rate-dialog"]:visible');
    ok('(3) the Rate window opens as a sheet', await until(p, async () => (await dlg.count()) === 1, 5000) && /sc-rate-dialog--sheet/.test(await dlg.getAttribute('class')));
    ok('(3) …General chosen by default', /General|Genel/.test(await aboutOf(dlg)), await aboutOf(dlg));
    await dlg.getByTestId('sc-star-4').click();
    await p.waitForTimeout(600);
    await shot(p, 'phone-390-rate-dialog');
    const inside = await dlg.evaluate((el) => el.getBoundingClientRect().right <= innerWidth + 0.5 && el.getBoundingClientRect().left >= -0.5);
    ok('(3) the sheet stays inside the screen', inside);
    await p.keyboard.press('Escape');
  }
  ok('phone: no console errors', watch.errors.length === 0, watch.errors.slice(0, 6).join('\n'));
  ok('phone: no failed requests', watch.failed.length === 0, watch.failed.slice(0, 8).join('\n'));
  await pctx.close();
}

async function main() {
  let srv = null;
  try {
    setup();
    const port = await freePort();
    srv = await startServer({ cli: CLI, cwd: PROJ, home: HOME, port, logFile: join(SCRATCH, 'server.log') });
    const base = `http://127.0.0.1:${port}`;
    const pw = await import('playwright');
    const browser = await pw.chromium.launch();
    try {
      await desk(browser, base);
      await phone(browser, base, pw);
    } finally { await browser.close(); }
  } catch (e) {
    ok('ran to the end', false, e?.stack ?? e);
  } finally { srv?.kill(); try { rmSync(SCRATCH, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch { /* a late writer */ } }
  console.log(`\nscreenshots: ${OUT}`);
  console.log(summary());
  process.exit(result.fails.length ? 1 : 0);
}

main();
