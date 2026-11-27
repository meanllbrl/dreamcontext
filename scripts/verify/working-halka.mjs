#!/usr/bin/env node
/**
 * Today column, option A (owner 25 Nov): an agenda line that names a running job and the job are
 * ONE row. One agent: the live state is the grey line under the line's words. Two agents on one
 * task: "2 agents" and each agent on its own indented row. A job no line names keeps its own row.
 * Sections stay (Waiting on you, Working, Up next, Done today).
 *
 *   npm run build && node scripts/verify/working-halka.mjs [outDir]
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
const SCRATCH = join(tmpdir(), `dreamcontext-verify-working-halka-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const VAULT = 'lumen';
const PROJ = join(SCRATCH, VAULT);
const CLI = join(process.env.DIST_DIR || join(REPO, 'dist'), 'index.js');
const OUT = resolve(process.argv[2] || join(REPO, 'tmp', 'super-prompts', 'working-halka'));
const REPORTS = join(SCRATCH, 'reports.ndjson');
const env = () => cleanEnv(HOME);
const { ok, summary } = reporter();

const MAIN = `
  let seen = ''; try { seen = readFileSync(${JSON.stringify(REPORTS)}, 'utf-8'); } catch {}
  if (!/^SEED/.test(text.trim()) || seen.includes('"kind":"seed"')) return 'Tamam.';
  const d = (prompt) => cli('super', 'delegate', '--model', 'sonnet', '--prompt', prompt, '--note', prompt);
  const names = ['Hızlı yoldaki iş tarayıcı adımını sahibe atıyor', 'Bekleyen mesaj şeridi yazma alanıyla birleşiyor', 'App canlı linki gerçekten yalnız görüntüleme', 'Sohbette olmayan izin satırı', 'Çentik: kamera bandı bildirimin kendisi', 'Tahtada ajanla çalışma: yerinde açılan sohbet', 'Yükleniyor animasyonu orb ile yapılıyor', 'Super cevaplarının solundaki şerit', 'Model adları ve sürümleri uygulamada', 'Waiting on you bayat satırlarla doluyor', 'AI Team alt ekranları, Ekip penceresi', 'Soru kartı (A, hafif kart) yapılıyor', 'Today paneli: Later, üye işleri'];
  report({ kind: 'seed', r: names.map((n) => d(n).out.slice(0, 80)) });
  return 'Seeded.';
`;
// Eleven of thirteen keep a to-do list (a partial ring before the fix); two do not (the spinning arc).
const CHILD = `
  const id = 'toolu_' + Math.random().toString(36).slice(2);
  await sleep(500);
  const todo = /Hızlı|Bekleyen/.test(text || '') ? null : [{ content: 'one', activeForm: 'One', status: 'completed' }, { content: 'two', activeForm: 'Builder test…', status: 'in_progress' }, { content: 'three', activeForm: 'Three', status: 'pending' }];
  if (todo) out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: id + 't', name: 'TodoWrite', input: { todos: todo } }] } });
  out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: { command: 'npm test', description: 'Builder test…' } }] } });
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
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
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
    await until(page, async () => (await page.locator('[data-testid="today-job"]').count()) >= 13, 60000);
    await page.waitForTimeout(2500);
    const col = page.locator('.today-col');
    const n = await col.locator('[data-testid="today-job"]').count();
    console.log('  working rows:', n);
    ok('13 working rows', n === 13);
    const marks = await col.locator('[data-testid="today-job"] .today-mark').evaluateAll((els) => els.map((e) => (e.querySelector('.dc-orb-strip--breathing') ? 'orb' : e.querySelector('.today-ring') ? 'ring' : 'other')));
    console.log('  marks:', marks.join(','));
    if (process.env.PHASE === 'after') ok('every working row wears the orb', marks.every((m) => m === 'orb'), marks.join(','));
    const ws = await col.locator('.today-job-btn').first().boundingBox();
    const colBox = await col.boundingBox();
    console.log('  column css width', colBox?.width, 'height', colBox?.height);
    // Motion cost with 13 live rows: endless animations inside the column, by name, and how often
    // a clock-held one moves (lib/motionClock.ts steps them; WindowServer itself needs a headed run).
    const motion = await page.evaluate(async () => {
      const col = document.querySelector('.today-col');
      const live = () => document.getAnimations().filter((a) => col.contains(a.effect?.target));
      const names = {};
      for (const a of live()) { const n = a.animationName || a.constructor.name; names[n] = (names[n] || 0) + 1; }
      const one = live().find((a) => (a.animationName || '').startsWith('dc-orb-walk'));
      let moves = 0, last = one?.currentTime;
      const end = performance.now() + 3000;
      while (performance.now() < end) { await new Promise((r) => requestAnimationFrame(r)); if (one && one.currentTime !== last) { moves++; last = one.currentTime; } }
      return { running: live().length, states: [...new Set(live().map((a) => a.playState))], focus: document.hasFocus(), vis: document.visibilityState, names, orbMovesPerSec: moves / 3 };
    });
    console.log('  MOTION', process.env.PHASE || 'after', JSON.stringify(motion));
    const tag = process.env.PHASE || 'after';
    const grab = async (theme) => { await applyTheme(page, theme); await page.waitForTimeout(700); await col.screenshot({ path: join(OUT, `${tag}-${theme}.png`) }); console.log(`  shot ${tag}-${theme}.png`); };
    await grab('dark');
    await grab('light');
    // /api/super/first-read answers 403 in a scratch HOME (child-eco-ring.mjs filters it too).
    const noise = (m) => /first-read|status of 403/.test(m);
    ok('no console errors', watch.errors.filter((m) => !noise(m)).length === 0 && watch.failed.filter((m) => !noise(m)).length === 0, [...watch.errors, ...watch.failed].join('\n'));
    await browser.close();
  } catch (e) { ok('ran to the end', false, e?.stack ?? e); }
  finally { srv?.kill(); rmSync(SCRATCH, { recursive: true, force: true }); }
  console.log(`\nscreenshots: ${OUT}`);
  process.exit(summary() ? 0 : 1);
}
main();
