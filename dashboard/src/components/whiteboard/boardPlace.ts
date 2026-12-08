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
  const { scrollX, scrollY, zoom } = raw as Record<string, unknown>;
  if (typeof scrollX !== 'number' || typeof scrollY !== 'number' || typeof zoom !== 'number') return null;
  if (![scrollX, scrollY, zoom].every(Number.isFinite) || zoom < 0.1 || zoom > 30) return null;
  return { scrollX, scrollY, zoom };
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
export function keepsSavedView(saved: BoardViewport, openAt: 'fit' | 'readable', floor = READABLE_ZOOM): boolean {
  return openAt !== 'readable' || saved.zoom >= floor;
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
