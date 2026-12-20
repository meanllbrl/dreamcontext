#!/usr/bin/env node
/**
 * "Open job" on a card a member's job left for the owner (field 2026-12-09: "open job
 * çalışmıyor"). Real dashboard server from a built checkout (scratch HOME), scripted stand-in
 * `claude`, fictional project "orbit", member "mira".
 *
 *   npm run build && node scripts/verify/open-job-member.mjs --out <dir> [--dist <checkout>] [--label before|after]
 *
 * Mira's Super delegates a child that leaves an MCP card ("Open job", "Not needed"). As on the
 * owner's screen, the job already has its own tab on Mira's page and the panel is on Today. The
 * owner presses Open job in the chat: the job's tab must be selected (the old build stayed on
 * Today). Shots at 1280 (the reference's width) and 390.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { cleanEnv, freePort, openMember, readNd, sayOnStage, stage, startServer, superStandin, until, applyTheme } from './lib/super-scratch.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const arg = (f) => { const i = process.argv.indexOf(f); return i >= 0 ? process.argv[i + 1] : undefined; };
const DIST = resolve(arg('--dist') ?? REPO);
const LABEL = arg('--label') ?? 'after';
const OUT = resolve(arg('--out') ?? join(REPO, 'tmp', 'verify-open-job-member'));
const { chromium } = createRequire(join(REPO, 'package.json'))('playwright');
const SCRATCH = join(tmpdir(), `dreamcontext-verify-open-job-member-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const PROJ = join(SCRATCH, 'orbit');
const CLI = join(DIST, 'dist', 'index.js');
const REPORTS = join(SCRATCH, 'reports.ndjson');
const fence = "(o) => '\\n\\n```dream-view\\n' + JSON.stringify(o) + '\\n```'";
const STANDIN_RAW = superStandin({
  reports: REPORTS, cli: CLI,
  main: "return 'ok';",
  member: `
    if (text.startsWith('GO-CARD')) {
      const step = cli('super', 'delegate', '--prompt', 'MCPCARD', '--brief', 'Tier-1 fiyat kontrolu W1', '--model', 'sonnet');
      report({ kind: 'card-delegate', step: step.status, out: step.out.slice(0, 300) });
      return 'Isi basladi.';
    }
    return 'Not aldim.';`,
  child: `
    if (/MCPCARD/.test(text)) return 'Fiyat verisi icin baglanti gerek.' + (${fence})({ type: 'mcp', id: 'ph', why: 'Kupon adlarini canlida kontrol etmek icin', servers: ['posthog'] });
    return 'ok';`,
});
// The lib's stand-in writes assistant rows without a uuid; a card's record names its message by uuid.
const STANDIN = STANDIN_RAW
  .replace("row({ type: 'assistant', message:", "const __u = randomUUID(); row({ type: 'assistant', uuid: __u, message:")
  .replace("out({ type: 'assistant', message:", "out({ type: 'assistant', uuid: __u, session_id: sid, message:");
const log = (...a) => console.log(...a);
let failures = 0;
const ok = (name, pass, detail = '') => { if (!pass) failures += 1; log(`${pass ? '✓' : '✗'} ${name}${!pass && detail ? `  (${detail})` : ''}`); };

async function main() {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(HOME, '.local', 'bin'), join(PROJ, '_dream_context', 'state'), OUT]) mkdirSync(d, { recursive: true });
  writeFileSync(join(HOME, '.dreamcontext', 'agent-ui.json'), `${JSON.stringify({ enabled: true, restoreTabs: true, defaultAgent: 'claude', autoTitle: false, hotkey: 'Ctrl+A', renderer: 'dom', chatView: true, screenMigrated: true, chatPermissionMode: 'auto', chatDefaultModel: '', chatDefaultEffort: '', lightMode: 'off', superAgent: true })}\n`);
  spawnSync('git', ['-C', PROJ, 'init', '-q']);
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, STANDIN); chmodSync(bin, 0o755);
  const env = cleanEnv(HOME);
  const add = spawnSync(process.execPath, [CLI, 'vaults', 'add', 'orbit', PROJ], { env, encoding: 'utf-8' });
  if (add.status) throw new Error(add.stderr || add.stdout);
  const mk = spawnSync(process.execPath, [CLI, 'agents', 'create', 'mira', '--title', 'Mira', '--prompt', 'Fiyatlandirma uzmani.'], { cwd: PROJ, env, encoding: 'utf-8' });
  if (mk.status) throw new Error(mk.stderr || mk.stdout);
  const port = await freePort();
  const srv = await startServer({ cli: CLI, cwd: PROJ, home: HOME, port, logFile: join(SCRATCH, 'server.log') });
  const base = `http://127.0.0.1:${port}`;
  log(`server on ${base} (dist of ${DIST})`);
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1280, height: 832 }, colorScheme: 'light', locale: 'en-GB' });
  await context.addInitScript(() => { Object.defineProperty(window, '__TAURI_INTERNALS__', { value: {}, configurable: true }); });
  const page = await context.newPage();
  const consoleErrors = [];
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 200)); });
  const hide = () => page.evaluate(() => { document.querySelectorAll('.announcements-modal-scrim').forEach((e) => e.remove()); if (!document.getElementById('cap-kill')) { const s = document.createElement('style'); s.id = 'cap-kill'; s.textContent = '.announcements-modal-scrim,.sleep-tasks-wrap,.sleep-tracker-wrap{display:none!important}'; document.head.appendChild(s); } });
  const surface = '[data-testid="super-surface"][data-super-id="m:mira"]';
  const open = async () => {
    await page.goto(`${base}/?vault=orbit`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(3000);
    for (let i = 0; i < 4; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(150); }
    await hide();
    await openMember(page, 'mira');
    await until(page, async () => (await stage(page, 'm:mira').count()) > 0, 30000);
    await until(page, async () => (await page.locator(`${surface} .chat-cmp-input`).count()) > 0, 30000);
  };
  try {
    await open();
    ok('Mira\'s page opens', (await stage(page, 'm:mira').count()) > 0);
    const card = page.locator(`${surface} [data-testid="super-owner-card"][data-kind="mcp"]`);
    await sayOnStage(page, 'm:mira', 'GO-CARD fiyat kontrolu');
    ok('the job\'s MCP card arrives in Mira\'s chat', await until(page, async () => (await card.count()) >= 1, 90000), JSON.stringify(readNd(REPORTS).filter((r) => r.kind === 'card-delegate')));
    // The owner's screen: the job already has its own tab on the page (opened earlier from its row).
    const rec = JSON.parse(readFileSync(join(PROJ, '_dream_context', 'state', '.super', 'members', 'mira.json'), 'utf-8'));
    const item = rec.queue.find((q) => q.kind === 'owner' && q.card && q.state !== 'done');
    const chat = rec.containers.find((c) => c.kind === 'chat' && c.ref === item?.sessionId);
    ok('the record holds the job\'s chat card', !!chat, JSON.stringify(rec.containers));
    await page.evaluate(([k, id]) => localStorage.setItem(k, JSON.stringify({ kept: [], jobs: [id] })), ['dc.super.tabs:orbit:m:mira', chat.id]);
    await open();
    await until(page, async () => (await card.count()) >= 1, 30000);
    const todayTab = page.locator(`${surface} [data-testid="super-page-tab-today"]`);
    if (await todayTab.count()) await todayTab.first().click();
    await page.waitForTimeout(800);
    const jobTab = page.locator(`${surface} [data-testid="super-page-tab"]`);
    ok('the job tab is there and Today is selected before the press', (await jobTab.count()) >= 1 && (await todayTab.first().getAttribute('aria-selected')) === 'true');
    await card.first().scrollIntoViewIfNeeded();
    await card.first().getByTestId('super-owner-open').click();
    const opened = await until(page, async () => (await jobTab.first().getAttribute('aria-selected')) === 'true', 5000);
    const note = await card.first().getByTestId('super-owner-note').count();
    if (LABEL === 'before') ok('(old build) the bug shows: Open job leaves the panel on Today', !opened);
    else {
      ok('Open job selects the job\'s tab', opened);
      ok('no "cannot open" note when it opened', note === 0);
    }
    const shot = async (w, h, name) => {
      await page.setViewportSize({ width: w, height: h }); await applyTheme(page, 'light'); await page.waitForTimeout(1200); await hide();
      await page.screenshot({ path: join(OUT, name) }); log(`  saved ${name}`);
    };
    const pre = LABEL === 'before' ? 'before' : 'result';
    await shot(1280, 832, `${pre}-1.png`);
    await shot(390, 844, `${pre}-1-390.png`);
    // The job's card in a presentation taken to its own window (the only tab that can leave the
    // page: a job tab never detaches). Open job must still show the job, here, never stay silent.
    // Written before the app's code on the next load (the page that unloads writes its own tabs).
    await page.addInitScript(([k, id]) => { if (!sessionStorage.getItem('seeded-detach')) { sessionStorage.setItem('seeded-detach', '1'); localStorage.setItem(k, JSON.stringify({ kept: [[id]], jobs: [] })); } }, ['dc.super.tabs:orbit:m:mira', chat.id]);
    await page.setViewportSize({ width: 1280, height: 832 });
    await open();
    await until(page, async () => (await card.count()) >= 1, 30000);
    await jobTab.first().click();
    await page.waitForTimeout(600);
    // No Tauri here: the browser's own window (window.open) stands in for the app's window.
    await page.evaluate(() => { delete window.__TAURI_INTERNALS__; });
    const popup = page.context().waitForEvent('page', { timeout: 8000 }).catch(() => null);
    await page.locator(`${surface} [data-testid="super-page-tab-detach"]`).first().click();
    const win = await popup;
    ok('the presentation holding the job went to its own window', !!win && (await page.locator(`${surface} [data-testid="present-detached"]`).count()) >= 1);
    if (await todayTab.count()) await todayTab.first().click();
    await page.waitForTimeout(600);
    await card.first().scrollIntoViewIfNeeded();
    await card.first().getByTestId('super-owner-open').click();
    const shown = await until(page, async () => page.evaluate((s) => {
      const tab = document.querySelector(`${s} [data-testid="super-page-tab"][aria-selected="true"]`);
      return !!tab && (document.querySelector(s)?.textContent ?? '').includes('Fiyat verisi icin baglanti gerek');
    }, surface), 5000);
    ok('detached case: Open job shows the job\'s own tab with its chat on the page', shown);
    ok('detached case: no silent press (a tab opened or a note says why)', shown || (await card.first().getByTestId('super-owner-note').count()) > 0);
    await page.screenshot({ path: join(OUT, `${pre}-2-detached.png`) }); log(`  saved ${pre}-2-detached.png`);
    // The scratch has no owner key: the page's owner-only reads answer 403 there, nothing else.
    const real = consoleErrors.filter((e) => !/status of 403/.test(e));
    ok('no console errors (beyond the scratch\'s keyless 403s)', real.length === 0, real.slice(0, 3).join(' | '));
  } catch (e) {
    ok('the run completed', false, String(e).slice(0, 800));
    await page.screenshot({ path: join(OUT, `fail-${LABEL}.png`) }).catch(() => {});
  } finally {
    await context.close().catch(() => {}); await browser.close().catch(() => {});
    srv.kill('SIGTERM'); spawnSync('pkill', ['-f', join(HOME, '.local', 'bin', 'claude')]);
    if (!process.env.KEEP_SCRATCH) rmSync(SCRATCH, { recursive: true, force: true });
  }
  log(failures ? `${failures} FAILED` : 'ALL PASS');
  process.exit(failures ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
