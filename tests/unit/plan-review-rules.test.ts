import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { PLAN_REVIEW_RULES, PLAN_REVISION_RECIPE, PLAN_SETTLE_RECIPE, PLAN_STOP_CARD } from '../../src/lib/plan-review-rules.js';
import { parseReview } from '../../src/lib/plan-ledger.js';

/**
 * PLAN_REVIEW_RULES rides every packet, and only the packet: a verbatim copy in the reviewer
 * agent cost every dispatch ~550 tokens (audit IN-7, 2026-11-12). The agent points at the
 * packet and tells a lens dispatched without one to ask for it.
 */
const REVIEWER = readFileSync('agents/goal-plan-reviewer.md', 'utf-8');

describe('plan review rules', () => {
  it('the reviewer agent points at the packet instead of carrying a copy', () => {
    expect(REVIEWER).not.toContain(PLAN_REVIEW_RULES);
    expect(REVIEWER).not.toContain('<!-- Verbatim copy of PLAN_REVIEW_RULES');
    expect(REVIEWER).toContain('The packet carries the **plan review rules** (`## Plan review rules`)');
    expect(REVIEWER).toMatch(/Dispatched without a\s+packet\? Stop and ask the lead for one \(`dreamcontext plan packet <plan> --lens <lens>`\)/);
  });

  it('the rules carry the full-list format, closing lines, classes and the Major calibration', () => {
    expect(PLAN_REVIEW_RULES).toContain('`<k>. [Critical|Major] id: <id|new> | class: <name> | kind: <premise|contract|security|criteria|map> |');
    expect(PLAN_REVIEW_RULES).toContain('`closed: <id> | <why>`');
    expect(PLAN_REVIEW_RULES).toMatch(/Major ONLY when the fix changes a contract, a gate, a criterion, the wave map or the\s+approach/);
    expect(PLAN_REVIEW_RULES).toMatch(/`class` is the invariant violated, not the spot/);
    expect(PLAN_REVIEW_RULES).toMatch(/`closed: <id> \| cut`/);
    expect(PLAN_REVIEW_RULES).toMatch(/`- cut\|defer\|premise:/);
  });

  it('the revision recipe is class-first and asks for a whole rewrite', () => {
    expect(PLAN_REVISION_RECIPE).toMatch(/take its CLASS/);
    expect(PLAN_REVISION_RECIPE).toMatch(/verify it against the code before adopting it/);
    expect(PLAN_REVISION_RECIPE).toMatch(/Rewrite plan\.md WHOLE/);
  });

  // 2026-12-22: the OpenRouter plan left the effort choice out for a wrong reason, under Decisions,
  // where the critic was told never to look; the reason went, the decision stayed.
  it("only the owner's decisions are off limits; the planner's own are checked, and re-decided when the reason was wrong", () => {
    expect(PLAN_REVIEW_RULES).toMatch(/A decision\s+the plan attributes to the owner is never a finding/);
    expect(PLAN_REVIEW_RULES).toMatch(/Every other decision and Out of scope line is the planner's: check\s+its reason against the code; a wrong reason is a finding/);
    expect(PLAN_REVISION_RECIPE).toMatch(/proved wrong is decided again, never kept/);
    expect(PLAN_SETTLE_RECIPE).toMatch(/one whose reason proved wrong is\s+decided again/);
    // A written line, not advice: as a sentence in the critic's lens the comparison was skipped.
    expect(PLAN_REVIEW_RULES).toMatch(/`siblings: <it, file:line> \| <every\s+control and value it gives the user> \| <those the new one lacks>`/);
    expect(PLAN_REVIEW_RULES).toMatch(/Out of scope alone does not\s+tell them/);
    expect(REVIEWER).toContain("the packet's `siblings:` line");
    const parsed = parseReview('NEEDS_WORK\nsiblings: Codex row, a.ts:1 | model, effort | effort\n\n1. [Major] id: new | class: sibling-gap | kind: criteria | no effort choice\na.ts:1',
      { round: 1, lens: 'critic', ownOpen: new Map(), otherOpen: new Set(), accepted: new Set(), cut: new Set() });
    expect(parsed.errors).toEqual([]);
    expect(parsed.findings).toHaveLength(1);
  });

  it('the stop card names Daralt, Böl and Devam', () => {
    expect([PLAN_STOP_CARD.narrow.label, PLAN_STOP_CARD.split.label, PLAN_STOP_CARD.continue.label]).toEqual(['Daralt', 'Böl', 'Devam']);
  });
});
