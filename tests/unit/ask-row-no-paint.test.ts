import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Owner 2026-11-26 ("Soru hali V1"): a waiting drawer row never paints its background or a left
// bar; only the red count and a semibold name. The one row that looks selected is the violet one.
const css = readFileSync(join(__dirname, '../../dashboard/src/components/layout/newshell/StatusMark.css'), 'utf-8');

describe('asking drawer row (V1)', () => {
  it('has no background or bar on a [data-ask-row] rule', () => {
    const rules = [...css.matchAll(/([^{}]*data-ask-row[^{}]*)\{([^}]*)\}/g)];
    expect(rules.length).toBeGreaterThan(0);
    for (const [, sel, body] of rules) {
      expect(body, sel).not.toMatch(/background|box-shadow|border-left/);
    }
  });
});
