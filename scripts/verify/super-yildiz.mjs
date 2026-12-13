#!/usr/bin/env node
/**
 * The owner rates the project's Super (plan super-yildiz), observed in the real app.
 *
 *   npm run build && node scripts/verify/super-yildiz.mjs [outDir]
 *
 * Real dashboard server from dist (scratch HOME), main Super handed over and answering through
 * the stand-in. Asserts and shoots, dark and light:
 *   Mac 1440: (1) a Super reply's hover ☆ "Rate this reply" opens the Rate window with this reply
 *   chosen (oy-mac); 3 stars + a note store a chat rating on subject super; (2) the rated row
 *   (stars, You rated 3, his note) is drawn under that reply (oy-super-yanit); (3) the head's
 *   rating chip opens the Super's Scorecard on the stage, with no criteria and no goal (karne-mac).
 *   Phone 390: (4) the Super chat's long press offers "Rate this reply" (oy-menu) and the rated
 *   row is under the reply; (5) the Stage tab's first row opens the Scorecard in place (karne-phone).
 * Console errors and failed requests are a FAIL.
 */

import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { drawerShown, openSuper } from './lib/phone-shell.mjs';
import { applyTheme, cleanEnv, freePort, pageFetch, readNd, reporter, stage, stageComposer, startServer, superStandin, until, watchPage } from './lib/super-scratch.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(tmpdir(), `dreamcontext-verify-super-yildiz-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const VAULT = 'acme-storefront';
const PROJ = join(SCRATCH, VAULT);
const CLI = join(REPO, 'dist', 'index.js');
const OUT = resolve(process.argv[2] || join(REPO, 'tmp', 'verify', 'super-yildiz'));
const REPORTS = join(SCRATCH, 'reports.ndjson');
const ASK = 'Acme lansman planını çıkar.';
const ANSWER = 'Lansman planı panoda: üç adım, ilki bugün başlıyor.';
const NOTE = 'Kısa yaz, önce bulguyu göster.';

const STANDIN = superStandin({
  reports: REPORTS,
  cli: CLI,
  main: `if (text.startsWith('[super handover]')) return 'arranged'; if (text.includes('Acme')) return ${JSON.stringify(`**${ANSWER}** İlk adım: fiyat sayfasını bitirmek.`)}; return 'ok';`,
  headless: `
    let p = prompt;
    if (!p || p.startsWith('--')) { try { p = readFileSync(0, 'utf-8'); } catch { p = ''; } }
    if (p.includes('Turn the note into ONE instruction')) return JSON.stringify({ lesson: 'Cevabı kısa tut ve önce bulguyu göster.' });
    return 'ok';
  `,
});

const env = () => cleanEnv(HOME);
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
  const r = spawnSync(process.execPath, [CLI, 'vaults', 'add', VAULT, PROJ], { env: env(), encoding: 'utf-8' });
  if (r.status !== 0) throw new Error(`vaults add failed: ${r.stderr || r.stdout}`);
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

const card = async (page) => (await pageFetch(page, VAULT, 'GET', '/agents/super/scorecard')).json;
const chatRatings = async (page) => Object.entries((await card(page))?.card?.ratings ?? {}).filter(([k]) => k.startsWith('chat:'));

async function desk(browser, base) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' });
  await markAnnouncementsSeen(context, base);
  const page = await context.newPage();
  const watch = watchPage(page, 'desk', { expected: [/status of 409/, /^409 (POST|GET) \/api\/(super|agent)\//, /status of 403/, /^403 GET \/api\/super\/first-read\b/] });
  ok('setup: main Super handed over', await handOver(page, base));
  await applyTheme(page, 'dark');
  for (let i = 0; i < 2; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(150); }
  const st = stage(page, 'main');

  // (1) The hover ☆ on a Super reply.
  const composer = await stageComposer(page, 'main');
  await composer.click(); await composer.fill(ASK); await page.keyboard.press('Enter');
  const replyText = st.getByText(ANSWER, { exact: false }).last();
  ok('(1) the Super answers', await until(page, async () => (await replyText.count()) >= 1, 45000));
  // Settle: the turn ends and the reply is the transcript's (its time is the key's).
  await page.waitForTimeout(2500);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await until(page, async () => (await st.getByText(ANSWER, { exact: false }).count()) >= 1, 30000);
  await applyTheme(page, 'dark');
  const rateReply = st.getByRole('button', { name: 'Rate this reply' }).last();
  ok('(1) the reply\'s hover bar has "Rate this reply"', await until(page, async () => { await replyText.hover().catch(() => {}); return (await rateReply.count()) >= 1; }, 10000));
  await rateReply.click({ force: true });
  const dlg = page.locator('[data-testid="sc-rate-dialog"]:visible');
  ok('(1) the Rate window opens', await until(page, async () => (await dlg.count()) === 1, 10000));
  const about = await dlg.getByTestId('sc-rate-about').evaluate((el) => (el.tagName === 'SELECT' ? el.options[el.selectedIndex]?.textContent : el.textContent) ?? '').catch(() => '');
  ok('(1) …with this reply chosen', /Acme|lansman|This reply/i.test(about), about);
  await dlg.getByTestId('sc-star-3').click();
  await dlg.getByTestId('sc-rate-note').fill(NOTE);
  await calm(page, 500);
  await shot(page, 'result-1-mac-rate-dark');
  await dlg.getByTestId('sc-rate-submit').click();
  ok('(1) a chat rating of the Super is stored, titled by his message', await until(page, async () => (await chatRatings(page)).some(([, r]) => r.stars === 3 && r.note === NOTE && r.title === ASK), 10000), JSON.stringify(await chatRatings(page)).slice(0, 400));

  // (2) The rated row under the reply.
  const row = st.locator('[data-testid="run-stars"]').last();
  ok('(2) the rated row is under the reply', await until(page, async () => (await row.count()) === 1 && (await row.getByTestId('run-stars-rated').count()) === 1, 15000));
  ok('(2) …with his note', ((await row.innerText().catch(() => '')) || '').includes(NOTE));
  ok('(2) …a lesson drafted from the note', await until(page, async () => ((await card(page))?.card?.lessons ?? []).some((l) => l.status === 'active' || l.status === 'held'), 45000));
  await until(page, async () => (await row.getByTestId('run-stars-lesson').count()) >= 1, 15000);
  await calm(page);
  await shot(page, 'result-2-mac-reply-dark');

  // (3) Today's Scorecard row opens the card in Today's place, never a new tab (owner 13 Dec).
  const tabCount = async () => page.locator('[role="tab"]:visible').count();
  const entry = page.locator('[data-testid="today-scorecard-entry"]:visible');
  ok('(3) Today has the Scorecard row', await until(page, async () => (await entry.count()) === 1, 15000));
  ok('(3) …with his average', /★ \d\.\d · \d+ rated/.test(await entry.innerText().catch(() => '')), await entry.innerText().catch(() => ''));
  await calm(page);
  await shot(page, 'result-6-mac-today-row-dark');
  const tabsBefore = await tabCount();
  await entry.locator('button').click();
  const inToday = page.locator('[data-testid="today-scorecard"]:visible');
  const full = inToday.locator('[data-testid="sc-full"]');
  ok('(3) the row opens the Scorecard in Today', await until(page, async () => (await full.count()) === 1, 10000));
  ok('(3) …no new tab', (await tabCount()) === tabsBefore, `${tabsBefore} -> ${await tabCount()}`);
  ok('(3) …with no criteria and no goal', (await full.getByTestId('sc-criteria').count()) === 0 && (await full.getByTestId('sc-goal-add').count()) === 0);
  await calm(page);
  await shot(page, 'result-3-mac-karne-dark');
  await page.getByTestId('today-scorecard-back').click();
  ok('(3) ‹ Today returns to the lists', await until(page, async () => (await entry.count()) === 1 && (await inToday.count()) === 0, 8000));
  // The head's rating chip opens the same place.
  const chip = st.getByTestId('sc-headline').first();
  ok('(3) the head carries the rating chip', await until(page, async () => (await chip.count()) === 1, 15000));
  await chip.click();
  ok('(3) the chip opens it in Today, no new tab', await until(page, async () => (await full.count()) === 1, 10000) && (await tabCount()) === tabsBefore);

  await applyTheme(page, 'light');
  await calm(page);
  await shot(page, 'result-3-mac-karne-light');
  await page.getByTestId('today-scorecard-back').click();
  await calm(page);
  await shot(page, 'result-6-mac-today-row-light');
  await row.scrollIntoViewIfNeeded().catch(() => {});
  await calm(page);
  await shot(page, 'result-2-mac-reply-light');

  ok('desk: no console errors', watch.errors.length === 0, watch.errors.slice(0, 6).join('\n'));
  ok('desk: no failed requests', watch.failed.length === 0, watch.failed.slice(0, 8).join('\n'));
  await page.close();
  return context;
}

async function phone(browser, base, pw) {
  const head = { 'X-Dreamcontext-Vault': VAULT, 'Content-Type': 'application/json' };
  const setupR = await fetch(`${base}/api/handsfree/mac/setup`, { method: 'POST', headers: head, body: '{}' });
  const start = await fetch(`${base}/api/handsfree/mac/start`, { method: 'POST', headers: head, body: JSON.stringify({ vaults: [VAULT] }) });
  ok('(4) Mac mode starts', setupR.ok && start.ok, `${setupR.status} ${start.status}`);
  for (const theme of ['dark', 'light']) {
    // A sign-in link is used once: each phone gets its own.
    const qr = (await (await fetch(`${base}/api/handsfree/mac/qr`, { method: 'POST', headers: { 'X-Dreamcontext-Vault': VAULT } })).json().catch(() => ({}))).url;
    ok(`(4) ${theme}: Mac mode gives a sign-in link`, typeof qr === 'string', String(qr));
    if (typeof qr !== 'string') return;
    const pctx = await browser.newContext({ ...pw.devices['iPhone 13'], viewport: { width: 390, height: 844 }, colorScheme: theme });
    await markAnnouncementsSeen(pctx, base);
    const p = await pctx.newPage();
    const watch = watchPage(p, `phone-${theme}`, { expected: [/status of 409/, /^409 GET \/api\/agent\/super-stage\b/] });
    await p.goto(qr, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    ok(`(4) ${theme}: the phone signs in`, await until(p, async () => p.url().includes(`vault=${VAULT}`), 25000), p.url());
    for (let i = 0; i < 3; i++) { const x = p.locator('.announcements-modal-close'); if (!(await x.count())) break; await x.first().click().catch(() => {}); await p.waitForTimeout(300); }
    await until(p, () => drawerShown(p), 20000);
    await openSuper(p, VAULT);
    const reply = p.getByText(ANSWER, { exact: false }).last();
    ok(`(4) ${theme}: the Super chat shows the reply`, await until(p, async () => (await reply.count()) >= 1, 25000));
    await p.waitForTimeout(800);
    const prow = p.locator('[data-testid="run-stars"]:visible').last();
    ok(`(4) ${theme}: the rated row is under the reply`, await until(p, async () => (await prow.count()) === 1, 15000));
    await prow.scrollIntoViewIfNeeded().catch(() => {});
    await p.waitForTimeout(600);
    await shot(p, `result-4-phone-reply-${theme}`);
    // The long press (a touch held past the press time).
    const box = await reply.boundingBox();
    const cdp = await pctx.newCDPSession(p);
    if (box) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + Math.min(40, box.width / 2), y: box.y + box.height / 2, id: 1 }] });
      await p.waitForTimeout(700);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    }
    const rate = p.locator('[data-testid="pg-msg-menu"] [data-testid="pg-msg-rate"]');
    ok(`(4) ${theme}: the long press offers "Rate this reply"`, await until(p, async () => (await rate.count()) === 1, 8000));
    await p.waitForTimeout(500);
    await shot(p, `result-4-phone-menu-${theme}`);
    if (await rate.count()) {
      await rate.click();
      const dlg = p.locator('[data-testid="sc-rate-dialog"]:visible');
      ok(`(4) ${theme}: the Rate window opens as a sheet`, await until(p, async () => (await dlg.count()) === 1, 8000));
      await p.waitForTimeout(500);
      await shot(p, `result-4-phone-sheet-${theme}`);
      await p.keyboard.press('Escape');
      await p.waitForTimeout(400);
    }
    // (6) The Agenda tab's Scorecard row opens the card in place.
    await p.locator('[data-testid="phone-super-door"]').first().click();
    await until(p, async () => (await p.locator('[data-testid="phone-super-sheet"]').count()) === 1, 8000);
    await p.locator('[data-testid="phone-super-tab-agenda"]').click();
    const pentry = p.locator('[data-testid="today-scorecard-entry"]:visible');
    ok(`(6) ${theme}: the Agenda tab has the Scorecard row`, await until(p, async () => (await pentry.count()) === 1, 10000));
    await p.waitForTimeout(600);
    await shot(p, `result-6-phone-today-row-${theme}`);
    await pentry.locator('button').click();
    const pfull = p.locator('[data-testid="today-scorecard"] [data-testid="sc-full"]');
    ok(`(6) ${theme}: the row opens the Scorecard in place`, await until(p, async () => (await pfull.count()) === 1, 10000));
    ok(`(6) ${theme}: …no sideways overflow`, await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await p.waitForTimeout(600);
    await shot(p, `result-6-phone-karne-${theme}`);
    await p.getByTestId('today-scorecard-back').click();
    ok(`(6) ${theme}: ‹ Today returns to the Agenda`, await until(p, async () => (await pentry.count()) === 1, 8000));
    // (5) The Stage tab's Scorecard.
    await p.locator('[data-testid="phone-super-tab-stage"]').click();
    const srow = p.locator('[data-testid="phone-stage-scorecard-row"]');
    ok(`(5) ${theme}: the Stage tab lists the Scorecard first`, await until(p, async () => (await srow.count()) === 1, 10000));
    await srow.click();
    const full = p.locator('[data-testid="phone-stage-scorecard"] [data-testid="sc-full"]');
    ok(`(5) ${theme}: the Scorecard opens in place`, await until(p, async () => (await full.count()) === 1, 10000));
    ok(`(5) ${theme}: …no criteria and no goal`, (await full.getByTestId('sc-criteria').count()) === 0 && (await full.getByTestId('sc-goal-add').count()) === 0);
    const wide = await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
    ok(`(5) ${theme}: no sideways overflow`, wide);
    await p.waitForTimeout(700);
    await shot(p, `result-5-phone-karne-${theme}`);
    ok(`phone ${theme}: no console errors`, watch.errors.length === 0, watch.errors.slice(0, 6).join('\n'));
    ok(`phone ${theme}: no failed requests`, watch.failed.length === 0, watch.failed.slice(0, 8).join('\n'));
    await pctx.close();
  }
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
