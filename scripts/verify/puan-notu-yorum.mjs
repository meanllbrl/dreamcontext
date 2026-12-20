#!/usr/bin/env node
/**
 * A star rating's note is the agent's short reading, his words under it (owner 2026-12-16).
 *
 *   npm run build && node scripts/verify/puan-notu-yorum.mjs [outDir]
 *
 * Real dashboard server from dist (scratch HOME), main Super answering through the stand-in. The
 * owner rates one reply 2 stars on the Mac; the rating is then stored as an agent writes it (the
 * note its reading, `noteBy: agent`, his words as `noteQuote`). Asserts and shoots at 390 px, dark:
 * the row under the reply shows the reading as the note (no quotation marks) and his words on a
 * small "Your words" line. Console errors and failed requests are a FAIL.
 */

import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { applyTheme, cleanEnv, freePort, pageFetch, readNd, reporter, stage, stageComposer, startServer, superStandin, until, watchPage } from './lib/super-scratch.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(tmpdir(), `dreamcontext-verify-puan-notu-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const VAULT = 'acme-storefront';
const PROJ = join(SCRATCH, VAULT);
const CLI = join(REPO, 'dist', 'index.js');
const OUT = resolve(process.argv[2] || join(REPO, 'tmp', 'verify', 'puan-notu-yorum'));
const REPORTS = join(SCRATCH, 'reports.ndjson');
const ASK = 'Gece işini bitir.';
const ANSWER = 'Gece işini harcama sınırına gelince durdurdum.';
const QUOTE = 'Kendine bir tane iki yıldız çak.';
const WHY = 'Onaylı işi kendi uydurduğum harcama sınırı yüzünden durdurdum ve söylemedim. Ders: sahibin koymadığı sınırı koyma, işi ucuz yap ama bitir.';

const STANDIN = superStandin({
  reports: REPORTS,
  cli: CLI,
  main: `if (text.startsWith('[super handover]')) return 'arranged'; if (text.includes('Gece')) return ${JSON.stringify(ANSWER)}; return 'ok';`,
  headless: `return 'ok';`,
});

const env = () => cleanEnv(HOME);
const { ok, summary, result } = reporter();
const shot = (page, name) => page.screenshot({ path: join(OUT, `${name}.png`) });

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

/** The rating as an agent session now stores it: its reading as the note, his words the quote. */
function asAgentReading() {
  const local = join(HOME, '.dreamcontext', 'local');
  for (const k of existsSync(local) ? readdirSync(local) : []) {
    const f = join(local, k, 'agent-scorecards.json');
    if (!existsSync(f)) continue;
    const data = JSON.parse(readFileSync(f, 'utf-8'));
    let n = 0;
    for (const c of Object.values(data.cards ?? data.members ?? data)) {
      for (const [key, r] of Object.entries(c?.ratings ?? {})) {
        if (!key.includes('chat:')) continue;
        Object.assign(r, { note: WHY, noteFold: WHY.toLocaleLowerCase('tr'), noteBy: 'agent', noteQuote: QUOTE, quote: QUOTE, by: 'super', via: 'super' });
        delete r.draft;
        n++;
      }
      if (c?.lessons) c.lessons = [];
    }
    writeFileSync(f, `${JSON.stringify(data, null, 2)}\n`);
    if (n) return n;
  }
  return 0;
}

async function desk(browser, base) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 3, colorScheme: 'dark' });
  await markAnnouncementsSeen(context, base);
  const page = await context.newPage();
  ok('setup: main Super handed over', await handOver(page, base));
  await applyTheme(page, 'dark');
  for (let i = 0; i < 2; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(150); }
  const st = stage(page, 'main');
  const composer = await stageComposer(page, 'main');
  await composer.click(); await composer.fill(ASK); await page.keyboard.press('Enter');
  const replyText = st.getByText(ANSWER, { exact: false }).last();
  ok('the Super answers', await until(page, async () => (await replyText.count()) >= 1, 45000));
  await page.waitForTimeout(2500);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await until(page, async () => (await st.getByText(ANSWER, { exact: false }).count()) >= 1, 30000);
  const rateReply = st.getByRole('button', { name: 'Rate this reply' }).last();
  await until(page, async () => { await st.getByText(ANSWER, { exact: false }).last().hover().catch(() => {}); return (await rateReply.count()) >= 1; }, 10000);
  await rateReply.click({ force: true });
  const dlg = page.locator('[data-testid="sc-rate-dialog"]:visible');
  await until(page, async () => (await dlg.count()) === 1, 10000);
  await dlg.getByTestId('sc-star-2').click();
  await dlg.getByTestId('sc-rate-submit').click();
  ok('a 2-star chat rating is stored', await until(page, async () => Object.keys((await card(page))?.card?.ratings ?? {}).some((k) => k.includes('chat:')), 10000));
  await page.waitForTimeout(1500);
  ok('the rating is rewritten as an agent\'s reading', asAgentReading() > 0);
  const got = Object.values((await card(page))?.card?.ratings ?? {})[0];
  ok('…the server reads noteBy agent back', got?.noteBy === 'agent' && got?.note === WHY, JSON.stringify(got).slice(0, 300));
  // The Mac window at 390 px draws the same rated row the phone does (the phone's tunnel needs
  // cloudflared, which a scratch run has not).
  const watch = watchPage(page, 'narrow', { expected: [/status of 409/, /^409 (POST|GET) \/api\/(super|agent)\//, /status of 403/, /^403 GET \/api\/super\/first-read\b/] });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await applyTheme(page, 'dark');
  await until(page, async () => (await page.getByText(ANSWER, { exact: false }).count()) >= 1, 30000);
  const prow = page.locator('[data-testid="run-stars"]:visible').last();
  ok('390: the rated row is under the reply', await until(page, async () => (await prow.count()) === 1, 20000));
  const note = prow.getByTestId('rating-note');
  ok('390: the note is the agent\'s reading, no quotation marks', (await note.innerText().catch(() => '')) === WHY, await note.innerText().catch(() => ''));
  ok('390: marked as the agent\'s', (await note.getAttribute('data-by').catch(() => null)) === 'agent');
  ok('390: his words on a small "Your words" line', ((await prow.getByTestId('run-stars-words').innerText().catch(() => '')) || '').includes(QUOTE));
  await prow.scrollIntoViewIfNeeded().catch(() => {});
  await page.mouse.move(5, 5);
  await page.waitForTimeout(900);
  await shot(page, 'result-1');
  ok('390: no sideways overflow', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  ok('390: no console errors', watch.errors.length === 0, watch.errors.slice(0, 6).join('\n'));
  await context.close();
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
    } finally { await browser.close(); }
  } catch (e) {
    ok('ran to the end', false, e?.stack ?? e);
  } finally { srv?.kill(); try { rmSync(SCRATCH, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch { /* a late writer */ } }
  console.log(`\nscreenshots: ${OUT}`);
  console.log(summary());
  process.exit(result.fails.length ? 1 : 0);
}

main();
