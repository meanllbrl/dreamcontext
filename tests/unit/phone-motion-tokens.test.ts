// The phone's one motion vocabulary (telefon-premium-cita C5): phone CSS names the --pg-* tokens,
// never a raw curve; every phone sheet is a PhoneSheet (slides in and out, rests under reduced
// motion); every long-press menu closes on one tap outside and every row of it ticks (an armed
// control: role="menuitem" is armed by lib/haptics.ts, or data-haptic).
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..');
const DASH = join(ROOT, 'dashboard', 'src');
const read = (p: string) => readFileSync(join(DASH, p), 'utf8');

const PHONE_CSS = [
  ...readdirSync(join(DASH, 'components', 'phone')).filter((f) => f.endsWith('.css')).map((f) => `components/phone/${f}`),
  'components/sleepy/super/PhoneSheet.css',
  // The phone's main stylesheet (r1: it was left out and still held two raw curves).
  'styles/phoneGlass.css',
];

/** Every stylesheet of the dashboard, so a phone rule outside the phone folders is seen too
 *  (r2: Threads' phone tab in components/threads/threads.css held its own raw curve). */
function allCss(dir: string, rel = ''): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) out.push(...allCss(join(dir, e.name), `${rel}${e.name}/`));
    else if (e.name.endsWith('.css')) out.push(`${rel}${e.name}`);
  }
  return out;
}
/** A rule that only the phone draws: the phone glass, the phone tab of a window, a `pg-` class. */
const PHONE_SCOPE = /data-phone-glass|\[data-tab\]|\[data-phone\b|\.pg-|\bphone-/;

describe('phone motion uses the tokens', () => {
  it('no phone stylesheet writes a raw cubic-bezier', () => {
    expect(PHONE_CSS.length).toBeGreaterThan(3);
    for (const f of PHONE_CSS) {
      const raw = read(f).split('\n').map((l, i) => ({ l, n: i + 1 })).filter(({ l }) => /cubic-bezier\(/.test(l));
      expect(raw.map(({ l, n }) => `${f}:${n}: ${l.trim()}`)).toEqual([]);
    }
  });
  it('no phone-scoped rule anywhere in the dashboard writes a raw cubic-bezier', () => {
    const files = allCss(DASH).filter((f) => f !== 'styles/tokens.css');
    expect(files.length).toBeGreaterThan(20);
    const hits: string[] = [];
    for (const f of files) {
      const css = read(f).replace(/\/\*[\s\S]*?\*\//g, '');
      for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        if (PHONE_SCOPE.test(m[1]) && /cubic-bezier\(/.test(m[2])) hits.push(`${f}: ${m[1].trim().slice(0, 80)}`);
      }
    }
    expect(hits).toEqual([]);
  });
  it('no phone-scoped transition or animation writes a raw duration (an endless loop\'s period aside)', () => {
    const files = allCss(DASH).filter((f) => f !== 'styles/tokens.css');
    const hits: string[] = [];
    for (const f of files) {
      const css = read(f).replace(/\/\*[\s\S]*?\*\//g, '');
      for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        if (!PHONE_SCOPE.test(m[1])) continue;
        for (const decl of m[2].split(';')) {
          // animation-duration only sets a loop's period (a spinner, reduced motion's 1ms): exempt.
          if (!/^\s*(transition|animation|transition-duration|transition-delay|animation-delay)\s*:/.test(decl)) continue;
          if (/\binfinite\b/.test(decl)) continue;
          const raw = [...decl.matchAll(/(?<![\w(-])(\d*\.?\d+)(ms|s)\b/g)].filter((d) => Number(d[1]) !== 0);
          if (raw.length) hits.push(`${f}: ${m[1].trim().slice(0, 60)} | ${decl.trim().slice(0, 90)}`);
        }
      }
    }
    expect(hits).toEqual([]);
  });
  it('the tokens exist once, in tokens.css', () => {
    const tokens = read('styles/tokens.css');
    for (const t of ['--pg-ease-spring', '--pg-ease-standard', '--pg-dur-nav', '--pg-dur-sheet', '--pg-dur-bar', '--pg-dur-kb', '--pg-ease-overshoot', '--pg-dur-pop-in', '--pg-dur-pop-out', '--pg-dur-settle', '--pg-dur-fade', '--pg-dur-press']) {
      expect(tokens).toMatch(new RegExp(`${t}:\\s*[^;]+;`));
    }
  });
  it('the sheet\'s own JS slide reads the same curve', () => {
    expect(read('components/sleepy/super/PhoneSheet.tsx')).toContain("export const SHEET_EASE = 'var(--pg-ease-spring)';");
  });
});

describe('phone sheets and menus feel the same', () => {
  it('every phone sheet is a PhoneSheet', () => {
    for (const f of ['components/phone/PhoneInsightSheet.tsx', 'components/phone/glass/PhoneInstallSheet.tsx', 'components/phone/glass/PhoneReorderSheet.tsx']) {
      expect(read(f), f).toMatch(/<PhoneSheet\b/);
    }
  });
  it('a sheet slides out on every close and rests under reduced motion', () => {
    const src = read('components/sleepy/super/PhoneSheet.tsx');
    expect(src).toContain('place(sheet.offsetHeight + 16, SHEET_OUT_MS);');
    expect(src).toContain("if (!sheet || reducedMotion()) { finish(); return; }");
    expect(read('components/sleepy/super/PhoneSheet.css')).toMatch(/@media \(prefers-reduced-motion: reduce\) \{ \.phone-agenda-sheet, \.phone-agenda-backdrop \{ animation: none; \} \}/);
  });
  it('the long-press menus close on one tap outside (pointer up, never a second click)', () => {
    expect(read('components/phone/PhoneWidgets.tsx')).toMatch(/onPointerUp=\{\(e\) => \{ if \(scrimDown\.current === e\.pointerId\) \{ scrimDown\.current = null; swallowNextClick\(\); onClose\(\); \} \}\}/);
    expect(read('components/sleepy/chat/PhoneMessageActions.tsx')).toContain('data-testid="pg-msg-scrim"');
  });
  it('every row of a phone long-press menu is an armed control', () => {
    for (const f of ['components/phone/PhoneWidgets.tsx', 'components/sleepy/chat/PhoneMessageActions.tsx']) {
      const rows = read(f).match(/<button\b[^>]*\bpg-msg-row\b[^>]*>/g) ?? [];
      expect(rows.length, f).toBeGreaterThan(0);
      for (const r of rows) expect(r, `${f}: ${r.slice(0, 80)}`).toMatch(/role="menuitem"|data-haptic=/);
    }
  });
});
