/**
 * THE ONE MODEL PICKER (plan model-bilgisi D3, C2). Pure: the same input gives the same cell.
 *
 * Every reader decides a model here and nowhere else: the Super's Model table in
 * `## Tools on this Mac`, the delegate route's weak-model check, its default fill for a Codex or
 * Gemini job with no `--model`, and the reroute when Claude is near its limit. The facts are
 * `TOOL_MODEL_FACTS` (model-facts.ts); the ids are what this Mac's catalog offers.
 */
import { TOOL_MODEL_FACTS, toolModelFact, WORK_ROWS, type FactTool, type Strength, type ToolModelFact, type WorkRow } from './model-facts.js';

export { WORK_ROWS, type WorkRow, type Strength, type FactTool };

/** What each row needs (D2): find and write `ok`, code and plan `strong`. */
export const ROW_NEEDS: Readonly<Record<WorkRow, Strength>> = Object.freeze({ find: 'ok', write: 'ok', code: 'strong', plan: 'strong' });
/** Each row's effort (D2). */
export const ROW_EFFORT: Readonly<Record<WorkRow, string>> = Object.freeze({ find: 'low', write: 'medium', code: 'medium', plan: 'high' });
/** What goes in each row, in the words the table prints. */
export const ROW_WORDS: Readonly<Record<WorkRow, string>> = Object.freeze({
  find: 'lookup or research that changes nothing',
  write: '1-3 file fix, merge, build, install, chores',
  code: 'multi-file develop, bug with a repro, diagnosis',
  plan: 'plans; security, money, data migration',
});

const RANK: Record<Strength, number> = { weak: 0, ok: 1, strong: 2 };
const meets = (have: Strength, need: Strength): boolean => RANK[have] >= RANK[need];

export interface Cell {
  tool: FactTool;
  /** The id to pass as `--model` (a Gemini id carries its effort). */
  id: string;
  /** The `--effort` to pass; '' when the id carries it (Gemini). */
  effort: string;
  family: string;
  /** false: no model of the tool meets the row; this is its strongest `ok` one, shown `<id>?`. */
  proven: boolean;
  speedRank: number | null;
}

/** The strengths of `id` on `tool`, or null when the table does not know it. */
export function strengthOf(tool: string, id: string): Readonly<Record<WorkRow, Strength>> | null {
  return toolModelFact(tool, id)?.strength ?? null;
}

/**
 * The row a job is (D3): plan mode or a risk → plan; develop → code; a basic job: the row of the
 * Claude alias it names (opus/fable → code, haiku with no worktree → find), else write (any other
 * model, none, or a worktree).
 */
export function rowOfJob(j: { mode?: string; model?: string; risk?: string; worktree?: boolean }): WorkRow {
  if (j.mode === 'plan' || j.risk) return 'plan';
  if (j.mode === 'develop') return 'code';
  const m = (j.model ?? '').toLowerCase();
  // Nothing in a job says it is read-only (a merge, build or chore writes with no worktree), so a
  // basic job is `write`; only a Claude job the Super put on haiku is `find` (review r1 edge 1).
  return /opus|fable/.test(m) ? 'code' : /haiku/.test(m) && !j.worktree ? 'find' : 'write';
}

/** A version number in an id (`gpt-6.3-astra` → [6, 3]); none = []. */
function versionOf(id: string): number[] {
  const m = /(?:^|-)(\d+(?:\.\d+)*)(?=-|$)/.exec(id);
  return m ? m[1]!.split('.').map(Number) : [];
}
/** Is `a` a newer id of the family than `b`? An id with no version is the family's alias (Claude's
 *  `opus`), which always names its newest model. */
function newer(a: string, b: string): boolean {
  const x = versionOf(a), y = versionOf(b);
  if (!x.length || !y.length) return !x.length && y.length > 0;
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d) return d > 0;
  }
  return false;
}

const GEMINI_EFFORT = /-(minimal|low|medium|high|xhigh|max)$/;
const baseOf = (tool: FactTool, id: string): string => (tool === 'antigravity' ? id.replace(GEMINI_EFFORT, '') : id);
const EFFORT_LADDER = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

/** The id of `base` with the effort nearest `effort` among the offered ones (Gemini). */
function geminiIdFor(base: string, effort: string, offered: readonly string[]): string {
  const have = offered.filter((o) => o.replace(GEMINI_EFFORT, '') === base);
  const want = EFFORT_LADDER.indexOf(effort);
  let best: string | null = null;
  let bestGap = Infinity;
  for (const o of have) {
    const e = GEMINI_EFFORT.exec(o)?.[1];
    const gap = e ? Math.abs(EFFORT_LADDER.indexOf(e) - want) : 99;
    if (gap < bestGap) { best = o; bestGap = gap; }
  }
  return best ?? base;
}

/** Per family of `tool`, the newest offered id (base form for Gemini). Unknown ids drop out. */
function newestByFamily(tool: FactTool, offered: readonly string[]): Map<ToolModelFact, string> {
  const out = new Map<ToolModelFact, string>();
  for (const raw of offered) {
    const id = baseOf(tool, raw.trim());
    const f = toolModelFact(tool, id);
    if (!f || !f.cell) continue;
    const cur = out.get(f);
    if (cur === undefined || newer(id, cur)) out.set(f, id);
  }
  return out;
}

const priceKey = (f: ToolModelFact): number => (f.price ? f.price.in + f.price.out : Infinity);
const speedKey = (f: ToolModelFact): number => f.speedRank ?? Infinity;
const order = (f: ToolModelFact): number => TOOL_MODEL_FACTS.indexOf(f);

/**
 * The cell for `row` on `tool` from the ids it offers: the cheapest family meeting the row's need
 * (unknown price = the dearest; tie → faster, then table order). None meets it: the tool's
 * strongest `ok` family for the row, `proven: false`. Every family `weak` (or none known): null.
 * Never a `weak` model.
 */
export function cellFor(row: WorkRow, tool: FactTool, offered: readonly string[]): Cell | null {
  const fams = newestByFamily(tool, offered);
  if (!fams.size) return null;
  const need = ROW_NEEDS[row];
  const rows = [...fams.keys()];
  const sorted = (xs: ToolModelFact[]): ToolModelFact[] => [...xs].sort((a, b) => priceKey(a) - priceKey(b) || speedKey(a) - speedKey(b) || order(a) - order(b));
  let pick = sorted(rows.filter((f) => meets(f.strength[row], need)))[0];
  let proven = true;
  if (!pick) {
    pick = sorted(rows.filter((f) => f.strength[row] === 'ok'))[0];
    proven = false;
  }
  if (!pick) return null;
  const base = fams.get(pick)!;
  const effort = ROW_EFFORT[row];
  return tool === 'antigravity'
    ? { tool, id: geminiIdFor(base, effort, offered), effort: '', family: pick.family, proven, speedRank: pick.speedRank }
    : { tool, id: base, effort, family: pick.family, proven, speedRank: pick.speedRank };
}

export type Grid = Record<WorkRow, Partial<Record<FactTool, Cell | null>>>;

/** Every row's cell for every tool given (the ready ones). */
export function grid(offeredByTool: Partial<Record<FactTool, readonly string[]>>): Grid {
  const g = {} as Grid;
  for (const row of WORK_ROWS) {
    g[row] = {};
    for (const [tool, ids] of Object.entries(offeredByTool) as [FactTool, readonly string[]][]) g[row][tool] = cellFor(row, tool, ids ?? []);
  }
  return g;
}

/** The fastest cell of a row (ties all count); a cell with no known speed is never the fastest. */
export function fastestIn(cells: Partial<Record<FactTool, Cell | null>>): Set<FactTool> {
  const known = (Object.entries(cells) as [FactTool, Cell | null][]).filter(([, c]) => c && c.speedRank !== null);
  if (known.length < 2) return new Set();
  const best = Math.min(...known.map(([, c]) => c!.speedRank as number));
  return new Set(known.filter(([, c]) => c!.speedRank === best).map(([t]) => t));
}

/** A cell as the table prints it: `<id> <effort>`, `?` when not proven. */
export function cellText(c: Cell | null): string {
  if (!c) return '-';
  return `${c.id}${c.effort ? ` ${c.effort}` : ''}${c.proven ? '' : '?'}`;
}

/** The family name a word of his message points at (`luna`, `astra`, `opus`), for D8's "his word". */
export function familiesNamedIn(words: string): string[] {
  const w = words.toLowerCase();
  return [...new Set(TOOL_MODEL_FACTS.filter((f) => new RegExp(`(?<![a-z])${f.family}(?![a-z])`).test(w)).map((f) => f.family))];
}
