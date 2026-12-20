#!/usr/bin/env node
/**
 * The motion clock under load, alone (owner 8 Dec: "buradaki loading'ler kare atlıyor"). Bundles
 * dashboard/src/lib/motionClock.ts (or the file in CLOCK=<path>, e.g. an older version) into a
 * blank page with the app's two loading rings as they are drawn: 8 left-menu spinners
 * (StatusMark.css `.ns-mark-spin`, 0.9 s a turn) and 13 Today orbs (Orb.css `.dc-orb-strip`,
 * steps(18) 1.2 s). Then on every animation frame it reads how far each one moved:
 *
 *   spinner  one clock tick is a turn / (0.9 s x 15); a change past 1.5 ticks is a SKIP
 *   orb      one tick is +1 strip frame; anything else is a SKIP
 *
 * Idle, then under load: CPU throttled 4x and a 30-150 ms main-thread task every 150 ms (what nine
 * jobs streaming into the window do to the page). No build, no server.
 *
 *   node scripts/verify/halka-kare-clock.mjs [--json out.json]
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const CLOCK = resolve(process.env.CLOCK || join(REPO, 'dashboard', 'src', 'lib', 'motionClock.ts'));
const ACTIVITY = join(REPO, 'dashboard', 'src', 'lib', 'windowActivity.ts');
const SAMPLE_MS = Number(process.env.SAMPLE_MS || 10_000);
const jsonAt = process.argv.indexOf('--json');
const JSON_OUT = jsonAt > 0 ? resolve(process.argv[jsonAt + 1]) : null;

const CSS = `
body { background: #1e2029; margin: 0; padding: 20px; font: 13px sans-serif; color: #ccc; }
.ns-mark-spin { display: inline-block; width: 10px; height: 10px; margin: 6px; box-sizing: border-box;
  border: 1.5px solid #8a8f98; border-top-color: transparent; border-radius: 999px;
  animation: var(--dc-motion-status-name, ns-mark-spin) 0.9s linear infinite;
  animation-play-state: var(--dc-motion-play, running); }
@keyframes ns-mark-spin { to { transform: rotate(360deg); } }
.dc-orb { display: inline-block; width: 20px; height: 20px; overflow: hidden; margin: 4px; }
.dc-orb-strip { display: block; height: 20px; width: 360px;
  background: repeating-linear-gradient(90deg, #3c9 0 10px, #163 10px 20px);
  transform: translateX(0);
  animation: var(--dc-motion-status-name, dc-orb-walk) 1.2s steps(18) infinite;
  animation-play-state: var(--dc-motion-play, running); }
@keyframes dc-orb-walk { from { transform: translateX(0); } to { transform: translateX(-100%); } }
`;

const ENTRY = `
import { initMotionClock } from ${JSON.stringify(CLOCK)};
const root = document.getElementById('root');
for (let i = 0; i < 8; i++) { const s = document.createElement('span'); s.className = 'ns-mark-spin'; root.appendChild(s); }
root.appendChild(document.createElement('br'));
for (let i = 0; i < 13; i++) { const o = document.createElement('span'); o.className = 'dc-orb'; o.innerHTML = '<span class="dc-orb-strip"></span>'; root.appendChild(o); }
const visible = { visible: true, focused: true, hidden: false };
initMotionClock({ getActivity: () => visible, onActivity: () => () => {} });
window.__ready = true;
`;

/** Runs in the page: the same sampler as scripts/verify/halka-kare.mjs. */
function sampleInPage([ms, load]) {
  return new Promise((done) => {
    const last = new Map();
    const stats = { spin: { changes: 0, skips: 0, steps: {} }, orb: { changes: 0, skips: 0, steps: {} } };
    const gaps = [];
    let lastChangeAt = null;
    let stop = false;
    if (load) {
      const burn = () => { if (stop) return; const end = performance.now() + 30 + Math.random() * 120; while (performance.now() < end) { /* busy */ } setTimeout(burn, 150); };
      setTimeout(burn, 0);
    }
    const t0 = performance.now();
    const tick = () => {
      let any = false;
      for (const el of document.querySelectorAll('.ns-mark-spin, .dc-orb-strip')) {
        const a = el.getAnimations()[0];
        if (!a || a.currentTime == null) continue;
        const kind = el.classList.contains('dc-orb-strip') ? 'orb' : 'spin';
        const dur = Number(a.effect.getTiming().duration);
        const n = kind === 'orb' ? 18 : null;
        const pos = kind === 'orb' ? Math.floor(Number(a.currentTime) / (dur / n)) % n : ((Number(a.currentTime) % dur) / dur) * 360;
        const prev = last.get(el);
        last.set(el, pos);
        if (prev === undefined) continue;
        const s = stats[kind];
        if (kind === 'orb') {
          const d = (pos - prev + n) % n;
          if (d === 0) continue;
          s.changes++; s.steps[d] = (s.steps[d] || 0) + 1; if (d !== 1) s.skips++;
        } else {
          const d = (pos - prev + 360) % 360;
          if (d < 0.01) continue;
          const tickDeg = 360 / (dur / (1000 / 15));
          s.changes++;
          const k = Math.round((d / tickDeg) * 10) / 10;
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
        done({ load, stats, tickGapMs: { n: gaps.length, p50: q(0.5), p90: q(0.9), p99: q(0.99), max: Math.round(gaps.at(-1) ?? 0) } });
      }
    };
    requestAnimationFrame(tick);
  });
}

const pct = (s) => (s.changes ? `${((s.skips / s.changes) * 100).toFixed(1)} %` : 'n/a');

async function main() {
  const dir = mkdtempSync(join(tmpdir(), 'halka-kare-clock-'));
  try {
    const esbuild = await import('esbuild');
    // An older clock file lives outside the tree: its './windowActivity' is the tree's.
    const activity = { name: 'activity', setup(b) { b.onResolve({ filter: /\/windowActivity$/ }, () => ({ path: ACTIVITY })); } };
    const out = await esbuild.build({ stdin: { contents: ENTRY, resolveDir: join(REPO, 'dashboard', 'src'), loader: 'ts' }, bundle: true, write: false, format: 'iife', plugins: [activity], nodePaths: [join(REPO, 'dashboard', 'node_modules')], logLevel: 'error' });
    writeFileSync(join(dir, 'index.html'), `<!doctype html><html><head><style>${CSS}</style></head><body><div id="root"></div><script>${out.outputFiles[0].text.replace(/<\/script/g, '<\\/script')}</script></body></html>`);
    const pw = await import('playwright');
    const browser = await pw.chromium.launch();
    const page = await browser.newPage({ viewport: { width: 600, height: 200 } });
    await page.goto(pathToFileURL(join(dir, 'index.html')).href);
    await page.waitForFunction(() => window.__ready === true);
    await page.waitForTimeout(800);
    const cdp = await page.context().newCDPSession(page);
    const runs = {};
    runs.idle = await page.evaluate(sampleInPage, [SAMPLE_MS, false]);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    runs.load = await page.evaluate(sampleInPage, [SAMPLE_MS, true]);
    await browser.close();
    console.log(`clock: ${CLOCK.replace(REPO + '/', '')}`);
    for (const [k, r] of Object.entries(runs)) {
      console.log(`  ${k}: tick gap p50 ${r.tickGapMs.p50} p90 ${r.tickGapMs.p90} p99 ${r.tickGapMs.p99} max ${r.tickGapMs.max} ms`);
      for (const kind of ['spin', 'orb']) {
        const s = r.stats[kind];
        console.log(`    ${kind}: ${s.changes} changes, ${s.skips} skips (${pct(s)}); step size in ticks ${JSON.stringify(s.steps)}`);
      }
    }
    if (JSON_OUT) writeFileSync(JSON_OUT, `${JSON.stringify(runs, null, 2)}\n`);
    const skips = Object.values(runs).reduce((n, r) => n + r.stats.spin.skips + r.stats.orb.skips, 0);
    console.log(skips === 0 ? 'PASS: no ring skips a frame, idle or under load' : `FAIL: ${skips} skipped steps`);
    process.exitCode = skips === 0 ? 0 : 1;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
main();
