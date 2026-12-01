/**
 * The orb strip (components/core/Orb.tsx): the pre-drawn frames, the CSS that walks them and the
 * generated numbers stay one thing, and the picture stays the app's WORKING green.
 *
 *   - Orb.css's N, per-step ms, strip width and animation name equal orbStrips.gen.ts;
 *   - each PNG's sha256, size and dimensions equal it (2x, N x 40 by 40, under the layer limit);
 *   - the inks equal the status tokens in tokens.css (the strip is a picture, so a token change
 *     reaches it only through the generator; this fails until it is run again), and the Today
 *     surface's own working colour (--today-run) is still that status token;
 *   - the dark strip is chosen under exactly the scopes where tokens.css switches palette;
 *   - no app code imports the old orb library, and no CSS mask is used (it measured 2 to 2.5x dearer).
 */
import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import postcss, { type Rule } from 'postcss';
import {
  ORB_DPR,
  ORB_FPS,
  ORB_FRAMES,
  ORB_INKS,
  ORB_PNGS,
  ORB_SECONDS,
  ORB_SIZE_PX,
} from '../../dashboard/src/components/core/orbStrips.gen';

const DASH = fileURLToPath(new URL('../../dashboard', import.meta.url));
const CORE = join(DASH, 'src/components/core');
const orbCss = postcss.parse(readFileSync(join(CORE, 'Orb.css'), 'utf8'));
const tokens = postcss.parse(readFileSync(join(DASH, 'src/styles/tokens.css'), 'utf8'));
const todayCss = postcss.parse(readFileSync(join(DASH, 'src/components/sleepy/super/TodayColumn.css'), 'utf8'));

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
function hslToHex(value: string): string {
  const m = /^hsl\(\s*(\d+)\s+(\d+)%\s+(\d+)%\s*\)$/.exec(value.trim());
  if (!m) throw new Error(`not a plain hsl(): ${value}`);
  const h = Number(m[1]);
  const s = Number(m[2]) / 100;
  const l = Number(m[3]) / 100;
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const c = (n: number) => Math.round(255 * (l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1))));
  return '#' + [c(0), c(8), c(4)].map((x) => x.toString(16).padStart(2, '0')).join('');
}
function pngSize(buf: Buffer): { width: number; height: number } {
  expect(buf.subarray(1, 4).toString('latin1')).toBe('PNG');
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

describe('orb strip', () => {
  it('Orb.css walks exactly the generated strip (N, step ms, width, name)', () => {
    const rule = ruleOf(orbCss, '.dc-orb-strip');
    const anim = declOf(rule, 'animation')!;
    const m = /^var\(--dc-motion-status-name,\s*(dc-orb-walk)\)\s+([\d.]+)s\s+steps\((\d+)\)\s+infinite$/.exec(anim.trim());
    expect(m, anim).not.toBeNull();
    expect(Number(m![3])).toBe(ORB_FRAMES);
    expect(Number(m![2])).toBeCloseTo(ORB_SECONDS, 6);
    // one frame a tick at 15 fps: N frames in N/15 s
    expect(ORB_SECONDS).toBeCloseTo(ORB_FRAMES / ORB_FPS, 6);
    expect(declOf(rule, 'width')).toBe(`${ORB_FRAMES * ORB_SIZE_PX}px`);
    expect(declOf(rule, 'animation-play-state')).toBe('var(--dc-motion-play, running)');
    expect(declOf(ruleOf(orbCss, '.dc-orb-strip'), 'background')).toContain("url('./orb-comet-light.png')");
    expect(String(orbCss)).toContain("url('./orb-comet-dark.png')");
  });

  it('each PNG matches its generated sha256, size and 2x dimensions', () => {
    expect(Object.keys(ORB_PNGS).sort()).toEqual(['orb-comet-dark.png', 'orb-comet-light.png']);
    for (const [file, meta] of Object.entries(ORB_PNGS)) {
      const buf = readFileSync(join(CORE, file));
      expect(createHash('sha256').update(buf).digest('hex'), file).toBe(meta.sha256);
      expect(buf.length).toBe(meta.bytes);
      const size = pngSize(buf);
      expect(size).toEqual({ width: meta.width, height: meta.height });
      expect(size.width).toBe(ORB_FRAMES * ORB_SIZE_PX * ORB_DPR);
      expect(size.height).toBe(ORB_SIZE_PX * ORB_DPR);
      expect(size.width).toBeLessThanOrEqual(9960); // under WebKit's 16 384 px layer limit
    }
  });

  it('the inks are the working green: light --color-success-ink, dark --color-success of the dark palette', () => {
    const root = ruleOf(tokens, ':root');
    const dark = ruleOf(tokens, '.surface-night');
    expect(ORB_INKS.light.token).toBe('--color-success-ink');
    expect(ORB_INKS.dark.token).toBe('--color-success');
    expect(ORB_INKS.light.hex).toBe(hslToHex(declOf(root, '--color-success-ink')!));
    expect(ORB_INKS.dark.hex).toBe(hslToHex(declOf(dark, '--color-success')!));
  });

  it('the Today surface still paints "working" with the status token the orb is drawn from', () => {
    expect(declOf(ruleOf(todayCss, '.super-surface'), '--today-run')).toBe('var(--color-success)');
  });

  it('the dark strip is chosen under exactly the scopes where tokens.css switches palette', () => {
    const darkScopes = ruleOf(tokens, '.surface-night').selectors;
    expect(darkScopes).toContain("[data-theme='dark']");
    let darkRule: Rule | null = null;
    orbCss.walkDecls('background-image', (d) => { darkRule = d.parent as Rule; });
    expect(darkRule).not.toBeNull();
    expect([...darkRule!.selectors].sort()).toEqual(darkScopes.map((s) => `${s} .dc-orb-strip`).sort());
  });

  it('no app code imports the old orb library, and the orb is never a CSS mask', () => {
    expect(String(orbCss)).not.toMatch(/mask/i);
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
