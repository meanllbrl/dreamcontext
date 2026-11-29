#!/usr/bin/env node
/**
 * A member's stage never stays blank and its photo never stays a grey square (owner 2026-11-29,
 * "bazen team üyeleri yüklenmiyor bu şekilde takılı kalıyor").
 *
 *   npm run build && node scripts/verify/uye-takilmaz.mjs [outDir]
 *   DC_CLI=<other dist/index.js> node scripts/verify/uye-takilmaz.mjs <outDir>   (the same screens on another build)
 *
 * Real dashboard server (scratch HOME, desktop mode), real Chromium at the owner's window size
 * (1800 x 1169, 2x), a stand-in `claude` (no tokens). Fixture: project acme-frontdesk, members Pam
 * (a photo) and Muse. The stall the owner hit is played by the page's network: Pam's open
 * (`POST /api/super/member`) and her photo never answer, as on a server stuck in a lock or swap.
 * Asserts:
 *   (1) while it waits, the stage names Pam ("Opening Pam…"), and her faces show her figure, never a
 *       grey square;
 *   (2) after the request deadline the stage says Pam could not be opened, with Retry;
 *   (3) with the server answering again, Retry opens her chat (a composer), and her photo shows.
 * Screenshots: <outDir>/result-<n>.png.
 */

import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { cleanEnv, freePort, openMember, pageFetch, readNd, reporter, stage, stageComposer, startServer, superStandin, until, watchPage } from './lib/super-scratch.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(tmpdir(), `dreamcontext-verify-uye-takilmaz-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const VAULT = 'acme-frontdesk';
const PROJ = join(SCRATCH, VAULT);
const CLI = process.env.DC_CLI || join(REPO, 'dist', 'index.js');
const OUT = resolve(process.argv[2] || join(REPO, 'tmp', 'verify', 'uye-takilmaz'));
const REPORTS = join(SCRATCH, 'reports.ndjson');
const SLUG = 'pam';
const DEADLINE_MS = 25_000;

const STANDIN = superStandin({ reports: REPORTS, cli: CLI, main: "return 'ok';", member: "return 'Merhaba, ben Pam.';" });
const env = () => cleanEnv(HOME);
const dc = (...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: PROJ, env: { ...env(), PATH: `${join(HOME, '.local', 'bin')}:/usr/bin:/bin:${dirname(process.execPath)}` }, encoding: 'utf-8', timeout: 120000 });
const { ok, summary, result } = reporter();
const shot = (page, n) => page.screenshot({ path: join(OUT, `result-${n}.png`) });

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
  const photo = join(SCRATCH, 'pam.png');
  copyFileSync(join(REPO, 'dashboard', 'public', 'icons', 'icon-192.png'), photo);
  const steps = [
    ['vaults add', spawnSync(process.execPath, [CLI, 'vaults', 'add', VAULT, PROJ], { env: env(), encoding: 'utf-8' })],
    ['pam', dc('agents', 'create', SLUG, '--title', 'Pam · Resepsiyonist', '--prompt', 'Greets every new parent and answers the first message.')],
    ['pam photo', dc('agents', 'edit', SLUG, '--photo', photo)],
    ['muse', dc('agents', 'create', 'muse', '--title', 'Muse · UA Lead', '--prompt', 'Runs the ad budgets.')],
  ];
  for (const [what, r] of steps) if (r.status !== 0) throw new Error(`${what} failed: ${r.stderr || r.stdout}`);
}

/** Pam's faces on screen: how many are a photo still loading, a photo shown, or a bare grey box. */
const faces = (page) => page.evaluate(() => {
  const out = { grey: 0, figure: 0, photo: 0 };
  for (const img of document.querySelectorAll('.agent-av img[src*="/agents/pam/photo"]')) {
    const av = img.closest('.agent-av');
    const r = av.getBoundingClientRect();
    if (!r.width) continue;
    if (img.complete && img.naturalWidth > 0 && getComputedStyle(img).opacity !== '0') out.photo += 1;
    else if (av.querySelector('svg, .agent-fig, [class*="figure"]')) out.figure += 1;
    else out.grey += 1;
  }
  return out;
});

/** Main's Super handed over, as in uye-sayfasi.mjs: a member's stage lives on the Super surface. */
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

async function run(browser, base) {
  const context = await browser.newContext({ viewport: { width: 1800, height: 1169 }, deviceScaleFactor: 2, colorScheme: 'light' });
  await markAnnouncementsSeen(context, base);
  const page = await context.newPage();
  watchPage(page, 'desk', { expected: [/status of 409/, /status of 403/, /ERR_|net::|Failed to load resource|Load failed|aborted|timeout/i] });
  await page.goto(`${base}/?vault=${VAULT}`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2000);
  for (const s of [SLUG, 'muse']) {
    const on = await pageFetch(page, VAULT, 'POST', `/agents/${s}/enabled`, { enabled: true });
    ok(`setup: ${s} on`, on.status === 200, JSON.stringify(on).slice(0, 200));
  }
  ok('setup: main Super handed over', await handOver(page, base));

  // The stall: Pam's open and her photo never answer (held, never fulfilled, like a stuck server).
  const held = [];
  const hold = (route) => { held.push(route); };
  await page.route('**/api/super/member', hold);
  await page.route('**/api/agents/pam/photo**', hold);

  // His path: the Team row, then Pam in its list (the event door as a fallback).
  const st = stage(page, `m:${SLUG}`);
  await page.locator('aside, nav').getByText('Team', { exact: true }).first().click().catch(() => {});
  await page.waitForTimeout(1500);
  await page.getByText('Pam', { exact: false }).first().click().catch(() => {});
  for (let i = 0; i < 6 && !(await st.count()); i++) { await page.waitForTimeout(2000); if (!(await st.count())) await openMember(page, SLUG); }
  ok('setup: Pam\'s stage is on screen', await until(page, async () => (await st.count()) > 0, 20000));
  await page.waitForTimeout(4000);
  const during = await faces(page);
  const opening = await st.getByTestId('member-opening').count();
  ok('(1) while her open waits, the stage names her', opening === 1, `member-opening ${opening}`);
  ok('(1) …and no face of hers is a grey square', during.grey === 0 && during.figure > 0, JSON.stringify(during));
  await shot(page, 1);

  await page.waitForTimeout(DEADLINE_MS);
  const refusal = st.getByTestId('member-refusal');
  ok('(2) after the deadline: "could not be opened" with Retry', await until(page, async () => (await refusal.count()) === 1 && (await refusal.getAttribute('data-refusal')) === 'unreachable', 15000));
  await shot(page, 2);

  // The server answers again: Retry opens her chat.
  await page.unroute('**/api/super/member', hold);
  await page.unroute('**/api/agents/pam/photo**', hold);
  for (const r of held) await r.continue().catch(() => { /* its request already ended */ });
  await refusal.getByRole('button').click().catch(() => {});
  ok('(3) Retry opens her chat (a composer)', await until(page, async () => (await (await stageComposer(page, `m:${SLUG}`)).isVisible().catch(() => false)), 30000));
  await page.evaluate(() => { for (const img of document.querySelectorAll('.agent-av img[src*="/agents/pam/photo"]')) { const u = new URL(img.src); u.searchParams.set('r', String(Date.now())); img.src = u.toString(); } });
  await until(page, async () => (await faces(page)).photo > 0, 15000);
  await page.mouse.move(5, 5);
  await page.waitForTimeout(1200);
  const after = await faces(page);
  ok('(3) …and her photo shows once it can load', after.photo > 0 && after.grey === 0, JSON.stringify(after));
  ok('the stand-in spawned her chat', readNd(REPORTS).filter((r) => r.kind === 'spawn').length >= 2);
  await shot(page, 3);
  await context.close();
}

async function main() {
  let srv = null;
  try {
    setup();
    const port = await freePort();
    srv = await startServer({ cli: CLI, cwd: PROJ, home: HOME, port, logFile: join(SCRATCH, 'server.log'), extraEnv: { DREAMCONTEXT_DESKTOP: '1' } });
    const base = `http://127.0.0.1:${port}`;
    const pw = await import('playwright');
    const browser = await pw.chromium.launch();
    try { await run(browser, base); } finally { await browser.close(); }
  } catch (e) {
    ok('ran to the end', false, e?.stack ?? e);
    try { console.log(readFileSync(join(SCRATCH, 'server.log'), 'utf-8').slice(-2000)); } catch { /* none */ }
  } finally { srv?.kill(); try { rmSync(SCRATCH, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch { /* a late writer */ } }
  console.log(`\nscreenshots: ${OUT}`);
  console.log(summary());
  process.exit(result.fails.length ? 1 : 0);
}

main();
