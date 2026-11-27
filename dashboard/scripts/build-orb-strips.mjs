#!/usr/bin/env node
/**
 * Draws the orb strip the app walks while an agent works (components/core/Orb.tsx).
 *
 * Run by hand, like an icon export, after a status ink token change:
 *
 *   node dashboard/scripts/build-orb-strips.mjs
 *
 * The orb is a comet ring: 16 fixed dots on a ring, a bright head with a fading tail turning once
 * every 1.2 s (18 frames at 15 a second). It is painted in the app's WORKING green, read from
 * tokens.css (light: --color-success-ink, dark: --color-success of the dark palette), because the
 * strip is a picture and a state token cannot reach into it: the root cause of the old violet orb
 * on a green status. tests/unit/orb-strip.test.ts fails when the inks drift from the tokens.
 *
 * Writes, beside Orb.css: orb-comet-<ink>.png (2x: 18 frames of 40x40 device px side by side) and
 * orbStrips.gen.ts. Both are committed. Painted in Playwright's Chromium (Node has no canvas); the
 * app bundle carries no orb code, only Orb.css and these PNGs. (A CSS mask over one ink-less strip
 * measured 2 to 2.5 times dearer to composite, so it is not used.)
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const DASH = join(HERE, '..');
const OUT = join(DASH, 'src/components/core');
// PLAYWRIGHT_DIR: a folder whose node_modules holds playwright, when the checkout has none.
const requireRoot = createRequire(join(process.env.PLAYWRIGHT_DIR ?? join(DASH, '..'), 'package.json'));
const { chromium } = requireRoot('playwright');

const FPS = 15;
const SIZE = 20; // CSS px
const DPR = 2;
const N = 18; // frames: one turn in 1.2 s
const DOTS = 16;
const RADIUS = 7.1;
const TAIL = 0.62; // fraction of the turn the tail covers

/** hsl(142 71% 26%) -> #137136 (the same maths tests/unit/orb-strip.test.ts uses). */
function hslToHex(h, s, l) {
  s /= 100; l /= 100;
  const k = (n) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const c = (n) => Math.round(255 * (l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1))));
  return '#' + [c(0), c(8), c(4)].map((x) => x.toString(16).padStart(2, '0')).join('');
}
const tokens = readFileSync(join(DASH, 'src/styles/tokens.css'), 'utf8');
function tokenHex(selector, prop) {
  const at = tokens.indexOf(`${selector} {`);
  if (at < 0) throw new Error(`tokens.css: no ${selector} block`);
  const block = tokens.slice(at, tokens.indexOf('\n}', at));
  const m = new RegExp(`${prop}:\\s*hsl\\((\\d+)\\s+(\\d+)%\\s+(\\d+)%\\)`).exec(block);
  if (!m) throw new Error(`tokens.css: ${selector} ${prop} is not a plain hsl()`);
  return hslToHex(Number(m[1]), Number(m[2]), Number(m[3]));
}
/** Per theme: the green, the dot size multiplier and the tail ghost (the ring stays whole). */
const INKS = {
  light: { hex: tokenHex(':root', '--color-success-ink'), token: '--color-success-ink', dot: 1.25, ghost: 0.2 },
  dark: { hex: tokenHex('.surface-night', '--color-success'), token: '--color-success', dot: 1.4, ghost: 0.26 },
};

function frames(ink) {
  const out = [];
  for (let i = 0; i < N; i++) {
    const head = (i / N) * 2 * Math.PI;
    const dots = [];
    for (let j = 0; j < DOTS; j++) {
      const a = (j / DOTS) * 2 * Math.PI;
      let d = (head - a) / (2 * Math.PI);
      d -= Math.floor(d); // 0 at the head, grows behind it
      const k = d < TAIL ? 1 - d / TAIL : 0;
      const alpha = ink.ghost + (1 - ink.ghost) * k * k;
      dots.push([10 + RADIUS * Math.sin(a), 10 - RADIUS * Math.cos(a), (0.7 + 0.5 * k) * ink.dot, alpha]);
    }
    out.push(dots);
  }
  return out;
}

/** Runs in the page: paints every frame side by side and returns the PNG data URL. */
function paintStrip({ list, size, dpr, hex }) {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  const px = size * dpr;
  const c = document.createElement('canvas');
  c.width = px * list.length;
  c.height = px;
  const ctx = c.getContext('2d');
  list.forEach((dots, i) => {
    ctx.setTransform(dpr, 0, 0, dpr, px * i, 0);
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, size, size);
    ctx.clip();
    for (const [x, y, rad, a] of dots) {
      ctx.fillStyle = `rgba(${r},${g},${b},${a.toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(x, y, rad, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  });
  return c.toDataURL('image/png');
}

const browser = await chromium.launch();
const page = await browser.newPage();
const pngs = {};
try {
  for (const [name, ink] of Object.entries(INKS)) {
    const url = await page.evaluate(paintStrip, { list: frames(ink), size: SIZE, dpr: DPR, hex: ink.hex });
    const buf = Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
    const file = `orb-comet-${name}.png`;
    writeFileSync(join(OUT, file), buf);
    pngs[file] = { sha256: createHash('sha256').update(buf).digest('hex'), bytes: buf.length, width: SIZE * DPR * N, height: SIZE * DPR };
    console.log(`${file}: ${N} frames, ${buf.length} bytes, ${ink.hex} (${ink.token})`);
  }
} finally {
  await browser.close();
}

const gen = `// GENERATED by dashboard/scripts/build-orb-strips.mjs. Do not edit; run it again.
// tests/unit/orb-strip.test.ts ties these to Orb.css, tokens.css and the PNGs.

export const ORB_FPS = ${FPS};
export const ORB_SIZE_PX = ${SIZE};
export const ORB_DPR = ${DPR};
/** Frames in one turn of the comet; N / ORB_FPS seconds. */
export const ORB_FRAMES = ${N};
export const ORB_SECONDS = ${N / FPS};

/** The working green per theme, and the tokens.css custom property it was read from. */
export const ORB_INKS = ${JSON.stringify(
  Object.fromEntries(Object.entries(INKS).map(([k, v]) => [k, { hex: v.hex, token: v.token, dot: v.dot, ghost: v.ghost }])),
  null,
  2,
)} as const;

export const ORB_PNGS = ${JSON.stringify(pngs, null, 2)} as const;
`;
writeFileSync(join(OUT, 'orbStrips.gen.ts'), gen);
console.log('orbStrips.gen.ts written');
