/**
 * The D6 ladder (plan gemini-esitlik): where a turn refused for capacity is answered next.
 *
 *  1. The same model at another effort: the chosen effort downward first, then upward.
 *  2. The next model of the same tool, in the adapter's family order. Only families in that order
 *     are candidates, so a model of another vendor that a tool also lists is never picked.
 *  3. Never another account and never another tool: this module takes neither as an input.
 *
 * A model (at an effort) with a live capacity mark is skipped. A limit is not this ladder's: the
 * existing account chooser handles it, and {@link fallbackFrame} only reports what it did.
 * {@link shouldRetry}: a refused turn that already ran a tool is never retried.
 */
import type { FallbackFrame, ModelInfo } from '../contract.js';
import { FALLBACK_SUBTYPE } from '../contract.js';
import { capacityUntil } from './capacity.js';

export interface LadderInput {
  tool: string;
  account: string | null;
  /** The model the refused turn ran on (a `ModelInfo.id`). */
  model: string;
  effort: string | null;
  models: ModelInfo[];
  familyOrder: string[];
  now?: number;
  /** Where the capacity marks live (tests). */
  home?: string;
  /**
   * The exact id sent for a model at an effort, which is what a mark is keyed by. Default: the
   * model id with `-<effort>` appended when an effort is set, else the model id alone.
   */
  sentId?: (model: string, effort: string | null) => string;
}

export const defaultSentId = (model: string, effort: string | null): string => (effort ? `${model}-${effort}` : model);

/** The effort order for a retry on the same model: below the chosen one, nearest first, then above it. */
export function effortOrder(efforts: readonly string[], chosen: string | null): string[] {
  const at = chosen === null ? -1 : efforts.indexOf(chosen);
  if (at < 0) return [];
  const down = efforts.slice(0, at).reverse();
  const up = efforts.slice(at + 1);
  return [...down, ...up];
}

/** The effort to try first on another model: the chosen one when it has it, then its others highest first. */
function effortsOnNext(efforts: readonly string[], chosen: string | null): Array<string | null> {
  if (!efforts.length) return [null];
  const rest = [...efforts].reverse().filter((e) => e !== chosen);
  return chosen !== null && efforts.includes(chosen) ? [chosen, ...rest] : rest;
}

/** Where to answer the refused turn next, or null when the ladder is out of rungs. */
export function nextOnCapacity(i: LadderInput): { model: string; effort: string | null } | null {
  const now = i.now ?? Date.now();
  const sent = i.sentId ?? defaultSentId;
  const marked = (m: ModelInfo, effort: string | null): boolean => {
    const e = effort === null ? undefined : m.efforts.find((x) => x.id === effort);
    if (e?.capacityUntil !== undefined && e.capacityUntil > now) return true;
    const o = { now, ...(i.home ? { home: i.home } : {}) };
    return capacityUntil(i.tool, i.account, sent(m.id, effort), o) !== null;
  };
  const famRank = (m: ModelInfo): number => i.familyOrder.indexOf(m.family);
  const current = i.models.find((m) => m.id === i.model);
  if (!current || famRank(current) < 0) return null;

  // 1. The same model at another effort.
  for (const e of effortOrder(current.efforts.map((x) => x.id), i.effort)) {
    if (!marked(current, e)) return { model: current.id, effort: e };
  }

  // 2. The next models, by family order, keeping the list's order inside a family.
  const ranked = i.models
    .map((m, at) => ({ m, at, rank: famRank(m) }))
    .filter((x) => x.rank >= 0)
    .sort((a, b) => a.rank - b.rank || a.at - b.at)
    .map((x) => x.m);
  const from = ranked.findIndex((m) => m.id === current.id);
  for (const m of ranked.slice(from + 1)) {
    for (const e of effortsOnNext(m.efforts.map((x) => x.id), i.effort)) {
      if (!marked(m, e)) return { model: m.id, effort: e };
    }
  }
  return null;
}

/** D6: retry only when the refused turn ran no tool call. */
export function shouldRetry(ranTools: readonly string[]): boolean {
  return ranTools.length === 0;
}

export interface FrameInput {
  reason: 'capacity' | 'limit';
  from: { model: string; effort?: string | null; account?: string | null };
  to: { model: string; effort?: string | null; account?: string | null } | null;
  ranTools?: readonly string[];
}

/** The C5 frame for one fallback step (`to: null` = stopped). */
export function fallbackFrame(f: FrameInput): FallbackFrame {
  const side = (s: { model: string; effort?: string | null; account?: string | null }) => ({ model: s.model, effort: s.effort ?? null, account: s.account ?? null });
  return {
    type: 'system',
    subtype: FALLBACK_SUBTYPE as 'dc_fallback',
    reason: f.reason,
    from: side(f.from),
    to: f.to ? side(f.to) : null,
    ranTools: [...(f.ranTools ?? [])],
  };
}

/** True when `v` is a C5 fallback frame (what `Banners.tsx` and headless results read). */
export function isFallbackFrame(v: unknown): v is FallbackFrame {
  if (!v || typeof v !== 'object') return false;
  const f = v as Record<string, unknown>;
  const side = (s: unknown): boolean => !!s && typeof s === 'object' && typeof (s as { model?: unknown }).model === 'string';
  return f.type === 'system' && f.subtype === FALLBACK_SUBTYPE && (f.reason === 'capacity' || f.reason === 'limit')
    && side(f.from) && (f.to === null || side(f.to)) && Array.isArray(f.ranTools);
}

/**
 * The ladder's step for one capacity refusal, as one decision: where to go next and the frame to
 * emit. When a tool already ran, or no rung is left, `to` is null and the frame says it stopped.
 */
export function capacityStep(i: LadderInput & { ranTools: readonly string[] }): { next: { model: string; effort: string | null } | null; frame: FallbackFrame } {
  const next = shouldRetry(i.ranTools) ? nextOnCapacity(i) : null;
  return {
    next,
    frame: fallbackFrame({
      reason: 'capacity',
      from: { model: i.model, effort: i.effort, account: i.account },
      // Capacity never changes account (S5): the account on `to` is the one it came from.
      to: next ? { model: next.model, effort: next.effort, account: i.account } : null,
      ranTools: i.ranTools,
    }),
  };
}
