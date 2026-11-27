#!/usr/bin/env node
/**
 * The held-message strip sits ON the composer, at the composer's width (owner 2026-11-26).
 * Super stage, one message held with ⌥⏎ while Claude works; at a wide pane and 390 px, both
 * themes: the strip's left/right edges equal the composer card's, and its bottom touches the card.
 *
 *   npm run build && node scripts/verify/bekleyen-serit.mjs [outDir] [tag]
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { applyTheme, cleanEnv, freePort, reporter, sayOnStage, stage, stageComposer, startServer, superStandin, toMainStage, until, watchPage } from './lib/super-scratch.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(tmpdir(), `dreamcontext-verify-bekleyen-serit-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const VAULT = 'acme-storefront';
const PROJ = join(SCRATCH, VAULT);
const CLI = join(REPO, 'dist', 'index.js');
const OUT = resolve(process.argv[2] || join(REPO, 'tmp', 'verify', 'bekleyen-serit'));
const TAG = process.argv[3] || 'sonra';
const { ok, summary } = reporter();

const MAIN = `
  const id = 'toolu_' + Math.random().toString(36).slice(2);
  out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: { command: 'dreamcontext tasks list', description: 'List tasks' } }] } });
  await sleep(200);
  out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'Tasks: 2', is_error: false }] } });
  return null;
`;

function setup() {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(PROJ, '_dream_context', 'state'), OUT]) mkdirSync(d, { recursive: true });
  writeFileSync(join(HOME, '.dreamcontext', 'agent-ui.json'), `${JSON.stringify({
    enabled: true, restoreTabs: true, defaultAgent: 'claude', autoTitle: false, hotkey: 'Ctrl+A', renderer: 'dom',
    chatView: true, screenMigrated: true, chatPermissionMode: 'auto', chatDefaultModel: '', chatDefaultEffort: '', lightMode: 'off', superAgent: true,
  }, null, 2)}\n`);
  spawnSync('git', ['-C', PROJ, 'init', '-q', '-b', 'main'], { encoding: 'utf-8' });
  mkdirSync(join(HOME, '.local', 'bin'), { recursive: true });
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, superStandin({ reports: join(SCRATCH, 'reports.ndjson'), cli: CLI, main: MAIN }));
  chmodSync(bin, 0o755);
  const r = spawnSync(process.execPath, [CLI, 'vaults', 'add', VAULT, PROJ], { env: cleanEnv(HOME), encoding: 'utf-8' });
  if (r.status !== 0) throw new Error(`vaults add failed: ${r.stderr || r.stdout}`);
}

async function run(base) {
  const pw = await import('playwright');
  const browser = await pw.chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await markAnnouncementsSeen(context, base);
  const page = await context.newPage();
  const watch = watchPage(page, 'desk');
  await page.goto(`${base}/?vault=${VAULT}`, { waitUntil: 'domcontentloaded' });
  await applyTheme(page, 'light');
  await page.waitForTimeout(2500);
  for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(100); }
  ok('main Super stage opens', await toMainStage(page));
  const s = stage(page, 'main');
  await sayOnStage(page, 'main', 'Görevlere bak');
  ok('Claude works', await until(page, async () => (await s.locator('.chat-cmp-send.is-stop').count()) === 1, 30000));
  const input = await stageComposer(page, 'main');
  await input.click();
  await input.fill('bu proje kuralları çok kötü çalışıyor bu bir kural değil ki??');
  await input.press('Alt+Enter');
  ok('one message held', await until(page, async () => (await s.locator('.chat-queue-row').count()) === 1, 8000));
  await page.waitForTimeout(500);

  for (const theme of ['light', 'dark']) {
    await applyTheme(page, theme);
    for (const [w, h] of [[2300, 1200], [1440, 900], [390, 844]]) {
      await page.setViewportSize({ width: w, height: h });
      await page.waitForTimeout(700);
      const m = await s.evaluate((root) => {
        const card = root.querySelector('.chat-cmp-card');
        const q = root.querySelector('.chat-queue');
        const rc = card?.getBoundingClientRect(); const rq = q?.getBoundingClientRect();
        return rc && rq ? { cl: Math.round(rc.left), cr: Math.round(rc.right), ql: Math.round(rq.left), qr: Math.round(rq.right), gap: Math.round(rc.top - rq.bottom), corner: getComputedStyle(card).borderTopLeftRadius, rule: getComputedStyle(card.closest('.chat-cmp')).borderTopColor } : null;
      });
      console.log(`   ${theme} ${w}`, JSON.stringify(m));
      ok(`${theme} ${w}: strip edges equal the composer card's`, !!m && Math.abs(m.cl - m.ql) <= 1 && Math.abs(m.cr - m.qr) <= 1);
      ok(`${theme} ${w}: strip touches the card (no gap)`, !!m && m.gap <= 1 && m.gap >= -1);
      ok(`${theme} ${w}: card top corners square, composer top rule hidden (one seam)`, !!m && m.corner === '0px' && /rgba\(0, 0, 0, 0\)|transparent/.test(m.rule), JSON.stringify(m));
      const card = s.locator('.chat-cmp-card').last();
      const box = await card.boundingBox();
      if (box) await page.screenshot({ path: join(OUT, `${TAG}-${theme}-${w}.png`), clip: { x: 0, y: Math.max(0, box.y - 190), width: w, height: Math.min(h, box.height + 200) } });
    }
  }
  ok('no console errors', watch.errors.length === 0, watch.errors.slice(0, 6).join('\n'));
  await browser.close();
}

async function main() {
  let srv = null;
  try {
    setup();
    const port = await freePort();
    srv = await startServer({ cli: CLI, cwd: PROJ, home: HOME, port, logFile: join(SCRATCH, 'server.log') });
    await run(`http://127.0.0.1:${port}`);
  } catch (e) { ok('ran to the end', false, e?.stack ?? e); }
  finally { srv?.kill(); rmSync(SCRATCH, { recursive: true, force: true }); }
  console.log(`\nscreenshots: ${OUT}`);
  process.exit(summary() ? 0 : 1);
}
main();
