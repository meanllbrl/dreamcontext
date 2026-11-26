#!/usr/bin/env node
/**
 * Draws the orb strips the app walks while an agent works (components/core/Orb.tsx).
 *
 * Run by hand, like an icon export, after a thinking-orbs bump or an ink token change:
 *
 *   node dashboard/scripts/build-orb-strips.mjs
 *
 * Writes, beside Orb.css: orb-<state>-<ink>.png (2x: N frames of 40x40 device px side by side) and
 * orbStrips.gen.ts (N, loop time, step ms, inks, library version, each PNG's sha256 and size).
 * Both are committed; tests/unit/orb-strip.test.ts fails when they drift from tokens.css, Orb.css
 * or the pinned library.
 *
 * The geometry is the library's (thinking-orbs: resolvePreset + MODE_FRAMES, pure math), computed
 * here in Node; the painting is ours (one arc per dot, one line per line, depth by opacity so one
 * ink reads on both canvases), done in Playwright's Chromium because Node has no canvas. The app
 * bundle carries no orb code: only Orb.css and these PNGs.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const DASH = join(HERE, '..');
const OUT = join(DASH, 'src/components/core');
const requireDash = createRequire(join(DASH, 'package.json'));
const requireRoot = createRequire(join(DASH, '..', 'package.json'));

const { resolvePreset, MODE_FRAMES, scaleRadii } = await import(requireDash.resolve('thinking-orbs'));
const VERSION = JSON.parse(readFileSync(requireDash.resolve('thinking-orbs/package.json'), 'utf8')).version;
const { chromium } = requireRoot('playwright');

const FPS = 15;
const SIZE = 20; // CSS px, the library's own 20 px preset
const DPR = 2;
/** One seamless loop per state, in the geometry's own time. The globe turns once (spin 0.5 rad a
 *  unit) while its scan meridian turns exactly 10 times relative to it (scanMul 10/2.4); the
 *  face-on ring's two waves (1.7 and 1.1 rad a unit) meet again after 20 pi. */
const LOOPS = {
  searching: { T: 4 * Math.PI, extra: { scanMul: 10 / 2.4 } },
  breathing: { T: 20 * Math.PI, extra: {} },
};
/** Ink per theme: tokens.css --color-accent-ink (light) and --color-accent under the dark scopes.
 *  Dots a little larger than the library's so 20 px reads; the dark ink keeps more of its depth
 *  (a lower fade) because a light violet on navy reads dimmer than a deep one on white. */
const INKS = {
  light: { hex: '#6647f0', dot: 1.25, fade: 0.82 },
  dark: { hex: '#9d8cff', dot: 1.4, fade: 0.7 },
};

function frames(state, dot) {
  const loop = LOOPS[state];
  const { mode, speed, opts: o0 } = resolvePreset(state, SIZE);
  const opts = { ...scaleRadii(o0, dot), ...loop.extra };
  const fn = MODE_FRAMES[mode];
  const n = Math.round((loop.T / speed) * FPS);
  const out = [];
  for (let i = 0; i < n; i++) {
    const f = fn(SIZE, (i / n) * loop.T, opts);
    out.push({
      dots: f.dots.map((d) => [d.x, d.y, d.r, Math.min(1, Math.max(0, d.white)), d.a ?? 1]),
      lines: (f.lines ?? []).map((l) => [l.x1, l.y1, l.x2, l.y2, l.w, Math.min(1, Math.max(0, l.white)), l.a ?? 1]),
    });
  }
  // The seam: frame n (= frame 0 of the next loop) against frame 0, nearest dot, CSS px.
  const a = fn(SIZE, 0, opts).dots;
  const b = fn(SIZE, loop.T, opts).dots;
  let seam = 0;
  for (const p of b) {
    let best = Infinity;
    for (const q of a) best = Math.min(best, Math.hypot(p.x - q.x, p.y - q.y));
    seam = Math.max(seam, best);
  }
  if (!(seam <= 0.5)) throw new Error(`${state}: loop seam ${seam.toFixed(3)} px, over 0.5`);
  return { n, T: loop.T, speed, frames: out, seam };
}

/** Runs in the page: paints every frame side by side and returns the PNG data URL. */
function paintStrip({ frames: list, size, dpr, hex, fade }) {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  const ink = (w, a) => `rgba(${r},${g},${b},${(a * (1 - fade * w)).toFixed(3)})`;
  const px = size * dpr;
  const c = document.createElement('canvas');
  c.width = px * list.length;
  c.height = px;
  const ctx = c.getContext('2d');
  list.forEach((f, i) => {
    ctx.setTransform(dpr, 0, 0, dpr, px * i, 0);
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, size, size);
    ctx.clip(); // a dot on the edge never bleeds into the next frame
    for (const [x1, y1, x2, y2, w, white, a] of f.lines) {
      ctx.strokeStyle = ink(white, a);
      ctx.lineWidth = w;
      ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
    }
    for (const [x, y, rad, white, a] of f.dots) {
      ctx.fillStyle = ink(white, a);
      ctx.beginPath(); ctx.arc(x, y, rad, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();
  });
  return c.toDataURL('image/png');
}

const browser = await chromium.launch();
const page = await browser.newPage();
const states = {};
const pngs = {};
try {
  for (const state of Object.keys(LOOPS)) {
    for (const [inkName, ink] of Object.entries(INKS)) {
      const g = frames(state, ink.dot);
      const url = await page.evaluate(paintStrip, { frames: g.frames, size: SIZE, dpr: DPR, hex: ink.hex, fade: ink.fade });
      const buf = Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
      const file = `orb-${state}-${inkName}.png`;
      writeFileSync(join(OUT, file), buf);
      pngs[file] = { sha256: createHash('sha256').update(buf).digest('hex'), bytes: buf.length, width: SIZE * DPR * g.n, height: SIZE * DPR };
      states[state] = { n: g.n, T: g.T, speed: g.speed, seconds: g.n / FPS, stepMs: 1000 / FPS, seam: Number(g.seam.toFixed(4)) };
      console.log(`${file}: ${g.n} frames, ${buf.length} bytes, seam ${g.seam.toFixed(3)} px`);
    }
  }
} finally {
  await browser.close();
}

const total = Object.values(pngs).reduce((s, p) => s + p.bytes, 0);
// ~0.96 MB in all (2026-11-26). Lossless WebP saved only 11 %, so the strips stay PNG: the format
// every WebKit the app runs on decodes. They load once, from the bundle, never over a network.

const gen = `// GENERATED by dashboard/scripts/build-orb-strips.mjs. Do not edit; run it again.
// tests/unit/orb-strip.test.ts ties these to Orb.css, tokens.css, the PNGs and the pinned library.

export const ORB_LIBRARY_VERSION = ${JSON.stringify(VERSION)};
export const ORB_FPS = ${FPS};
export const ORB_SIZE_PX = ${SIZE};
export const ORB_DPR = ${DPR};

/** Per state: frames in one loop, the loop in geometry time (and the extra opts that close it),
 *  seconds per loop, ms per frame, and the measured seam (nearest dot, CSS px). */
export const ORB_STATES = ${JSON.stringify(
  Object.fromEntries(Object.entries(states).map(([k, v]) => [k, { ...v, extra: LOOPS[k].extra }])),
  null,
  2,
)} as const;

export const ORB_INKS = ${JSON.stringify(INKS, null, 2)} as const;

export const ORB_PNGS = ${JSON.stringify(pngs, null, 2)} as const;
`;
writeFileSync(join(OUT, 'orbStrips.gen.ts'), gen);
console.log(`orbStrips.gen.ts written; ${total} bytes of PNG in all`);
