#!/usr/bin/env node
/**
 * The Team row is a plain row: no dropdown chevron (it opens its own tab).
 *
 *   npm run build && dreamcontext builder heavy -- node scripts/verify/ekip-satiri-ok.mjs [outDir]
 *
 * Real dashboard from dist, scratch HOME, real Chromium, two members made with the CLI. Asserts the
 * drawer's Team row has no svg/chevron, still shows its label, and a press opens the Team window.
 * Shots: result-<n>.png (desktop 1440 and a 390 px drawer).
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { cleanEnv, freePort, reporter, startServer } from './lib/super-scratch.mjs';
import { openDrawer } from './lib/phone-shell.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(tmpdir(), `dreamcontext-verify-ekip-satiri-ok-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const VAULT = 'acme-storefront';
const PROJ = join(SCRATCH, VAULT);
const CLI = join(REPO, 'dist', 'index.js');
const OUT = resolve(process.argv[2] || join(REPO, 'tmp', 'verify', 'ekip-satiri-ok'));
const { ok, summary, result } = reporter();
const env = () => cleanEnv(HOME);
const dc = (...a) => spawnSync(process.execPath, [CLI, ...a], { cwd: PROJ, env: env(), encoding: 'utf-8', timeout: 120000 });

rmSync(SCRATCH, { recursive: true, force: true });
for (const d of [join(HOME, '.dreamcontext'), join(PROJ, '_dream_context', 'state'), OUT]) mkdirSync(d, { recursive: true });
writeFileSync(join(HOME, '.dreamcontext', 'agent-ui.json'), `${JSON.stringify({ enabled: true, restoreTabs: true, defaultAgent: 'claude', autoTitle: false, chatView: true, screenMigrated: true, superAgent: true }, null, 2)}\n`);
spawnSync('git', ['-C', PROJ, 'init', '-q']);
for (const r of [
  spawnSync(process.execPath, [CLI, 'vaults', 'add', VAULT, PROJ], { env: env(), encoding: 'utf-8' }),
  dc('agents', 'create', 'philip', '--title', 'Philip Ads', '--prompt', 'Runs the ads.'),
  dc('agents', 'create', 'pera', '--title', 'Pera', '--prompt', 'Studies prices.'),
  dc('agents', 'create', 'ada', '--scope', 'global', '--title', 'Ada', '--prompt', 'Watches budgets.'),
]) if (r.status !== 0) throw new Error(`setup: ${r.stderr || r.stdout}`);

const port = await freePort();
const srv = await startServer({ cli: CLI, cwd: PROJ, home: HOME, port, logFile: join(SCRATCH, 'server.log') });
const base = `http://127.0.0.1:${port}`;
const browser = await chromium.launch();
try {
  for (const [n, w, h] of [[1, 1440, 900], [2, 390, 844]]) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, colorScheme: 'dark' });
    await markAnnouncementsSeen(ctx, base);
    const page = await ctx.newPage();
    await page.goto(`${base}/?vault=${VAULT}`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2500);
    await openDrawer(page);
    const row = page.locator('[data-testid="drawer-team-row"]:visible').first();
    ok(`${w}: the Team row is there`, await row.waitFor({ timeout: 15000 }).then(() => true, () => false));
    const geo = await row.evaluate((el) => ({ svgs: el.querySelectorAll('svg').length, chev: el.querySelectorAll('.ns-team-chev').length, label: el.querySelector('.ns-team-label')?.textContent?.trim() }));
    ok(`${w}: no chevron or icon in the Team row`, geo.svgs === 0 && geo.chev === 0, JSON.stringify(geo));
    ok(`${w}: the label stays`, !!geo.label, geo.label);
    await page.mouse.move(5, 5);
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(OUT, `result-${n}.png`) });
    await row.click();
    ok(`${w}: a press opens the Team window`, await page.locator('[data-testid="manage-members-modal"]:visible').waitFor({ timeout: 15000 }).then(() => true, () => false));
    await ctx.close();
  }
} finally {
  await browser.close();
  srv.kill();
}
console.log(summary());
process.exit(result.fails.length ? 1 : 0);
