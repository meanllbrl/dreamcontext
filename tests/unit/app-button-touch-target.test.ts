/** The shared app button ("Telefonda aç") keeps a 44 px hit area on the phone, set once on the shared classes. */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

describe('app button touch target', () => {
  const css = readFileSync('dashboard/src/components/apps/appTile.css', 'utf8');
  it('gives the shared button classes the touch-target hit area on phone', () => {
    const block = css.slice(css.indexOf('@media (max-width: 720px), (pointer: coarse)'));
    expect(block).toContain('.app-tile__btn::after');
    expect(block).toContain('.app-card__launch::after');
    expect(block).toContain('height: var(--touch-target)');
  });
});
