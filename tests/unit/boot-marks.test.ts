// The phone bar's boot marks (telefon-kucuk-paket C6): one mark per name per page, never a throw.
import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { markBoot } from '../../dashboard/src/lib/bootMarks.js';

describe('boot marks', () => {
  beforeEach(() => { performance.clearMarks(); });

  it('sets each mark once, the first time it is reached', () => {
    markBoot('dc:boot');
    const first = performance.getEntriesByName('dc:boot', 'mark')[0].startTime;
    markBoot('dc:boot');
    const all = performance.getEntriesByName('dc:boot', 'mark');
    expect(all).toHaveLength(1);
    expect(all[0].startTime).toBe(first);
  });

  it('never throws when the page has no performance.mark', () => {
    const saved = performance.mark;
    try {
      (performance as unknown as { mark: unknown }).mark = undefined;
      expect(() => markBoot('dc:render')).not.toThrow();
    } finally {
      (performance as unknown as { mark: unknown }).mark = saved;
    }
  });

  it('the boot sets all four marks (dispatch, boot, kept, first commit)', () => {
    const main = readFileSync(join(__dirname, '..', '..', 'dashboard', 'src', 'main.tsx'), 'utf8');
    for (const m of ['dc:dispatch', 'dc:boot', 'dc:kept', 'dc:render']) expect(main, m).toContain(`markBoot('${m}')`);
  });
});
