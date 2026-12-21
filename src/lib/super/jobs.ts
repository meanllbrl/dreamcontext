import { createHash } from 'node:crypto';
import { sanitizeModel } from '../claude-args.js';
import { MAX_BRIEF, MAX_TITLE, OWED_ID_RE, SUPER_SLUG_RE, TASK_SLUG_RE, type SuperChildTool } from './types.js';
import { WHERE_TARGETS, isWhereTarget, type WhereTarget } from './where.js';
import { parseMcpNames } from './lean-mcp.js';
import { isOpenRouterEngine, isOpenRouterId, toolForModelId } from '../model-id.js';
import { ownerBrief } from './owner-brief.js';

/**
 * One job as `super delegate`, `super pool add` and `delegate --from` take it (plan r4 D9): ONE
 * parser for all three, and the store's pool sanitizer reads every pooled row back through it,
 * so a row on disk can never hold a field a verb would refuse.
 */

export const JOB_MODES = ['basic', 'plan', 'develop'] as const;
export const JOB_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
/** The longest prompt `delegate` takes (a pooled one is capped lower, MAX_POOL_PROMPT bytes). */
export const MAX_JOB_PROMPT = 100_000;
const REPO_NAME_RE = /^[A-Za-z0-9._-]{1,100}$/;
const BASE_RE = /^[A-Za-z0-9._/-]{1,200}$/;

export interface Job {
  prompt: string;
  title: string;
  brief: string;
  mode: string;
  model?: string;
  effort?: string;
  /** The linked repo to make a worktree of. */
  worktree?: string;
  slug?: string;
  base?: string;
  task?: string;
  /** Where the owner wants its result (`--target`, where.ts K1). */
  target?: WhereTarget;
  /** The step debt it carries out (`--step <owed id>`, K2): its done at the target closes it. */
  step?: string;
  /** The user's MCP servers the job depends on (`--mcp a,b`), for the sign-in check. Since owner
   *  2026-11-26 a delegated child starts with the project's whole set; these never narrow it
   *  (lean-mcp.ts `childMcpNarrowed`). Syntax here; existence is the route's (it needs the vault). */
  mcp?: string[];
  /** The child runs on this tool (Track T W4). Absent = Claude. */
  tool?: SuperChildTool;
  /** The tool account the server pinned (plan model-bilgisi D6, D9): set ONLY by the server, never
   *  parsed from a verb's body. It offers the job's model and has room. */
  account?: string;
  /**
   * `delegate --fast|--full` (plan sirket-yavaslik D3): the lane the server writes into the
   * worktree's git folder. Only with a worktree; the code still checks the diff (run-lane.ts).
   */
  laneIntent?: 'fast' | 'full';
  /** `delegate --job sleep`: the owner's brain-sleep child, the one delegated child that may run `sleep start`. */
  sleep?: true;
  /** The due agent migration task ids (`delegate --migration`): set ONLY by the server, never
   *  parsed from a verb's body, so `pool add` or a plain `delegate` can never carry it. */
  migration?: string[];
}

// eslint-disable-next-line no-control-regex
export const oneLine = (s: string): string => s.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

export function firstLine(text: string, max: number): string {
  const line = text.split('\n').map((s) => s.trim()).find(Boolean) ?? '';
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

export function promptHash(prompt: string): string {
  return createHash('sha1').update(prompt).digest('hex');
}

/** The job in `b`, or why it is refused. The task FILE is checked by the route (it needs the
 *  vault); here only its slug. */
export function parseJob(b: Record<string, unknown>): { job: Job } | { error: string } {
  const prompt = typeof b.prompt === 'string' ? b.prompt : '';
  if (!prompt.trim()) return { error: '--prompt is required' };
  if (prompt.length > MAX_JOB_PROMPT) return { error: 'the prompt is too long' };
  const mode = str(b.mode) ?? 'basic';
  if (!(JOB_MODES as readonly string[]).includes(mode)) return { error: `mode must be one of ${JOB_MODES.join(' | ')}` };
  const model = str(b.model);
  if (model && !sanitizeModel(model)) return { error: 'model is not a model id' };
  const effort = str(b.effort);
  if (effort && !(JOB_EFFORTS as readonly string[]).includes(effort)) return { error: `effort must be one of ${JOB_EFFORTS.join(' | ')}` };
  const worktree = str(b.worktree);
  if (worktree && !REPO_NAME_RE.test(worktree)) return { error: 'worktree names a linked repo' };
  const slug = str(b.slug);
  if (slug && !SUPER_SLUG_RE.test(slug)) return { error: 'slug must be a-z, 0-9 and -, starting with a letter or digit, at most 60 characters' };
  const base = str(b.base);
  if (base && (!BASE_RE.test(base) || base.startsWith('-') || base.includes('..'))) return { error: 'base must be a branch, tag or commit' };
  const task = str(b.task);
  if (task && !TASK_SLUG_RE.test(task)) return { error: 'task is a task slug (a-z, 0-9, -)' };
  const target = str(b.target);
  if (target && !isWhereTarget(target)) return { error: `target must be one of ${WHERE_TARGETS.join(' | ')}` };
  const step = str(b.step);
  if (step && !OWED_ID_RE.test(step)) return { error: 'step is an owed id (o<n>) from a kind=step line' };
  const mcp = parseMcpNames(b.mcp);
  if ('error' in mcp) return { error: mcp.error };
  // An OpenRouter model runs on Codex on every lead (plan openrouter-modeller D9): a call naming
  // none takes Codex here too, so a raw route call never starts it on Claude.
  const tool = str(b.tool) ?? toolForModelId(model) ?? undefined;
  if (tool && tool !== 'claude' && tool !== 'codex' && tool !== 'antigravity') return { error: 'tool must be claude, codex or antigravity' };
  if (model && isOpenRouterId(model) && !isOpenRouterEngine(tool)) return { error: `${model} is an OpenRouter model: it runs on Codex (--tool codex)` };
  const laneIntent = str(b.laneIntent);
  if (laneIntent && laneIntent !== 'fast' && laneIntent !== 'full') return { error: 'laneIntent must be fast or full' };
  if (laneIntent && !worktree) return { error: '--fast and --full need --worktree: the lane lives in the worktree' };
  const jobKind = str(b.job);
  if (jobKind && jobKind !== 'sleep') return { error: 'job must be sleep' };
  const sleep = jobKind === 'sleep' || b.sleep === true;
  // The brief is his title for the job: never the mode, model or effort (owner-brief.ts, C4).
  const brief = ownerBrief(oneLine(str(b.brief) ?? '')).slice(0, MAX_BRIEF);
  const title = (brief || firstLine(prompt, 60)).slice(0, MAX_TITLE);
  return {
    job: {
      prompt, title, brief, mode,
      ...(model ? { model } : {}), ...(effort ? { effort } : {}),
      ...(worktree ? { worktree } : {}), ...(slug ? { slug } : {}), ...(base ? { base } : {}),
      ...(task ? { task } : {}),
      ...(target && isWhereTarget(target) ? { target } : {}),
      ...(step ? { step } : {}),
      ...(mcp.names.length ? { mcp: mcp.names } : {}),
      ...(tool === 'codex' || tool === 'antigravity' ? { tool } : {}),
      ...(laneIntent === 'fast' || laneIntent === 'full' ? { laneIntent } : {}),
      ...(sleep ? { sleep: true as const } : {}),
    },
  };
}
