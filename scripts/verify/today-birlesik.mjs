#!/usr/bin/env node
/**
 * Today column, option A (owner 25 Nov): an agenda line that names a running job and the job are
 * ONE row. One agent: the live state is the grey line under the line's words. Two agents on one
 * task: "2 agents" and each agent on its own indented row. A job no line names keeps its own row.
 * Sections stay (Waiting on you, Working, Up next, Done today).
 *
 *   npm run build && node scripts/verify/today-birlesik.mjs [outDir]
 *
 * Real dashboard server from dist (scratch HOME), stand-in `claude` as the Super and its children
 * (they stay running with one step in hand). Screenshots 1440 dark+light, 390 dark: result-<n>.png.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { applyTheme, cleanEnv, freePort, reporter, startServer, superStandin, toMainStage, until, watchPage, readNd } from './lib/super-scratch.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(tmpdir(), `dreamcontext-verify-today-birlesik-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const VAULT = 'lumen';
const PROJ = join(SCRATCH, VAULT);
const CLI = join(REPO, 'dist', 'index.js');
const OUT = resolve(process.argv[2] || join(REPO, 'tmp', 'super-prompts', 'yon2-birlesik'));
const REPORTS = join(SCRATCH, 'reports.ndjson');
const env = () => cleanEnv(HOME);
const { ok, summary } = reporter();

const MAIN = `
  let seen = ''; try { seen = readFileSync(${JSON.stringify(REPORTS)}, 'utf-8'); } catch {}
  if (!/^SEED/.test(text.trim()) || seen.includes('"kind":"seed"')) return 'Tamam.';
  const d = (prompt, note, task) => cli('super', 'delegate', '--model', 'sonnet', '--prompt', prompt, ...(note ? ['--note', note] : []), ...(task ? ['--task', task] : []));
  report({ kind: 'seed', r: [
    d('Ödeme ekranına kupon alanı', 'Ödeme ekranına kupon alanı'),
    d('Deneme sınırı', 'Giriş güvenliği: deneme sınırı ve kilit', 'giris-guvenligi'),
    d('Kilit e-postası', null, 'giris-guvenligi'),
    d('Fatura PDF alt bilgisi', null),
  ].map((x) => x.out.slice(0, 200)) });
  cli('super', 'note', 'add', 'waiting', 'Fiş para birimi ayarı: eski fişler hangi para birimiyle gösterilsin?');
  cli('super', 'note', 'add', 'now', 'CSV dışa aktarma');
  cli('super', 'note', 'add', 'now', 'Satıcıya göre arama');
  cli('super', 'note', 'add', 'done', 'Bütçe uyarı metinleri');
  return 'Seeded.';
`;
const CHILD = `
  const id = 'toolu_' + Math.random().toString(36).slice(2);
  await sleep(500);
  out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: { command: 'npm test', description: 'Running a command… npm test 41/58' } }] } });
  return null;
`;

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
  writeFileSync(bin, superStandin({ reports: REPORTS, cli: CLI, main: MAIN, child: CHILD }));
  chmodSync(bin, 0o755);
  const r = spawnSync(process.execPath, [CLI, 'vaults', 'add', VAULT, PROJ], { env: env(), encoding: 'utf-8' });
  if (r.status !== 0) throw new Error(`vaults add failed: ${r.stderr || r.stdout}`);
  const t = spawnSync(process.execPath, [CLI, 'tasks', 'create', 'giris-guvenligi', '--why', 'Giriş güvenliği'], { env: env(), cwd: PROJ, encoding: 'utf-8' });
  if (t.status !== 0) console.log('tasks create:', (t.stderr || t.stdout).slice(0, 300));
}

async function shot(page, n, label) {
  await page.mouse.move(5, 5);
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(OUT, `result-${n}.png`) });
  console.log(`  shot result-${n}.png ${label}`);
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
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await markAnnouncementsSeen(context, base);
    const page = await context.newPage();
    const watch = watchPage(page, 'today');
    await page.goto(`${base}/?vault=${VAULT}`, { waitUntil: 'domcontentloaded' });
    await applyTheme(page, 'dark');
    await page.waitForTimeout(2500);
    for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(100); }
    ok('main Super opens', await toMainStage(page));
    // Seed: one turn to the stand-in Super.
    const composer = page.locator('[data-testid="super-composer"] textarea, .chat-composer textarea, textarea').first();
    await composer.fill('SEED');
    await page.keyboard.press('Enter');
    ok('the seed ran', await until(page, async () => readNd(REPORTS).some((r) => r.kind === 'seed'), 60000), JSON.stringify(readNd(REPORTS).filter((r) => r.kind === 'seed')));
    console.log(JSON.stringify(readNd(REPORTS).filter((r) => r.kind === 'seed')).slice(0, 800));
    ok('the Today column is drawn', await until(page, async () => (await page.locator('.today-col').count()) > 0, 30000));
    await until(page, async () => (await page.locator('[data-testid="today-job"], [data-testid="today-work"]').count()) >= 3, 45000);
    await page.waitForTimeout(2500);
    const col = page.locator('.today-col');
    const rows = await col.locator('[data-testid="today-job"], [data-testid="today-work"]').allInnerTexts();
    console.log('  working rows:', JSON.stringify(rows));
    ok('the coupon line and its agent are ONE row', rows.filter((r) => r.includes('kupon')).length === 1, JSON.stringify(rows));
    ok('two agents on one task: one "2 agents" row', (await col.locator('[data-testid="today-work"]').count()) === 1 && (await col.locator('[data-testid="today-agent"]').count()) === 2);
    ok('the unbound agent keeps its own row', rows.some((r) => r.includes('Fatura')));
    ok('no title appears twice', await col.evaluate((el) => { const n = [...el.querySelectorAll('.today-name, .super-agenda-name')].map((x) => x.textContent.trim()); return new Set(n).size === n.length; }));
    for (const k of ['waiting', 'working', 'super', 'done']) ok(`section ${k} is there`, (await col.locator(`[data-section="${k}"]`).count()) === 1);
    await shot(page, 1, '1440 dark');
    await applyTheme(page, 'light');
    await page.waitForTimeout(600);
    await shot(page, 2, '1440 light');
    await applyTheme(page, 'dark');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(1000);
    const sw = page.locator('.super-page-switch button').filter({ hasText: /Today|Bugün/ });
    if (await sw.count()) await sw.first().click();
    await page.waitForTimeout(800);
    await shot(page, 3, '390 dark');
    // /api/super/first-read answers 403 in a scratch HOME (child-eco-ring.mjs filters it too).
    const noise = (m) => /first-read|status of 403/.test(m);
    ok('no console errors', watch.errors.filter((m) => !noise(m)).length === 0 && watch.failed.filter((m) => !noise(m)).length === 0, [...watch.errors, ...watch.failed].join('\n'));
    await browser.close();
  } catch (e) { ok('ran to the end', false, e?.stack ?? e); }
  finally { srv?.kill(); rmSync(SCRATCH, { recursive: true, force: true }); }
  console.log(`\nscreenshots: ${OUT}`);
  { const s = summary(); console.log(`\n${s}`); process.exit(/ 0 failed$/.test(s) ? 0 : 1); };
}
main();
