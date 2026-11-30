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
 * No React, no CSS: root vitest imports this file.
 */
import {
  DESIGN_HEAD_H,
  boardDesignOf,
  designPageOf,
  designRoleOf,
  type BoardDesign,
  type DesignMaster,
  type DesignElementLike,
  type DesignPage,
} from '../../lib/whiteboardDesign';

/** The fallback a board without a theme draws with (the preset light tokens live in the CLI). */
export const NO_THEME_FALLBACK = { scheme: 'light' as const, tokens: {} as Record<string, string> };

export interface BoardDesignState {
  signature: string;
  design: BoardDesign;
}

const hashes = new WeakMap<object, string>();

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

/** The next design state: the same object when the signature did not move (so nothing re-renders). */
export function nextBoardDesign(prev: BoardDesignState | null, elements: readonly DesignElementLike[]): BoardDesignState {
  const signature = designSignature(elements);
  if (prev && prev.signature === signature) return prev;
  return { signature, design: boardDesignOf(elements) };
}

/**
 * The S / M / L / XL box of a screen or frame design card (a master or an instance of one with a
 * design size): the preset's width, the height that keeps the design's aspect plus the header.
 * Null for every other card, which takes the preset box as it is.
 */
export function designPresetBox(
  elements: readonly DesignElementLike[],
  elementId: string,
  width: number,
): { width: number; height: number } | null {
  const el = elements.find((e) => e.id === elementId);
  if (!el) return null;
  const role = designRoleOf(el);
  if (role !== 'master' && role !== 'use') return null;
  const dc = (el.customData as { dc: Record<string, unknown> }).dc;
  const master = role === 'master'
    ? (dc.master as DesignMaster)
    : boardDesignOf(elements).masters.get((dc.use as { master: string }).master)?.master;
  if (!master?.size || (master.level !== 'screen' && master.level !== 'frame')) return null;
  const [w, h] = master.size;
  return { width, height: Math.round((width * h) / w) + DESIGN_HEAD_H };
}

/** The page one design card draws, from the board's design (its own payload for its role). */
export function designPage(design: BoardDesign, elementId: string, dc: Record<string, unknown>): DesignPage | null {
  return designPageOf(design, { id: elementId, customData: { dc } }, NO_THEME_FALLBACK);
}
