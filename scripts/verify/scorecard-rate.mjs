#!/usr/bin/env node
/**
 * The Scorecard's Rate window (plan serbest-puan: the owner's pick B, made simpler).
 *
 *   npm run build && node scripts/verify/scorecard-rate.mjs [outDir]
 *
 * Real dashboard server from dist (scratch HOME), main Super handed over, a member with one routine
 * run three times and one chat turn answered by the stand-in. Asserts and shoots:
 *   (1) result-b-chat: a reply's "Rate this reply" opens the Rate window with that reply chosen;
 *       4 stars + a Turkish note store a chat rating whose title is his message;
 *   (2) result-b: the Scorecard head's Rate opens the window (General chosen), 1440 dark;
 *       3 stars + a note store a general rating; both draft a lesson;
 *   (3) result-b-list: All work lists the General and Chat rows with their chips; the Chat and
 *       General filters each keep only theirs; Move to… is on a rated row;
 *   (4) result-b-phone: the phone at 390 (Mac mode sign-in): the Scorecard sheet has Rate, the
 *       window opens as a sheet; no Move to…
 * Console errors and failed requests are a FAIL.
 */

import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { drawerShown, openDrawer } from './lib/phone-shell.mjs';
import { applyTheme, cleanEnv, freePort, openMember, pageFetch, readNd, reporter, stage, stageComposer, startServer, superStandin, until, watchPage } from './lib/super-scratch.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(tmpdir(), `dreamcontext-verify-scorecard-rate-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const VAULT = 'acme-storefront';
const PROJ = join(SCRATCH, VAULT);
const CLI = join(REPO, 'dist', 'index.js');
const OUT = resolve(process.argv[2] || join(REPO, 'tmp', 'verify', 'scorecard-rate'));
const REPORTS = join(SCRATCH, 'reports.ndjson');
const SLUG = 'meta';
const RUN = 'campaign-check';
const ASK = 'Bugünkü kampanya durumunu bana sunum olarak anlat.';
const CHAT_NOTE = 'Sunum net, CTA iyiydi';
const GEN_NOTE = 'Kampanyalara düzenli bakmıyorsun, aksiyon almıyorsun.';

const STANDIN = superStandin({
  reports: REPORTS,
  cli: CLI,
  main: "if (text.startsWith('[super handover]')) return 'arranged'; return 'ok';",
  member: "return '**İki kampanyayı da şimdi kapatıyorum.** Sonra Meta Ads\\'ten tekrar okuyup gerçekten durduklarını kontrol edeceğim.';",
  headless: `
    let p = prompt;
    if (!p || p.startsWith('--')) { try { p = readFileSync(0, 'utf-8'); } catch { p = ''; } }
    if (p.includes('Turn the note into ONE instruction')) {
      const m = p.match(/--- HIS NOTE \\(verbatim\\) [0-9a-f]+ ---\\n([\\s\\S]*?)\\n--- END HIS NOTE/);
      return JSON.stringify({ lesson: m ? m[1] : null });
    }
    if (p.includes('You check one finished run')) return JSON.stringify({ verdicts: [] });
    return 'Campaigns checked: two paused, one running.';
  `,
});

const env = () => cleanEnv(HOME);
const dc = (...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: PROJ, env: { ...env(), PATH: `${join(HOME, '.local', 'bin')}:/usr/bin:/bin:${dirname(process.execPath)}` }, encoding: 'utf-8', timeout: 120000 });
const { ok, summary, result } = reporter();
const shot = (page, name) => page.screenshot({ path: join(OUT, `${name}.png`) });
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
    ['meta', dc('agents', 'create', SLUG, '--title', 'Meta', '--prompt', 'The UA manager: runs the Meta campaigns and reports on them.')],
    ['routine', dc('automations', 'create', RUN, '--title', 'Campaign check', '--agent', SLUG, '--job', 'Check every campaign.', '--days', 'daily', '--at', '03:00')],
    ['approve', dc('automations', 'approve', RUN, '-y')],
    ['run 1', dc('automations', 'run', RUN, '--force')],
    ['run 2', dc('automations', 'run', RUN, '--force')],
    ['run 3', dc('automations', 'run', RUN, '--force')],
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

const scorecard = async (page) => (await pageFetch(page, VAULT, 'GET', `/agents/${SLUG}/scorecard`)).json;
const ratingsOf = async (page) => Object.entries((await scorecard(page))?.card?.ratings ?? {});

async function desk(browser, base) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' });
  await markAnnouncementsSeen(context, base);
  const page = await context.newPage();
  const watch = watchPage(page, 'desk', { expected: [/status of 409/, /^409 (POST|GET) \/api\/(super|agent)\//, /status of 403/, /^403 GET \/api\/super\/first-read\b/] });
  await page.goto(`${base}/?vault=${VAULT}`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2000);
  const runs0 = (await scorecard(page))?.runs ?? [];
  ok('setup: three finished runs', runs0.length >= 3, JSON.stringify(runs0).slice(0, 300));
  for (const [i, r] of runs0.slice(1, 3).entries()) await pageFetch(page, VAULT, 'POST', `/agents/${SLUG}/scorecard/rate`, { run: r.key, stars: i ? 1 : 4 });
  ok('setup: main Super handed over', await handOver(page, base));
  await applyTheme(page, 'dark');

  await openMember(page, SLUG);
  const st = stage(page, `m:${SLUG}`);
  ok('the member\'s page opens with a composer', await until(page, async () => (await st.count()) > 0 && (await (await stageComposer(page, `m:${SLUG}`)).isVisible().catch(() => false)), 30000));
  for (let i = 0; i < 2; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(150); }

  // (1) A chat reply's Rate.
  const composer = await stageComposer(page, `m:${SLUG}`);
  await composer.click(); await composer.fill(ASK); await page.keyboard.press('Enter');
  const reply = st.locator('.chat-msg, [data-role="assistant"], .chat-assistant').filter({ hasText: 'İki kampanyayı da şimdi kapatıyorum' }).last();
  const replyText = st.getByText('İki kampanyayı da şimdi kapatıyorum', { exact: false }).last();
  ok('(1) the member answers in its chat', await until(page, async () => (await replyText.count()) >= 1, 45000));
  await page.waitForTimeout(1500);
  await replyText.hover();
  const rateReply = st.getByRole('button', { name: 'Rate this reply' }).last();
  ok('(1) the reply\'s toolbar has "Rate this reply"', await until(page, async () => { await replyText.hover().catch(() => {}); return (await rateReply.count()) >= 1; }, 10000));
  await rateReply.click({ force: true });
  const dlg = page.locator('[data-testid="sc-rate-dialog"]:visible');
  ok('(1) the Rate window opens', await until(page, async () => (await dlg.count()) === 1, 10000));
  const about = await dlg.getByTestId('sc-rate-about').evaluate((el) => (el.tagName === 'SELECT' ? el.options[el.selectedIndex]?.textContent : el.textContent) ?? '').catch(() => '');
  ok('(1) …with this reply chosen', /kampanya|This reply|Bu cevap/i.test(about), about);
  await dlg.getByTestId('sc-star-4').click();
  await dlg.getByTestId('sc-rate-note').fill(CHAT_NOTE);
  await calm(page, 500);
  await shot(page, 'result-b-chat');
  await dlg.getByTestId('sc-rate-submit').click();
  ok('(1) a chat rating is stored, titled by his message', await until(page, async () => (await ratingsOf(page)).some(([k, r]) => k.startsWith('chat:') && r.stars === 4 && r.title === ASK && r.note === CHAT_NOTE), 10000), JSON.stringify(await ratingsOf(page)).slice(0, 600));
  ok('(1) the window closes on Submit', await until(page, async () => (await dlg.count()) === 0, 5000));

  // (2) The Scorecard head's Rate.
  const panel = st.locator('[data-testid="super-page-panel"]');
  const allWork = panel.getByTestId('sc-all-work').first();
  ok('(2) the panel offers All work', await until(page, async () => (await allWork.count()) === 1, 10000));
  await allWork.click();
  const full = page.locator('[data-testid="sc-full"]:visible').first();
  ok('(2) the full Scorecard opens', await until(page, async () => (await full.count()) === 1, 8000));
  const rateBtn = full.getByTestId('sc-rate-open');
  ok('(2) the Scorecard head has one Rate button', (await rateBtn.count()) === 1 && /Rate/.test(await rateBtn.innerText()), await rateBtn.innerText().catch(() => ''));
  await rateBtn.click();
  ok('(2) the Rate window opens', await until(page, async () => (await dlg.count()) === 1, 5000));
  const about2 = await dlg.getByTestId('sc-rate-about').evaluate((el) => (el.tagName === 'SELECT' ? el.options[el.selectedIndex]?.textContent : el.textContent) ?? '').catch(() => '');
  ok('(2) …General chosen by default', /General|Genel/.test(about2), about2);
  await dlg.getByTestId('sc-star-3').click();
  await dlg.getByTestId('sc-rate-note').fill(GEN_NOTE);
  await calm(page, 500);
  await shot(page, 'result-b');
  await dlg.getByTestId('sc-rate-submit').click();
  ok('(2) a general rating is stored', await until(page, async () => (await ratingsOf(page)).some(([k, r]) => k.startsWith('general:') && r.stars === 3 && r.note === GEN_NOTE), 10000));
  ok('(2) both notes draft a lesson', await until(page, async () => ((await scorecard(page))?.card?.lessons ?? []).filter((l) => l.status === 'active').length >= 2, 45000), JSON.stringify((await scorecard(page))?.card?.lessons ?? []).slice(0, 500));

  // (3) The list.
  ok('(3) All work lists the General row', await until(page, async () => (await full.getByTestId('sc-run-general').count()) === 1, 8000));
  ok('(3) …and the Chat row', (await full.getByTestId('sc-run-chat').count()) === 1);
  await calm(page);
  await shot(page, 'result-b-list');
  await full.getByTestId('sc-filter-chat').click(); await page.waitForTimeout(300);
  const onlyChat = (await full.getByTestId('sc-run-chat').count()) === 1 && (await full.getByTestId('sc-run-general').count()) === 0;
  await full.getByTestId('sc-filter-general').click(); await page.waitForTimeout(300);
  const onlyGen = (await full.getByTestId('sc-run-general').count()) === 1 && (await full.getByTestId('sc-run-chat').count()) === 0;
  ok('(3) the Chat and General filters keep only theirs', onlyChat && onlyGen);
  await full.getByTestId('sc-filter-all').click(); await page.waitForTimeout(300);
  const ratedRow = full.locator('[data-testid="sc-run"][data-rated="true"]').first();
  await ratedRow.getByTestId('sc-run-open').click();
  ok('(3) a rated row offers Move to…', await until(page, async () => (await ratedRow.getByTestId('sc-move').count()) === 1, 5000));
  const avg = await full.evaluate((el) => el.innerText.match(/\d\.\d/)?.[0] ?? '');
  ok('(3) the average counts all three kinds ((4+1+4+3)/4 = 3.0)', avg === '3.0', avg);

  ok('desk: no console errors', watch.errors.length === 0, watch.errors.slice(0, 6).join('\n'));
  ok('desk: no failed requests', watch.failed.length === 0, watch.failed.slice(0, 8).join('\n'));
  await pageFetch(page, VAULT, 'POST', `/agents/${SLUG}/enabled`, { enabled: false });
  await page.close();
  return context;
}

async function phone(browser, base, pw) {
  const head = { 'X-Dreamcontext-Vault': VAULT, 'Content-Type': 'application/json' };
  const setupR = await fetch(`${base}/api/handsfree/mac/setup`, { method: 'POST', headers: head, body: '{}' });
  const start = await fetch(`${base}/api/handsfree/mac/start`, { method: 'POST', headers: head, body: JSON.stringify({ vaults: [VAULT] }) });
  const qr = (await (await fetch(`${base}/api/handsfree/mac/qr`, { method: 'POST', headers: { 'X-Dreamcontext-Vault': VAULT } })).json().catch(() => ({}))).url;
  ok('(4) Mac mode gives a sign-in link', setupR.ok && start.ok && typeof qr === 'string', `${setupR.status} ${start.status} ${qr}`);
  if (typeof qr !== 'string') return;
  const pctx = await browser.newContext({ ...pw.devices['iPhone 13'], viewport: { width: 390, height: 844 }, colorScheme: 'dark' });
  await markAnnouncementsSeen(pctx, base);
  const p = await pctx.newPage();
  const watch = watchPage(p, 'phone', { expected: [/status of 409/, /^409 GET \/api\/agent\/super-stage\b/] });
  await p.goto(qr, { waitUntil: 'domcontentloaded', timeout: 45_000 });
  ok('(4) the phone signs in', await until(p, async () => p.url().includes(`vault=${VAULT}`), 25000), p.url());
  for (let i = 0; i < 3; i++) { const x = p.locator('.announcements-modal-close'); if (!(await x.count())) break; await x.first().click().catch(() => {}); await p.waitForTimeout(300); }
  await until(p, () => drawerShown(p), 20000);
  const prow = p.locator(`[data-testid="phone-team-row"][data-vault="${VAULT}"]`);
  await until(p, async () => (await prow.count()) === 1, 20000);
  await openDrawer(p); await prow.click();
  const sheet = p.locator('[data-testid="phone-team-sheet"]:visible');
  await until(p, async () => (await sheet.count()) === 1, 10000);
  await sheet.getByText('Meta', { exact: false }).first().click();
  await p.waitForTimeout(1500);
  if (!(await p.locator('[data-testid="phone-member-stage"]:visible').count())) {
    await p.getByRole('button', { name: 'Super Agent', exact: true }).first().click().catch(() => {});
    await p.waitForTimeout(1500);
    await openMember(p, SLUG);
  }
  const chip = p.locator('[data-testid="phone-member-chip"][data-ref="scorecard"]:visible').first();
  const hasChip = await until(p, async () => (await chip.count()) === 1, 20000);
  ok('(4) the phone has the Scorecard chip', hasChip);
  if (!hasChip) { await shot(p, 'debug-phone'); await pctx.close(); return; }
  await chip.click();
  const card = p.locator('[data-testid="phone-member-card-sheet"]:visible [data-testid="sc-full"]').first();
  ok('(4) the Scorecard sheet opens', await until(p, async () => (await card.count()) === 1, 10000));
  await p.waitForTimeout(1000);
  await shot(p, 'result-b-phone-card');
  const rateBtn = card.getByTestId('sc-rate-open');
  ok('(4) the phone has Rate', (await rateBtn.count()) === 1);
  if (await rateBtn.count()) {
    await rateBtn.click();
    const dlg = p.locator('[data-testid="sc-rate-dialog"]:visible');
    ok('(4) the Rate window opens as a sheet', await until(p, async () => (await dlg.count()) === 1, 5000) && /sc-rate-dialog--sheet/.test(await dlg.getAttribute('class')));
    await dlg.getByTestId('sc-star-5').click();
    await p.waitForTimeout(600);
    await shot(p, 'result-b-phone');
    const wide = await dlg.evaluate((el) => el.getBoundingClientRect().right <= innerWidth + 0.5 && el.getBoundingClientRect().left >= -0.5);
    ok('(4) the sheet stays inside the screen', wide);
    await p.keyboard.press('Escape');
  }
  ok('(4) no Move to… on the phone', (await card.getByTestId('sc-move').count()) === 0);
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
