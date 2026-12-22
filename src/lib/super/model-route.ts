/**
 * A NEW SUPER CHILD'S TOOL AND MODEL, AS THE SERVER SETTLES IT AT JOB START (plan model-bilgisi
 * C4: D8 weak-model check, D9 default fill, D6 reroute while Claude is near its limit).
 *
 * Pure over its inputs (the facts it reads are passed in), so the order is one place and the tests
 * drive every branch: (1) his word names the model: it stands; (2) a Codex or Gemini job with no
 * `--model` takes its row's cell; (3) a `weak` model for a job that writes is refused; then the
 * route runs Claude's policy, and (4) `rerouteClaude`: a Claude job, Claude near its limit, moves to
 * another tool's proven cell on an account that offers it and has room.
 */
import { familiesNamedIn, cellFor, rowOfJob, strengthOf, ROW_NEEDS, type Cell, type FactTool, type WorkRow } from '../model-pick.js';
import { toolModelFact } from '../model-facts.js';
import type { AccountRoom } from './tool-headroom.js';
import { isOpenRouterId } from '../model-id.js';
import { openRouterModel, wordsNameModel as wordsNameOpenRouter } from '../openrouter/catalog.js';
import { listTools } from '../t3-bridge/registry.js';

export type OtherTool = 'codex' | 'antigravity';
export const TOOL_NAME: Record<FactTool, string> = { claude: 'Claude', codex: 'Codex', antigravity: 'Gemini' };

export interface ModelRouteIn {
  tool?: OtherTool;
  model?: string;
  effort?: string;
  mode: string;
  risk?: string;
  worktree: boolean;
  /** His words the job rests on (origin, grants, a verified `--owner-words`). */
  words: readonly string[];
  /** The model is the child's own, kept (an update that changes only the mode): never gated again. */
  keptModel?: boolean;
  /** Tied to Claude: a claude.ai connector, the sleep, the first read. */
  claudeOnly: boolean;
  /** The other tools ready on this Mac now (read only when a reroute is weighed). */
  ready: () => readonly OtherTool[];
  /** No Claude account has room (tool-headroom.ts `claudeNearLimit`). */
  claudeNear: boolean;
  rooms: (tool: FactTool) => readonly AccountRoom[];
  /** The route's own refusals for a candidate (`modelRefusal`, a member crew's `crewToolRefusal`). */
  refused: (tool: OtherTool, model: string) => string | null;
}

export type ModelRouteOut =
  | { ok: false; error: 'model_weak' | 'model_not_connected' | 'model_owner_only'; message: string }
  | {
    ok: true;
    tool?: OtherTool;
    model?: string;
    effort?: string;
    /** Pin the child to this account (it offers the model and has room). */
    account?: string;
    warning?: string;
    filled?: string;
    /** The new tool carries effort in the model id (Gemini): drop the job's own. */
    dropEffort?: true;
    rerouted?: { from: 'claude'; to: OtherTool; model: string; account: string; why: string };
  };

const CLAUDE_WORD = /(?<![a-z])(?:claude|anthropic|opus|sonnet|haiku|fable)(?![a-z])/i;

/** Do his words name this model (its id, or its family: "luna", "astra", "opus")? */
export function wordsNameModel(words: readonly string[], tool: FactTool, model: string): boolean {
  const all = words.join('\n').toLowerCase();
  if (!all || !model) return false;
  if (all.includes(model.toLowerCase())) return true;
  const fam = toolModelFact(tool, model)?.family;
  return !!fam && words.some((w) => familiesNamedIn(w).includes(fam));
}

/** The cell for `row` on `tool` from the accounts with room, and the first such account offering it. */
function cellWithAccount(row: WorkRow, tool: FactTool, rooms: readonly AccountRoom[]): { cell: Cell; account: string } | null {
  const offered = [...new Set(rooms.flatMap((r) => r.offered))];
  const cell = cellFor(row, tool, offered);
  if (!cell) return null;
  const acct = rooms.find((r) => r.offered.includes(cell.id));
  return acct ? { cell, account: acct.id } : null;
}

const priceOf = (tool: FactTool, id: string): number => {
  const p = toolModelFact(tool, id)?.price;
  return p ? p.in + p.out : Infinity;
};

/** The tool of this Mac that runs this OpenRouter model's own family (Claude for `anthropic/…`,
 *  Gemini for `google/gemini…`, Codex for OpenAI's GPT models), or null for any other vendor
 *  (`google/gemma…`, `openai/gpt-oss…`, DeepSeek, Qwen…). */
export function ownToolOf(id: string): FactTool | null {
  const [vendor = '', tail = ''] = id.toLowerCase().split('/');
  if (vendor === 'anthropic') return 'claude';
  if (vendor === 'google' && tail.startsWith('gemini')) return 'antigravity';
  if (vendor === 'openai' && !tail.startsWith('gpt-oss')) return 'codex';
  return null;
}

/** Owner decision lot3jr: is this OpenRouter model's own family's tool installed on this Mac? Then
 *  his talk of that family ("google gemini", "claude sonnet") means the own tool, never the paid
 *  copy. Installed, not signed in: in doubt the gate refuses. */
export function ownToolHere(id: string, installed: (tool: FactTool) => boolean = toolInstalled): boolean {
  const own = ownToolOf(id);
  return !!own && installed(own);
}
function toolInstalled(tool: FactTool): boolean {
  try { return listTools().some((t) => t.tool === tool && t.installed); } catch { return true; }
}

/**
 * D8: the Super never picks an OpenRouter model itself. One runs only when it is connected on this
 * Mac and his own words name it (its id, its name, or a word that finds only it among the connected
 * ones). Null: not an OpenRouter id, or it passes.
 */
export function openRouterGate(model: string, words: readonly string[], home?: string, installed?: (tool: FactTool) => boolean): Extract<ModelRouteOut, { ok: false }> | null {
  if (!isOpenRouterId(model)) return null;
  const row = openRouterModel(model, home);
  if (!row) {
    return { ok: false, error: 'model_not_connected', message: `${model} is not connected on this Mac: he connects it in the model picker or with \`dreamcontext openrouter connect ${model}\`` };
  }
  const ownHere = (id: string): boolean => ownToolHere(id, installed);
  if (!wordsNameOpenRouter(words.join('\n'), model, home, ownHere)) {
    const own = ownHere(model) ? ownToolOf(model) : null;
    const passes = own
      ? `this family's own tool (${TOOL_NAME[own]}) is the one his talk of it means; only the full OpenRouter id "${model}" in his words opens this copy`
      : `one word alone never names it; his words naming it "${row.name}" always pass`;
    return { ok: false, error: 'model_owner_only', message: `${row.name} is an OpenRouter model: it runs only when his own words name it (\`--owner-words "<his words naming it>"\`; the gate refuses rather than guesses: unsure, ask him which model he means; ${passes}); never pick it yourself, use the Model table's cell` };
  }
  return null;
}

export function settleModel(i: ModelRouteIn): ModelRouteOut {
  const tool: FactTool = i.tool ?? 'claude';
  const row = rowOfJob({ mode: i.mode, model: i.model, risk: i.risk, worktree: i.worktree });
  const out: Extract<ModelRouteOut, { ok: true }> = { ok: true };

  // (2) D9: a Codex or Gemini job with no --model takes its row's cell, never the account default.
  let model = i.model;
  if (i.tool && !model) {
    const got = cellWithAccount(row, i.tool, i.rooms(i.tool));
    if (got) {
      model = got.cell.id;
      out.model = model;
      if (i.tool === 'codex' && !i.effort) out.effort = got.cell.effort;
      out.account = got.account;
      out.filled = `no --model: the Model table's ${row} cell, ${model}${got.cell.proven ? '' : ' (not proven for this row)'}`;
    }
  }

  // OpenRouter (D8, D9): his named choice, so no table check or warning; the gate, unless kept.
  if (model && isOpenRouterId(model)) {
    if (!i.keptModel) {
      const gate = openRouterGate(model, i.words);
      if (gate) return gate;
    }
    return out;
  }

  // (1)+(3) D8: a weak model for a job that writes is refused, unless his word names it. Only the
  // find row writes nothing (rowOfJob: nothing else in a job says it is read-only).
  const writes = row !== 'find';
  if (model && model !== 'default' && !wordsNameModel(i.words, tool, model)) {
    const st = strengthOf(tool, model);
    if (!st) {
      if (i.tool) out.warning = `${model} is not in the model table`;
    } else if (st[row] === 'weak') {
      if (writes) {
        const cell = cellWithAccount(row, tool, i.rooms(tool))?.cell ?? cellFor(row, tool, i.rooms(tool).flatMap((r) => r.offered));
        const fix = cell ? `use \`--model ${cell.id}\`${cell.effort ? ` --effort ${cell.effort}` : ''} (the Model table's ${row} cell)` : `this tool has no model for ${row} work: use another tool's ${row} cell`;
        return { ok: false, error: 'model_weak', message: `${model} is weak for ${row} work and this job writes: ${fix}; a model his own words name always passes (\`--owner-words "<his words naming it>"\`)` };
      }
      out.warning = `${model} is weak for ${row} work: started because it writes nothing`;
    } else if (ROW_NEEDS[row] === 'strong' && st[row] !== 'strong') {
      out.warning = `${model} is not proven for ${row} work`;
    }
  }

  return out;
}

/**
 * (4) D6: a Claude job, Claude near its limit, moves at its start; nothing waits. The route calls
 * it only AFTER Claude's own policy passed the job (a refusal stays a refusal: review r1 edge 2),
 * with the model and effort that policy settled, and only when a window can open the child now
 * (a moved job rides only on the window's spawn: review r1 edge 3). null: it stays on Claude.
 */
export function rerouteClaude(i: Omit<ModelRouteIn, 'tool'>): Extract<ModelRouteOut, { ok: true }> | null {
  const row = rowOfJob({ mode: i.mode, model: i.model, risk: i.risk, worktree: i.worktree });
  if (i.claudeNear && !i.claudeOnly && !i.words.some((w) => CLAUDE_WORD.test(w))) {
    let best: { tool: OtherTool; cell: Cell; account: string } | null = null;
    for (const t of i.ready()) {
      const got = cellWithAccount(row, t, i.rooms(t));
      if (!got || !got.cell.proven || i.refused(t, got.cell.id)) continue;
      const better = !best || priceOf(t, got.cell.id) < priceOf(best.tool, best.cell.id)
        || (priceOf(t, got.cell.id) === priceOf(best.tool, best.cell.id) && (got.cell.speedRank ?? 99) < (best.cell.speedRank ?? 99));
      if (better) best = { tool: t, cell: got.cell, account: got.account };
    }
    if (best) {
      const why = 'Claude near its limit';
      return {
        ok: true, tool: best.tool, model: best.cell.id,
        ...(best.cell.effort ? { effort: i.effort ?? best.cell.effort } : { dropEffort: true as const }),
        account: best.account,
        rerouted: { from: 'claude', to: best.tool, model: best.cell.id, account: best.account, why },
      };
    }
  }
  return null;
}

/** The row suffix a moved job carries (app UI language: English). */
export const reroutedSuffix = (to: OtherTool, why = 'Claude near its limit'): string => ` (on ${TOOL_NAME[to]}: ${why})`;
