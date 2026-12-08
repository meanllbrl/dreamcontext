import { useEffect, useState } from 'react';

/**
 * How much of the layout viewport the visual viewport may lose before it counts as an on-screen
 * keyboard. Safari's collapsing URL bar takes well under this; a phone keyboard takes ~260 px+.
 */
export const KEYBOARD_MIN_PX = 120;

/** Whether an on-screen keyboard is up, from the layout and the visual viewport heights. Pure. */
export function keyboardShown(layoutHeight: number, visualHeight: number): boolean {
  return layoutHeight > 0 && visualHeight > 0 && layoutHeight - visualHeight >= KEYBOARD_MIN_PX;
}

/**
 * The height the keyboard is measured against: the tallest layout height this orientation has
 * had, never only the current one. Pure.
 *
 * WHY (owner, 2026-12-08 06:29, "klavye açıkken hala boşluk var"): the composer stood ~38 px over
 * the keyboard, exactly its keyboard-down bottom inset (the home-indicator gap, 34 + 8). The
 * window itself had shrunk to the visible area, so the box was right; the "keyboard is up" flag
 * that drops the inset was not. It read `innerHeight - visualViewport.height`, and an iPhone Home
 * Screen app can shrink `innerHeight` with the keyboard too: the difference is then ~0 and the
 * keyboard never counts as up. Against the tallest height seen it always does.
 */
export function keyboardBase(innerH: number, tallest: number): number {
  return Math.max(innerH, tallest);
}

/** The tallest layout height seen per orientation (a rotation is a new screen). */
const tallestSeen = { portrait: 0, landscape: 0 };

/**
 * The phone's one keyboard reading: is it up, and the height it is measured against. Both
 * `useKeyboardUp` (the flag CSS reads) and `useAppViewport` (the window's box) call this, so the
 * flag and the box can never disagree (they once did: each listened to different events).
 */
/**
 * Which tallest height a keyboard reading is measured against (pure). Read off the WIDTH, which no
 * keyboard changes: not the viewport's aspect (a Home Screen app shrinks innerHeight under the
 * keyboard, so a narrow upright phone would read as landscape), nor `screen`'s own aspect (iOS keeps
 * its portrait numbers when the phone turns). Wider than the screen's short side is landscape.
 */
export function keyboardOrientation(win: { innerWidth: number; innerHeight: number; screen?: { width: number; height: number } }): 'portrait' | 'landscape' {
  const sw = win.screen?.width ?? 0;
  const sh = win.screen?.height ?? 0;
  if (sw > 0 && sh > 0) return win.innerWidth > Math.min(sw, sh) + 1 ? 'landscape' : 'portrait';
  return win.innerWidth > win.innerHeight ? 'landscape' : 'portrait';
}

export function readKeyboard(win: Window = window): { up: boolean; base: number } {
  const innerH = win.innerHeight;
  const vvH = win.visualViewport?.height ?? innerH;
  const key = keyboardOrientation(win);
  tallestSeen[key] = Math.max(tallestSeen[key], innerH);
  const base = keyboardBase(innerH, tallestSeen[key]);
  return { up: keyboardShown(base, vvH), base };
}

/**
 * The on-screen keyboard is up (`visualViewport`), read only while `enabled` — on a phone, keyed on
 * the phone layout and not on width, so a landscape phone hides its bottom bar too. False anywhere
 * without a visual viewport. Read on every event that can move it (the visual viewport's resize
 * and scroll, the window's resize, a field gaining or losing focus), once per frame.
 */
export function useKeyboardUp(enabled: boolean): boolean {
  const [up, setUp] = useState(false);
  useEffect(() => {
    const vv = typeof window !== 'undefined' ? window.visualViewport : null;
    if (!enabled || !vv) { setUp(false); return undefined; }
    let raf = 0;
    let late = 0;
    const read = () => { raf = 0; setUp(readKeyboard(window).up); };
    const schedule = () => { if (!raf) raf = requestAnimationFrame(read); };
    // A focus change starts the keyboard's slide; the viewport events may all land before it
    // ends, so read once more after it.
    const onFocus = () => { schedule(); window.clearTimeout(late); late = window.setTimeout(schedule, 400); };
    vv.addEventListener('resize', schedule);
    vv.addEventListener('scroll', schedule);
    window.addEventListener('resize', schedule);
    document.addEventListener('focusin', onFocus);
    document.addEventListener('focusout', onFocus);
    read();
    return () => {
      if (raf) cancelAnimationFrame(raf);
      window.clearTimeout(late);
      vv.removeEventListener('resize', schedule);
      vv.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      document.removeEventListener('focusin', onFocus);
      document.removeEventListener('focusout', onFocus);
    };
  }, [enabled]);
  return up;
}
