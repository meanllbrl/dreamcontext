#!/usr/bin/env node
/**
 * AC3 (task: yükleniyor animasyonu orb): no visible jump at either loop seam. Records a 20 s clip
 * of each orb state (searching, breathing) on the REAL clock path: the built app is loaded, its
 * motion clock runs, and an orb mounted into the page is held and stepped by that clock like any
 * other (lib/motionClock.ts, frame-locked `dc-orb-walk*`). The orb is drawn 8x (CSS zoom) on the
 * app's own surface so a jump would be plain to see.
 *
 *   dreamcontext builder heavy -- 'node scripts/verify/orb-seam-clip.mjs tmp/verify/orb-seam'
 *
 * Writes, per state and theme: <out>/orb-<state>-<theme>.webm (20 s, real time),
 * <out>/orb-<state>-<theme>-2x.mp4 (the same at 2x, 10 s) and a contact sheet of the frames
 * around each seam the clip crossed (<out>/orb-<state>-<theme>-seam.png, frames N-3 .. 2, in
 * in order). PASS: the clip crossed the seam, the walk stayed held by the clock, and every
 * frame change seen was exactly +1 (no skip, no double step) across the seam. Read the sheets.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { openApp } from './lib/app.mjs';

const OUT = resolve(process.argv[2] ?? 'tmp/verify/orb-seam');
mkdirSync(OUT, { recursive: true });
const CLIP_MS = 20_000;
const ZOOM = 8;

const app = await openApp({ suite: 'orb-seam-clip', build: true });
const fails = [];
const ok = (label, cond, detail) => {
  if (cond) console.log(`  ✓ ${label}`);
  else { fails.push(label); console.log(`  ✗ ${label}${detail ? `\n      ${detail}` : ''}`); }
};

const browser = await chromium.launch();
try {
  for (const theme of ['light', 'dark']) {
    for (const state of ['searching', 'breathing']) {
      const tag = `${state}-${theme}`;
      const vdir = join(OUT, `raw-${tag}`);
      rmSync(vdir, { recursive: true, force: true });
      const size = { width: 360, height: 240 };
      const context = await browser.newContext({ viewport: size, colorScheme: theme, recordVideo: { dir: vdir, size } });
      const page = await context.newPage();
      await page.goto(`${app.base}/?vault=proj`, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => !!window.__dcMotionClock, null, { timeout: 20_000 });
      await page.evaluate(([st, zoom, th]) => {
        document.documentElement.setAttribute('data-theme', th);
        const stage = document.createElement('div');
        stage.id = 'orb-seam-stage';
        stage.style.cssText = 'position:fixed;inset:0;z-index:2147483647;display:grid;place-items:center;background:var(--color-bg, Canvas)';
        const holder = document.createElement('span');
        holder.style.cssText = `zoom:${zoom};display:inline-flex`;
        holder.innerHTML = `<span class="dc-orb" aria-hidden="true"><span class="dc-orb-strip dc-orb-strip--${st}"></span></span>`;
        stage.appendChild(holder);
        document.body.appendChild(stage);
      }, [state, ZOOM, theme]);
      await page.waitForTimeout(400); // the clock holds a new walk after its rehold (50 ms + a frame)
      // Sample the walk on every animation frame for the whole clip, from inside the page.
      const r = await page.evaluate(([ms]) => new Promise((done) => {
        const find = () => document.querySelector('#orb-seam-stage .dc-orb-strip')?.getAnimations()
          .find((a) => String(a.animationName || '').startsWith('dc-orb-walk'));
        const t0 = performance.now();
        const frames = [];
        const tick = () => {
          const a = find();
          if (a && a.currentTime != null) {
            const easing = a.effect.getKeyframes()[0]?.easing ?? '';
            const n = Number((/steps\((\d+)/.exec(easing) || [])[1]);
            const stepMs = Number(a.effect.getTiming().duration) / n;
            frames.push({ t: performance.now() - t0, f: Math.floor(Number(a.currentTime) / stepMs) % n, n, play: a.playState });
          }
          if (performance.now() - t0 < ms) requestAnimationFrame(tick);
          else done({ frames, held: window.__dcMotionClock?.heldAnimationCount?.() ?? null });
        };
        requestAnimationFrame(tick);
      }), [CLIP_MS]);
      const video = page.video();
      await context.close();
      const raw = await video.path();
      const webm = join(OUT, `orb-${tag}.webm`);
      renameSync(raw, webm);
      rmSync(vdir, { recursive: true, force: true });

      const n = r.frames[0]?.n ?? 0;
      const changes = [];
      const seams = [];
      for (let i = 1; i < r.frames.length; i++) {
        const d = (r.frames[i].f - r.frames[i - 1].f + n) % n;
        if (d !== 0) changes.push({ d, from: r.frames[i - 1].f, to: r.frames[i].f, t: r.frames[i].t });
        if (r.frames[i].f < r.frames[i - 1].f) seams.push(r.frames[i].t);
      }
      const atSeam = changes.filter((c) => c.to <= 2 || c.from >= n - 3);
      ok(`${tag}: held by the motion clock and paused for the display link`, (r.held ?? 0) > 0 && r.frames.every((s) => s.play === 'paused'), `held ${r.held}`);
      ok(`${tag}: the clip crossed the loop seam (N = ${n})`, seams.length > 0, `seams at ${seams.map((t) => (t / 1000).toFixed(2)).join(', ')} s`);
      ok(`${tag}: every frame change around the seam is exactly +1`, atSeam.length > 0 && atSeam.every((c) => c.d === 1), JSON.stringify(atSeam.filter((c) => c.d !== 1).slice(0, 6)));
      const plus = changes.filter((c) => c.d === 1).length;
      console.log(`    ${tag}: ${plus}/${changes.length} changes +1, seams at ${seams.map((t) => (t / 1000).toFixed(2)).join(', ')} s (page time; the clip starts ~1 s earlier, at page load)`);

      // 2x copy and the seam contact sheet (frames from the clip around the first seam).
      const x2 = join(OUT, `orb-${tag}-2x.mp4`);
      spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', webm, '-filter:v', 'setpts=0.5*PTS', '-an', '-pix_fmt', 'yuv420p', x2]);
      const dur = Number(spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', webm], { encoding: 'utf-8' }).stdout.trim());
      const lastSeam = seams[seams.length - 1];
      if (lastSeam !== undefined && Number.isFinite(dur)) {
        // the video runs longer than the sampling (load + mount first): align their ends.
        const at = Math.max(0, dur - (CLIP_MS - lastSeam) / 1000);
        const sheet = join(OUT, `orb-${tag}-seam.png`);
        spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-ss', String(Math.max(0, at - 0.3)), '-t', '0.6', '-i', webm,
          '-vf', 'fps=15,crop=200:200:80:20,tile=9x1', '-frames:v', '1', sheet]);
        console.log(`    sheet: ${sheet} (around ${at.toFixed(2)} s of the clip)`);
      }
      console.log(`    clip: ${webm}  2x: ${x2}`);
    }
  }
} finally {
  await browser.close();
}
const code = await app.finish();
console.log(`\n${fails.length === 0 ? '✅' : '❌'} ${fails.length} failed`);
process.exit(fails.length || code ? 1 : 0);
