import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { clearBoardHash, formatBoardHash, parseBoardHash } from '../../dashboard/src/pages/whiteboards/boardHash.js';

describe('the board in the URL hash', () => {
  it('round-trips the board', () => {
    expect(formatBoardHash('b1')).toBe('#wb=b1');
    expect(parseBoardHash(formatBoardHash('control-panel'))).toBe('control-panel');
    expect(parseBoardHash('wb=b1')).toBe('b1');
  });

  it('ignores the old wiki params and drops them on the next write', () => {
    expect(parseBoardHash('#wb=b1&wbmode=wiki&wbpage=features%2Fx')).toBe('b1');
    expect(formatBoardHash('b1', '#wb=b0&wbmode=wiki&wbpage=features%2Fx')).toBe('#wb=b1');
    expect(clearBoardHash('#wb=b1&wbmode=wiki')).toBe('');
  });

  it('keeps other hash params, and clearing removes only the board', () => {
    const h = formatBoardHash('b1', '#other=1');
    expect(new URLSearchParams(h.slice(1)).get('other')).toBe('1');
    expect(parseBoardHash(h)).toBe('b1');
    expect(clearBoardHash(h)).toBe('#other=1');
    expect(clearBoardHash('#other=1&wbpage=x')).toBe('#other=1');
  });

  it('rejects bad slugs', () => {
    expect(parseBoardHash('')).toBeNull();
    expect(parseBoardHash('#other=1')).toBeNull();
    expect(parseBoardHash('#wb=Bad%20Slug')).toBeNull();
    expect(parseBoardHash('#wb=..%2Fsecret')).toBeNull();
    expect(parseBoardHash('#wb=-leading')).toBeNull();
    expect(parseBoardHash(`#wb=${'a'.repeat(65)}`)).toBeNull();
    expect(formatBoardHash('Bad Slug', '#other=1')).toBe('#other=1');
    expect(formatBoardHash(null)).toBe('');
  });
});

describe('the board a reload lands back on (navigation B)', () => {
  it('is the hash as the window loaded, until a board page writes the hash', async () => {
    const mod = await import('../../dashboard/src/pages/whiteboards/boardHash.js');
    // No window in the root vitest run: nothing was loaded.
    expect(mod.loadBoardHash()).toBeNull();
    mod.forgetLoadBoardHash();
    expect(mod.loadBoardHash()).toBeNull();
  });

  it('the window\'s first project reads it only through loadBoardHash, and a write forgets it', () => {
    // The editor (its hash hook) moved to the shared WhiteboardEditor (task super-sag-panel C14).
    const page = readFileSync(join(__dirname, '../../dashboard/src/pages/WhiteboardsPage.tsx'), 'utf8')
      + readFileSync(join(__dirname, '../../dashboard/src/components/whiteboard/WhiteboardEditor.tsx'), 'utf8');
    expect(page).toContain("instanceId === 'inst-1' ? loadBoardHash() : null");
    expect(page).not.toContain('parseBoardHash(window.location.hash)');
    expect(page).toMatch(/if \(!isActive \|\| slug === null\) return;\s*forgetLoadBoardHash\(\);\s*writeHash\(formatBoardHash\(slug, window\.location\.hash\)\);/);
  });
});
