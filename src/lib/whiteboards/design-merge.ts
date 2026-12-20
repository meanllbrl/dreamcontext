/**
 * `design merge` (master-tekrar): fold repeated masters into the one that stays. Every use of a
 * folded master (instances and nested `<dc-use>` on its own board, and on every board that uses it
 * as a library) is pointed at the kept master with the variant (and, for a theme copy, the theme)
 * that draws the same thing. The folded masters are copied to an archive board BEFORE anything
 * changes, so nothing is lost. Planning reads only; each apply runs inside one board's lock.
 */

import {
  boardDesignOf,
  designFieldsProblem,
  mastersReaching,
  parseRef,
  rewriteUseRefs,
  rewriteUses,
  sameMasterDefinition,
  useRefsOf,
  type BoardDesign,
  type DesignMaster,
  type DesignUse,
} from './design.js';
import { upsertMaster } from './design-ops.js';
import { suffixKind, themeWord } from './design-duplicates.js';
import { WhiteboardValidationError } from './errors.js';
import type { Whiteboard } from './format.js';
import { bumpVersion } from './ops.js';
import { widgetPayloadOf, type WidgetPayload } from './widgets.js';

export interface MergeRequest {
  /** The board the masters live on. */
  home: string;
  keep: string;
  drops: string[];
  /** `drop` or `drop/variant` -> the kept master's variant ('' = no variant). */
  map: Record<string, string>;
}

export interface MergeChange {
  board: string;
  /** The instance card, or the master card whose HTML nests the folded master. */
  id: string;
  kind: 'instance' | 'nested';
  /** For `nested`: the master whose HTML changes. */
  inMaster?: string;
  from: string;
  to: string;
}

export interface BoardRewire {
  board: string;
  changes: MergeChange[];
  /** Why a use cannot be pointed at the kept master (the merge is refused while any is left). */
  errors: string[];
  /** Worth knowing, not blocking. */
  notes: string[];
}

/** The parse of `--map` values: `drop=variant`, `drop/variant=variant`, `drop=` (no variant). */
export function parseMergeMap(list: readonly string[], drops: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of list) {
    const i = raw.indexOf('=');
    if (i <= 0) throw new WhiteboardValidationError(`--map takes <master>=<variant> or <master>/<its variant>=<variant> (got '${raw}')`);
    const key = raw.slice(0, i);
    const drop = key.split('/')[0];
    if (!drops.includes(drop)) throw new WhiteboardValidationError(`--map '${key}' names '${drop}', which is not one of the masters being merged (${drops.join(', ')})`);
    out[key] = raw.slice(i + 1);
  }
  return out;
}

/** The parts of `drop`'s name after the parts it shares with `keep` (`nav-arti-390` vs `nav-arti` -> `390`). */
function restOf(keep: string, drop: string): string[] {
  const k = keep.split('-');
  const d = drop.split('-');
  let i = 0;
  while (i < k.length && i < d.length && k[i] === d[i]) i++;
  return d.slice(i);
}

interface Target { variant: string | null; scheme: 'dark' | 'light' | null }

/** What a use of `drop` (in `used` variant) becomes on the kept master, or why it cannot. */
function targetFor(req: MergeRequest, keep: DesignMaster, drop: string, used: string | undefined): Target | { error: string } {
  const rest = restOf(req.keep, drop);
  const scheme = rest.map(themeWord).find((t) => t !== null) ?? null;
  const variants = keep.variants ?? {};
  const has = (v: string) => Object.prototype.hasOwnProperty.call(variants, v);
  const mapped = used !== undefined && req.map[`${drop}/${used}`] !== undefined ? req.map[`${drop}/${used}`] : req.map[drop];
  if (mapped !== undefined) {
    if (mapped !== '' && !has(mapped)) return { error: `--map ${drop}${used ? `/${used}` : ''}=${mapped}: '${req.keep}' has no variant '${mapped}' (variants: ${Object.keys(variants).join(', ') || 'none'})` };
    return { variant: mapped || null, scheme };
  }
  if (used !== undefined) {
    if (has(used)) return { variant: used, scheme };
    return { error: `a use of '${drop}/${used}': '${req.keep}' has no variant '${used}'. Add it to ${req.keep}'s "variants", or give --map ${drop}/${used}=<variant> (--map ${drop}/${used}= draws it plain)` };
  }
  const core = rest.filter((t) => suffixKind(t) === null);
  if (core.length === 0) return { variant: null, scheme };
  const want = core.join('-');
  if (has(want)) return { variant: want, scheme };
  return { error: `'${drop}' differs from '${req.keep}' by '${want}', and '${req.keep}' has no variant '${want}'. Add that variant to ${req.keep} first (design show --raw, edit "variants", design master), or give --map ${drop}=<variant> (--map ${drop}= draws it plain)` };
}

/** The theme on `design` that draws `scheme`, or null when the default already does; undefined = none. */
function themeFor(design: BoardDesign, scheme: 'dark' | 'light'): string | null | undefined {
  const def = design.defaultTheme ? design.themes.get(design.defaultTheme) : undefined;
  if (def && (def.theme.scheme ?? 'light') === scheme) return null;
  for (const name of scheme === 'dark' ? ['dark', 'koyu'] : ['light', 'acik']) if (design.themes.has(name)) return name;
  for (const [name, t] of design.themes) if ((t.theme.scheme ?? 'light') === scheme) return name;
  return undefined;
}

/** True when a ref written on board `board` names `home`'s master. */
function namesHome(raw: string, board: string, home: string, drops: ReadonlySet<string>): boolean {
  const r = parseRef(raw);
  if (!r || !drops.has(r.master)) return false;
  return board === home ? (!r.lib || r.lib === home) : r.lib === home;
}

/** The same ref written for the kept master: `home/drop` -> `home/keep`, `drop` -> `keep`. */
function swapRef(raw: string, keep: string): string {
  const r = parseRef(raw)!;
  return r.lib ? `${r.lib}/${keep}` : keep;
}

/**
 * The uses of the folded masters on one board (`board` is its slug) and what each becomes. On the
 * home board the folded masters' own cards are skipped (they leave).
 */
export function planRewire(b: Whiteboard, board: string, req: MergeRequest, keep: DesignMaster): BoardRewire {
  const design = boardDesignOf(b.elements, null, board);
  const drops = new Set(req.drops);
  const out: BoardRewire = { board, changes: [], errors: [], notes: [] };
  const label = (m: string, v?: string | null) => `${m}${v ? `/${v}` : ''}`;
  for (const u of design.uses) {
    const lib = u.use.lib && u.use.lib !== board ? u.use.lib : undefined;
    if (board === req.home ? lib !== undefined : lib !== req.home) continue;
    if (!drops.has(u.use.master)) continue;
    const t = targetFor(req, keep, u.use.master, u.use.variant);
    if ('error' in t) { out.errors.push(`${board} ${u.id}: ${t.error}`); continue; }
    let theme = u.use.theme;
    if (t.scheme && theme === undefined) {
      const found = themeFor(design, t.scheme);
      if (found === undefined) { out.errors.push(`${board} ${u.id}: '${u.use.master}' is a ${t.scheme} copy, and ${board} has no ${t.scheme} theme to draw '${req.keep}' in (add one with design theme, or place it again by hand)`); continue; }
      if (found) theme = found;
    }
    out.changes.push({ board, id: u.id, kind: 'instance', from: label(u.use.master, u.use.variant), to: `${label(req.keep, t.variant)}${theme && theme !== u.use.theme ? ` · theme ${theme}` : ''}` });
  }
  for (const [name, e] of design.masters) {
    if (board === req.home && drops.has(name)) continue;
    for (const ref of useRefsOf(e.html)) {
      if (!namesHome(ref.master, board, req.home, drops)) continue;
      const drop = parseRef(ref.master)!.master;
      const t = targetFor(req, keep, drop, ref.variant);
      if ('error' in t) { out.errors.push(`${board} master '${name}': ${t.error}`); continue; }
      if (t.scheme) out.notes.push(`'${name}' nests '${drop}' (a ${t.scheme} copy): it now draws in the page's theme`);
      out.changes.push({ board, id: e.id, kind: 'nested', inMaster: name, from: label(ref.master, ref.variant), to: label(swapRef(ref.master, req.keep), t.variant) });
    }
  }
  return out;
}

function replaceDc(b: Whiteboard, id: string, edit: (dc: WidgetPayload) => WidgetPayload): void {
  const i = b.elements.findIndex((e) => e.id === id && e.isDeleted !== true);
  if (i < 0) throw new WhiteboardValidationError(`no live element '${id}'`);
  const el = b.elements[i];
  const dc = widgetPayloadOf(el);
  if (!dc) throw new WhiteboardValidationError(`'${id}' is not a card`);
  const next = edit(structuredClone(dc));
  const p = designFieldsProblem({ ...next } as Record<string, unknown>);
  if (p) throw new WhiteboardValidationError(p);
  b.elements[i] = bumpVersion({ ...structuredClone(el), customData: { ...(el.customData as Record<string, unknown>), dc: next } });
}

/**
 * Point one board's uses of the folded masters at the kept master, inside that board's lock
 * (`b` is the board as the lock read it). Refuses, writing nothing, while any use cannot be
 * pointed. Returns the changed card ids.
 */
export function applyRewire(b: Whiteboard, board: string, req: MergeRequest, keep: DesignMaster): string[] {
  const plan = planRewire(b, board, req, keep);
  if (plan.errors.length) throw new WhiteboardValidationError(`merge refused on ${board}:\n- ${plan.errors.join('\n- ')}`);
  const design = boardDesignOf(b.elements, null, board);
  const drops = new Set(req.drops);
  const changed: string[] = [];
  for (const u of design.uses) {
    if (!plan.changes.some((c) => c.kind === 'instance' && c.id === u.id)) continue;
    const t = targetFor(req, keep, u.use.master, u.use.variant) as Target;
    const use: DesignUse = { ...u.use, master: req.keep };
    if (t.variant) use.variant = t.variant; else delete use.variant;
    if (t.scheme && use.theme === undefined) {
      const found = themeFor(design, t.scheme);
      if (found) use.theme = found;
    }
    replaceDc(b, u.id, (dc) => ({ ...dc, use }));
    changed.push(u.id);
  }
  for (const [name, e] of design.masters) {
    if (board === req.home && drops.has(name)) continue;
    const html = rewriteUseRefs(e.html, (raw, variant) => {
      if (!namesHome(raw, board, req.home, drops)) return null;
      const drop = parseRef(raw)!.master;
      const t = targetFor(req, keep, drop, variant) as Target;
      return { master: swapRef(raw, req.keep), variant: t.variant };
    });
    if (html === e.html) continue;
    replaceDc(b, e.id, (dc) => ({ ...dc, html }));
    changed.push(e.id);
  }
  return changed;
}

/** The merge's own refusals on the home board: names, the kept master drawing a folded one (a cycle). */
export function mergeRefusals(home: BoardDesign, req: MergeRequest): string[] {
  const out: string[] = [];
  if (!home.masters.has(req.keep)) out.push(`no master named '${req.keep}' on ${req.home} (design list ${req.home})`);
  const seen = new Set<string>();
  for (const d of req.drops) {
    if (d === req.keep) out.push(`'${d}' is the master that stays; it cannot also be merged away`);
    else if (seen.has(d)) out.push(`'${d}' is named twice`);
    else if (!home.masters.has(d)) out.push(`no master named '${d}' on ${req.home} (design list ${req.home})`);
    seen.add(d);
  }
  if (home.masters.has(req.keep)) {
    const drops = req.drops.filter((d) => d !== req.keep && home.masters.has(d));
    if (drops.length && mastersReaching(home, drops).has(req.keep)) {
      out.push(`'${req.keep}' draws ${drops.length === 1 ? `'${drops[0]}'` : `one of ${drops.join(', ')}`} inside it (directly or through a master it nests): after the merge it would draw itself. Take that <dc-use> out of '${req.keep}' first`);
    }
  }
  return out;
}

/**
 * Copy the folded masters to the archive board (inside its lock), refs to the home board's other
 * masters qualified (`home/x`) so an archived master still draws. An equal one already there is
 * reused; a different namesake gets `-2`, `-3`… Then every copy on this archive that nests a
 * folded master as `home/<drop>` is pointed at that drop's archived copy (a snapshot nests its own
 * archived siblings). Any other archive's refs are re-pointed like every board's, to the kept master.
 * Returns `drop -> archived name`.
 */
export function archiveMasters(archive: Whiteboard, home: BoardDesign, req: MergeRequest, when: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const d of req.drops) {
    const e = home.masters.get(d);
    if (!e) continue;
    const html = rewriteUses(e.html, (raw) => { const r = parseRef(raw); return r && (!r.lib || r.lib === req.home) ? `${req.home}/${r.master}` : null; });
    const now = boardDesignOf(archive.elements, null, null);
    let name = d;
    for (let n = 2; ; n++) {
      const there = now.masters.get(name);
      if (!there) break;
      if (sameMasterDefinition(there, { ...e, html })) { out[d] = name; break; }
      name = `${d.slice(0, 58)}-${n}`;
    }
    if (out[d]) continue;
    upsertMaster(archive, { ...e.master, name }, html, { title: `${d} · merged into ${req.home}/${req.keep} ${when}` });
    out[d] = name;
  }
  for (const [, e] of boardDesignOf(archive.elements, null, null).masters) {
    const html = rewriteUses(e.html, (raw) => { const r = parseRef(raw); return r && r.lib === req.home && out[r.master] ? out[r.master] : null; });
    if (html !== e.html) replaceDc(archive, e.id, (dc) => ({ ...dc, html }));
  }
  return out;
}

