import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { learn, learnEdit, learnJudged, type LearnContext, type LearnFlags, type LearnJudgeFn } from '../../src/cli/commands/learn.js';
import type { OwnerTurnLine } from '../../src/lib/owner-words.js';
import type { RuleVerdict } from '../../src/lib/learn-judge.js';
import { SLOT_HEADLINE, SLOT_QUOTE, SLOT_TEXT, SLOT_WHY, learnNextStep } from '../../src/lib/learn-next-step.js';
import { deriveRule, projectStoreRef, readStore } from '../../src/lib/rules-store.js';

/**
 * Invariant I2 (plan kural-oneri-kok D6): every refusal names a step the same caller can run as
 * printed. Each row makes the refusal happen, runs the step it printed in the same scratch vault, and
 * checks that step is not refused for the same reason. Synthetic: Orchard, Robin.
 */

let tmp: string;
let home: string;
let project: string;
let root: string;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'dc-learn-step-'));
  home = join(tmp, 'home');
  project = join(tmp, 'orchard');
  root = join(project, '_dream_context');
  for (const d of ['core', 'knowledge/patterns', 'state']) mkdirSync(join(root, d), { recursive: true });
  mkdirSync(home, { recursive: true });
});
afterEach(() => { rmSync(tmp, { recursive: true, force: true }); });

const AGENT = { CLAUDE_CODE_SESSION_ID: 'sess-1', DREAMCONTEXT_TAB_SESSION: 'tab-1' };
const NOW = new Date('2026-11-10T12:00:00.000Z');
let seq = 0;
function turn(own: string): OwnerTurnLine {
  seq += 1;
  return { at: `2026-11-0${1 + (seq % 8)}T09:00:00.000Z`, turn: `t-${seq}`, vault: project, surface: 'super', via: 'composer', keys: ['tab-1', 'sess-1'], session: `s-${seq}`, own };
}
const ctx = (turns: OwnerTurnLine[], env: Record<string, string> = AGENT): LearnContext => ({ contextRoot: root, home, env, now: NOW, turns, gitEmail: 'robin@orchard.test' });
const judging = (v: RuleVerdict): LearnJudgeFn => async () => ({ verdict: v, usd: 0, ms: 1 });

const RULE_OWN = 'from now on reports open with the number, always';
const NEW_OWN = 'reports also carry the date on top';

function seed(turns: OwnerTurnLine[]): string {
  const r = learn('Reports open with the number', { scope: 'project', quote: [RULE_OWN] }, ctx(turns));
  expect(r.code, r.lines.join('\n')).toBe(0);
  return r.id!;
}

/** The `learn` flags a refusal names (`--same <id>`, `--replaces <id>`, `--new`, `--scope <s>`). */
function flagsIn(line: string): Partial<LearnFlags> {
  const f: Partial<LearnFlags> = {};
  const same = /--same ([a-z2-7]{10})/.exec(line);
  const rep = /--replaces ([a-z2-7]{10})/.exec(line);
  const scope = /--scope (me|project|member)\b/.exec(line);
  if (same) f.same = same[1];
  else if (rep) f.replaces = rep[1];
  else if (/--new\b/.test(line)) f.new = true;
  if (scope) f.scope = scope[1];
  return f;
}

function editIn(line: string, fill: Record<string, string>) {
  const m = /dreamcontext learn edit ([a-z2-7]{10}) (.*)/.exec(line)!;
  const take = (flag: string): string | undefined => {
    const r = new RegExp(`--${flag} "((?:[^"\\\\]|\\\\.)*)"|--${flag} (\\S+)`).exec(m[2]!);
    return r ? (r[1] ?? r[2])!.replace(/\\(["\\$`])/g, '$1') : undefined;
  };
  const slot = (v?: string) => v?.replace(SLOT_TEXT, fill.text!).replace(SLOT_HEADLINE, fill.headline!).replace(SLOT_QUOTE, fill.quote!).replace(SLOT_WHY, fill.why!);
  return { id: m[1]!, flags: { base: take('base'), text: slot(take('text')), headline: slot(take('headline')), quote: take('quote') ? [slot(take('quote'))!] : undefined, asked: slot(take('asked')), why: slot(take('why')) } };
}

describe('every printed step runs (I2)', () => {
  const FILL = { text: 'Reports open with the number in bold', headline: 'Bold number first', quote: NEW_OWN, why: 'adds bold' };

  it('refine -> learn edit lands', async () => {
    const t1 = turn(RULE_OWN); const id = seed([t1]); const t2 = turn(NEW_OWN);
    const r = await learnJudged('Reports carry the date', { scope: 'project', quote: [NEW_OWN] }, ctx([t1, t2]), judging({ kind: 'refines', id, sure: true, why: '' }));
    expect(r.code).toBe(1);
    const e = editIn(r.lines[0]!, FILL);
    const ok = learnEdit(e.id, e.flags, ctx([t1, t2]));
    expect(ok.code, ok.lines.join('\n')).toBe(0);
  });

  it('edit-unverified -> the same command with his words lands', () => {
    const t1 = turn(RULE_OWN); const id = seed([t1]); const t2 = turn(NEW_OWN);
    const base = deriveRule(readStore(projectStoreRef(root, home)).rules[0]!, NOW).base;
    const r = learnEdit(id, { text: FILL.text, base, quote: ['not his words'], why: 'w' }, ctx([t1, t2]));
    expect(r.code).toBe(1);
    const e = editIn(r.lines[0]!, FILL);
    const ok = learnEdit(e.id, e.flags, ctx([t1, t2]));
    expect(ok.code, ok.lines.join('\n')).toBe(0);
  });

  it('edit-his-field -> the run card lands from his shell', () => {
    const t1 = turn(RULE_OWN); const id = seed([t1]);
    const base = deriveRule(readStore(projectStoreRef(root, home)).rules[0]!, NOW).base;
    const r = learnEdit(id, { when: 'in a weekly report', base, quote: [RULE_OWN], why: 'w' }, ctx([t1]));
    expect(r.code).toBe(1);
    const card = JSON.parse(/(\{"type":"run".*\})/.exec(r.lines[0]!)![1]!) as { command: string };
    const when = /--when "([^"]*)"/.exec(card.command)![1]!.replace('<new value>', 'in a weekly report');
    const ok = learnEdit(id, { when }, ctx([t1], {}));
    expect(ok.code, ok.lines.join('\n')).toBe(0);
  });

  const ROWS: { kind: string; flags: (id: string) => Partial<LearnFlags>; verdict: (id: string) => RuleVerdict; then: RegExp }[] = [
    { kind: 'unsure (twin named)', flags: () => ({}), verdict: (id) => ({ kind: 'same', id, sure: false, why: '' }), then: /--same/ },
    { kind: 'unsure-changes', flags: () => ({}), verdict: (id) => ({ kind: 'replaces', id, sure: false, why: '' }), then: /--replaces/ },
    { kind: 'replaces-flagless', flags: () => ({}), verdict: (id) => ({ kind: 'replaces', id, sure: true, why: '' }), then: /--replaces/ },
    { kind: 'new-unrelated', flags: (id) => ({ replaces: id }), verdict: () => ({ kind: 'new', id: '', sure: true, why: '' }), then: /--new/ },
  ];
  for (const row of ROWS) {
    it(`${row.kind} -> its printed flags are not refused for the same reason`, async () => {
      const t1 = turn(RULE_OWN); const id = seed([t1]); const t2 = turn(NEW_OWN);
      const r = await learnJudged('Reports carry the date on top', { scope: 'project', quote: [NEW_OWN], ...row.flags(id) }, ctx([t1, t2]), judging(row.verdict(id)));
      expect(r.code).toBe(1);
      expect(r.lines[0]).toMatch(row.then);
      const next = learn('Reports carry the date on top', { scope: 'project', quote: [NEW_OWN], ...flagsIn(r.lines[0]!) }, ctx([t1, t2]));
      expect(next.code, next.lines.join('\n')).toBe(0);
      expect(next.lines[0]).not.toBe(r.lines[0]);
    });
  }

  it('edit-no-change -> its printed --same lands as a saying', () => {
    const t1 = turn(RULE_OWN); const id = seed([t1]);
    const again = 'reports open with the number, I said it';
    const t2 = turn(again);
    const base = deriveRule(readStore(projectStoreRef(root, home)).rules[0]!, NOW).base;
    const r = learnEdit(id, { text: 'Reports open with the number', base, quote: [again], why: 'again' }, ctx([t1, t2]));
    expect(r.code).toBe(1);
    expect(r.lines[0]).toMatch(/nothing changed/);
    const ok = learn('Reports open with the number', { scope: 'project', quote: [again], ...flagsIn(r.lines[0]!) }, ctx([t1, t2]));
    expect(ok.code, ok.lines.join('\n')).toBe(0);
    expect(deriveRule(readStore(projectStoreRef(root, home)).rules[0]!, NOW).repeats).toBeGreaterThan(0);
  });

  it('the twin refusal names --same <id>, and that lands', () => {
    const t1 = turn(RULE_OWN); const id = seed([t1]); const t2 = turn('reports open with the number, as I said');
    const r = learn('Reports open with the number first', { scope: 'project', quote: ['reports open with the number, as I said'] }, ctx([t1, t2]));
    expect(r.code).toBe(1);
    expect(r.lines.join('\n')).toContain(id);
    const ok = learn('Reports open with the number first', { scope: 'project', same: id, quote: ['reports open with the number, as I said'] }, ctx([t1, t2]));
    expect(ok.code, ok.lines.join('\n')).toBe(0);
  });

  it('kinds that print no command say what to do instead (job, question, sleep-one, no-judge)', () => {
    for (const k of ['job', 'question', 'sleep-one', 'no-judge-unverified'] as const) {
      expect(learnNextStep({ kind: k })).toMatch(/record nothing|nothing recorded|lands then|never a rule/);
    }
  });
});
