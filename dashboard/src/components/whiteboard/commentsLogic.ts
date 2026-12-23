/**
 * The pure half of board comments (BoardComments.tsx): where a pin sits, which element a click
 * landed on, what a pin is numbered and how a time reads. No React, no Excalidraw import.
 */

export interface CommentPlace { x: number; y: number; elementId?: string; ox?: number; oy?: number }

/** Who wrote a comment: the owner, an agent from the CLI, or a live-link guest (wb-paylasim-yetki G9). */
export type CommentBy = 'owner' | 'agent' | 'guest';
export interface CommentAuthor { author: string; by: CommentBy }

export interface CommentReply extends CommentAuthor {
  id: string;
  at: string;
  text: string;
  /** Pictures left with it: file ids of the board. */
  pictures?: string[];
  /** An agent's note of what the owner answered in chat. */
  ownerAnswer?: true;
}

/** One comment as the server sends it (the owner's route and a live link's guest route alike). */
export interface BoardComment extends CommentAuthor, CommentPlace {
  id: string;
  at: string;
  text: string;
  /** Pictures left with it: file ids of the board. */
  pictures?: string[];
  /** A prototype comment's device size (Design tab). */
  size?: 'phone' | 'tablet' | 'desktop';
  /** Studio assets (C2 studio): region size, the video second in ms, the version, the layer. */
  w?: number;
  h?: number;
  t?: number;
  version?: number;
  layer?: string;
  /** Studio part and theme comments (C2 takvim): the specimen's scheme, the token row. */
  scheme?: 'light' | 'dark';
  token?: string;
  resolvedAt?: string;
  reopenedAt?: string;
  replies: CommentReply[];
}

export type CommentAction = 'reply' | 'resolve' | 'reopen' | 'delete';

/** The little of an Excalidraw element these rules read. */
export interface PlaceElement {
  id: string;
  type: string;
  x: number;
  y: number;
  width: number;
  height: number;
  isDeleted?: boolean;
  containerId?: string | null;
  points?: readonly (readonly [number, number])[];
  text?: string;
  boundElements?: readonly { id: string; type: string }[] | null;
  customData?: { dc?: { title?: unknown; kind?: unknown } } | null;
}

export interface View { scrollX: number; scrollY: number; zoom: number }

/** An element's box in scene coordinates: a line or arrow by its points (they may run left or up). */
export function elementBox(el: PlaceElement): [number, number, number, number] {
  if (el.points && el.points.length) {
    const xs = el.points.map((p) => p[0]);
    const ys = el.points.map((p) => p[1]);
    const x0 = el.x + Math.min(...xs);
    const y0 = el.y + Math.min(...ys);
    return [x0, y0, el.x + Math.max(...xs) - x0, el.y + Math.max(...ys) - y0];
  }
  const x0 = Math.min(el.x, el.x + el.width);
  const y0 = Math.min(el.y, el.y + el.height);
  return [x0, y0, Math.abs(el.width), Math.abs(el.height)];
}

/** Where a pin sits now: on its element (which may have moved), else where it was left. */
export function pinScenePos(c: CommentPlace, byId: ReadonlyMap<string, PlaceElement>): { x: number; y: number } {
  const el = c.elementId ? byId.get(c.elementId) : undefined;
  if (el && !el.isDeleted) return { x: el.x + (c.ox ?? 0), y: el.y + (c.oy ?? 0) };
  return { x: c.x, y: c.y };
}

export function sceneToScreen(p: { x: number; y: number }, v: View): { left: number; top: number } {
  return { left: (p.x + v.scrollX) * v.zoom, top: (p.y + v.scrollY) * v.zoom };
}

export function screenToScene(left: number, top: number, v: View): { x: number; y: number } {
  return { x: left / v.zoom - v.scrollX, y: top / v.zoom - v.scrollY };
}

/**
 * The element a click at scene point `p` lands on, topmost first (the scene's last element is
 * drawn on top). Bound text gives its container, so a pin rides on the shape, not its label.
 */
export function hitElement(elements: readonly PlaceElement[], p: { x: number; y: number }, slack = 0): PlaceElement | null {
  const byId = new Map(elements.map((e) => [e.id, e]));
  for (let i = elements.length - 1; i >= 0; i--) {
    const el = elements[i];
    if (el.isDeleted) continue;
    const [x, y, w, h] = elementBox(el);
    if (p.x < x - slack || p.x > x + w + slack || p.y < y - slack || p.y > y + h + slack) continue;
    if (el.containerId) {
      const box = byId.get(el.containerId);
      if (box && !box.isDeleted) return box;
    }
    return el;
  }
  return null;
}

/** The place a comment left at scene point `p` gets: riding on the element hit, if any. */
export function placeAt(elements: readonly PlaceElement[], p: { x: number; y: number }): CommentPlace {
  const el = hitElement(elements, p);
  if (!el) return { x: p.x, y: p.y };
  return { x: p.x, y: p.y, elementId: el.id, ox: p.x - el.x, oy: p.y - el.y };
}

/** What a thread is "on": the element's own words (its bound text, its text, a card's title). */
export function elementLabel(elements: readonly PlaceElement[], id: string | undefined): string | null {
  if (!id) return null;
  const el = elements.find((e) => e.id === id && !e.isDeleted);
  if (!el) return null;
  const clip = (s: string) => {
    const one = s.replace(/\s+/g, ' ').trim();
    return one ? (one.length > 40 ? `${one.slice(0, 39)}…` : one) : null;
  };
  if (typeof el.text === 'string') return clip(el.text);
  const bound = el.boundElements?.find((b) => b.type === 'text');
  if (bound) {
    const t = elements.find((e) => e.id === bound.id && !e.isDeleted);
    if (t && typeof t.text === 'string') return clip(t.text);
  }
  const title = el.customData?.dc?.title;
  if (typeof title === 'string') return clip(title);
  // A drawn flow lays its words over the shape without binding them: the text inside its box.
  const [x, y, w, h] = elementBox(el);
  const within = elements.find((e) => e.type === 'text' && !e.isDeleted && typeof e.text === 'string'
    && e.x >= x - 1 && e.y >= y - 1 && e.x + e.width <= x + w + 1 && e.y + e.height <= y + h + 1);
  return within ? clip(within.text as string) : null;
}

/** A pin's number: its place among every comment on the board, oldest first (resolved ones keep theirs). */
export function pinNumbers(comments: readonly { id: string }[]): Map<string, number> {
  return new Map(comments.map((c, i) => [c.id, i + 1]));
}

/** "now", a time today, "Yesterday", a weekday this week, else a short date. */
export function commentTime(at: string, now: Date, locale: string, words: { now: string; yesterday: string }): string {
  const t = new Date(at);
  if (!Number.isFinite(t.getTime())) return '';
  const ms = now.getTime() - t.getTime();
  if (ms < 60_000) return words.now;
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((day(now) - day(t)) / 86_400_000);
  if (days <= 0) return t.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' });
  if (days === 1) return words.yesterday;
  if (days < 7) return t.toLocaleDateString(locale, { weekday: 'short' });
  return t.toLocaleDateString(locale, { day: 'numeric', month: 'short' });
}

/** A steady avatar colour per author name: one of the chip slots. */
export function authorSlot(name: string): number {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.codePointAt(0)!) >>> 0;
  return (h % 5) + 1;
}

/** Scroll that puts scene point `p` at the middle of a `w`×`h` canvas. */
export function centreOn(p: { x: number; y: number }, w: number, h: number, zoom: number): { scrollX: number; scrollY: number } {
  return { scrollX: w / (2 * zoom) - p.x, scrollY: h / (2 * zoom) - p.y };
}

/** A comment started from a card's bar: pinned to the element's top-right corner, riding on it. */
export function placeOnElement(elements: readonly PlaceElement[], id: string): CommentPlace | null {
  const el = elements.find((e) => e.id === id && !e.isDeleted);
  if (!el) return null;
  const [x, y, w] = elementBox(el);
  return { x: x + w, y, elementId: el.id, ox: x + w - el.x, oy: y - el.y };
}

/** Excalidraw's active tool, the little of it the Comment tool reads. */
export interface ToolState { type: string; customType?: string | null }

/** The Comment tool's id inside Excalidraw's own tool state (one tool on at a time). */
export const COMMENT_TOOL = 'comment';
export const isCommentTool = (t: ToolState | null | undefined): boolean => t?.type === 'custom' && t.customType === COMMENT_TOOL;

/**
 * The tool to go back to when the Comment tool closes on its own (Esc, C, its button again): the
 * one that was on before it, unless that was a custom tool or the image tool (handed back, it
 * would open the file picker again): then the select tool.
 */
export function toolBefore(t: ToolState | null | undefined): { type: string } {
  return !t || t.type === 'custom' || t.type === 'image' ? { type: 'selection' } : { type: t.type };
}

/**
 * Whether Excalidraw left the Comment tool (another tool's button or shortcut): only after the
 * tool was seen on, so a change that arrives before the switch lands never closes it.
 */
export function leftCommentTool(seen: boolean, t: ToolState | null | undefined): boolean {
  return seen && !!t && !isCommentTool(t);
}

/** The Comment tool and the Comments panel, as the layer holds them. */
export interface CommentUi { mode: boolean; panel: boolean }

/**
 * One press of the Comment button or C (owner, 5 Dec: one click must open the panel): both go on
 * together and off together. The one half state, the tool on with its panel closed by X: the
 * button brings the panel back (the tool stays), C still closes the tool. A phone's tool never
 * opens the list (its sheet would cover the board to be tapped). Nothing here depends on how many
 * comments there are, or whether they have loaded.
 */
export function commentPress(ui: CommentUi, via: 'button' | 'key', phone: boolean): CommentUi {
  const off = ui.mode && (via === 'key' || phone || ui.panel);
  return off ? { mode: false, panel: false } : { mode: true, panel: !phone };
}
