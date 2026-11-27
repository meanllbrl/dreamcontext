#!/usr/bin/env node
/**
 * AC3 (task: yükleniyor animasyonu orb): no visible jump at either loop seam. Records a 20 s clip
 * of each orb state (searching, breathing) on the REAL clock path: the built app is loaded, its
 * motion clock runs, and an orb mounted into the page is held and stepped by that clock like any
 * other (lib/motionClock.ts, frame-locked `dc-orb-walk*`). The orb is drawn at its in-app size
 * (20 CSS px, device scale 2, as on a Retina Mac) so its strip layer is the one the app has: an 8x
 * CSS zoom made a 11 000-40 000 px layer the browser re-recorded as it moved, which froze the
 * PICTURE in the clip while the clock kept stepping (review r2). ORB_SEAM_ZOOM=n overrides.
 *
 *   dreamcontext builder heavy -- 'node scripts/verify/orb-seam-clip.mjs tmp/verify/orb-seam'
 *
 * Writes, per state and theme: <out>/orb-<state>-<theme>.webm (20 s, real time),
 * <out>/orb-<state>-<theme>-2x.mp4 (the same at 2x, 10 s, the orb scaled up 6x, nearest) and a
 * contact sheet of the 9 clip frames around the last seam (<out>/orb-<state>-<theme>-seam.png).
 *
 * PASS, per clip:
 *   clock    the walk stayed held by the clock, crossed the seam, every frame change +1;
 *   picture  measured on the clip's own pixels (the orb's crop, frame to frame): no run of 3 or
 *            more unchanged clip frames (the clip is 25 fps and the walk 15, so a held frame
 *            shows 1 or 2 clip frames: 3 is a frame the screen missed), and the change across
 *            each seam no larger than the largest change inside the loop;
 *   files    ffmpeg wrote the 2x clip and the sheet.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { openApp } from './lib/app.mjs';

const OUT = resolve(process.argv[2] ?? 'tmp/verify/orb-seam');
mkdirSync(OUT, { recursive: true });
const CLIP_MS = 20_000;
const ZOOM = Number(process.env.ORB_SEAM_ZOOM ?? 1);
const DPR = 2;
const VIEW = { width: 120, height: 80 };
const VIDEO = { width: VIEW.width * DPR, height: VIEW.height * DPR };
const ORB_PX = 20 * ZOOM * DPR; // the orb's side in clip pixels
const CROP = { w: ORB_PX, h: ORB_PX, x: (VIDEO.width - ORB_PX) / 2, y: (VIDEO.height - ORB_PX) / 2 };
const STILL = 0.25; // mean absolute grey change below this = an unchanged clip frame

const app = await openApp({ suite: 'orb-seam-clip', build: true });
const fails = [];
const ok = (label, cond, detail) => {
  if (cond) console.log(`  ✓ ${label}`);
  else { fails.push(label); console.log(`  ✗ ${label}${detail ? `\n      ${detail}` : ''}`); }
};

/** Frame-to-frame mean absolute grey change of the orb's crop, one value per clip frame (from the 2nd). */
function pixelChanges(webm) {
  const r = spawnSync('ffmpeg', ['-loglevel', 'error', '-i', webm, '-vf', `crop=${CROP.w}:${CROP.h}:${CROP.x}:${CROP.y},format=gray`, '-f', 'rawvideo', '-'],
    { maxBuffer: 1 << 28 });
  if (r.status !== 0) return { error: String(r.stderr).slice(0, 300) };
  const size = CROP.w * CROP.h;
  const n = Math.floor(r.stdout.length / size);
  const diffs = [];
  for (let i = 1; i < n; i++) {
    let s = 0;
    for (let p = 0; p < size; p++) s += Math.abs(r.stdout[i * size + p] - r.stdout[(i - 1) * size + p]);
    diffs.push(s / size);
  }
  return { frames: n, diffs };
}

const browser = await chromium.launch();
try {
  for (const theme of ['light', 'dark']) {
    for (const state of ['searching', 'breathing']) {
      const tag = `${state}-${theme}`;
      const vdir = join(OUT, `raw-${tag}`);
      rmSync(vdir, { recursive: true, force: true });
      const context = await browser.newContext({ viewport: VIEW, deviceScaleFactor: DPR, colorScheme: theme, recordVideo: { dir: vdir, size: VIDEO } });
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
      const webm = join(OUT, `orb-${tag}.webm`);
      renameSync(await video.path(), webm);
      rmSync(vdir, { recursive: true, force: true });

      // The clock: held, crossed the seam, one frame per change.
      const n = r.frames[0]?.n ?? 0;
      const changes = [];
      const seams = [];
      for (let i = 1; i < r.frames.length; i++) {
        const d = (r.frames[i].f - r.frames[i - 1].f + n) % n;
        if (d !== 0) changes.push({ d, from: r.frames[i - 1].f, to: r.frames[i].f, t: r.frames[i].t });
        if (r.frames[i].f < r.frames[i - 1].f) seams.push(r.frames[i].t);
      }
      const plus = changes.filter((c) => c.d === 1).length;
      ok(`${tag}: held by the motion clock and paused for the display link`, (r.held ?? 0) > 0 && r.frames.every((s) => s.play === 'paused'), `held ${r.held}`);
      ok(`${tag}: the clip crossed the loop seam (N = ${n})`, seams.length > 0, `seams at ${seams.map((t) => (t / 1000).toFixed(2)).join(', ')} s`);
      ok(`${tag}: every frame change of the clock is exactly +1`, changes.length > 0 && plus === changes.length, `${plus}/${changes.length}`);

      // The picture: the clip's own pixels.
      const dur = Number(spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', webm], { encoding: 'utf-8' }).stdout.trim());
      const px = pixelChanges(webm);
      if (px.error || !Number.isFinite(dur)) { ok(`${tag}: the clip's pixels could be read`, false, px.error ?? `duration ${dur}`); continue; }
      const fps = px.frames / dur;
      // The sampling ran over the clip's last CLIP_MS (load and mount come first): page t -> clip s.
      const toClip = (t) => dur - (CLIP_MS - t) / 1000;
      const from = Math.ceil((dur - CLIP_MS / 1000 + 0.2) * fps); // only clip frames while the orb was up and held
      const runs = [];
      let run = 0;
      for (let i = from; i < px.diffs.length; i++) {
        if (px.diffs[i] < STILL) run += 1;
        else { if (run >= 2) runs.push({ at: +((i - run) / fps).toFixed(2), frames: run + 1 }); run = 0; }
      }
      if (run >= 2) runs.push({ at: +((px.diffs.length - run) / fps).toFixed(2), frames: run + 1 });
      const inLoop = [];
      const atSeam = [];
      const seamClip = seams.map(toClip);
      for (let i = from; i < px.diffs.length; i++) {
        const t = (i + 1) / fps;
        (seamClip.some((s) => Math.abs(t - s) <= 0.1) ? atSeam : inLoop).push(px.diffs[i]);
      }
      const maxIn = Math.max(...inLoop);
      const maxSeam = atSeam.length ? Math.max(...atSeam) : 0;
      const sorted = [...inLoop].sort((a, b) => a - b);
      ok(`${tag}: the picture never stands still for 3 or more clip frames (${fps.toFixed(1)} fps)`, runs.length === 0,
        `runs of unchanged frames: ${JSON.stringify(runs.slice(0, 10))}`);
      ok(`${tag}: the change across each seam is no larger than inside the loop`, atSeam.length > 0 && maxSeam <= maxIn,
        `seam max ${maxSeam.toFixed(2)}, loop max ${maxIn.toFixed(2)}, loop median ${sorted[Math.floor(sorted.length / 2)].toFixed(2)}`);
      console.log(`    ${tag}: clock ${plus}/${changes.length} +1, seams at clip ${seamClip.map((s) => s.toFixed(2)).join(', ')} s; picture: ${px.frames} frames, seam change max ${maxSeam.toFixed(2)} vs loop max ${maxIn.toFixed(2)}`);

      // The 2x copy and the seam sheet, the orb scaled up (nearest) so it can be seen.
      const up = `crop=${CROP.w}:${CROP.h}:${CROP.x}:${CROP.y},scale=${CROP.w * 6}:${CROP.h * 6}:flags=neighbor`;
      const x2 = join(OUT, `orb-${tag}-2x.mp4`);
      const sheet = join(OUT, `orb-${tag}-seam.png`);
      rmSync(x2, { force: true });
      rmSync(sheet, { force: true });
      const a = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', webm, '-filter:v', `${up},setpts=0.5*PTS`, '-an', '-pix_fmt', 'yuv420p', x2], { encoding: 'utf-8' });
      const last = seamClip[seamClip.length - 1] ?? dur / 2;
      const b = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-ss', String(Math.max(0, last - 0.2)), '-t', '0.4', '-i', webm,
        '-vf', `${up},tile=9x1`, '-frames:v', '1', sheet], { encoding: 'utf-8' });
      ok(`${tag}: ffmpeg wrote the 2x clip and the seam sheet`, a.status === 0 && b.status === 0 && existsSync(x2) && existsSync(sheet),
        `${a.stderr || ''}${b.stderr || ''}`.slice(0, 300));
      console.log(`    clip: ${webm}\n    2x:   ${x2}\n    sheet (around clip ${last.toFixed(2)} s): ${sheet}`);
    }
  }
} finally {
  await browser.close();
}
const code = await app.finish();
console.log(`\n${fails.length === 0 ? '✅' : '❌'} ${fails.length} failed`);
process.exit(fails.length || code ? 1 : 0);
