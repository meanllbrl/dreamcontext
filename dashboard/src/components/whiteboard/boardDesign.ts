/**
 * The board's design for the app (C6): every theme, master and instance resolved once per CONTENT
 * change of the design cards, never per frame, drag or resize.
 *
 * The signature is the content of each design card's design fields (theme, master, css, html),
 * hashed once per `customData.dc` object (a WeakMap: a moved card keeps its dc object, a rebuilt
 * but equal one hashes equal), plus the scene order and the deleted state of design cards (twin
 * precedence and the default theme depend on them). Never `version` or geometry, so dragging a
 * master card recomputes nothing. An instance's own `use` is not in it: the instance's slot
 * re-renders on its own element change.
 *
 * Libraries (tasarim-kutuphane, L8): the libraries a board reaches join the signature by their
 * state and the same content signature of their theme and master cards, so a library edit moves
 * it and a refetch of the same content does not.
 *
 * No React, no CSS: root vitest imports this file.
 */
import {
  DESIGN_HEAD_H,
  boardDesignOf,
  designPageOf,
  designRoleOf,
  libraryRefs,
  masterEntryOf,
  useKey,
  type BoardDesign,
  type DesignMaster,
  type DesignElementLike,
  type DesignPage,
  type DesignUse,
  type LibraryState,
} from '../../lib/whiteboardDesign';

/** The fallback a board without a theme draws with (the preset light tokens live in the CLI). */
export const NO_THEME_FALLBACK = { scheme: 'light' as const, tokens: {} as Record<string, string> };

export interface BoardDesignState {
  signature: string;
  design: BoardDesign;
}

/** The libraries a board reaches, as the app holds them: each state, and one signature for all. */
export interface BoardLibraries {
  map: ReadonlyMap<string, LibraryState>;
  signature: string;
  /** A library down the chain is still to be fetched (atomik zincir: one level arrives at a time). */
  pending?: boolean;
}

const hashes = new WeakMap<object, string>();
const refsByDc = new WeakMap<object, readonly string[]>();

/** FNV-1a, 32 bit, as 8 hex chars: short and stable, for a signature only (never security). */
export function fnv(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

function contentHash(dc: Record<string, unknown>): string {
  const hit = hashes.get(dc);
  if (hit !== undefined) return hit;
  const h = fnv(JSON.stringify([dc.theme ?? null, dc.master ?? null, dc.css ?? null, designRoleOf({ customData: { dc } }) === 'use' ? null : dc.html ?? null]));
  hashes.set(dc, h);
  return h;
}

/** The design signature of a scene: content of the design definitions + their order and deleted state. */
export function designSignature(elements: readonly DesignElementLike[]): string {
  const parts: string[] = [];
  const ordered = [...elements].map((el, i) => ({ el, i })).sort((a, b) => {
    const ai = typeof a.el.index === 'string' ? a.el.index : null;
    const bi = typeof b.el.index === 'string' ? b.el.index : null;
    if (ai !== null && bi !== null && ai !== bi) return ai < bi ? -1 : 1;
    return a.i - b.i;
  });
  for (const { el } of ordered) {
    const role = designRoleOf(el);
    if (!role || role === 'use') continue;
    const dc = (el.customData as { dc: Record<string, unknown> }).dc;
    parts.push(`${el.id}${el.isDeleted === true ? '-' : ':'}${contentHash(dc)}`);
  }
  return parts.join('|');
}

/**
 * The library slugs a scene references (L8), sorted, as one comma list: cheap enough for every
 * scene change (each card's refs are read once per `dc` object), so a new instance of a library
 * master starts that library's fetch even when the design signature does not move.
 */
export function boardLibraryRefs(elements: readonly DesignElementLike[], self: string | null): string {
  const out = new Set<string>();
  for (const el of elements) {
    if (el.isDeleted === true) continue;
    const cd = el.customData as { dc?: unknown } | undefined;
    const dc = cd && typeof cd === 'object' ? cd.dc : undefined;
    if (!dc || typeof dc !== 'object') continue;
    let refs = refsByDc.get(dc);
    if (!refs) {
      refs = [...libraryRefs([{ id: el.id, customData: { dc } }], null)];
      refsByDc.set(dc, refs);
    }
    for (const r of refs) if (r !== self) out.add(r);
  }
  return [...out].sort().join(',');
}

/** One library's part of the signature: its state and, when drawn, its content signature. */
export function librarySignature(state: LibraryState, elements?: readonly DesignElementLike[]): string {
  if (state.state !== 'ok') return `${state.slug}:${state.state}:${state.name ?? ''}`;
  return `${state.slug}:ok:${state.name}:${fnv(designSignature(elements ?? []))}`;
}

/** The next design state: the same object when the signature did not move (so nothing re-renders). */
export function nextBoardDesign(
  prev: BoardDesignState | null,
  elements: readonly DesignElementLike[],
  libs: BoardLibraries | null = null,
  self: string | null = null,
): BoardDesignState {
  const signature = `${designSignature(elements)}#${libs?.signature ?? ''}@${self ?? ''}`;
  if (prev && prev.signature === signature) return prev;
  return { signature, design: boardDesignOf(elements, libs?.map ?? null, self) };
}

/**
 * The S / M / L / XL box of a screen or frame design card (a master or an instance of one with a
 * design size): the preset's width, the height that keeps the design's aspect plus the header.
 * Null for every other card, which takes the preset box as it is. An instance of a library master
 * is sized from that master, so `design` (the board's, with its libraries) is passed when known.
 */
export function designPresetBox(
  elements: readonly DesignElementLike[],
  elementId: string,
  width: number,
  design?: BoardDesign | null,
): { width: number; height: number } | null {
  const el = elements.find((e) => e.id === elementId);
  if (!el) return null;
  const role = designRoleOf(el);
  if (role !== 'master' && role !== 'use') return null;
  const dc = (el.customData as { dc: Record<string, unknown> }).dc;
  let master: DesignMaster | undefined;
  if (role === 'master') master = dc.master as DesignMaster;
  else {
    const d = design ?? boardDesignOf(elements);
    master = masterEntryOf(d, useKey(d, dc.use as DesignUse))?.master;
  }
  if (!master?.size || (master.level !== 'screen' && master.level !== 'frame')) return null;
  const [w, h] = master.size;
  return { width, height: Math.round((width * h) / w) + DESIGN_HEAD_H };
}

/** The page one design card draws, from the board's current design (its own payload for its role). */
export function designPage(design: BoardDesign, elementId: string, dc: Record<string, unknown>): DesignPage | null {
  return designPageOf(design, { id: elementId, customData: { dc } }, NO_THEME_FALLBACK);
}
