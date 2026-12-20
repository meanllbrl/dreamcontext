/**
 * Size ceilings as union-merged ledgers (speed audit unit 6): two branches that each grow a
 * briefing add their own line and both lines survive the merge, so the ceiling adds up without a
 * conflict; a line both branches edited is refused by name instead of counted twice.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { BUDGET_DIR, budget, parseBudget, readBudget, sumBudget } from '../helpers/budget.js';

const REPO = join(BUDGET_DIR, '..', '..', '..');
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

describe('a budget ledger', () => {
  it('sums its lines, skips notes and blank lines, and reads a negative cut', () => {
    const l = parseBudget('# a note\n\n100 base\n20 a-branch # why\n-5 trim\n');
    expect(l.map((x) => [x.amount, x.key])).toEqual([[100, 'base'], [20, 'a-branch'], [-5, 'trim']]);
  });

  it('refuses a key seen twice, naming both lines (two branches edited one line)', () => {
    expect(() => parseBudget('100 super\n20 x\n150 super\n', 'demo')).toThrow(/key "super" on lines 1 and 3/);
  });

  it('refuses a line that is not `<amount> <key>`', () => {
    expect(() => parseBudget('100\n', 'demo')).toThrow(/demo\.budget line 1/);
    expect(() => parseBudget('abc key\n', 'demo')).toThrow(/expected/);
  });

  it('sums one group: the bare key and its `<group>/…` lines only', () => {
    const lines = parseBudget('8350 plan\n37300 super\n200 super/x\n50 superb\n');
    expect(sumBudget(lines, 'super')).toBe(37500);
    expect(sumBudget(lines, 'plan')).toBe(8350);
    expect(sumBudget(lines)).toBe(45900);
  });

  it('every shipped ledger parses, and the ceilings are the ones the tests held before the move', () => {
    const names = readdirSync(BUDGET_DIR).filter((f) => f.endsWith('.budget')).map((f) => f.slice(0, -'.budget'.length)).sort();
    expect(names).toEqual(['briefing-ceilings', 'orchestration-guide', 'super-briefing']);
    for (const n of names) expect(readBudget(n).length).toBeGreaterThan(0);
    // The numbers the old one-line ceilings carried on 5 Dec 2026 (budgets only grow from here).
    expect(budget('briefing-ceilings', 'plan')).toBeGreaterThanOrEqual(8350);
    // The Super's two fell once, on purpose and measured (talimat-yuku C2, 10 Dec 2026: 37,482 -> 31,015 chars).
    expect(budget('briefing-ceilings', 'super')).toBeGreaterThanOrEqual(31300);
    expect(budget('orchestration-guide')).toBeGreaterThanOrEqual(44200);
    expect(budget('super-briefing')).toBeGreaterThanOrEqual(27500);
  });

  it('the repo merges every ledger with the union driver', () => {
    const out = execFileSync('git', ['check-attr', 'merge', 'tests/unit/budgets/super-briefing.budget'], { cwd: REPO, encoding: 'utf-8' });
    expect(out.trim()).toBe('tests/unit/budgets/super-briefing.budget: merge: union');
  });

  it('two branches that each append a line merge clean and the ceiling holds both', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dc-budget-'));
    dirs.push(dir);
    const git = (...a: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd: dir, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] });
    git('init', '-q', '-b', 'main');
    writeFileSync(join(dir, '.gitattributes'), readFileSync(join(REPO, '.gitattributes'), 'utf-8'));
    mkdirSync(join(dir, 'tests', 'unit', 'budgets'), { recursive: true });
    const f = join(dir, 'tests', 'unit', 'budgets', 'x.budget');
    writeFileSync(f, '100 base\n');
    git('add', '-A'); git('commit', '-qm', 'base');
    git('checkout', '-qb', 'a'); writeFileSync(f, '100 base\n20 a-branch\n'); git('commit', '-qam', 'a');
    git('checkout', '-q', 'main'); git('checkout', '-qb', 'b'); writeFileSync(f, '100 base\n30 b-branch\n'); git('commit', '-qam', 'b');
    git('checkout', '-q', 'a');
    git('merge', '-q', '--no-edit', 'b');
    const merged = parseBudget(readFileSync(f, 'utf-8'), 'x');
    expect(sumBudget(merged)).toBe(150);
    expect(merged.map((l) => l.key).sort()).toEqual(['a-branch', 'b-branch', 'base']);
  });
});
