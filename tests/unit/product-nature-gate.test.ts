import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { PRODUCT_NATURE_GATE, CODE_REVIEW_RULES } from '../../src/lib/code-review-rules.js';
import { PLAN_REVIEW_RULES } from '../../src/lib/plan-review-rules.js';
import { PLAN_STANDARD } from '../../src/lib/code-standard.js';
import { parseReview, ownerRisks } from '../../src/lib/plan-ledger.js';

/**
 * Owner, 2026-11-25 (rule 5azoa64hmr): a review weighs the product's nature before a finding
 * blocks; a lock on a capability he asked for is not a Major. One text, in every packet and in
 * the multi-review rubric, so a lens in or out of a Develop or Plan loop is told the same.
 */
const read = (p: string): string => readFileSync(p, 'utf-8');

describe('product nature gate', () => {
  it('rides every code packet and every plan packet', () => {
    expect(CODE_REVIEW_RULES).toContain(PRODUCT_NATURE_GATE);
    expect(PLAN_REVIEW_RULES).toContain(PRODUCT_NATURE_GATE);
  });

  it('the multi-review rubric carries a verbatim copy', () => {
    const shared = read('skill-multi-review/REVIEWER_SHARED.md');
    expect(shared).toContain('<!-- Verbatim copy of PRODUCT_NATURE_GATE');
    expect(shared).toContain(PRODUCT_NATURE_GATE);
  });

  it('keeps real holes Critical and sends the lock to the owner as one risk line', () => {
    expect(PRODUCT_NATURE_GATE).toMatch(/at most Minor/);
    expect(PRODUCT_NATURE_GATE).toContain('`risk: <what could happen> | <the usable default kept>`');
    expect(PRODUCT_NATURE_GATE).toMatch(/Never weighed away \(stay Critical\): a secret or token leaked, code run remotely/);
    expect(PRODUCT_NATURE_GATE).toMatch(/one person's data read by someone they did not let in/);
  });

  it('weighs only a finding whose fix locks what the owner asked for, never any finding', () => {
    expect(PRODUCT_NATURE_GATE).toMatch(/It applies only to a finding\s+whose fix would lock, remove or narrow a capability the owner asked for/);
    expect(PRODUCT_NATURE_GATE).toMatch(/Every other finding is judged as before/);
    expect(PRODUCT_NATURE_GATE).toMatch(/Is this a risk the product does not own\?/);
    expect(PRODUCT_NATURE_GATE).not.toMatch(/^#/m);
  });

  it('the ledger keeps every risk line, wherever the review wrote it, and hands it to the owner', () => {
    const ctx = { round: 1, lens: 'reviewer', ownOpen: new Map(), otherOpen: new Set<string>(), accepted: new Set<string>(), cut: new Set<string>(), mode: 'code' as const, knownClasses: new Set<string>() };
    const text = [
      'PASS', '', 'Non-blocking',
      '- risk: an Edit guest deletes shapes | Edit kept, undo history restores them',
      '- Minor: risk: members see owner answers in the group | answers stay in the group, one warning',
      '- Nit: a comment typo',
    ].join('\n');
    const r = parseReview(text, ctx);
    expect(r.verdict).toBe('PASS');
    expect(r.risks).toEqual([
      'an Edit guest deletes shapes | Edit kept, undo history restores them',
      'members see owner answers in the group | answers stay in the group, one warning',
    ]);
    const ledger = { rounds: [
      { n: 1, lenses: { reviewer: { risks: r.risks }, 'review-edge-cases': { risks: [r.risks[0]] } } },
      { n: 2, lenses: { reviewer: {} } },
    ] };
    const lines = ownerRisks(ledger);
    expect(lines[0]).toMatch(/^Risks for the owner/);
    expect(lines.slice(1)).toEqual([
      '- r1 reviewer: risk: an Edit guest deletes shapes | Edit kept, undo history restores them',
      '- r1 reviewer: risk: members see owner answers in the group | answers stay in the group, one warning',
    ]);
    expect(ownerRisks({ rounds: [] })).toEqual([]);
  });

  it('the planner standard never plans a lock on what the goal asks for', () => {
    expect(PLAN_STANDARD).toMatch(/A guard never takes away what the goal\s+asks for/);
  });

  it.each(['reviewer', 'review-security', 'review-edge-cases', 'goal-plan-reviewer'])(
    '%s points at the gate',
    (name) => {
      expect(read(`agents/${name}.md`)).toMatch(/product's-nature gate|REVIEWER_SHARED\.md` §3a/);
    },
  );

  it('the reviewer no longer escalates whatever touches payments or user data', () => {
    expect(read('agents/reviewer.md')).not.toContain("if it touches auth, payments, or user data, it's Critical");
  });
});
