import { startTransition, useEffect, useRef, useState } from 'react';
import { chatRestoreDone, onChatRestoreDone } from '../../lib/chatRestoreOpen';
import { wasOpenedForLink } from '../../lib/windowLaunch';

/** The longest the page waits for a Chat that never comes (a device that does not open one). */
export const COVER_WAIT_MS = 5_000;
/** The longest a picked page waits behind what is on screen, however the render is going (Shell's
 *  page switch, and every release of the held page). */
export const LANDING_CAP_MS = 1200;
/** After Chat is on screen and this long has passed, the page's data may load while idle. */
export const WARM_AFTER_MS = 3_000;

export interface CoverInputs {
  /** The new shell, on screen, not prepared out of sight, and the window's first restore still ahead. */
  startsCovered: boolean;
  chatOpen: boolean;
  /** Bumps on every navigation. */
  nonce: number;
  /** The navigation on screen: behind `nonce` while a page switch lands in the background. */
  shownNonce: number;
}

/** What can let the held page go. */
export type CoverEvent =
  | { kind: 'restore'; opened: boolean }
  | { kind: 'chat'; open: boolean }
  | { kind: 'nav' }
  | { kind: 'cap' };

export interface CoverState {
  held: boolean;
  /** The first Chat was on screen at some point. */
  sawOpen: boolean;
  /** Let go by a navigation: the page it was held at stays unbuilt until the new one lands. */
  byNav?: boolean;
}

/** The hold's rule, alone: whether the page is still held after `ev`. Never held again once let go. */
export function coverAfter(state: CoverState, ev: CoverEvent): CoverState {
  if (!state.held) return state;
  switch (ev.kind) {
    case 'restore': return ev.opened ? state : { ...state, held: false };
    case 'chat':
      if (ev.open) return state.sawOpen ? state : { ...state, sawOpen: true };
      return state.sawOpen ? { ...state, held: false } : state;
    case 'nav': return { ...state, held: false, byNav: true };
    case 'cap': return state.sawOpen ? state : { ...state, held: false };
  }
}

/**
 * Whether the page under the window's first Chat is still held back (not built). The new shell
 * opens the first project on Chat once its tabs are restored (lib/chatRestoreOpen.ts); until
 * then, and while that Chat covers it, the page under it is out of sight. Building it there
 * cost the app's open its slowest request and ~6000 elements (task board, 2026-11-25).
 *
 * Let go, for good, the moment the page can be seen or is asked for: the restore says it did not
 * open Chat; Chat closes after it opened; any navigation; or Chat never came within
 * {@link COVER_WAIT_MS}. Once built the page stays built (later Chat-to-page switches stay
 * instant, as they are measured).
 *
 * `onWarm` runs once, while the page is held under an open Chat, {@link WARM_AFTER_MS} after it
 * opened and when the main thread is idle: the page's data loads then, so the first switch to the
 * page does not wait for it, and the open's own requests never queue behind it.
 */
export function useCoveredPageHold({ startsCovered, chatOpen, nonce, shownNonce }: CoverInputs, onWarm?: () => void): boolean {
  const [cover, setCover] = useState<CoverState>(() => ({ held: startsCovered, sawOpen: false }));
  const coverRef = useRef(cover);
  const [startNonce] = useState(nonce);
  const held = cover.held;
  // Every release lands like a page switch (Shell's landing): a background render, so the page it
  // builds (a task board is ~6000 elements) never blocks the window; and, like a page switch,
  // forced after LANDING_CAP_MS, since a streaming chat restarts a background render without end.
  const forceRef = useRef<number | null>(null);
  const tellRef = useRef((ev: CoverEvent) => {
    const next = coverAfter(coverRef.current, ev);
    if (next === coverRef.current) return;
    coverRef.current = next;
    if (next.held) return;
    startTransition(() => setCover(next));
    forceRef.current = window.setTimeout(() => { forceRef.current = null; setCover((cur) => landAfterCap(cur, next)); }, LANDING_CAP_MS);
  });
  useEffect(() => () => { if (forceRef.current !== null) window.clearTimeout(forceRef.current); }, []);

  useEffect(() => {
    if (!held) return undefined;
    return onChatRestoreDone((opened) => tellRef.current({ kind: 'restore', opened }));
  }, [held]);

  useEffect(() => {
    if (held) tellRef.current({ kind: 'chat', open: chatOpen });
  }, [held, chatOpen]);

  useEffect(() => {
    if (held && nonce !== startNonce) tellRef.current({ kind: 'nav' });
  }, [held, nonce, startNonce]);

  useEffect(() => {
    if (!held || chatOpen) return undefined;
    const timer = window.setTimeout(() => tellRef.current({ kind: 'cap' }), COVER_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [held, chatOpen]);

  const warmed = useRef(false);
  const warmRef = useRef(onWarm);
  warmRef.current = onWarm;
  useEffect(() => {
    if (!held || !chatOpen || warmed.current) return undefined;
    let idle: number | null = null;
    const timer = window.setTimeout(() => {
      const run = () => { warmed.current = true; warmRef.current?.(); };
      if (typeof window.requestIdleCallback === 'function') idle = window.requestIdleCallback(run, { timeout: 2_000 });
      else run();
    }, WARM_AFTER_MS);
    return () => {
      window.clearTimeout(timer);
      if (idle !== null) window.cancelIdleCallback?.(idle);
    };
  }, [held, chatOpen]);

  return pageStaysHeld(cover, startNonce, nonce, shownNonce);
}

/** The forced landing of a release: the release, unless it landed already. */
export function landAfterCap(current: CoverState, release: CoverState): CoverState {
  return current.held ? release : current;
}

/**
 * Whether the page is drawn as held: while held, and after a navigation let it go, until that
 * navigation is on screen (the page held there was never asked for: it is never built).
 */
export function pageStaysHeld(cover: CoverState, startNonce: number, nonce: number, shownNonce: number): boolean {
  if (cover.held) return nonce === startNonce || shownNonce === startNonce;
  return !!cover.byNav && shownNonce === startNonce;
}

/** Whether a project mounting now starts under the window's first Chat (see the hook). */
export function startsUnderFirstChat(shellIsNew: boolean, isActive: boolean, preparing: boolean): boolean {
  return shellIsNew && isActive && !preparing && !chatRestoreDone() && !wasOpenedForLink();
}
