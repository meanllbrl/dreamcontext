/**
 * Studio's comment geometry and time, pure (plan studio-video C2, C3): a comment's place is kept in
 * its VERSION's own pixels (x, y and a region w, h) and, on a video, its second `t`. The stage
 * draws the version scaled; these turn a pointer on the stage into version pixels and back, turn a
 * drag into a region, lay the numbered marks on the time bar and step the player by frames.
 */
import type { BoardComment } from '../../../hooks/useBoardComments';

export interface Size { w: number; h: number }
export interface Box { x: number; y: number; w: number; h: number }

/** A drag shorter than this (stage pixels) is a point, not a region. */
export const MIN_DRAG_PX = 8;
/** Frames per second when the video's own rate is not known (Remotion's default). */
export const DEFAULT_FPS = 30;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const round = (v: number) => Math.round(v);

/** A point on the drawn stage (its CSS pixels, `drawn` its size) in the version's own pixels. */
export function toVersionPx(p: { x: number; y: number }, drawn: Size, own: Size): { x: number; y: number } {
  if (drawn.w <= 0 || drawn.h <= 0) return { x: 0, y: 0 };
  return { x: round(clamp(p.x, 0, drawn.w) * own.w / drawn.w), y: round(clamp(p.y, 0, drawn.h) * own.h / drawn.h) };
}

/** A version-pixel box drawn on the stage. `from` is the size the box was left on (another version's). */
export function toStage(b: Box, drawn: Size, own: Size, from?: Size): Box {
  const src = from && from.w > 0 && from.h > 0 ? from : own;
  const sx = drawn.w / src.w;
  const sy = drawn.h / src.h;
  return { x: b.x * sx, y: b.y * sy, w: b.w * sx, h: b.h * sy };
}

/** A drag from `a` to `b` on the stage: a region in version pixels, or null when it is only a click. */
export function dragRegion(a: { x: number; y: number }, b: { x: number; y: number }, drawn: Size, own: Size): Box | null {
  if (Math.abs(b.x - a.x) < MIN_DRAG_PX && Math.abs(b.y - a.y) < MIN_DRAG_PX) return null;
  const p = toVersionPx({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y) }, drawn, own);
  const q = toVersionPx({ x: Math.max(a.x, b.x), y: Math.max(a.y, b.y) }, drawn, own);
  const w = q.x - p.x;
  const h = q.y - p.y;
  if (w < 1 || h < 1) return null;
  return { x: p.x, y: p.y, w, h };
}

/** The comment's region, when it has one. */
export function regionOf(c: Pick<BoardComment, 'x' | 'y' | 'w' | 'h'>): Box | null {
  return typeof c.w === 'number' && typeof c.h === 'number' && c.w > 0 && c.h > 0 ? { x: c.x, y: c.y, w: c.w, h: c.h } : null;
}

/** "0:12", "1:05", "12:00"; tenths when asked ("0:12.4"). */
export function timeLabel(sec: number, tenths = false): string {
  const s = Math.max(0, sec);
  const m = Math.floor(s / 60);
  const rest = s - m * 60;
  const whole = Math.floor(rest);
  const head = `${m}:${String(whole).padStart(2, '0')}`;
  return tenths ? `${head}.${Math.floor((rest - whole) * 10)}` : head;
}

/** The player's step: one frame, or one second with Shift. Clamped to the video. */
export function stepTime(now: number, dir: -1 | 1, opts: { shift: boolean; fps?: number; duration: number }): number {
  const fps = opts.fps && opts.fps > 0 ? opts.fps : DEFAULT_FPS;
  const step = opts.shift ? 1 : 1 / fps;
  const next = now + dir * step;
  const end = Math.max(0, opts.duration);
  // Land on a frame boundary, so a frame step always shows a new frame.
  return clamp(Math.round(next * fps) / fps, 0, end);
}

/**
 * A comment's `t` is whole milliseconds on the wire and on disk (the server, `comments list`, the
 * frame grab and the layers on screen all read ms). The player works in seconds: these two are the
 * page's only crossings, so no reader converts on its own.
 */
export function commentSecond(c: Pick<BoardComment, 't'>): number | undefined {
  return typeof c.t === 'number' ? c.t / 1000 : undefined;
}
export function storedT(seconds: number): number {
  return Math.max(0, Math.round(seconds * 1000));
}

/** Where a comment's second sits on the time bar (0-100 %), or null for a comment with no second. */
export function markLeft(t: number | undefined, duration: number): number | null {
  if (typeof t !== 'number' || !(duration > 0)) return null;
  return clamp((t / duration) * 100, 0, 100);
}

export interface TimeMark { id: string; n: number; t: number; left: number }

/** The numbered marks of the open comments that carry a second, numbered as the comments list is. */
export function timeMarks(open: readonly Pick<BoardComment, 'id' | 't'>[], duration: number): TimeMark[] {
  const out: TimeMark[] = [];
  open.forEach((c, i) => {
    const t = commentSecond(c);
    const left = markLeft(t, duration);
    if (left !== null) out.push({ id: c.id, n: i + 1, t: t as number, left });
  });
  return out;
}

/** Seeking to a comment's second lands within a frame of it (the player stops there). */
export function seekTarget(t: number, fps = DEFAULT_FPS): number {
  return Math.max(0, Math.round(t * fps) / fps);
}

/** Whether a comment is shown on the frame now on screen: its second within half a second, or none. */
export function onFrame(c: Pick<BoardComment, 't'>, now: number): boolean {
  const t = commentSecond(c);
  return t === undefined || Math.abs(t - now) <= 0.5;
}

/** The size a version is drawn at inside `box`, keeping its own aspect. */
export function fitSize(own: Size, box: Size): Size {
  if (own.w <= 0 || own.h <= 0 || box.w <= 0 || box.h <= 0) return { w: 0, h: 0 };
  const s = Math.min(box.w / own.w, box.h / own.h);
  return { w: Math.floor(own.w * s), h: Math.floor(own.h * s) };
}
