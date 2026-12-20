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

  it('the boot sets its marks (dispatch, boot, draw, kept, first commit)', () => {
    const src = (...p: string[]) => readFileSync(join(__dirname, '..', '..', 'dashboard', 'src', ...p), 'utf8');
    // The dispatcher marks its own eval; each entry marks its start; the shared boot the rest.
    expect(src('main.tsx')).toContain("markBoot('dc:dispatch')");
    for (const e of ['phone.tsx', 'desk.tsx']) expect(src('entries', e), e).toContain("markBoot('dc:boot')");
    for (const m of ['dc:draw', 'dc:kept', 'dc:render']) expect(src('boot.tsx'), m).toContain(`markBoot('${m}')`);
  });
});

describe('the first render does not wait for the phone keep (root 2)', () => {
  it('boot.tsx starts the read before the first render, never draw inside its then', () => {
    const main = readFileSync(join(__dirname, '..', '..', 'dashboard', 'src', 'boot.tsx'), 'utf8');
    expect(main).not.toMatch(/hydratePhoneKeep\(\)\.then\([^;]*draw/);
    // Only a part the first screen needs (entries/phone.tsx) may sit between the read and the draw.
    expect(main).toMatch(/hydratePhoneKeep\(\)[^\n]*\n\s*if \(before\) await before\(\);\n\s*draw\(\);/);
  });
});
