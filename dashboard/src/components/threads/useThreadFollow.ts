/**
 * The thread panel's scroll (owner 2026-12-24: "en alttan başlamalı ... super gibi takip etmeli").
 * The Super chat's OWN rule (`super/superScroll.ts`), not a second one: the thread opens at its
 * newest end; his own send lands on the end; while the view follows, an arriving answer is followed
 * until its start reaches the top; a view he scrolled up never moves and a button counts what waits.
 * The rows are the messages (`[data-item-id]`), in order.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { followStep, ownAnchorIndex, ownSendLanding, INPUT_QUIET_MS } from '../sleepy/super/superScroll';
import { isAtBottom, nextStickToBottom } from '../sleepy/chat/chatEntities';
import { boxChanged, glideScrollTo, gliding, noteViewEdge, setScrollTop, stopGlide, touchScreen } from '../../hooks/useChatScroller';

/** How far below the view's top an answer's start rests (the date row's clearance). */
export const THREAD_CLEARANCE = 8;

export interface ThreadFollowState {
  /** The view follows what arrives. */
  stick: boolean;
  /** The row the follow began at: the next one is the new answer. */
  anchor: string | null;
  /** The anchor is a message of his own, just sent. */
  mine: boolean;
}

export interface Row { id: string; top: number; height: number }

/**
 * What a change of the message list does to the view. `added`: how many rows are new; `own`: the
 * one of them he wrote (null: none). Returns where to scroll (null: stay), the follow after it,
 * and how many of the new rows wait out of sight.
 */
export function threadFollowStep(state: ThreadFollowState, input: {
  rows: readonly Row[]; added: number; own: string | null; scrollTop: number; maxTop: number; view: number;
}): { top: number | null; state: ThreadFollowState; unseen: number } {
  const { rows, added, own, maxTop, view, scrollTop } = input;
  if (own) {
    const row = rows.find((r) => r.id === own);
    const { top, short } = ownSendLanding({
      maxTop, ownTop: row?.top ?? null, ownBottom: row ? row.top + row.height : null, view, clearance: THREAD_CLEARANCE,
    });
    return { top, state: { stick: !short, anchor: own, mine: true }, unseen: 0 };
  }
  if (!state.stick) return { top: null, state, unseen: added };
  const at = rows.findIndex((r) => r.id === state.anchor);
  const next = at < 0 ? -1 : state.mine ? ownAnchorIndex(rows, at, view, THREAD_CLEARANCE) : at + 1 < rows.length ? at + 1 : -1;
  const step = followStep({ scrollTop, maxTop, anchorTop: next >= 0 ? rows[next].top : null, clearance: THREAD_CLEARANCE });
  return {
    top: step.top,
    state: step.stop ? { ...state, stick: false } : { stick: true, anchor: rows.at(-1)?.id ?? null, mine: false },
    unseen: 0,
  };
}

/**
 * The view's first rows. A page drawn from the feed row (`provisional`, useThreadDetail) names his
 * words by stand-in ids, so it is never recorded as seen: the server's page is the first one too,
 * not "new messages" with a send of his among them. `toEnd`: put the view at the newest end.
 */
export function threadFirstDraw(state: ThreadFollowState, ids: readonly string[], provisional: boolean): {
  seen: ReadonlySet<string> | null; state: ThreadFollowState; toEnd: boolean;
} {
  if (provisional) return { seen: null, state, toEnd: state.stick };
  return { seen: new Set(ids), state: { stick: state.stick, anchor: ids[ids.length - 1] ?? null, mine: false }, toEnd: state.stick };
}

/** How long the new rows wait before the follow may write (0: now). A gesture of his in flight owns a
 *  view that follows; his own send, and a view that stays put anyway, wait for nothing. */
export function followWait(stick: boolean, own: string | null, sinceInput: number): number {
  return stick && !own && sinceInput < INPUT_QUIET_MS ? INPUT_QUIET_MS - sinceInput + 20 : 0;
}

export function useThreadFollow(ref: RefObject<HTMLElement | null>, ids: readonly string[], ownIds: ReadonlySet<string>, provisional = false): {
  atBottom: boolean; unseen: number; onScroll(): void; jump(): void;
} {
  const state = useRef<ThreadFollowState>({ stick: true, anchor: null, mine: false });
  const known = useRef<ReadonlySet<string> | null>(null);
  const prevTop = useRef(0);
  const inputAt = useRef(-Infinity);
  const wasBottom = useRef(true);
  const [atBottom, setAtBottom] = useState(true);
  const [unseen, setUnseen] = useState(0);
  const [, wake] = useState(0);
  const waitTimer = useRef<number | undefined>(undefined);
  const box = useRef<{ w: number; h: number } | null>(null);
  const noteBox = (el: HTMLElement) => { box.current = { w: el.clientWidth, h: el.clientHeight }; };

  const toBottom = useCallback((el: HTMLElement) => {
    stopGlide(el);
    prevTop.current = setScrollTop(el, el.scrollHeight - el.clientHeight);
    wasBottom.current = true;
    noteBox(el);
    setAtBottom(true);
    setUnseen(0);
  }, []);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || ids.length === 0) return;
    if (known.current === null) {
      const first = threadFirstDraw(state.current, ids, provisional);
      known.current = first.seen;
      state.current = first.state;
      if (first.toEnd) toBottom(el);
      return;
    }
    const added = ids.filter((id) => !known.current!.has(id));
    if (added.length === 0) {
      known.current = new Set(ids);
      // A line under a message that changed ("answered 11:53") grows the list without a new row.
      if (state.current.stick && wasBottom.current && !gliding(el) && el.scrollHeight - el.clientHeight - el.scrollTop >= 1) toBottom(el);
      return;
    }
    const box = el.getBoundingClientRect();
    const rows: Row[] = Array.from(el.querySelectorAll<HTMLElement>('[data-item-id]'), (r) => {
      const b = r.getBoundingClientRect();
      return { id: r.dataset.itemId as string, top: b.top - box.top + el.scrollTop, height: b.height };
    });
    const own = [...added].reverse().find((id) => ownIds.has(id)) ?? null;
    // His own gesture in flight owns the view: the rows stay new, and the follow looks again once it ends.
    window.clearTimeout(waitTimer.current);
    const wait = followWait(state.current.stick, own, performance.now() - inputAt.current);
    if (wait > 0) { waitTimer.current = window.setTimeout(() => wake((n) => n + 1), wait); return; }
    known.current = new Set(ids);
    const next = threadFollowStep(state.current, {
      rows, added: added.length, own, scrollTop: el.scrollTop, maxTop: el.scrollHeight - el.clientHeight, view: el.clientHeight,
    });
    state.current = next.state;
    if (next.top !== null) {
      if (touchScreen()) {
        // A phone glides there, as the Super chat does; his finger ends it.
        if (!gliding(el)) noteViewEdge(el);
        if (own) inputAt.current = -Infinity;
        glideScrollTo(el, next.top, () => performance.now() - inputAt.current >= INPUT_QUIET_MS);
      } else {
        stopGlide(el);
        prevTop.current = setScrollTop(el, next.top);
      }
    }
    const bottom = isAtBottom(el);
    wasBottom.current = bottom;
    setAtBottom(next.state.stick || bottom);
    setUnseen((n) => (bottom ? 0 : n + next.unseen));
  });

  // His input, and the box changing height (the composer growing a line): a view at the end stays there.
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const mine = () => { inputAt.current = performance.now(); };
    const events = ['wheel', 'touchstart', 'touchmove', 'pointerdown', 'keydown'] as const;
    for (const ev of events) el.addEventListener(ev, mine, { passive: true });
    const keep = () => { if (wasBottom.current && el.clientHeight > 0 && !gliding(el)) toBottom(el); else noteBox(el); };
    // A picture that loads late grows the content without a new row.
    el.addEventListener('load', keep, true);
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(keep);
    ro?.observe(el);
    return () => {
      for (const ev of events) el.removeEventListener(ev, mine);
      el.removeEventListener('load', keep, true);
      ro?.disconnect();
      window.clearTimeout(waitTimer.current);
      stopGlide(el);
    };
  }, [ref, toBottom]);

  const onScroll = useCallback(() => {
    const el = ref.current;
    // A scroll the layout made (the box changed size) is not his: the observer puts the place back.
    if (!el || boxChanged(box.current, el.clientWidth, el.clientHeight)) return;
    if (!gliding(el)) noteViewEdge(el);
    const metrics = {
      scrollTop: el.scrollTop, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight,
      prevScrollTop: prevTop.current, userDriven: performance.now() - inputAt.current < 600,
    };
    prevTop.current = el.scrollTop;
    const was = state.current.stick;
    let stick = nextStickToBottom(was, metrics);
    // The follow comes back only when HE brings the view to the end (rule C).
    if (stick && !was && !metrics.userDriven) stick = false;
    state.current = stick && !was ? { stick, anchor: [...(known.current ?? [])].at(-1) ?? null, mine: false } : { ...state.current, stick };
    const bottom = isAtBottom(metrics);
    wasBottom.current = bottom || (stick && gliding(el));
    setAtBottom(stick || bottom);
    if (bottom) setUnseen(0);
  }, [ref]);

  const jump = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    state.current = { stick: true, anchor: [...(known.current ?? [])].at(-1) ?? null, mine: false };
    toBottom(el);
  }, [ref, toBottom]);

  return { atBottom, unseen, onScroll, jump };
}
