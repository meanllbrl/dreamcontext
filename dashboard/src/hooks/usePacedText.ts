/**
 * The streamed answer's words, revealed at a steady pace on the phone (telefon-premium-cita F5).
 *
 * The CLI hands a reply over in chunks: one frame can bring three lines at once. Drawn as they
 * come, the answer grows ~87 px in that frame and the follow (useChatScroller's glide, at most
 * 8 px a frame) is that far behind the newest line: the screen reads "küt küt her bir yeni satır
 * olduğunda tak diye" (owner, 12 Dec). Paced, the text the pane draws grows a few words a frame,
 * so a line lands at a time and the follow keeps up; the backlog drains in about
 * `DRAIN_FRAMES` frames, so the words are never far behind the stream.
 *
 * Only a message that is streaming when it first draws is paced: a history row, or a reply that
 * is already whole, shows whole from its first frame. The cut lands on a word's end (never
 * half a word); the reveal goes on after the block ends until it has caught up.
 */
import { useEffect, useRef, useState } from 'react';

/** Frames the backlog takes to drain: the backlog shrinks by an eighth a frame, so three lines land in ~12 frames (~200 ms), inside the 300 ms catch-up. */
export const DRAIN_FRAMES = 8;
/** The least a frame reveals while there is a backlog (characters). */
export const MIN_STEP = 10;

/**
 * Where the reveal stands after one frame: `shown` characters of `text` were drawn; the next frame
 * draws up to a word's end at most `max(MIN_STEP, backlog / DRAIN_FRAMES)` ahead (whole text
 * once what is left is shorter than a step).
 */
export function pacedStep(text: string, shown: number): number {
  const len = text.length;
  if (shown >= len) return len;
  const step = Math.max(MIN_STEP, Math.ceil((len - shown) / DRAIN_FRAMES));
  const target = shown + step;
  if (target >= len) return len;
  // The word's end at or after the target (a space or a line break), so no word is cut.
  const rest = text.slice(target).search(/\s/);
  const end = rest < 0 ? len : target + rest;
  return Math.min(len, end);
}

/**
 * `text` as the pane should draw it this frame. `enabled` false (the computer, a history row) =
 * the text itself. `streaming` = the item is still open: only such an item starts paced.
 */
export function usePacedText(text: string, streaming: boolean, enabled: boolean): string {
  // Decided once, on the first draw: a whole message never animates in.
  const pacedRef = useRef(enabled && streaming);
  const [shown, setShown] = useState(() => (pacedRef.current ? 0 : text.length));
  const textRef = useRef(text);
  textRef.current = text;
  const shownRef = useRef(shown);
  shownRef.current = shown;
  const paced = pacedRef.current && enabled;
  const behind = paced && shown < text.length;

  useEffect(() => {
    if (!behind) return undefined;
    let raf = 0;
    const tick = () => {
      const next = pacedStep(textRef.current, shownRef.current);
      shownRef.current = next;
      setShown(next);
      if (next < textRef.current.length) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [behind]);

  if (!paced) return text;
  // A text that shrank (a rewrite of the block) never shows past its end.
  return shown >= text.length ? text : text.slice(0, shown);
}
