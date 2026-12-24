import { useEffect, useRef, type RefObject } from 'react';

/**
 * "Seen" for the Threads feed: an unread row that stays on screen long enough to be read counts
 * as read, with no click (the owner's word: he scrolls, sees the posts, and the blue count must
 * drop). The rows that are on screen the moment Threads opens count too, and so do the ones he
 * scrolls down to.
 *
 * A row carries `data-seen-ref` (its post ref) and `data-seen-last` (the newest entry the feed
 * showed for it) only while it is unread. This hook watches those rows inside the scroll box.
 */

/** How long a row must stay in view to count as seen: a glance, not a fling past it (owner
 *  2026-12-16, "okunduğu işareti çok geç değişiyor": as soon as it is on screen). */
export const SEEN_DWELL_MS = 350;
/** Seen rows are sent together, at most this long after the first one (rows that come into view
 *  together share one request; the mark itself clears at once, see `useMarkThreadsSeen`). */
export const SEEN_FLUSH_MS = 150;
/** A row whose read did not save is tried again at most this many times per view. */
export const SEEN_RETRIES = 3;
/** The first retry's wait; each next one doubles. */
export const SEEN_RETRY_MS = 1000;
/** How much of a row must be in view: this share of the row, or of the view for a tall row. */
export const SEEN_SHARE = 0.6;

/** Where the observer reports a row: every twentieth of it. A tall post shows only a small share of
 *  itself while it fills the view, so with coarse steps a post of a few view heights never reported
 *  again after its first pixel and stayed unread. */
export const SEEN_STEPS: readonly number[] = Array.from({ length: 21 }, (_, i) => i / 20);

export interface SeenItem { ref: string; lastId: string }

/** Is this much of a row in view to count (pure)? A row taller than the view counts once it
 *  fills most of the view, so a long post is never left unread because it cannot fit. */
export function inViewEnough(ratio: number, visibleHeight: number, viewHeight: number): boolean {
  if (ratio >= SEEN_SHARE) return true;
  return viewHeight > 0 && visibleHeight >= viewHeight * SEEN_SHARE;
}

/**
 * The dwell timers and the batch, apart from the DOM so a test drives it with fake timers.
 * `show(ref, lastId)` starts a row's dwell, `hide(ref)` stops it; a row that stays shown for
 * {@link SEEN_DWELL_MS} joins the batch, sent at most {@link SEEN_FLUSH_MS} later in ONE call.
 * A ref is sent once per lastId (a newer entry on the same post can be sent again).
 */
export class SeenBatcher {
  private dwell = new Map<string, { lastId: string; timer: ReturnType<typeof setTimeout> }>();
  private pending = new Map<string, string>();
  private sent = new Map<string, string>();
  private failures = new Map<string, number>();
  private retryTimers = new Set<ReturnType<typeof setTimeout>>();
  private flushTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private send: (items: SeenItem[]) => void) {}

  show(ref: string, lastId: string): void {
    if (!ref || !lastId) return;
    const done = this.sent.get(ref);
    if (done !== undefined && done >= lastId) return;
    const cur = this.dwell.get(ref);
    if (cur && cur.lastId === lastId) return;
    if (cur) clearTimeout(cur.timer);
    const timer = setTimeout(() => {
      this.dwell.delete(ref);
      this.pending.set(ref, lastId);
      this.sent.set(ref, lastId);
      if (!this.flushTimer) this.flushTimer = setTimeout(() => this.flush(), SEEN_FLUSH_MS);
    }, SEEN_DWELL_MS);
    this.dwell.set(ref, { lastId, timer });
  }

  hide(ref: string): void {
    const cur = this.dwell.get(ref);
    if (!cur) return;
    clearTimeout(cur.timer);
    this.dwell.delete(ref);
  }

  /** Every running dwell stops (the window went to the background). */
  hideAll(): void {
    for (const ref of [...this.dwell.keys()]) this.hide(ref);
  }

  /** Send what is waiting now (also on unmount, so a seen row is never lost). */
  flush(): void {
    if (this.flushTimer) { clearTimeout(this.flushTimer); this.flushTimer = null; }
    if (this.pending.size === 0) return;
    const items = [...this.pending].map(([ref, lastId]) => ({ ref, lastId }));
    this.pending.clear();
    this.send(items);
  }

  /** A failed send: those rows may be sent again when seen again, but only {@link SEEN_RETRIES}
   *  times in this view and after a growing wait (1 s, 2 s, 4 s). A write that keeps failing
   *  leaves the row unread instead of looping (the restored mark, seen again at once, sent again). */
  forget(items: readonly SeenItem[]): void {
    for (const i of items) {
      if (this.sent.get(i.ref) !== i.lastId) continue;
      const n = (this.failures.get(i.ref) ?? 0) + 1;
      this.failures.set(i.ref, n);
      if (n > SEEN_RETRIES) continue;
      const timer = setTimeout(() => {
        this.retryTimers.delete(timer);
        if (this.sent.get(i.ref) === i.lastId) this.sent.delete(i.ref);
      }, SEEN_RETRY_MS * 2 ** (n - 1));
      this.retryTimers.add(timer);
    }
  }

  dispose(): void {
    this.hideAll();
    this.flush();
    for (const t of this.retryTimers) clearTimeout(t);
    this.retryTimers.clear();
  }
}

/**
 * Watch the unread rows inside `rootRef` and report the seen ones in batches. `signature` changes
 * whenever the set of unread rows changes (their refs and last ids), so new rows are watched.
 * Only while the page is visible: a window in the background sees nothing. An empty signature
 * (the caller's feed is not in front) watches nothing.
 */
export function useSeenPosts(
  rootRef: RefObject<HTMLElement | null>,
  signature: string,
  send: (items: SeenItem[]) => Promise<unknown> | void,
): void {
  const sendRef = useRef(send);
  sendRef.current = send;
  const batcherRef = useRef<SeenBatcher | null>(null);
  if (!batcherRef.current) {
    const b: SeenBatcher = new SeenBatcher((items) => {
      try {
        const p = sendRef.current(items);
        if (p && typeof (p as Promise<unknown>).catch === 'function') (p as Promise<unknown>).catch(() => b.forget(items));
      } catch { b.forget(items); }
    });
    batcherRef.current = b;
  }

  useEffect(() => {
    const b = batcherRef.current;
    return () => { b?.dispose(); };
  }, []);

  useEffect(() => {
    const root = rootRef.current;
    const b = batcherRef.current;
    // No signature: nothing unread, or the feed is not in front of him; a running dwell stops.
    if (!signature) { b?.hideAll(); return; }
    if (!root || !b || typeof IntersectionObserver === 'undefined') return;
    const visibleNow = (): boolean => typeof document === 'undefined' || document.visibilityState !== 'hidden';
    const inView = new Map<string, string>();
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        const el = e.target as HTMLElement;
        const ref = el.dataset.seenRef;
        const lastId = el.dataset.seenLast;
        if (!ref || !lastId) continue;
        const viewH = e.rootBounds?.height ?? root.clientHeight;
        if (e.isIntersecting && inViewEnough(e.intersectionRatio, e.intersectionRect.height, viewH)) {
          inView.set(ref, lastId);
          if (visibleNow()) b.show(ref, lastId);
        } else {
          inView.delete(ref);
          b.hide(ref);
        }
      }
    }, { root, threshold: [...SEEN_STEPS] });
    for (const el of root.querySelectorAll<HTMLElement>('[data-seen-ref]')) io.observe(el);
    const onVisibility = () => {
      if (!visibleNow()) { b.hideAll(); return; }
      for (const [ref, lastId] of inView) b.show(ref, lastId);
    };
    document.addEventListener('visibilitychange', onVisibility);
    // A running dwell survives a new signature: the next observer reports the same row in view
    // again (a no-op for the batcher) or out of view (its dwell stops), so no glance restarts.
    return () => {
      io.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [rootRef, signature]);
}
