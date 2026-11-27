#!/usr/bin/env node
/**
 * The green comet orb on the real dashboard (dist), with working jobs: the Today row, the Today
 * tab title and the chat's working pill, light and dark, 1280 wide: result-<n>.png.
 *
 *   npm run build && node scripts/verify/orb-green-shots.mjs [outDir]
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { applyTheme, cleanEnv, freePort, reporter, startServer, superStandin, toMainStage, until, watchPage, readNd } from './lib/super-scratch.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(tmpdir(), `dreamcontext-verify-orb-green-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const VAULT = 'lumen';
const PROJ = join(SCRATCH, VAULT);
const CLI = join(process.env.DIST_DIR || join(REPO, 'dist'), 'index.js');
const OUT = resolve(process.argv[2] || join(REPO, 'tmp', 'orb-green'));
const REPORTS = join(SCRATCH, 'reports.ndjson');
const env = () => cleanEnv(HOME);
const { ok, summary } = reporter();

const MAIN = `
  let seen = ''; try { seen = readFileSync(${JSON.stringify(REPORTS)}, 'utf-8'); } catch {}
  if (!/^SEED/.test(text.trim()) || seen.includes('"kind":"seed"')) return 'Tamam.';
  const d = (prompt) => cli('super', 'delegate', '--model', 'sonnet', '--prompt', prompt, '--note', prompt);
  const names = ['Bekleyen mesaj şeridi yazma alanıyla birleşiyor', 'Yükleniyor animasyonu orb ile yapılıyor', 'Waiting on you bayat satırlarla doluyor'];
  report({ kind: 'seed', r: names.map((n) => d(n).out.slice(0, 80)) });
  return 'Seeded.';
`;
const CHILD = `
  const id = 'toolu_' + Math.random().toString(36).slice(2);
  await sleep(500);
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
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 });
    await markAnnouncementsSeen(context, base);
    const page = await context.newPage();
    const watch = watchPage(page, 'orb');
    await page.goto(`${base}/?vault=${VAULT}`, { waitUntil: 'domcontentloaded' });
    await applyTheme(page, 'dark');
    await page.waitForTimeout(2500);
    for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(100); }
    ok('main Super opens', await toMainStage(page));
    const composer = page.locator('[data-testid="super-composer"] textarea, .chat-composer textarea, textarea').first();
    await composer.fill('SEED');
    await page.keyboard.press('Enter');
    ok('the seed ran', await until(page, async () => readNd(REPORTS).some((r) => r.kind === 'seed'), 60000));
    ok('the Today column is drawn', await until(page, async () => (await page.locator('.today-col').count()) > 0, 30000));
    await until(page, async () => (await page.locator('[data-testid="today-job"]').count()) >= 3, 60000);
    await page.waitForTimeout(2500);
    ok('3 working rows wear the orb', (await page.locator('.today-col [data-testid="today-job"] .dc-orb-strip').count()) === 3);

    const n = { v: 3 };
    const shot = async (name, loc) => {
      await page.mouse.move(5, 5);
      await page.waitForTimeout(400);
      const file = join(OUT, `result-${n.v}.png`);
      if (loc) await loc.screenshot({ path: file }); else await page.screenshot({ path: file });
      console.log(`  result-${n.v}.png ${name}`);
      n.v += 1;
    };
    for (const theme of ['light', 'dark']) {
      await applyTheme(page, theme);
      await page.waitForTimeout(700);
      await shot(`${theme}: whole screen, Today rows + title`);
      const tab = page.locator('[data-testid="super-page-tab-today"]').first();
      if (await tab.count()) await shot(`${theme}: Today tab title`, tab);
      await shot(`${theme}: Today column`, page.locator('.today-col'));
    }
    // Open a working job's chat: the working pill.
    await applyTheme(page, 'light');
    await page.locator('.today-col [data-testid="today-job"] .today-job-btn').first().click();
    const pillUp = await until(page, async () => (await page.locator('.chat-working .dc-orb-strip').count()) > 0, 30000);
    ok('the chat working pill wears the orb', pillUp);
    for (const theme of ['light', 'dark']) {
      await applyTheme(page, theme);
      await page.waitForTimeout(700);
      await shot(`${theme}: job chat with the working pill`);
      const pill = page.locator('.chat-working').first();
      if (await pill.count()) await shot(`${theme}: working pill`, pill);
    }
    const noise = (m) => /first-read|status of 403/.test(m);
    ok('no console errors', watch.errors.filter((m) => !noise(m)).length === 0 && watch.failed.filter((m) => !noise(m)).length === 0, [...watch.errors, ...watch.failed].join('\n'));
    await browser.close();
  } catch (e) { ok('ran to the end', false, e?.stack ?? e); }
  finally { srv?.kill(); rmSync(SCRATCH, { recursive: true, force: true }); }
  console.log(`\nscreenshots: ${OUT}`);
  process.exit(summary() ? 0 : 1);
}
main();
