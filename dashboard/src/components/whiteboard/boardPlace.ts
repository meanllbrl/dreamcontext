/**
 * Where the owner was on the Whiteboard page, remembered per machine so leaving the page and
 * coming back opens exactly there (owner, 2026-10-05): the board, each board's viewport (scroll
 * and zoom).
 *
 * Per project (vault), on this machine (whiteboardPrefs.ts: the server's gitignored copy, with
 * localStorage as the mirror); never the synced board file, since a viewport is one person's,
 * not the team's. Every read is checked and a bad value reads as "nothing saved".
 *
 * No React, no CSS: root vitest imports this file.
 */

import { readWhiteboardPref, writeWhiteboardPref } from './whiteboardPrefs';

export interface BoardViewport {
  scrollX: number;
  scrollY: number;
  zoom: number;
  /** Kept since boards open at reading size: a small zoom in it is one he chose, never the old
   *  too-small fit. Absent on every view written before. */
  chosen?: true;
}

// [key in the project's prefs file, localStorage key]
const lastBoardKey = (vault: string) => ['lastBoard', `dc.wbLastBoard.${vault}`] as const;
const viewportKey = (vault: string, board: string) => [`viewport.${board}`, `dc.wbViewport.${vault}.${board}`] as const;

const BOARD_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,99}$/;

function read(vault: string, [key, localKey]: readonly [string, string]): string | null {
  return readWhiteboardPref(vault, key, localKey);
}

function write(vault: string, [key, localKey]: readonly [string, string], value: string): void {
  writeWhiteboardPref(vault, key, localKey, value);
}

/** The board open when the owner last left the page, or null. */
export function readLastBoard(vault: string): string | null {
  const v = read(vault, lastBoardKey(vault));
  return v && BOARD_SLUG_RE.test(v) ? v : null;
}

export function writeLastBoard(vault: string, board: string): void {
  if (BOARD_SLUG_RE.test(board)) write(vault, lastBoardKey(vault), board);
}

/** A viewport is usable when every number is finite and the zoom is in Excalidraw's range. */
export function parseViewport(raw: unknown): BoardViewport | null {
  if (!raw || typeof raw !== 'object') return null;
  const { scrollX, scrollY, zoom, chosen } = raw as Record<string, unknown>;
  if (typeof scrollX !== 'number' || typeof scrollY !== 'number' || typeof zoom !== 'number') return null;
  if (![scrollX, scrollY, zoom].every(Number.isFinite) || zoom < 0.1 || zoom > 30) return null;
  return { scrollX, scrollY, zoom, ...(chosen === true ? { chosen } : {}) };
}

export function readViewport(vault: string, board: string): BoardViewport | null {
  const raw = read(vault, viewportKey(vault, board));
  if (!raw) return null;
  try { return parseViewport(JSON.parse(raw)); } catch { return null; }
}

export function writeViewport(vault: string, board: string, vp: BoardViewport): void {
  const ok = parseViewport(vp);
  if (ok) write(vault, viewportKey(vault, board), JSON.stringify(ok));
}

/** An element's box on the scene, as Excalidraw stores it (a line's width can be negative). */
export interface SceneBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Whether a saved viewport still shows any of the board: the CLI, an agent or another window
 * may have moved everything since, and a restored view onto empty canvas is worse than the fit.
 * A board with nothing on it counts as shown (there is nothing to fit to).
 */
export function viewportShowsAny(vp: BoardViewport, width: number, height: number, boxes: readonly SceneBox[]): boolean {
  if (boxes.length === 0) return true;
  if (!(width > 0 && height > 0)) return true;
  const left = -vp.scrollX;
  const top = -vp.scrollY;
  const right = left + width / vp.zoom;
  const bottom = top + height / vp.zoom;
  return boxes.some((b) => {
    const x1 = Math.min(b.x, b.x + b.width);
    const y1 = Math.min(b.y, b.y + b.height);
    const x2 = Math.max(b.x, b.x + b.width);
    const y2 = Math.max(b.y, b.y + b.height);
    return x2 >= left && x1 <= right && y2 >= top && y1 <= bottom;
  });
}


/**
 * Studio's flow canvas opens readable (owner's follow-up, 2026-12-08: a wide flow opened at 10%):
 * when the whole board fits at `floor` or more, the normal fit is kept (null); else the board is
 * fitted to the width, never below `floor`, its top-left corner at the insets (or centred across
 * when it is narrower than the view), so the first screens read and the rest is a pan away.
 */
export const READABLE_ZOOM = 0.3;

/**
 * Whether a remembered view is kept on a readable open: a view under the floor is the old
 * too-small fit (a view is saved on every poll, touched or not), never the owner's choice of
 * reading distance, so the readable open replaces it; at or above the floor it is kept as left.
 */
export function keepsSavedView(saved: BoardViewport, openAt: BoardOpenAt, floor = READABLE_ZOOM): boolean {
  if (openAt === 'start' && saved.chosen) return true;
  return openAt === 'fit' || saved.zoom >= floor;
}

/**
 * How a board opens when no view of it is kept: `fit` shows all of it, `readable` is Studio's flow
 * canvas ({@link readableTopView}), `start` is the Whiteboard page ({@link readingStartView}).
 */
export type BoardOpenAt = 'fit' | 'readable' | 'start';

/** The size, in screen px, the board's usual text gets at least on a `start` open. */
export const READING_TEXT_PX = 10;

/**
 * The Whiteboard page's open (owner, 2026-12-26: 24 of 35 boards opened too small to read). A board
 * whose whole fit is at `floor` or more keeps that fit (null). A larger one opens at its beginning:
 * its short side fitted, and never so small that its median text is under {@link READING_TEXT_PX}.
 * It starts where the top row has something to read ({@link readingStartX}).
 */
export function readingStartView(
  boxes: readonly (SceneBox & { type?: string; fontSize?: number })[], width: number, height: number,
  insets: { top: number; right: number; bottom: number; left: number }, floor = READABLE_ZOOM,
): BoardViewport | null {
  if (!boxes.length || !(width > 0 && height > 0)) return null;
  let x1 = Infinity; let y1 = Infinity; let x2 = -Infinity; let y2 = -Infinity;
  const sizes: number[] = [];
  for (const b of boxes) {
    x1 = Math.min(x1, b.x, b.x + b.width); y1 = Math.min(y1, b.y, b.y + b.height);
    x2 = Math.max(x2, b.x, b.x + b.width); y2 = Math.max(y2, b.y, b.y + b.height);
    if (b.type === 'text' && b.fontSize && b.fontSize > 0) sizes.push(b.fontSize);
  }
  const cw = Math.max(1, x2 - x1);
  const ch = Math.max(1, y2 - y1);
  const roomW = Math.max(1, width - insets.left - insets.right);
  const roomH = Math.max(1, height - insets.top - insets.bottom);
  if (Math.min(1, roomW / cw, roomH / ch) * 0.9 >= floor) return null;
  sizes.sort((a, b) => a - b);
  const text = sizes.length ? READING_TEXT_PX / sizes[Math.floor(sizes.length / 2)] : 0;
  const zoom = Math.min(1, Math.max(floor, text, roomW / cw, roomH / ch));
  const scrollY = insets.top / zoom - y1;
  // Narrower than the view: the whole board is centred across.
  if (cw * zoom <= roomW) return { scrollX: (insets.left + (roomW - cw * zoom) / 2) / zoom - x1, scrollY, zoom };
  const topRow = boxes.filter((b) => Math.min(b.y, b.y + b.height) < y1 + roomH / zoom);
  return { scrollX: insets.left / zoom - readingStartX(topRow, roomW / zoom), scrollY, zoom };
}

/** The fit-on-open's clear margins, in screen px: the top clears Excalidraw's tool bar and the
 *  "To move canvas…" hint under it; the sides and bottom keep content off the edges. */
export const FIT_INSETS = { top: 112, right: 32, bottom: 32, left: 32 };

/**
 * The view a board is about to open at, for the picture loader (it asks before the canvas is
 * placed): the kept view, or a `start` open's own. Null when the open fits the whole board.
 */
export function openingView(
  elements: readonly unknown[], saved: BoardViewport | null, width: number, height: number, openAt: BoardOpenAt,
): BoardViewport | null {
  if (openAt !== 'start') return saved;
  const live = (elements as readonly (SceneBox & { isDeleted?: boolean; type?: string; fontSize?: number })[]).filter((e) => e && e.isDeleted !== true);
  if (saved && keepsSavedView(saved, openAt) && viewportShowsAny(saved, width, height, live)) return saved;
  return readingStartView(live, width, height, FIT_INSETS);
}

/** A title and one more text or card make a spot worth opening on (one, when the row holds one). */
const READING_START_ITEMS = 2;

/**
 * The left edge a `start` open begins at: the row's leftmost one with enough to read in the view's
 * left half. The leftmost element alone is not it: a sketch left beside a real board opened that
 * board on a nearly empty screen. With nothing to read anywhere, the row's own left edge.
 */
function readingStartX(row: readonly (SceneBox & { type?: string })[], viewW: number): number {
  const lefts = [...new Set(row.map((b) => Math.min(b.x, b.x + b.width)))].sort((a, b) => a - b);
  const items = row.filter((b) => b.type === 'text' || b.type === 'embeddable').map((b) => Math.min(b.x, b.x + b.width));
  const need = Math.min(READING_START_ITEMS, items.length);
  if (!need) return lefts[0];
  return lefts.find((x) => items.filter((i) => i >= x && i < x + viewW / 2).length >= need) ?? lefts[0];
}

export function readableTopView(
  boxes: readonly SceneBox[], width: number, height: number,
  insets: { top: number; right: number; bottom: number; left: number }, floor = READABLE_ZOOM,
): BoardViewport | null {
  if (!boxes.length || !(width > 0 && height > 0)) return null;
  let x1 = Infinity; let y1 = Infinity; let x2 = -Infinity; let y2 = -Infinity;
  for (const b of boxes) {
    x1 = Math.min(x1, b.x, b.x + b.width); y1 = Math.min(y1, b.y, b.y + b.height);
    x2 = Math.max(x2, b.x, b.x + b.width); y2 = Math.max(y2, b.y, b.y + b.height);
  }
  const cw = Math.max(1, x2 - x1);
  const ch = Math.max(1, y2 - y1);
  const roomW = Math.max(1, width - insets.left - insets.right);
  const roomH = Math.max(1, height - insets.top - insets.bottom);
  if (Math.min(1, roomW / cw, roomH / ch) * 0.9 >= floor) return null;
  const zoom = Math.max(floor, Math.min(1, roomW / cw));
  const left = cw * zoom < roomW ? insets.left + (roomW - cw * zoom) / 2 : insets.left;
  return { scrollX: left / zoom - x1, scrollY: insets.top / zoom - y1, zoom };
}
