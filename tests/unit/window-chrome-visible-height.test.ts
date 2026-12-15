// The window is never taller than what iOS Safari shows (owner, 2026-12-12: on the board a field's
// focus moved the page up and it stayed there after the keyboard closed). `100vh` alone is the
// screen with Safari's bars hidden; the document was scrollable by the bars' height and kept the
// reveal scroll. `100dvh` (after the `100vh` fallback) follows the bars.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const css = readFileSync(join(__dirname, '..', '..', 'dashboard/src/components/layout/ProjectTabs.css'), 'utf8');

describe('the window chrome is the visible height', () => {
  it('.window-chrome sets 100dvh after its 100vh fallback', () => {
    const rule = css.match(/\n\.window-chrome\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(rule).toMatch(/height:\s*100vh;\s*height:\s*100dvh;/);
  });

  it('the phone still pins it to the measured visible area', () => {
    expect(css).toMatch(/body\[data-phone\] \.window-chrome\s*\{[^}]*height:\s*var\(--app-h,\s*100dvh\)/);
  });
});
