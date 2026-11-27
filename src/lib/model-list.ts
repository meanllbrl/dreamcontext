/**
 * The models a picker offers, from ONE list.
 *
 * Two places read it: the Chat composer's model menu (`GET /api/agent/model-config`, which adds
 * prices and the user's defaults) and the AI Team's temporary model, which validates an owner's
 * pick against it before a spawn. A second copy of the list is exactly the drift that would let
 * the menu offer a model the server then refuses.
 *
 * A LEAF module: no disk, no process. The caller reads `~/.claude.json` and passes it in.
 */

import { LEGACY_MODEL_FACTS, MODEL_FACTS, type ModelFamilyKey } from './model-facts.js';

export interface ModelOption {
  id: string;
  label: string;
}

/** The aliases every Claude Code install understands. */
export const BASE_MODEL_OPTIONS: readonly ModelOption[] = Object.freeze(
  MODEL_FACTS.map((m) => ({ id: m.alias, label: m.label })),
);

/** Older versions, by exact id: the picker's Legacy group. Never part of the alias list. */
export const LEGACY_MODEL_OPTIONS: readonly (ModelOption & { efforts: string[] })[] = Object.freeze(
  LEGACY_MODEL_FACTS.map((m) => ({ id: m.id, label: m.label, efforts: [...m.efforts] })),
);

/** The picker id of whatever a transcript or setting reports: a legacy version keeps its own id
 *  (the `[1m]` tag and date stamp the CLI adds are dropped), anything else its family alias.
 *  `legacyIds`: the resolved Legacy group ({@link resolveClaudeModels}); the static one by default. */
export function modelPickerId(full: string, legacyIds?: readonly string[]): string {
  const bare = (full || '').toLowerCase().replace(/\[[^\]]*\]$/, '').replace(/-\d{8}$/, '');
  const legacy = legacyIds ?? LEGACY_MODEL_FACTS.map((m) => m.id);
  return legacy.includes(bare) ? bare : modelAlias(full);
}

// ── The current model of each family, resolved from what Claude Code itself reports ──────
//
// Owner, 2026-11-26: "bu model numaraları ve isimleri dinamik olmalı". The aliases (`opus`,
// `sonnet`, `haiku`, `fable`) are what Claude Code resolves to the newest model of the family; the
// label the picker prints must follow that, not a table written at build time. The ids come from
// (a) Claude Code's own model caches in `~/.claude.json` (`additionalModelCostsCache` keys and
// `additionalModelOptionsCache` values, refreshed by the CLI from Anthropic) and (b) the ids real
// sessions reported (`message.model`, see `model-seen.ts`). The newest version per family is the
// current one; `MODEL_FACTS` is only the floor, so offline the build's own table stands.

const CLAUDE_ID_RE = /^claude-(opus|sonnet|haiku|fable)-(\d{1,2})(?:-(\d{1,2}))?(?:-\d{8})?(?:\[[^\]]*\])?$/i;

/** A real Claude model id taken apart, or null: `claude-opus-5-6[1m]` → opus, [5, 6], `claude-opus-5-6`. */
export function parseClaudeModelId(raw: string): { family: ModelFamilyKey; version: number[]; id: string } | null {
  const m = CLAUDE_ID_RE.exec((raw ?? '').trim());
  if (!m) return null;
  const family = m[1].toLowerCase() as ModelFamilyKey;
  const version = m[3] !== undefined ? [Number(m[2]), Number(m[3])] : [Number(m[2])];
  return { family, version, id: `claude-${family}-${version.join('-')}` };
}

/** `claude-opus-5-6` → "Opus 5.6", `claude-haiku-4-5-20251001` → "Haiku 4.5", `claude-opus-5` → "Opus 5". Null when it is not a Claude id. */
export function modelLabelFromId(raw: string): string | null {
  const p = parseClaudeModelId(raw);
  if (!p) return null;
  return `${p.family.charAt(0).toUpperCase()}${p.family.slice(1)} ${p.version.join('.')}`;
}

function compareVersion(a: number[], b: number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** Every model id Claude Code's own caches in `~/.claude.json` name. */
export function claudeCachedModelIds(globalJson: Record<string, unknown> | null): string[] {
  const out: string[] = [];
  const costs = globalJson?.additionalModelCostsCache;
  if (costs && typeof costs === 'object' && !Array.isArray(costs)) out.push(...Object.keys(costs));
  const opts = globalJson?.additionalModelOptionsCache;
  if (Array.isArray(opts)) for (const o of opts) {
    const v = (o as { value?: unknown })?.value;
    if (typeof v === 'string') out.push(v);
  }
  return out;
}

const ALL_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

export interface ResolvedClaudeModels {
  /** One row per family, alias id, label from the real current id ("Opus 5.6"), picker order. */
  current: (ModelOption & { modelId: string })[];
  /** The Legacy group: a former current version first in its family, then the static list. */
  legacy: (ModelOption & { efforts: string[] })[];
}

/**
 * The newest id of each family among the build's own (`MODEL_FACTS`) and the `known` ids, as the
 * picker's rows. A version newer than this build's becomes the current row; the build's own
 * current version (and any between) moves to Legacy by itself. Ids that are not real Claude ids
 * are ignored, so a cache that holds junk can only leave the build's table standing.
 */
export function resolveClaudeModels(known: Iterable<string>): ResolvedClaudeModels {
  const parsed = [...known].map(parseClaudeModelId).filter((p): p is NonNullable<typeof p> => p !== null);
  const current: ResolvedClaudeModels['current'] = [];
  const legacy: ResolvedClaudeModels['legacy'] = [];
  const staticLegacy = new Set(LEGACY_MODEL_FACTS.map((m) => m.id));
  for (const fact of MODEL_FACTS) {
    const floor = parseClaudeModelId(fact.id);
    const ids = new Map<string, number[]>();
    if (floor) ids.set(floor.id, floor.version);
    for (const p of parsed) {
      if (p.family !== fact.family) continue;
      if (floor && compareVersion(p.version, floor.version) < 0) continue;
      ids.set(p.id, p.version);
    }
    const ranked = [...ids.entries()].sort((a, b) => compareVersion(b[1], a[1]));
    const best = ranked[0]?.[0] ?? fact.id;
    current.push({ id: fact.alias, label: modelLabelFromId(best) ?? fact.label, modelId: best });
    for (const [id] of ranked.slice(1)) {
      if (!staticLegacy.has(id)) legacy.push({ id, label: modelLabelFromId(id) ?? id, efforts: [...ALL_EFFORTS] });
    }
    for (const m of LEGACY_MODEL_FACTS) if (m.family === fact.family) legacy.push({ id: m.id, label: m.label, efforts: [...m.efforts] });
  }
  return { current, legacy };
}

/** Map any full model id / alias to our short alias bucket (opus/sonnet/haiku/fable). */
export function modelAlias(full: string): string {
  const s = (full || '').toLowerCase();
  for (const m of MODEL_FACTS) if (s.includes(m.family)) return m.alias;
  return full || '';
}

/**
 * The base list plus the extra models the CLI itself has cached as available
 * (`additionalModelOptionsCache` in `~/.claude.json`), deduped by alias. `globalJson` is that
 * file parsed, or null when it could not be read. The base rows carry the label of the family's
 * real current model ({@link resolveClaudeModels} over the CLI's caches and `seenIds`, session ids).
 */
export function modelOptionsFrom(globalJson: Record<string, unknown> | null, seenIds: Iterable<string> = []): ModelOption[] {
  const resolved = resolveClaudeModels([...claudeCachedModelIds(globalJson), ...seenIds]).current;
  const cache = globalJson?.additionalModelOptionsCache;
  const extras: ModelOption[] = Array.isArray(cache)
    ? cache
        .map((m) => {
          const v = String((m as { value?: unknown })?.value ?? '');
          const id = modelAlias(v);
          return { id, label: String((m as { label?: unknown })?.label ?? id) };
        })
        .filter((m) => m.id)
    : [];
  const seen = new Set(BASE_MODEL_OPTIONS.map((m) => m.id));
  const models = BASE_MODEL_OPTIONS.map((m) => ({ ...m, label: resolved.find((r) => r.id === m.id)?.label ?? m.label }));
  for (const e of extras) if (!seen.has(e.id)) { seen.add(e.id); models.push(e); }
  return models;
}
