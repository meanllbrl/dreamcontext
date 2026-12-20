/**
 * A member's unread number in the Team window's list goes the moment its stage is read (owner
 * 2026-12-04: "bu 3 yazıyor sürekli team'de bastığımda da geçmiyor"). The stage's `seen` reached
 * the server at once (the summary answered 0 in about a second), but the list read the summary
 * only on its poll (15 s; 30 s in light mode; up to 2 min off focus), so the number he had just
 * read stayed. Only the side menu's row heard the stage's seen; now every reader that draws the
 * number re-reads through ONE helper. Fictional vault names (synthetic-fixtures pattern).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { noteMemberSeen, rereadOnMemberSeen } from '../../dashboard/src/components/sleepy/super/superUnreadStore.js';

const here = fileURLToPath(new URL('.', import.meta.url));
const src = (rel: string) => readFileSync(join(here, '../../dashboard/src', rel), 'utf8');

describe('a stage read re-reads the summary of its own project only', () => {
  it('the project whose member was read re-reads, another project does not', () => {
    let storefront = 0;
    let bakery = 0;
    const offA = rereadOnMemberSeen('acme-storefront', () => { storefront += 1; });
    const offB = rereadOnMemberSeen('corner-bakery', () => { bakery += 1; });
    noteMemberSeen('acme-storefront');
    expect([storefront, bakery]).toEqual([1, 0]);
    offA();
    offB();
    noteMemberSeen('acme-storefront');
    expect(storefront).toBe(1);
  });

  it('a reader with no project yet never re-reads', () => {
    let reads = 0;
    const off = rereadOnMemberSeen(null, () => { reads += 1; });
    noteMemberSeen('');
    noteMemberSeen('acme-storefront');
    expect(reads).toBe(0);
    off();
  });
});

describe('every reader that draws a member\'s number hears the stage\'s seen', () => {
  // The Team window's list and the classic rail (useProjectEkip), and the side menu's Team row.
  for (const file of ['components/aiteam/useProjectEkip.ts', 'components/layout/newshell/DrawerFactsBridge.tsx']) {
    it(file, () => {
      const s = src(file);
      expect(s).toMatch(/rereadOnMemberSeen\((vault|vaultId), \(\) => p\.poke\(\)\)/);
      expect(s).toMatch(/offSeen\(\);/);
    });
  }
  it('the Team window\'s list reads through useProjectEkip', () => {
    expect(src('components/aiteam/ManageMembersModal.tsx')).toContain('useProjectEkip()');
  });
});
