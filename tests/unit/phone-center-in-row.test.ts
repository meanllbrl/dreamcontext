// Paging between projects on the phone never moves the screen sideways (owner, 2026-12-24): the strip
// brings its own chip to the middle, and the home around it is no box a script can scroll.
// Observed in real engines by scripts/verify/phone-ekran-kayma.mjs.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { centerInRow } from '../../dashboard/src/lib/centerInRow.js';

const ROOT = join(__dirname, '..', '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

/** A 300 px row at x=16, scrolled by `scrollLeft`, with an 80 px chip at `at` in its content. */
function ask(scrollLeft: number, at: number): ScrollToOptions[] {
  const calls: ScrollToOptions[] = [];
  const row = {
    scrollLeft,
    getBoundingClientRect: () => ({ left: 16, width: 300 }),
    scrollTo: (o: ScrollToOptions) => { calls.push(o); },
  };
  const el = { getBoundingClientRect: () => ({ left: 16 + at - scrollLeft, width: 80 }) };
  centerInRow(row as unknown as HTMLElement, el as unknown as HTMLElement);
  return calls;
}

describe('centerInRow', () => {
  it('scrolls the row until the chip is in its middle, wherever the row stands now', () => {
    expect(ask(0, 400)).toEqual([{ left: 290, behavior: 'smooth' }]);
    expect(ask(120, 400)).toEqual([{ left: 290, behavior: 'smooth' }]);
  });
  it('a chip near the start goes to the start, never below 0', () => {
    expect(ask(120, 10)).toEqual([{ left: 0, behavior: 'smooth' }]);
  });
});

describe('the phone home stays put', () => {
  it('the strip never asks the browser to scroll the boxes around it', () => {
    const src = read('dashboard/src/components/phone/glass/PhoneStrip.tsx');
    expect(src).not.toContain('scrollIntoView');
    expect(src).toContain('centerInRow(');
  });
  it('the home is clipped, not a hidden scroller', () => {
    expect(read('dashboard/src/components/phone/phoneHome.css')).toMatch(/\.pg-home \{[^}]*overflow: hidden;\s*overflow: clip;/s);
  });
});
