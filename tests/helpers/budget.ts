import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Size ceilings kept as LEDGERS, one allowance per line (speed audit unit 6).
 *
 * A ceiling written as one number (or one long sum) in a test is edited on the same line by every
 * branch that grows the text, so parallel branches always conflicted there (103 conflict hunks
 * since 1 Nov). A ledger is a `tests/unit/budgets/<name>.budget` file, and `.gitattributes` merges
 * it with git's built-in `union` driver: two branches that each append their line both keep it,
 * with no conflict, in a merge, a rebase or a cherry-pick, on every Mac.
 *
 * A line is `<amount> <key>` with an optional `# note`; a line that starts with `#` is a note and
 * a blank line is nothing. The amount is a whole number of characters (or bytes, as the test
 * reads it), negative for a cut. The key is unique in its file: a key seen twice means two
 * branches edited the SAME line and union kept both, so the ledger is refused with both line
 * numbers instead of counting it twice. Keys may carry a group (`super/kural-oneri-kok`):
 * `budget(name, 'super')` sums the lines of that group only.
 *
 * Only ADD lines. To take an allowance back, add a negative line (`-200 super/<branch>-revert`):
 * a deleted line next to a line another branch appended is brought back by the union merge
 * without a word, so a deletion is not merge-safe.
 */

export const BUDGET_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'unit', 'budgets');

export interface BudgetLine { amount: number; key: string; line: number }

const LINE = /^(-?\d+)\s+([A-Za-z0-9_./:-]+)\s*(?:#.*)?$/;

export function parseBudget(text: string, name = 'budget'): BudgetLine[] {
  const out: BudgetLine[] = [];
  const seen = new Map<string, number>();
  text.split('\n').forEach((raw, i) => {
    const t = raw.trim();
    if (!t || t.startsWith('#')) return;
    const m = LINE.exec(t);
    if (!m) throw new Error(`${name}.budget line ${i + 1}: expected "<amount> <key> [# note]", got: ${t.slice(0, 80)}`);
    const key = m[2];
    const first = seen.get(key);
    if (first !== undefined) {
      throw new Error(`${name}.budget: key "${key}" on lines ${first} and ${i + 1}: two branches edited the same line and the union merge kept both; keep the right one`);
    }
    seen.set(key, i + 1);
    out.push({ amount: Number(m[1]), key, line: i + 1 });
  });
  return out;
}

export function readBudget(name: string): BudgetLine[] {
  return parseBudget(readFileSync(join(BUDGET_DIR, `${name}.budget`), 'utf-8'), name);
}

/** The ledger's total, or one group's (`<group>/…` keys and the bare `<group>` key). */
export function budget(name: string, group?: string): number {
  return sumBudget(readBudget(name), group);
}

export function sumBudget(lines: BudgetLine[], group?: string): number {
  return lines
    .filter((l) => group === undefined || l.key === group || l.key.startsWith(`${group}/`))
    .reduce((s, l) => s + l.amount, 0);
}
