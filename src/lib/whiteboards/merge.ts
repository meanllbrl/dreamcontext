import { sortElements } from './format.js';
import type { WhiteboardElement } from './widgets.js';

/**
 * Element-level merge (D4), following Excalidraw's own reconcile rule per element id:
 * the higher `version` wins; on equal versions the LOWER `versionNonce` wins. A deletion is a
 * tombstone (`isDeleted: true`) and merges like any other edit, so a stale copy can never
 * resurrect an element whose deletion carries a higher version.
 *
 * Tombstones do not stay forever (a large real board was 8796 of its 9650 elements): a day-old
 * one leaves the file and its id and version go to the board's purge ledger
 * ({@link PurgeLedger}), which keeps refusing the stale copies the tombstone used to beat.
 *
 * Output is sorted by `(index, id)` — Excalidraw orders by fractional index, not array position.
 */

function nonceOf(el: WhiteboardElement): number {
  return typeof el.versionNonce === 'number' ? el.versionNonce : 0;
}

/** True when `a` beats `b` under Excalidraw's rule. Ties (same version AND nonce) do not beat. */
export function beats(a: WhiteboardElement, b: WhiteboardElement): boolean {
  if (a.version !== b.version) return a.version > b.version;
  return nonceOf(a) < nonceOf(b);
}

/**
 * The purge ledger: per purged id, `[version of its tombstone, when it was purged (server ms)]`.
 * A copy of a purged id at or below that version is a stale copy of the deleted element; one
 * above it was edited after the deletion (an Undo, a teammate's later edit) and merges as new,
 * exactly as it would have against the tombstone. Kept {@link PURGE_LEDGER_KEEP_MS}.
 */
export type PurgeLedger = Record<string, [version: number, at: number]>;

export interface MergeOutcome {
  elements: WhiteboardElement[];
  /**
   * True when `disk` contributed something `incoming` did not already have: an id incoming
   * lacks, or a winning copy whose `(version, versionNonce)` differs from incoming's. Decided
   * by identity, never content, so a tombstone stripped on disk but whole in the browser does
   * not count (D11: the PUT response then omits `elements`).
   */
  diskContributed: boolean;
  /** Incoming ids refused as stale copies of a purged deletion (the sender should let go). */
  refused: string[];
}

export interface MergeOptions {
  /** The board's purge ledger: an incoming id disk lacks is refused when it is not newer. */
  purged?: PurgeLedger;
}

/** True when `el` is a stale copy of a purged deletion (an id disk lacks, not newer than it). */
export function isPurgedCopy(el: WhiteboardElement, purged: PurgeLedger | undefined): boolean {
  if (!purged || !Object.hasOwn(purged, el.id)) return false;
  return el.version <= purged[el.id][0];
}

export function mergeElements(
  disk: readonly WhiteboardElement[],
  incoming: readonly WhiteboardElement[],
  opts: MergeOptions = {},
): MergeOutcome {
  const byId = new Map<string, WhiteboardElement>();
  for (const el of disk) byId.set(el.id, el);
  const incomingById = new Map<string, WhiteboardElement>();
  const refused: string[] = [];
  for (const el of incoming) {
    incomingById.set(el.id, el);
    const cur = byId.get(el.id);
    if (!cur && isPurgedCopy(el, opts.purged)) { refused.push(el.id); continue; }
    // On a full tie the disk copy is kept: same identity, and it is the one already stripped.
    if (!cur || beats(el, cur)) byId.set(el.id, el);
  }
  // A refused copy is disk's answer too: the sender holds something the file says is gone.
  let diskContributed = refused.length > 0;
  for (const el of byId.values()) {
    if (diskContributed) break;
    const inc = incomingById.get(el.id);
    if (!inc || inc.version !== el.version || nonceOf(inc) !== nonceOf(el)) diskContributed = true;
  }
  return { elements: sortElements([...byId.values()]), diskContributed, refused };
}

/**
 * D14: a tombstone keeps every Excalidraw schema field and loses only its heavy payload —
 * `text`/`originalText`, and the widget's `html`, `markdown`, `items` and a wiki card's
 * `sections`. Applied on EVERY
 * write, so a browser echoing the unstripped copy back at an equal version stays a no-op.
 */
export function stripTombstone(el: WhiteboardElement): WhiteboardElement {
  if (el.isDeleted !== true) return el;
  const textKeys = (['text', 'originalText', 'rawText'] as const).filter((k) => typeof el[k] === 'string' && el[k] !== '');
  const cd = el.customData;
  const dc = cd && typeof cd.dc === 'object' && cd.dc !== null ? (cd.dc as Record<string, unknown>) : null;
  const heavyDc = dc && ('html' in dc || 'markdown' in dc || 'items' in dc || 'sections' in dc);
  if (textKeys.length === 0 && !heavyDc) return el;
  const out: WhiteboardElement = { ...el };
  // Emptied, not removed: `text` is a required field of Excalidraw's text schema.
  for (const k of textKeys) out[k] = '';
  if (heavyDc && dc) {
    const { html: _h, markdown: _m, items: _i, sections: _s, ...rest } = dc;
    out.customData = { ...cd, dc: rest };
  }
  return out;
}

export function stripTombstones(elements: readonly WhiteboardElement[]): WhiteboardElement[] {
  return elements.map(stripTombstone);
}

// ─── purging old tombstones ───────────────────────────────────────────────

/**
 * How long a tombstone stays in the file: Excalidraw's own collab window (its
 * `DELETED_ELEMENT_TIMEOUT`). Every open page polls every few seconds, so by then each has
 * folded the deletion in; a later stale copy is refused by the ledger. A day also keeps the
 * owner's Ctrl+Z: the browser's undo finds a deleted element only while its tombstone is there.
 */
export const TOMBSTONE_KEEP_MS = 24 * 60 * 60 * 1000;

/**
 * How long a tombstone an AGENT made (a CLI remove or redraw, `ops.ts` `tombstone`) stays. No
 * browser Undo covers it, and agents that redraw a board's sections leave thousands an hour: the
 * Memory board reached 18 MB, 20136 of its 22077 elements dead, in six hours, and stopped opening
 * on a busy Mac (2026-12-14). Open pages poll every few seconds, so minutes are enough.
 */
export const AGENT_TOMBSTONE_KEEP_MS = 10 * 60 * 1000;

/**
 * The `customData` key an agent's tombstone carries: the version it was deleted at. The short
 * keep applies only while the element still has that version, so an owner who undoes it in the
 * browser and deletes it again gets the full day for that deletion.
 */
export const AGENT_GONE_KEY = 'dcAgentGone';

/** How long `el`, a tombstone, stays: the agent's short window when it is an agent's deletion. */
function keepMsOf(el: WhiteboardElement): number {
  const gone = (el.customData as Record<string, unknown> | null | undefined)?.[AGENT_GONE_KEY];
  return typeof gone === 'number' && gone === el.version ? AGENT_TOMBSTONE_KEEP_MS : TOMBSTONE_KEEP_MS;
}

/**
 * How long a purged id stays in the ledger. Past it, a stale copy is still caught where one can
 * come from: an open page lets go of what disk dropped (`DiskIdentities.takeGone`), and git sync
 * decides by the common ancestor ({@link mergeBoardElements}). A day, not a week: the ledger
 * lives in the board file too, and a redrawn board adds an entry per dropped tombstone.
 */
export const PURGE_LEDGER_KEEP_MS = 24 * 60 * 60 * 1000;

/** When an element was last touched (`updated`, ms), or null when it carries none: an age never
 *  known is never old, so such a tombstone is never purged. */
export function updatedOf(el: WhiteboardElement): number | null {
  return typeof el.updated === 'number' && Number.isFinite(el.updated) && el.updated > 0 ? el.updated : null;
}

export interface PruneInput {
  now: number;
  /** Ids an Undo still on offer would restore over: their tombstones stay. */
  keep?: ReadonlySet<string>;
  /**
   * Each id's identity (`version:versionNonce`) as disk held it before this write. Only a
   * tombstone this write left untouched may go: one it made or changed (a guest's deletion whose
   * undo record lands with this very write) stays at least until the next write.
   */
  before?: ReadonlyMap<string, string>;
}

export interface PruneOutcome {
  elements: WhiteboardElement[];
  /** The ledger entries the dropped tombstones leave behind. */
  purged: PurgeLedger;
  dropped: number;
}

const identityOf = (el: WhiteboardElement) => `${el.version}:${nonceOf(el)}`;

/** True when `el` is a tombstone this write may drop (see {@link pruneTombstones}). */
function prunable(el: WhiteboardElement, input: PruneInput): boolean {
  // `__proto__` is no ledger key (it would set the object's prototype): that tombstone stays.
  if (el.isDeleted !== true || el.id === '__proto__') return false;
  const at = updatedOf(el);
  if (at === null || at >= input.now - keepMsOf(el)) return false;
  if (input.before && input.before.get(el.id) !== identityOf(el)) return false;
  return !input.keep?.has(el.id);
}

/** True when some tombstone is old enough and untouched by this write (the cheap test before any I/O). */
export function hasPrunable(elements: readonly WhiteboardElement[], input: Omit<PruneInput, 'keep'>): boolean {
  return elements.some((el) => prunable(el, input));
}

/**
 * Drop every tombstone last touched more than {@link TOMBSTONE_KEEP_MS} ago (by its own
 * `updated`; one with none is kept, its age unknown) that this write did not touch and no Undo
 * still covers. Each leaves `[version, now]` for the board's ledger.
 */
export function pruneTombstones(elements: readonly WhiteboardElement[], input: PruneInput): PruneOutcome {
  const out: WhiteboardElement[] = [];
  const purged: PurgeLedger = {};
  let dropped = 0;
  for (const el of elements) {
    if (prunable(el, input)) {
      purged[el.id] = [el.version, input.now];
      dropped += 1;
      continue;
    }
    out.push(el);
  }
  return { elements: dropped ? out : (elements as WhiteboardElement[]), purged, dropped };
}

/** The ledger without entries older than {@link PURGE_LEDGER_KEEP_MS}, or the same object when none are. */
export function expireLedger(ledger: PurgeLedger, now: number): PurgeLedger {
  const cutoff = now - PURGE_LEDGER_KEEP_MS;
  if (!Object.values(ledger).some(([, at]) => at < cutoff)) return ledger;
  return Object.fromEntries(Object.entries(ledger).filter(([, [, at]]) => at >= cutoff));
}

/** Two ledgers as one: per id the higher version, and the later purge time. */
export function unionLedgers(a: PurgeLedger, b: PurgeLedger): PurgeLedger {
  const out: PurgeLedger = { ...a };
  for (const [id, [v, at]] of Object.entries(b)) {
    if (id === '__proto__') continue;
    const cur = Object.hasOwn(out, id) ? out[id] : undefined;
    out[id] = cur ? [Math.max(cur[0], v), Math.max(cur[1], at)] : [v, at];
  }
  return out;
}

/**
 * The git-sync merge of two copies of a board (ours, theirs) against their common ancestor.
 * Per id, {@link mergeElements}' rule. An id only ONE side holds:
 *   - the other side's ledger has it: gone unless this copy is newer than the purged tombstone
 *     (the same answer the tombstone itself would have given);
 *   - else the ancestor held it: the other side dropped it (a purge past its ledger), so it stays
 *     gone unless this side changed it since the ancestor (a live edit is kept, as on the PUT path);
 *   - else this side added it: kept, however old (a teammate's offline drawing).
 */
export function mergeBoardElements(
  base: readonly WhiteboardElement[] | null,
  ours: readonly WhiteboardElement[],
  theirs: readonly WhiteboardElement[],
  ledgers: { ours?: PurgeLedger; theirs?: PurgeLedger } = {},
): WhiteboardElement[] {
  const o = new Set(ours.map((el) => el.id));
  const t = new Set(theirs.map((el) => el.id));
  const b = new Map((base ?? []).map((el) => [el.id, el]));
  const goneOn = (el: WhiteboardElement, ledger: PurgeLedger | undefined): boolean => {
    if (ledger && Object.hasOwn(ledger, el.id)) return isPurgedCopy(el, ledger);
    const anc = b.get(el.id);
    if (!anc) return false;
    return el.isDeleted === true || identityOf(el) === identityOf(anc);
  };
  const gone = new Set<string>();
  for (const el of ours) if (!t.has(el.id) && goneOn(el, ledgers.theirs)) gone.add(el.id);
  for (const el of theirs) if (!o.has(el.id) && goneOn(el, ledgers.ours)) gone.add(el.id);
  return mergeElements(ours.filter((el) => !gone.has(el.id)), theirs.filter((el) => !gone.has(el.id))).elements;
}
