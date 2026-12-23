/**
 * How big is this model's context window? The ONE answer: the composer's ring, the usage popover,
 * the warning colour and the hand-off reminder all divide by it.
 *
 * What the RUN reports wins, for every tool: a list's number is not always the window a run gets
 * (Codex keeps 5% back, and caps a model it has no row for: `openrouter/codex-catalog.ts`).
 *
 * Before a run has said anything: an OpenRouter model's connected row, Codex's own model cache.
 * Claude keeps its own rule ({@link claudeWindow}). Nothing known is `null`, never a guess.
 *
 * The dashboard cannot import this (separate bundle): the bridge sends it the answer on the wire
 * (`dc_context_window`), and only Claude's rule and {@link fitLadderToWindow} are mirrored there
 * (`dashboard/src/lib/agentComposer.ts`, pinned by tests/unit/context-window.test.ts).
 */
import { homedir } from 'node:os';
import { defaultToolId, resolveToolId } from './agent-runtime/index.js';
import { isOpenRouterEngine, isOpenRouterId } from './model-id.js';
import { claudeWindow } from './model-facts.js';
import { codexCachedWindow } from './model-probes/codex.js';
import { openRouterModel } from './openrouter/catalog.js';

export interface ContextWindowQuery {
  /** The running model's id; empty = the account's default, whatever it is. */
  model: string;
  /** The tool that runs it. Absent = the default tool (Claude). */
  tool?: string | null;
  /** The window the run itself reported, when it did. */
  reported?: number | null;
  /** Tokens in use: only Claude's rule reads it (a footprint past 200k proves the 1M window). */
  used?: number;
  /** The Codex account folder the chat runs on (its own model cache). Default `~/.codex`. */
  codexDir?: string;
  home?: string;
}

/** The window in tokens, or null when nobody knows it. */
export function contextWindowOf(q: ContextWindowQuery): number | null {
  if (typeof q.reported === 'number' && Number.isFinite(q.reported) && q.reported > 0) return q.reported;
  const home = q.home ?? homedir();
  if (isOpenRouterId(q.model)) return openRouterModel(q.model, home)?.contextLength || null;
  if (isOpenRouterEngine(q.tool)) return codexCachedWindow(q.model, q.codexDir, home);
  if (!q.tool || resolveToolId(q.tool) === defaultToolId()) return claudeWindow(q.used ?? 0, q.model);
  return null;
}
