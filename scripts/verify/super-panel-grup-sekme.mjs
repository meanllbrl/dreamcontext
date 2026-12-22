#!/usr/bin/env node
/**
 * Owner 2026-12-12 02:07 (screen recording, Mac Super page): the right panel's job tab was bold
 * while its body still showed Today; clicking another job row and then the first tab again threw
 * the panel back to Today. Replayed: three running children, two of them in a group (as the
 * Super's stage groups children), the third alone.
 *   1 a job row of a GROUPED child opens its tab: the tab is selected AND the body is its chat;
 *   2 Today, then the job tab again: body follows the tab each time;
 *   3 the lone child's row: its tab opens, Today stays in the row;
 *   4 the grouped child's tab again: its chat shows (the old build fell back to Today).
 *
 *   npm run build && node scripts/verify/super-panel-grup-sekme.mjs <outDir> [before|after]
 *
 * Real dashboard server from dist (scratch HOME), stand-in `claude` (no tokens).
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { applyTheme, cleanEnv, freePort, pageFetch, reporter, sayOnStage, startServer, superStandin, toMainStage, until, watchPage } from './lib/super-scratch.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(tmpdir(), `dreamcontext-verify-panel-grup-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const VAULT = 'lumen';
const PROJ = join(SCRATCH, VAULT);
const CLI = join(REPO, 'dist', 'index.js');
const OUT = resolve(process.argv[2] || join(REPO, 'tmp', 'verify', 'super-panel-grup-sekme'));
const TAG = process.argv[3] || 'after';
const REPORTS = join(SCRATCH, 'reports.ndjson');
const env = () => cleanEnv(HOME);
const { ok, summary } = reporter();

const A = 'Telefon bağlantısı hands-free\'den ayrılıyor';
const B = 'yerel kurulum 12 Ara a';
const C = 'Threads widget çizim ve plan';
const MAIN = `
  let seen = ''; try { seen = readFileSync(${JSON.stringify(REPORTS)}, 'utf-8'); } catch {}
  if (/OPENREPORT/.test(text) && !seen.includes('"kind":"open"')) {
    const o = cli('super', 'open', 'web', '--as-is', 'reports/durum.html', '--title', 'Durum raporu');
    report({ kind: 'open', status: o.status, out: o.out.slice(0, 300) });
    return 'Raporu açtım.';
  }
  if (!/SEED/.test(text) || seen.includes('"kind":"seed"')) return 'Tamam.';
  // The oldest go first: past 12 floating cards the server folds the oldest live jobs into its
  // Running group, so A and C end up grouped and B (the newest) keeps its own card.
  const briefs = [${JSON.stringify(A)}, ${JSON.stringify(C)}, ...Array.from({ length: 11 }, (_, i) => 'Ara iş ' + (i + 1)), ${JSON.stringify(B)}];
  for (const b of briefs) cli('super', 'delegate', '--model', 'sonnet', '--prompt', 'HOLD ' + b, '--brief', b);
  report({ kind: 'seed' });
  return 'İşler başladı.';
`;
// Each child holds its turn after one line: a running job, as in the field.
const CHILD = `
  const m = /HOLD (.*)/.exec(text);
  const line = { role: 'assistant', content: [{ type: 'text', text: 'Çalışıyorum: ' + (m ? m[1] : '') }] };
  out({ type: 'assistant', message: line }); row({ type: 'assistant', message: line });
  return null;
`;

function setup() {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(PROJ, '_dream_context', 'state'), join(PROJ, 'reports'), OUT]) mkdirSync(d, { recursive: true });
  writeFileSync(join(PROJ, 'reports', 'durum.html'), '<!doctype html><title>Durum</title><h1>Durum raporu</h1>');
  writeFileSync(join(HOME, '.dreamcontext', 'agent-ui.json'), `${JSON.stringify({
    enabled: true, restoreTabs: true, defaultAgent: 'claude', autoTitle: false, hotkey: 'Ctrl+A', renderer: 'dom',
    chatView: true, screenMigrated: true, chatPermissionMode: 'auto', chatDefaultModel: '', chatDefaultEffort: '', lightMode: 'off', superAgent: true,
  }, null, 2)}\n`);
  spawnSync('git', ['-C', PROJ, 'init', '-q'], { encoding: 'utf-8' });
  mkdirSync(join(HOME, '.local', 'bin'), { recursive: true });
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, superStandin({ reports: REPORTS, cli: CLI, main: MAIN, child: CHILD }));
  chmodSync(bin, 0o755);
  const r = spawnSync(process.execPath, [CLI, 'vaults', 'add', VAULT, PROJ], { env: env(), encoding: 'utf-8' });
  if (r.status !== 0) throw new Error(`vaults add failed: ${r.stderr || r.stdout}`);
}

const superState = async (page) => (await pageFetch(page, VAULT, 'GET', '/super/state')).json;
let n = 0;
const shot = async (page, label) => {
  n += 1;
  await page.mouse.move(5, 5); await page.waitForTimeout(700);
  await page.screenshot({ path: join(OUT, `${TAG}-${n}.png`) });
  console.log(`  shot ${TAG}-${n}.png ${label}`);
};

/** What the panel shows: the selected tab's name and whether its body is Today's list. */
const panelNow = (page) => page.evaluate(() => {
  const panel = document.querySelector('[data-testid="super-page-panel"]');
  if (!panel) return null;
  const sel = panel.querySelector('[role=tab][aria-selected=true]');
  const today = panel.querySelector('.today-col');
  const tb = today?.getBoundingClientRect();
  const row = panel.querySelector('[data-testid="super-page-tabs"]');
  const t = panel.querySelector('[data-testid="super-page-tab-today"]');
  const rb = row?.getBoundingClientRect(); const tbx = t?.getBoundingClientRect();
  return {
    selected: sel ? (sel.getAttribute('data-testid') === 'super-page-tab-today' ? 'Today' : sel.getAttribute('title')) : null,
    todayBody: !!tb && tb.width > 0 && tb.height > 0,
    band: !!panel.querySelector('[data-testid="super-panel-tab-readonly"]'),
    todayTabSeen: !!rb && !!tbx && tbx.right > rb.left + 4 && tbx.left < rb.right,
    others: document.querySelector('.super-others-count')?.textContent ?? null,
  };
});

const agrees = (p, name) => !!p && (name === 'Today' ? p.selected === 'Today' && p.todayBody : (p.selected ?? '').startsWith(name.slice(0, 20)) && !p.todayBody && p.band);

async function run(base, pw) {
  const browser = await pw.chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  await markAnnouncementsSeen(context, base);
  const page = await context.newPage();
  const watch = watchPage(page, 'desk');
  await page.goto(`${base}/?vault=${VAULT}`, { waitUntil: 'domcontentloaded' });
  await applyTheme(page, 'dark');
  await page.waitForTimeout(2500);
  for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(100); }
  ok('main Super stage opens', await toMainStage(page));
  await sayOnStage(page, 'main', 'SEED');
  ok('fourteen children run', await until(page, async () => ((await superState(page))?.containers ?? []).filter((c) => c.kind === 'chat').length >= 14, 120000));
  // A full stage: the Super opens one more card, and the server folds the oldest live jobs into
  // its Running group to make room (live.ts foldLiveForRoom), as on the owner's stage.
  await page.waitForTimeout(3000);
  await sayOnStage(page, 'main', 'OPENREPORT');
  const chatOf = (st, brief) => st.containers.find((c) => c.kind === 'chat' && (st.children?.[c.ref]?.brief ?? c.title ?? '').startsWith(brief.slice(0, 16)));
  // The server's Running group of live jobs (MAX_FLOAT): A inside it, B on its own.
  const grouped = async () => { const s2 = await superState(page); const a = chatOf(s2, A); const b = chatOf(s2, B); return { s2, a, b, inA: !!a && (s2.groups ?? []).some((g) => g.cards.includes(a.id)), inB: !!b && (s2.groups ?? []).some((g) => g.cards.includes(b.id)) }; };
  ok('A sits in the Running group, B on its own', await until(page, async () => { const g = await grouped(); return g.inA && !g.inB; }, 60000), JSON.stringify((await grouped()).s2.groups));
  const st = (await grouped()).s2;
  console.log('   groups', JSON.stringify(st.groups.map((g) => ({ name: g.name, n: g.cards.length }))));
  const col = page.locator('[data-testid="super-page-panel"] .today-col');
  const jobRow = (text) => col.locator('[data-testid="today-job"]').filter({ hasText: text }).first();
  ok('the rows are on Today', await until(page, async () => (await jobRow(A.slice(0, 20)).count()) > 0 && (await jobRow(B).count()) > 0, 20000));

  console.log('── 1 the grouped child\'s row opens its tab');
  await jobRow(A.slice(0, 20)).locator('.today-job-btn').first().click();
  await page.waitForTimeout(1200);
  let p = await panelNow(page); console.log('   ', JSON.stringify(p));
  ok('1 tab selected and its chat shown (not Today)', agrees(p, A), JSON.stringify(p));
  console.log('   groups after open', JSON.stringify((await superState(page)).groups ?? []), 'view', JSON.stringify((await superState(page)).view));
  await shot(page, 'grouped job opened from its row');

  console.log('── 2 Today, then the job tab again');
  await page.locator('[data-testid="super-page-tab-today"]').click(); await page.waitForTimeout(800);
  p = await panelNow(page);
  ok('2 Today selected shows Today', agrees(p, 'Today'), JSON.stringify(p));
  await page.locator('[data-testid="super-page-tab"]').filter({ hasText: A.slice(0, 12) }).first().click(); await page.waitForTimeout(1000);
  p = await panelNow(page);
  ok('2 the job tab again shows its chat', agrees(p, A), JSON.stringify(p));

  console.log('── 3 the lone child\'s row');
  await page.locator('[data-testid="super-page-tab-today"]').click(); await page.waitForTimeout(800);
  const before3 = (await panelNow(page))?.others;
  await jobRow(B).locator('.today-job-btn').first().click(); await page.waitForTimeout(1200);
  p = await panelNow(page); console.log('   ', JSON.stringify(p));
  ok('3 its tab selected and its chat shown', agrees(p, B), JSON.stringify(p));
  ok('3 the Today tab stays in view in the row', p?.todayTabSeen, JSON.stringify(p));
  await shot(page, 'lone job opened from its row');

  console.log('── 4 the grouped child\'s tab again');
  await page.locator('[data-testid="super-page-tab"]').filter({ hasText: A.slice(0, 12) }).first().click(); await page.waitForTimeout(1200);
  p = await panelNow(page); console.log('   ', JSON.stringify(p), 'others before', before3);
  ok('4 its chat shows (not Today)', agrees(p, A), JSON.stringify(p));
  const st4 = await superState(page);
  ok('4 no card was closed', st4.containers.length === st.containers.length, `${st.containers.length} -> ${st4.containers.length}`);
  await shot(page, 'grouped job tab picked again');
  ok('no console errors', watch.errors.length === 0, watch.errors.slice(0, 6).join('\n'));
  await browser.close();
}

async function main() {
  let srv = null;
  try {
    setup();
    const pw = await import('playwright');
    const port = await freePort();
    srv = await startServer({ cli: CLI, cwd: PROJ, home: HOME, port, logFile: join(SCRATCH, 'server.log') });
    await run(`http://127.0.0.1:${port}`, pw);
  } catch (e) {
    ok('ran to the end', false, e?.stack ?? e);
    try { console.log(readFileSync(join(SCRATCH, 'server.log'), 'utf-8').slice(-2000)); } catch { /* none */ }
  } finally { srv?.kill(); rmSync(SCRATCH, { recursive: true, force: true }); }
  console.log(`\nscreenshots: ${OUT}`);
  process.exit(/ 0 failed/.test(summary()) ? 0 : 1);
}

main();
