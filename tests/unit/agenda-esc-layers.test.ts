import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

const src = readFileSync('dashboard/src/components/sleepy/super/SuperAgenda.tsx', 'utf8');

describe('agenda Esc closes one layer', () => {
  it('the card day menu takes Esc first (window capture) and stops it, so a detail under it stays', () => {
    expect(src).toContain("e.preventDefault(); e.stopPropagation(); setDayMenu(false);");
    expect(src).toContain("window.addEventListener('keydown', esc, true);");
    expect(src).toContain("window.removeEventListener('keydown', esc, true);");
  });
});
