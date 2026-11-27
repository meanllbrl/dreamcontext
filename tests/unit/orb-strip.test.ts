/**
 * The orb strips (components/core/Orb.tsx, task: yükleniyor animasyonu orb): the pre-drawn frames,
 * the CSS that walks them and the generated numbers stay one thing.
 *
 *   - each loop closes: frame N (= frame 0 of the next loop) lands within 0.5 CSS px of frame 0,
 *     nearest dot, in the library's own geometry;
 *   - Orb.css's N, per-step ms and strip width equal orbStrips.gen.ts;
 *   - each PNG's sha256, size and dimensions equal it (2x, N x 40 by 40, under the layer limit);
 *   - the inks equal tokens.css, and the dark ink is chosen under exactly tokens.css's dark scopes;
 *   - the library version equals the exact pin, and no app code imports the library.
 */
import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import postcss, { type Rule } from 'postcss';
import { MODE_FRAMES, resolvePreset } from 'thinking-orbs/engine';
import {
  ORB_DPR,
  ORB_FPS,
  ORB_INKS,
  ORB_LIBRARY_VERSION,
  ORB_PNGS,
  ORB_SIZE_PX,
  ORB_STATES,
} from '../../dashboard/src/components/core/orbStrips.gen';

const DASH = fileURLToPath(new URL('../../dashboard', import.meta.url));
const CORE = join(DASH, 'src/components/core');
const orbCss = postcss.parse(readFileSync(join(CORE, 'Orb.css'), 'utf8'));
const tokens = postcss.parse(readFileSync(join(DASH, 'src/styles/tokens.css'), 'utf8'));
const STATES = Object.keys(ORB_STATES) as Array<keyof typeof ORB_STATES>;

function ruleOf(root: postcss.Root, selector: string): Rule {
  let hit: Rule | null = null;
  root.walkRules((r) => { if (r.selectors.includes(selector)) hit = r; });
  if (!hit) throw new Error(`no rule for ${selector}`);
  return hit;
}
function declOf(rule: Rule, prop: string): string | null {
  let v: string | null = null;
  rule.walkDecls(prop, (d) => { v = d.value; });
  return v;
}
/** A token's value in a rule, var() resolved within the same rule, then :root. */
function token(rule: Rule, prop: string, root: Rule): string {
  let v = declOf(rule, prop) ?? declOf(root, prop);
  for (let i = 0; v && i < 5; i++) {
    const m = /^var\(\s*(--[\w-]+)\s*\)$/.exec(v.trim());
    if (!m) break;
    v = declOf(rule, m[1]) ?? declOf(root, m[1]);
  }
  if (!v) throw new Error(`${prop} unresolved`);
  return v.trim().toLowerCase();
}
function pngSize(buf: Buffer): { width: number; height: number } {
  expect(buf.subarray(1, 4).toString('latin1')).toBe('PNG');
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

describe('orb strips', () => {
  it.each(STATES)('%s: the loop closes within 0.5 CSS px (nearest dot), in the library geometry', (state) => {
    const s = ORB_STATES[state];
    const { mode, opts } = resolvePreset(state, ORB_SIZE_PX);
    const o = { ...opts, ...s.extra };
    const fn = MODE_FRAMES[mode];
    const a = fn(ORB_SIZE_PX, 0, o).dots;
    const b = fn(ORB_SIZE_PX, s.T, o).dots;
    expect(b.length).toBe(a.length);
    let worst = 0;
    for (const p of b) worst = Math.max(worst, Math.min(...a.map((q) => Math.hypot(p.x - q.x, p.y - q.y))));
    expect(worst).toBeLessThanOrEqual(0.5);
    // one frame a tick at 15 fps: N frames in N/15 s
    expect(s.n).toBe(Math.round((s.T / s.speed) * ORB_FPS));
    expect(s.stepMs).toBeCloseTo(1000 / ORB_FPS, 6);
  });

  it.each(STATES)('%s: Orb.css walks exactly the generated strip (N, step ms, width, name)', (state) => {
    const s = ORB_STATES[state];
    const rule = ruleOf(orbCss, `.dc-orb-strip--${state}`);
    const anim = declOf(rule, 'animation')!;
    const m = /^var\(--dc-motion-status-name,\s*(dc-orb-walk-[\w-]+)\)\s+([\d.]+)s\s+steps\((\d+)\)\s+infinite$/.exec(anim.trim());
    expect(m, anim).not.toBeNull();
    expect(m![1]).toBe(`dc-orb-walk-${state}`);
    const n = Number(m![3]);
    expect(n).toBe(s.n);
    expect(Math.abs((Number(m![2]) * 1000) / n - s.stepMs)).toBeLessThan(0.01);
    expect(declOf(rule, 'width')).toBe(`${s.n * ORB_SIZE_PX}px`);
    expect(declOf(rule, 'animation-play-state')).toBe('var(--dc-motion-play, running)');
    expect(declOf(rule, '--dc-orb-light')).toBe(`url('./orb-${state}-light.png')`);
    expect(declOf(rule, '--dc-orb-dark')).toBe(`url('./orb-${state}-dark.png')`);
  });

  it('each PNG matches its generated sha256, size and 2x dimensions', () => {
    const files = Object.keys(ORB_PNGS);
    expect(files.sort()).toEqual(STATES.flatMap((s) => [`orb-${s}-dark.png`, `orb-${s}-light.png`]).sort());
    for (const [file, meta] of Object.entries(ORB_PNGS)) {
      const buf = readFileSync(join(CORE, file));
      expect(createHash('sha256').update(buf).digest('hex'), file).toBe(meta.sha256);
      expect(buf.length).toBe(meta.bytes);
      const state = file.split('-')[1] as keyof typeof ORB_STATES;
      const size = pngSize(buf);
      expect(size).toEqual({ width: meta.width, height: meta.height });
      expect(size.width).toBe(ORB_STATES[state].n * ORB_SIZE_PX * ORB_DPR);
      expect(size.height).toBe(ORB_SIZE_PX * ORB_DPR);
      expect(size.width).toBeLessThanOrEqual(9960); // under WebKit's 16 384 px layer limit
    }
  });

  it('the inks are the tokens: light --color-accent-ink, dark --color-accent of the dark palette', () => {
    const root = ruleOf(tokens, ':root');
    const dark = ruleOf(tokens, '.surface-night');
    expect(ORB_INKS.light.hex).toBe(token(root, '--color-accent-ink', root));
    expect(ORB_INKS.dark.hex).toBe(token(dark, '--color-accent', root));
    // the dark palette's accent-ink is the accent itself (tokens.css), so it is the same ink
    expect(token(dark, '--color-accent-ink', root)).toBe(ORB_INKS.dark.hex);
  });

  it('the dark strip is chosen under exactly the scopes where tokens.css switches palette', () => {
    const darkScopes = ruleOf(tokens, '.surface-night').selectors;
    expect(darkScopes).toContain("[data-theme='dark']");
    let darkRule: Rule | null = null;
    orbCss.walkDecls('background-image', (d) => { if (d.value.trim() === 'var(--dc-orb-dark)') darkRule = d.parent as Rule; });
    expect(darkRule).not.toBeNull();
    expect([...darkRule!.selectors].sort()).toEqual(darkScopes.map((s) => `${s} .dc-orb-strip`).sort());
  });

  it('the library is pinned exactly, matches the strips, and only the generator uses it', () => {
    const pkg = JSON.parse(readFileSync(join(DASH, 'package.json'), 'utf8'));
    expect(pkg.devDependencies?.['thinking-orbs']).toBe(ORB_LIBRARY_VERSION);
    expect(pkg.dependencies?.['thinking-orbs']).toBeUndefined();
    const installed = JSON.parse(readFileSync(join(DASH, 'node_modules/thinking-orbs/package.json'), 'utf8'));
    expect(installed.version).toBe(ORB_LIBRARY_VERSION);
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.(tsx?|jsx?|mjs|css)$/.test(name) && /['"]thinking-orbs(\/[^'"]*)?['"]/.test(readFileSync(p, 'utf8'))) offenders.push(p);
      }
    };
    walk(join(DASH, 'src'));
    expect(offenders).toEqual([]);
  });
});
