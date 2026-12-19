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

export interface Pacer {
  /** The text changed (or the pacer just started): run frames until the drawn text catches up. */
  poke(): void;
  stop(): void;
}

/**
 * The frame loop behind `usePacedText`, kept out of React so it can be driven with fake frames.
 * ROOT of the W4 freeze (Simulator, 12 Dec: the answer stopped at "Haklısın, dinliyorum."): the
 * old loop was an effect keyed on "behind"; a frame that caught up ended the loop while the next
 * chunk landed in the same render, so "behind" went true -> true, the effect never re-ran and the
 * answer stayed cut forever. Here every text change pokes the loop, and a poke after a caught-up
 * frame always starts it again.
 */
export function createPacer(
  getText: () => string,
  getShown: () => number,
  setShown: (n: number) => void,
  raf: (cb: () => void) => number = (cb) => requestAnimationFrame(cb),
  cancel: (id: number) => void = (id) => cancelAnimationFrame(id),
): Pacer {
  let id = 0;
  let running = false;
  const tick = () => {
    const text = getText();
    const next = pacedStep(text, getShown());
    setShown(next);
    if (next < text.length) id = raf(tick);
    else running = false;
  };
  return {
    poke() {
      if (running || getShown() >= getText().length) return;
      running = true;
      id = raf(tick);
    },
    stop() {
      if (running) cancel(id);
      running = false;
    },
  };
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

  const pacerRef = useRef<Pacer | null>(null);
  useEffect(() => {
    if (!paced) return undefined;
    const pacer = createPacer(
      () => textRef.current,
      () => shownRef.current,
      (n) => {
        shownRef.current = n;
        setShown(n);
      },
    );
    pacerRef.current = pacer;
    return () => {
      pacer.stop();
      pacerRef.current = null;
    };
  }, [paced]);
  // Every new chunk pokes the loop (after the commit, so the pacer reads this text).
  useEffect(() => {
    pacerRef.current?.poke();
  }, [text, paced]);

  if (!paced) return text;
  // A text that shrank (a rewrite of the block) never shows past its end.
  return shown >= text.length ? text : text.slice(0, shown);
}
