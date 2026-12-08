/**
 * Changing project without a blank frame (owner, 2026-11-22: opening a closed project "takılıyor
 * ve kasılıyor", and from one project's Tasks to another's there was no smooth change).
 *
 * A project that was just opened draws itself in steps: its frame, then its data, then its chat.
 * Shown at the press, those steps were the transition: an empty card, then content popping in.
 * So the project being LEFT stays on screen, over the arriving one, until the arriving one has
 * drawn its first frame, and then fades away over it. Never longer: the sidebar already names the
 * arriving project, and the left one's chat under that name read as the wrong project's chat
 * (masaustu-proje-hiz-2, owner 2026-12-08). The arriving project draws its frame from kept
 * answers at once, so the hold is one look long; a project with nothing kept is held to the cap.
 *
 * Nothing about `isActive` moves. The left project is `hidden` and `inert` from the press, as
 * before: its polling stops, it takes no key and no click, and every `:not([hidden])` reader
 * already sees the new project. Only its PAINT is kept, by one attribute (`data-holding`,
 * ProjectInstance.css), at the size it already had, for at most `HOLD_CAP_MS`.
 *
 * Only for a project this window has not shown yet. One that was shown before is already drawn
 * and comes back in a single layout: holding the old one over it laid BOTH out in that frame
 * (measured: a 108 ms switch became 222 ms), so it simply fades in.
 */
import { useEffect, useLayoutEffect, useRef } from 'react';
import { fadeIn, fadeOut } from '../../lib/softMotion';

/** How often the arriving project is looked at, until one look finds it drawn. */
const LOOK_MS = 50;
/** The longest the left project stays, whatever the arriving one is doing. */
export const HOLD_CAP_MS = 900;
/** Fewer elements than this is a frame with nothing in it yet. */
const DRAWN_ELEMENTS = 150;

/**
 * Whether the arriving project shows a frame of its own: enough elements, or its plain arrival
 * wait (`.agent-arriving`, AgentSurface), which is small but is that project's screen, not an
 * empty one. A drawer click lands on that wait first; counted as empty, it kept the left
 * project's chat on screen to the cap under the arriving project's name.
 */
export function drawnFrame(next: Pick<HTMLElement, 'getElementsByTagName'> & Partial<Pick<HTMLElement, 'querySelector'>>): boolean {
  return next.getElementsByTagName('*').length >= DRAWN_ELEMENTS || !!next.querySelector?.('.agent-arriving');
}

function instanceEl(id: string): HTMLElement | null {
  const el = document.querySelector(`.project-instance[data-instance="${CSS.escape(id)}"]`);
  return el instanceof HTMLElement ? el : null;
}

/** Keeps `old` painted over `next` until `next` is drawn. Returns the way to end it at once. */
export function holdInstance(old: HTMLElement, next: HTMLElement): () => void {
  let over = false;
  let fading: Animation | null = null;
  let look: number | undefined;
  const clear = () => {
    over = true;
    window.clearTimeout(look);
    window.clearTimeout(cap);
    fading?.cancel();
    delete old.dataset.holding;
    next.style.pointerEvents = '';
  };
  const release = () => {
    if (over || fading) return;
    window.clearTimeout(look);
    window.clearTimeout(cap);
    old.dataset.holding = 'fade';
    const out = fadeOut(old);
    fading = out.animation;
    void out.done.then(() => { if (!over) clear(); });
  };
  // Counted, not observed: an observer of every change never goes quiet under a chat that is
  // streaming, and the project would wait out the whole cap behind it.
  const watch = () => {
    look = window.setTimeout(() => {
      if (drawnFrame(next)) release();
      else watch();
    }, LOOK_MS);
  };
  const cap = window.setTimeout(release, HOLD_CAP_MS);
  old.dataset.holding = 'hold';
  // The held project is `inert`, so a click on it would fall through to the arriving one, on a
  // control the owner cannot see. Until the arriving one shows, it takes no pointer.
  next.style.pointerEvents = 'none';
  watch();
  return clear;
}

/**
 * `activeId` is the visible project's instance id. Runs as a LAYOUT effect: the attribute lands
 * in the commit that hides the left project, so no frame shows the gap between the two.
 */
export function useInstanceHold(activeId: string | null, on: boolean): void {
  const prev = useRef(activeId);
  const end = useRef<(() => void) | null>(null);
  const seen = useRef(new Set<string>());
  useLayoutEffect(() => {
    const from = prev.current;
    prev.current = activeId;
    end.current?.();
    end.current = null;
    if (!activeId) return;
    const warm = seen.current.has(activeId);
    seen.current.add(activeId);
    if (!on || !from || from === activeId) return;
    const next = instanceEl(activeId);
    if (!next) return;
    if (warm) {
      const arriving = fadeIn(next);
      end.current = () => arriving?.cancel();
      return;
    }
    const old = instanceEl(from);
    if (old) end.current = holdInstance(old, next);
  }, [activeId, on]);
  useEffect(() => () => { end.current?.(); }, []);
}
