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

describe('phone motion uses the tokens', () => {
  it('no phone stylesheet writes a raw cubic-bezier', () => {
    expect(PHONE_CSS.length).toBeGreaterThan(3);
    for (const f of PHONE_CSS) {
      const raw = read(f).split('\n').map((l, i) => ({ l, n: i + 1 })).filter(({ l }) => /cubic-bezier\(/.test(l));
      expect(raw.map(({ l, n }) => `${f}:${n}: ${l.trim()}`)).toEqual([]);
    }
  });
  it('the tokens exist once, in tokens.css', () => {
    const tokens = read('styles/tokens.css');
    for (const t of ['--pg-ease-spring', '--pg-ease-standard', '--pg-dur-nav', '--pg-dur-sheet', '--pg-dur-bar', '--pg-dur-kb', '--pg-ease-overshoot', '--pg-dur-pop-in', '--pg-dur-pop-out']) {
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
