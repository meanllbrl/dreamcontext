/**
 * The screens a design card shows, as every record and every reader keeps them (plan
 * tasarimi-dogru-ac C5): one shape and one validator, with no file system behind it.
 * MIRROR: src/lib/whiteboards/design-shown.ts (keep them the same).
 */
export type DesignSize = 'phone' | 'tablet' | 'desktop';
export type DesignMark = 'new' | 'changed' | null;

export interface DesignShown {
  /** The screen: `master` or `master:variant`. */
  key: string;
  mark: DesignMark;
  /** A changed screen's earlier look: the kept version he saw before. Null: a new layout of it, which has none. */
  from: number | null;
  /** The layout that changed, when it is not the screen's own size: the viewer opens at it. */
  size?: DesignSize;
}

/** A place on a plain whiteboard a card opens at. `changed`: what an agent wrote last. */
export interface BoardFocus { ids: string[]; changed?: true }

export const MAX_DESIGN_SCREENS = 200;
export const MAX_FOCUS_IDS = 400;
/** A screen's name inside its flow. */
export const SCREEN_KEY_RE = /^[a-z0-9][a-z0-9-]{0,63}(?::[a-z0-9][a-z0-9-]{0,63})?$/;

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** A card's `design` field read back, or null: a malformed or oversized one is dropped, the card stays. */
export function readDesignShown(raw: unknown): { screens: DesignShown[] } | null {
  if (!isRecord(raw) || !Array.isArray(raw.screens) || !raw.screens.length || raw.screens.length > MAX_DESIGN_SCREENS) return null;
  const screens: DesignShown[] = [];
  for (const s of raw.screens) {
    if (!isRecord(s) || typeof s.key !== 'string' || !SCREEN_KEY_RE.test(s.key)) return null;
    const from = typeof s.from === 'number' && Number.isInteger(s.from) && s.from > 0 ? s.from : null;
    const mark: DesignMark = s.mark === 'new' ? 'new' : s.mark === 'changed' && (from !== null || s.from === null) ? 'changed' : null;
    const size = s.size === 'phone' || s.size === 'tablet' || s.size === 'desktop' ? s.size : undefined;
    screens.push({ key: s.key, mark, from: mark === 'changed' ? from : null, ...(size ? { size } : {}) });
  }
  return { screens };
}

/** Both fields as a card carries them, validated: what every reader that rebuilds a card spreads. */
export function boardCardFields(c: { design?: unknown; focus?: unknown }): { design?: { screens: DesignShown[] }; focus?: BoardFocus } {
  const design = c.design === undefined ? null : readDesignShown(c.design);
  const focus = c.focus === undefined ? null : readBoardFocus(c.focus);
  return { ...(design ? { design } : {}), ...(focus ? { focus } : {}) };
}

/** A card's `focus` field read back, or null. */
export function readBoardFocus(raw: unknown): BoardFocus | null {
  if (!isRecord(raw) || !Array.isArray(raw.ids) || !raw.ids.length || raw.ids.length > MAX_FOCUS_IDS) return null;
  if (raw.ids.some((x) => typeof x !== 'string' || !x || x.length > 128)) return null;
  return { ids: raw.ids as string[], ...(raw.changed === true ? { changed: true as const } : {}) };
}
