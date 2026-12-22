#!/usr/bin/env node
/**
 * Loading rings skip frames under load (owner 8 Dec: "buradaki loading'ler kare atlıyor"): the left
 * menu's working spinner (`.ns-mark-spin`, StatusMark) and the Today column's orbs (`.dc-orb-strip`).
 * Both are stepped by lib/motionClock.ts at 15 fps. This script measures, on every animation frame,
 * how far each indicator moved between two visible changes:
 *
 *   spinner  the angle step (a full turn / 15 is one tick); a step past 1.5 ticks is a SKIP
 *   orb      the strip frame step (+1 is one tick); anything but +1 is a SKIP
 *   restart  a NEW Animation on the same element (its CSS animation restarted); a remounted element
 *            is a new element and is not counted here
 *
 * Twice: idle, and under load (CPU throttled 4x plus 30-150 ms main-thread tasks, the shape of nine
 * jobs streaming into the window). Real dashboard server from dist (scratch HOME), stand-in `claude`
 * as the Super (held working) and 13 children that report a new step every 1-2 s.
 *
 *   npm run build && PHASE=before|after node scripts/verify/halka-kare.mjs [outDir]
 *
 * Writes <outDir>/<phase>-measure.json and, after, result-1.png (Today column) and result-2.png
 * (whole window, the left menu): the widths of the owner's ref-1.png and ref-2.png.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { applyTheme, cleanEnv, freePort, reporter, startServer, superStandin, toMainStage, until, watchPage, readNd } from './lib/super-scratch.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(tmpdir(), `dreamcontext-verify-halka-kare-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const VAULT = 'lumen';
const PROJ = join(SCRATCH, VAULT);
const CLI = join(process.env.DIST_DIR || join(REPO, 'dist'), 'index.js');
const OUT = resolve(process.argv[2] || join(REPO, 'tmp', 'super-prompts', 'halka-kare'));
const REPORTS = join(SCRATCH, 'reports.ndjson');
const PHASE = process.env.PHASE || 'after';
const SAMPLE_MS = Number(process.env.SAMPLE_MS || 10_000);
const env = () => cleanEnv(HOME);
const { ok, summary } = reporter();

const MAIN = `
  let seen = ''; try { seen = readFileSync(${JSON.stringify(REPORTS)}, 'utf-8'); } catch {}
  if (/^HOLD/.test(text.trim())) return null;
  if (!/^SEED/.test(text.trim()) || seen.includes('"kind":"seed"')) return 'Tamam.';
  const d = (prompt) => cli('super', 'delegate', '--model', 'sonnet', '--prompt', prompt, '--note', prompt);
  const names = ['Kesilen çocuk Super düşüyor', 'Telefon listesinde Super çocukları', 'Telefon AI Team yavaş', 'Telefon sohbet kaydır', 'Hafıza: ajanın kendi araması', 'İlk okuma kendiliğinden', 'Telefon App açılışı', 'Design tahtası Jakob', 'Bekleyen mesaj şeridi', 'App canlı linki', 'Model adları', 'Soru kartı hafif', 'Today paneli Later'];
  report({ kind: 'seed', r: names.map((n) => d(n).out.slice(0, 80)) });
  return 'Seeded.';
`;
// Each child keeps working and reports a new step every 1-2 s, as a real job streams.
const CHILD = `
  const words = ['Builder test…', 'Builder heavy…', 'Wait for test run result…', 'Wrote s7.sh', 'Whiteboard design…', 'Read the brief'];
  for (let i = 0; i < 400; i++) {
    const id = 'toolu_' + Math.random().toString(36).slice(2);
    const w = words[(i + Math.floor(Math.random() * 6)) % words.length];
    out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: { command: 'npm test', description: w } }] } });
    await sleep(1000 + Math.random() * 1000);
    out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } });
  }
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

/** Runs in the page: samples every spinner and orb on each animation frame for `ms`. */
function sampleInPage([ms, load]) {
  return new Promise((resolve) => {
    const SEL = '.ns-mark-spin, .dc-orb-strip';
    const kindOf = (el) => (el.classList.contains('dc-orb-strip') ? 'orb' : 'spin');
    const info = (a) => {
      const fx = a.effect;
      const dur = Number(fx.getTiming().duration);
      const n = Number((/steps\((\d+)/.exec(fx.getKeyframes()[0]?.easing ?? '') || [])[1]) || null;
      return { dur, n };
    };
    const last = new Map(); // element -> { anim, pos }
    const stats = { spin: { changes: 0, skips: 0, restarts: 0, steps: {} }, orb: { changes: 0, skips: 0, restarts: 0, steps: {} } };
    const gaps = [];
    let lastChangeAt = null;
    let stop = false;
    // The load: a main-thread task of 30-150 ms every 150 ms (React work of many streaming jobs).
    if (load) {
      const burn = () => { if (stop) return; const end = performance.now() + 30 + Math.random() * 120; while (performance.now() < end) { /* busy */ } setTimeout(burn, 150); };
      setTimeout(burn, 0);
    }
    const t0 = performance.now();
    const tick = () => {
      let any = false;
      for (const el of document.querySelectorAll(SEL)) {
        const a = el.getAnimations().find((x) => /spin|orb-walk/.test(String(x.animationName || '')));
        if (!a || a.currentTime == null) continue;
        const kind = kindOf(el);
        const { dur, n } = info(a);
        const pos = kind === 'orb' ? Math.floor(Number(a.currentTime) / (dur / n)) % n : ((Number(a.currentTime) % dur) / dur) * 360;
        const prev = last.get(el);
        last.set(el, { anim: a, pos });
        if (!prev) continue;
        const s = stats[kind];
        if (prev.anim !== a) { s.restarts++; continue; }
        if (kind === 'orb') {
          const d = (pos - prev.pos + n) % n;
          if (d === 0) continue;
          s.changes++; s.steps[d] = (s.steps[d] || 0) + 1; if (d !== 1) s.skips++;
        } else {
          const d = (pos - prev.pos + 360) % 360;
          if (d < 0.01) continue;
          s.changes++;
          const tickDeg = 360 / (dur / (1000 / 15));
          const k = Math.round(d / tickDeg * 10) / 10;
          s.steps[k] = (s.steps[k] || 0) + 1;
          if (d > tickDeg * 1.5) s.skips++;
        }
        any = true;
      }
      if (any) { const now = performance.now(); if (lastChangeAt !== null) gaps.push(now - lastChangeAt); lastChangeAt = now; }
      if (performance.now() - t0 < ms) requestAnimationFrame(tick);
      else {
        stop = true;
        gaps.sort((x, y) => x - y);
        const q = (p) => Math.round(gaps[Math.min(gaps.length - 1, Math.floor(gaps.length * p))] ?? 0);
        resolve({ ms, load, stats, tickGapMs: { n: gaps.length, p50: q(0.5), p90: q(0.9), p99: q(0.99), max: Math.round(gaps[gaps.length - 1] ?? 0) },
          spinners: document.querySelectorAll('.ns-mark-spin').length, orbs: document.querySelectorAll('.dc-orb-strip').length,
          held: window.__dcMotionClock?.heldAnimationCount?.() ?? null });
      }
    };
    requestAnimationFrame(tick);
  });
}

const pct = (s) => (s.changes ? `${((s.skips / s.changes) * 100).toFixed(1)} %` : 'n/a');

async function main() {
  let srv = null;
  try {
    setup();
    const port = await freePort();
    srv = await startServer({ cli: CLI, cwd: PROJ, home: HOME, port, logFile: join(SCRATCH, 'server.log') });
    const base = `http://127.0.0.1:${port}`;
    const pw = await import('playwright');
    const browser = await pw.chromium.launch();
    // 1190 x 773 css at 2x = 2380 x 1546, the owner's ref-2.png.
    const context = await browser.newContext({ viewport: { width: 1190, height: 773 }, deviceScaleFactor: 2 });
    await markAnnouncementsSeen(context, base);
    const page = await context.newPage();
    const watch = watchPage(page, 'halka');
    await page.goto(`${base}/?vault=${VAULT}`, { waitUntil: 'domcontentloaded' });
    await applyTheme(page, 'dark');
    await page.waitForTimeout(2500);
    for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(100); }
    ok('main Super opens', await toMainStage(page));
    const composer = page.locator('[data-testid="super-composer"] textarea, .chat-composer textarea, textarea').first();
    await composer.fill('SEED');
    await page.keyboard.press('Enter');
    ok('the seed ran', await until(page, async () => readNd(REPORTS).some((r) => r.kind === 'seed'), 60000));
    await page.waitForTimeout(1500);
    await composer.fill('HOLD');
    await page.keyboard.press('Enter');
    ok('13 working rows on Today', await until(page, async () => (await page.locator('[data-testid="today-job"]').count()) >= 13, 60000));
    ok('the left menu shows a working spinner', await until(page, async () => (await page.locator('.ns-mark-spin').count()) > 0, 30000));
    await page.waitForTimeout(3000);
    const cdp = await context.newCDPSession(page);
    const runs = {};
    runs.idle = await page.evaluate(sampleInPage, [SAMPLE_MS, false]);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    runs.load = await page.evaluate(sampleInPage, [SAMPLE_MS, true]);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    for (const [k, r] of Object.entries(runs)) {
      console.log(`  ${PHASE} ${k}: spinners ${r.spinners}, orbs ${r.orbs}, held ${r.held}; tick gap p50 ${r.tickGapMs.p50} p90 ${r.tickGapMs.p90} p99 ${r.tickGapMs.p99} max ${r.tickGapMs.max} ms`);
      for (const kind of ['spin', 'orb']) {
        const s = r.stats[kind];
        console.log(`    ${kind}: ${s.changes} changes, ${s.skips} skips (${pct(s)}), ${s.restarts} restarts; steps (ticks) ${JSON.stringify(s.steps)}`);
      }
    }
    writeFileSync(join(OUT, `${PHASE}-measure.json`), `${JSON.stringify(runs, null, 2)}\n`);
    if (PHASE === 'after') {
      for (const [k, r] of Object.entries(runs)) {
        ok(`${k}: the left menu spinner never jumps more than one tick`, r.stats.spin.changes > 0 && r.stats.spin.skips === 0, pct(r.stats.spin));
        ok(`${k}: the orbs never jump more than one frame`, r.stats.orb.changes > 0 && r.stats.orb.skips === 0, pct(r.stats.orb));
      }
      await page.mouse.move(5, 5);
      await page.waitForTimeout(500);
      const col = page.locator('.today-col');
      if (await col.count()) { await col.screenshot({ path: join(OUT, 'result-1.png') }); console.log('  shot result-1.png Today column'); }
      await page.screenshot({ path: join(OUT, 'result-2.png') });
      console.log('  shot result-2.png window, left menu');
    }
    const noise = (m) => /first-read|status of 403/.test(m);
    ok('no console errors', watch.errors.filter((m) => !noise(m)).length === 0 && watch.failed.filter((m) => !noise(m)).length === 0, [...watch.errors, ...watch.failed].join('\n'));
    await browser.close();
  } catch (e) { ok('ran to the end', false, e?.stack ?? e); }
  finally { srv?.kill(); rmSync(SCRATCH, { recursive: true, force: true }); }
  console.log(`\nout: ${OUT}`);
  process.exit(summary().includes(' 0 failed') ? 0 : 1);
}
main();
