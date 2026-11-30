/**
 * The models a picker offers, from ONE list.
 *
 * The list itself is the tool's (`model-catalog.ts`); this module shapes it for the pickers and
 * reads Claude ids. A LEAF module: no disk, no process.
 */

import { LEGACY_MODEL_FACTS, MODEL_FACTS, type ModelFamilyKey } from './model-facts.js';
import type { CatalogModel } from './model-catalog.js';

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

/** A row the picker id is read against: the catalog's `id`, `resolvedId` and `legacy`. */
export type PickerRow = Pick<CatalogModel, 'id' | 'resolvedId' | 'legacy'>;

/** The build's own rows, for a caller with no catalog list: the aliases and the Legacy ids. */
const STATIC_PICKER_ROWS: readonly PickerRow[] = Object.freeze([
  ...MODEL_FACTS.map((m) => ({ id: m.alias, resolvedId: m.id, legacy: false })),
  ...LEGACY_MODEL_FACTS.map((m) => ({ id: m.id, resolvedId: null, legacy: true })),
]);

/**
 * The picker id of whatever a transcript or setting reports, read against the rows the tool
 * lists (`model-catalog.ts`; the build's own rows by default). ONE rule, compared in canonical
 * form (the `[1m]` tag and the date stamp dropped) on both sides:
 *   - the id a current alias row resolves to -> that alias (`claude-opus-5-6` -> `opus`);
 *   - a Legacy row's id -> that row's OWN id, as listed (`claude-haiku-4-5` -> `claude-haiku-4-5-20251001`);
 *   - any other exact Claude id -> itself: an older version the list no longer names is never
 *     shown as the current model of its family;
 *   - an alias or a non-Claude value -> its family alias, as before.
 */
export function modelPickerId(full: string, rows: readonly PickerRow[] = STATIC_PICKER_ROWS): string {
  return modelPickerIdIn(full, [rows]);
}

/** The row of ONE account's list that names this exact Claude id, or null when it names none. */
function namedIn(id: string, rows: readonly PickerRow[]): string | null {
  const canon = (v: string | null): string | null => (v ? parseClaudeModelId(v)?.id ?? null : null);
  const current = rows.find((r) => !r.legacy && canon(r.resolvedId) === id);
  if (current) return current.id;
  return rows.find((r) => r.legacy && (canon(r.id) === id || canon(r.resolvedId) === id))?.id ?? null;
}

/**
 * {@link modelPickerId} over several accounts' lists, in order of authority (the account that
 * ran it, or the start account, first). The FIRST list that names the id decides, as a whole:
 * another account's alias resolving to an older id (a failed probe left it on the build's
 * floor) never outranks the deciding account's own Legacy row.
 */
export function modelPickerIdIn(full: string, lists: readonly (readonly PickerRow[])[]): string {
  const raw = (full || '').trim();
  const id = parseClaudeModelId(raw)?.id;
  if (!id) return modelAlias(raw);
  for (const rows of lists) {
    const hit = namedIn(id, rows);
    if (hit) return hit;
  }
  return id;
}

// ── Claude ids taken apart ────────────────────────────────────────────────────────────────
//
// Owner, 2026-11-26: "bu model numaraları ve isimleri dinamik olmalı". Which models an account
// is offered, and their names, now come from the tool itself (`model-catalog.ts`, Claude Code's
// own `initialize` answer); this module only reads ids and shapes the picker's rows from them.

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

/** Map any full model id / alias to our short alias bucket (opus/sonnet/haiku/fable). */
export function modelAlias(full: string): string {
  const s = (full || '').toLowerCase();
  for (const m of MODEL_FACTS) if (s.includes(m.family)) return m.alias;
  return full || '';
}

/**
 * The picker's current rows out of one account's catalog list (`model-catalog.ts` `modelsFor`):
 * every row the tool offers that is not Legacy, in the tool's own order, label as the tool names
 * it. Empty input (never the case for `modelsFor`, which falls to the build's floor) = the base.
 */
export function modelOptionsFrom(models: readonly Pick<CatalogModel, 'id' | 'label' | 'legacy'>[]): ModelOption[] {
  const rows = models.filter((m) => !m.legacy).map((m) => ({ id: m.id, label: m.label }));
  return rows.length ? rows : BASE_MODEL_OPTIONS.map((m) => ({ ...m }));
}
