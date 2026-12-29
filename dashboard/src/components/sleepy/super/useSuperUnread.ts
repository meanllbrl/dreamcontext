import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { ApiClient } from '../../../api/client';
import { getWindowActivity, onWindowActivity } from '../../../lib/windowActivity';
import {
  advanceDwell, bottomReadDelay, chooseLine, firstMountedRow, leadIndex, mergeMarks, ownSendMovesLine, ownerCanRead, ownerWroteAt, readMarksOf, readsAfterFilter, sideOf, readSide, startSeen, unreadOf, unreadSinceRead, unreadUnits, withRead,
  type ReadMark, type ReadMarks, type Span, type UnreadItem, type UnreadUnit,
} from './superUnread';
import { dropSuperUnread, noteMemberSeen, publishSuperUnread } from './superUnreadStore';
import { forSuper } from './superApi';
import type { SuperId } from '../../../lib/superTypes';

const TICK_MS = 250;
const FLUSH_MS = 300;
/** Looks a unit inside the mounted range has no row before it counts as nothing to see. */
const GONE_TICKS = 4;
/** A failed read or write tries again, later each time. */
const RETRY_MS = 3000;
const MAX_RETRIES = 6;

export interface SuperUnread {
  count: number;
  /** What is unread, oldest first: the opening lands on the first one. */
  units: readonly UnreadUnit[];
  /** Unread messages lying below the view: the "↓ N yeni" button's number (owner 2026-11-13). */
  below: number;
  /** The marks are loaded: what is unread is known (before that, nothing is). */
  ready: boolean;
  rowOf: (u: UnreadUnit) => HTMLElement | null;
  /** Look again now: a jump just landed. */
  look: () => void;
}

/** One message: the same key at another time is another one. */
const unitId = (u: UnreadUnit) => `${u.key}|${u.ts}`;

function rowOf(root: HTMLElement, u: UnreadUnit): HTMLElement | null {
  if (u.itemId) return root.querySelector<HTMLElement>(`[data-item-id="${CSS.escape(u.itemId)}"]`);
  // A question's card, or an owner card a child left (it is a message of the chat, in its place).
  const q = CSS.escape(u.question ?? '');
  return root.querySelector<HTMLElement>(`[data-testid="super-question-card"][data-item="${q}"], [data-testid="super-owner-card"][data-item="${q}"], [data-testid="super-member-card"][data-item="${q}"]`);
}

/** The line stands in the gap above a message, so above its reply strip when it wears one. */
export function lineHostOf(row: HTMLElement): HTMLElement {
  const before = row.previousElementSibling;
  return before instanceof HTMLElement && before.hasAttribute('data-reply-strip') ? before : row;
}

function viewOf(scroller: HTMLElement): Span {
  const box = scroller.getBoundingClientRect();
  return { top: Math.max(box.top, 0), bottom: Math.min(box.bottom, window.innerHeight) };
}

const spanOf = (el: HTMLElement): Span => {
  const r = el.getBoundingClientRect();
  return { top: r.top, bottom: r.bottom };
};

/**
 * The Super chat's read state on the live pane: marks loaded from and written to the server, the
 * "Okunmamış" line painted as ATTRIBUTES on a row other components own (so this feature adds no
 * prop to a row or a card, and superUnread.css alone draws it), the dwell clock, the count and
 * how many unread messages lie below the view. No per-row dots (owner 2026-11-13).
 * Painting takes no layout room: a read never moves a row.
 * `enabled` false: nothing runs, no request, no timer.
 */
export function useSuperUnread({ enabled, vault, superId = 'main', api, items, fold, ownerBatches, mainBatches, countBatches, breaks, openQuestions, scrollRef, contentRef, dividerLabel, isPinned, isGliding, landed = () => true, hidden = null, notMountedYet }: {
  enabled: boolean;
  /** The project the rail's count goes to; null = this pane publishes none. */
  vault: string | null;
  /** Whose chat this is (plan-r10 1): its read marks and its count are that super's. */
  superId?: SuperId;
  api: ApiClient;
  items: readonly UnreadItem[];
  fold: boolean;
  ownerBatches: readonly string[];
  /** A member's turns for main Super: never unread for the owner. */
  mainBatches?: readonly string[];
  /** Event turns that raised his count (server notice.ts); absent = every event turn counts. */
  countBatches?: readonly string[];
  /** Where a new conversation opens after a handoff (unreadUnits `breaks`). */
  breaks?: ReadonlySet<string>;
  openQuestions: ReadonlyArray<{ id: string; createdAt: number }>;
  scrollRef: RefObject<HTMLElement | null>;
  contentRef: RefObject<HTMLElement | null>;
  dividerLabel: () => string;
  isPinned: () => boolean;
  /** A jump is under way: nothing counts as seen until it lands. */
  isGliding: () => boolean;
  /** The pane's opening landing has run: before it, resting at the bottom reads nothing. */
  landed?: () => boolean;
  /**
   * An agenda row's thread is shown (ajanda-filtre C4.3): which units it hides. While set, nothing
   * is marked read; a unit it hides is never gone, never below, never the line's lead; what he saw
   * is kept and, when the filter ends, read only where it cannot hide an older unread message
   * (`readsAfterFilter`).
   */
  hidden?: ((u: UnreadUnit) => boolean) | null;
  /** A row left out below the mounted ones (chatEntities `nextRowsEnd`): it lies below the view,
   *  unread. Never "nothing to see", which would mark it read, and never the line's lead. */
  notMountedYet?: (itemId: string) => boolean;
}): SuperUnread {
  const laterRef = useRef(notMountedYet);
  laterRef.current = notMountedYet;
  const [marks, setMarks] = useState<ReadMarks | null>(null);
  const [below, setBelow] = useState(0);
  const pending = useRef<ReadMark[]>([]);
  const flushTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // A member's marks are its own (`?superId=m:<slug>`); main's requests are unchanged.
  const apiRef = useRef(forSuper(api, superId));
  apiRef.current = forSuper(api, superId);

  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retries = useRef(0);
  const liveRef = useRef(enabled);
  liveRef.current = enabled;
  /** Never past the hand-over: the server refuses a late write, so a retry would only spin. */
  const retryLater = useCallback((run: () => void, err: unknown) => {
    if (retries.current === 0) console.warn('[super] read marks request failed', err);
    if (retries.current >= MAX_RETRIES || retryTimer.current || !liveRef.current) return;
    retries.current += 1;
    retryTimer.current = setTimeout(() => { retryTimer.current = null; run(); }, RETRY_MS * 2 ** (retries.current - 1));
  }, []);

  useEffect(() => {
    if (!enabled) { setMarks(null); setBelow(0); pending.current = []; return undefined; }
    let live = true;
    const load = () => {
      void apiRef.current.get<unknown>('/agent/super-read').then((raw) => {
        const got = readMarksOf(raw);
        // No record yet: this write starts it, at now.
        return got ?? apiRef.current.post<unknown>('/agent/super-read', {}).then(readMarksOf);
      }).then((got) => {
        retries.current = 0;
        if (live && got) setMarks((m) => (m ? mergeMarks(m, got) : got));
      }).catch((err) => { if (live) retryLater(load, err); });
    };
    load();
    // Another surface may have read meanwhile.
    const onVisible = () => { if (document.visibilityState === 'visible') load(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { live = false; document.removeEventListener('visibilitychange', onVisible); };
  }, [enabled, retryLater, superId]);

  const flush = useCallback(() => {
    if (flushTimer.current) { clearTimeout(flushTimer.current); flushTimer.current = null; }
    if (!liveRef.current) return;
    const read = pending.current.splice(0, 200);
    if (!read.length) return;
    void apiRef.current.post<unknown>('/agent/super-read', { read })
      .then((raw) => {
        retries.current = 0;
        const got = readMarksOf(raw);
        if (got) setMarks((m) => (m ? mergeMarks(m, got) : got));
        if (pending.current.length) flush();
      })
      .catch((err) => {
        pending.current.unshift(...read);
        retryLater(flush, err);
      });
  }, [retryLater]);
  const queueFlush = useCallback(() => {
    if (!flushTimer.current) flushTimer.current = setTimeout(flush, FLUSH_MS);
  }, [flush]);
  useEffect(() => {
    window.addEventListener('pagehide', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      if (retryTimer.current) { clearTimeout(retryTimer.current); retryTimer.current = null; }
      flush();
    };
  }, [flush]);

  const units = useMemo(
    () => (enabled ? unreadUnits(items, { fold, ownerBatches, openQuestions, ...(mainBatches?.length ? { mainBatches } : {}), ...(countBatches ? { countBatches } : {}), ...(breaks?.size ? { breaks } : {}) }) : []),
    [enabled, items, fold, ownerBatches, mainBatches, countBatches, openQuestions, breaks],
  );
  // His own newest message is a read line too: writing is reading what came before (2026-12-11).
  const ownerAt = useMemo(() => (enabled ? ownerWroteAt(items) : 0), [enabled, items]);
  const unread = useMemo(() => (enabled && marks ? unreadOf(units, marks, ownerAt) : []), [enabled, marks, units, ownerAt]);
  const unreadRef = useRef(unread);
  unreadRef.current = unread;
  // The row's number (main's and a member's alike): only what is newer than the newest message he
  // read. An older one stays unread in the pane, never on the row (unreadSinceRead).
  const count = useMemo(() => unreadSinceRead(units, unread).length, [units, unread]);

  const paneToken = useRef({}).current;
  // Keyed by vault + superId (plan-r10 1): a member's count never lands on main's row.
  const asking = openQuestions.length > 0;
  useEffect(() => {
    if (enabled && vault) publishSuperUnread(vault, count, paneToken, superId, asking);
  }, [enabled, vault, count, paneToken, superId, asking]);
  useEffect(() => (enabled && vault ? () => dropSuperUnread(vault, paneToken, superId) : undefined), [enabled, vault, paneToken, superId]);

  // A MEMBER's stage read to its NEWEST message tells the server (plan r4 D7): its replies stop
  // counting on the Team row. Only once its marks are LOADED (before that nothing is known), only
  // while the window is seen, and again whenever the chat grows (every turn end is a new item), so
  // a reply that lands while he reads is cleared too. Main's too (2026-12-11): the phone's chat
  // list counts the Super's unread replies from the same server marks.
  // The newest, not every unit: an older unit he never scrolled up to held `seen` back for days,
  // so the row kept its number (owner 2026-11-15, a 12). `count` is already that rule.
  //
  // The chat's ONE read line (2026-12-11, owner: the phone's Unread line sat above messages he
  // had answered): the same `seen` also goes when he rests at the chat's BOTTOM with the window
  // seen, on any device, so every surface (this pane's line, the phone list's count, the Mac's)
  // reads one line. Once per newest item, so a streamed token sends nothing.
  const seenSent = useRef<string>('');
  const lastItem = items.length ? `${items.length}:${items[items.length - 1].id}` : '0';
  const newestIsRead = count === 0;
  // Reading the newest message sends the line once per message READ, never per item that arrives:
  // a reply streaming in (no message yet) while he reads older ones higher up would otherwise move
  // the line over it and over them (reviewer 2026-12-11). The bottom sends once per newest item.
  const newestUnit = units.length ? unitId(units[units.length - 1]) : '';
  const sendSeenRef = useRef<(key: string) => void>(() => {});
  sendSeenRef.current = (key: string) => {
    if (!enabled || !marks || !getWindowActivity().visible || seenSent.current === key) return;
    seenSent.current = key;
    void apiRef.current.post<unknown>('/agent/super-read', { seen: true })
      .then((raw) => {
        const got = readMarksOf(raw);
        if (got) setMarks((m) => (m ? mergeMarks(m, got) : got));
        // Every count drawn from the server's summary (a member's Team row, main's drawer row,
        // rail and page tabs since okunmadi-sayisi C8) re-reads it now.
        if (vault) noteMemberSeen(vault);
      })
      .catch(() => { seenSent.current = ''; });
  };
  useEffect(() => {
    if (!enabled || !marks) return undefined;
    // The bottom counts after a dwell, like a message (DWELL_MS): the pane's opening may rest at
    // the bottom for a frame before it lands on the first unread.
    // Only a real read (the tick's own test): the window seen AND focused, the pane not covered,
    // the opening landing done. A follow at the bottom of an unfocused window reads nothing.
    const atBottom = () => {
      if (!isPinned() || isGliding() || !landed()) return false;
      const scroller = scrollRef.current;
      if (!scroller) return false;
      const box = scroller.getBoundingClientRect();
      const view = viewOf(scroller);
      const onTop = box.width > 0 && view.bottom > view.top ? document.elementFromPoint(box.left + box.width / 2, (view.top + view.bottom) / 2) : null;
      const activity = getWindowActivity();
      return ownerCanRead({ docVisible: activity.visible, focused: activity.focused, paneShown: !!onTop && scroller.contains(onTop) });
    };
    let dwell: ReturnType<typeof setTimeout> | null = null;
    const lookAs = (how: 'arrived' | 'resting') => {
      if (newestIsRead && newestUnit && !atBottom()) { sendSeenRef.current(`u:${newestUnit}`); return; }
      if (!atBottom()) { if (dwell) { clearTimeout(dwell); dwell = null; } return; }
      // Reached by a scroll: read now (`bottomReadDelay`); he may leave before a dwell ends.
      const wait = bottomReadDelay(how);
      if (wait <= 0) { if (dwell) { clearTimeout(dwell); dwell = null; } sendSeenRef.current(lastItem); return; }
      if (!dwell) dwell = setTimeout(() => { dwell = null; if (atBottom()) sendSeenRef.current(lastItem); }, wait);
    };
    const look = () => lookAs('resting');
    const arrived = () => lookAs('arrived');
    look();
    const scroller = scrollRef.current;
    scroller?.addEventListener('scroll', arrived, { passive: true });
    const off = onWindowActivity(look);
    return () => { off(); scroller?.removeEventListener('scroll', arrived); if (dwell) clearTimeout(dwell); };
    // isPinned / isGliding / landed are read live (refs in the pane): not dependencies.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [superId, enabled, marks, newestIsRead, newestUnit, lastItem, vault, scrollRef]);

  // His own message sent here moves the server's line as well (`ownSendMovesLine`).
  const ownerAtWas = useRef(0);
  useEffect(() => {
    if (!enabled || !marks) return;
    const before = ownerAtWas.current;
    ownerAtWas.current = ownerAt;
    if (ownSendMovesLine(before, ownerAt)) sendSeenRef.current(`own:${ownerAt}`);
  }, [enabled, marks, ownerAt]);

  // The filter's deferred reads (C4.3). A reload drops them: they stay unread, the safe side.
  const hiddenRef = useRef(hidden);
  hiddenRef.current = hidden;
  const seenWhile = useRef(new Map<string, UnreadUnit>());
  const filtering = !!hidden;

  const markRead = useCallback((seen: readonly UnreadUnit[]) => {
    if (!seen.length) return;
    if (hiddenRef.current) {
      for (const u of seen) seenWhile.current.set(unitId(u), u);
      return;
    }
    const read = seen.map(({ key, ts }) => ({ key, ts }));
    pending.current.push(...read);
    setMarks((m) => (m ? withRead(m, read) : m));
    queueFlush();
  }, [queueFlush]);

  const rowOfUnit = useCallback((u: UnreadUnit) => {
    const root = contentRef.current;
    return root ? rowOf(root, u) : null;
  }, [contentRef]);

  // The filter ended: what he saw inside it is read, unless reading it would hide an older unread
  // message the count includes (the count is "after the newest read"): those wait for the full
  // chat's own reading.
  const wasFiltering = useRef(false);
  useEffect(() => {
    if (filtering) { wasFiltering.current = true; return; }
    if (!wasFiltering.current) return;
    wasFiltering.current = false;
    const saw = [...seenWhile.current.values()];
    seenWhile.current = new Map();
    if (saw.length) markRead(readsAfterFilter(units, unreadRef.current, saw));
  }, [filtering, units, markRead]);

  // Painted after every commit: a row the window just mounted has to get its line before the
  // browser draws it. A streaming token that changed no row stops before it measures anything.
  const labelFor = useRef(dividerLabel);
  labelFor.current = dividerLabel;
  const pinnedRef = useRef(isPinned);
  pinnedRef.current = isPinned;
  const glidingRef = useRef(isGliding);
  glidingRef.current = isGliding;
  const lineOn = useRef<HTMLElement | null>(null);
  const [lineShown, setLineShown] = useState(false);
  const rowsThen = useRef<ReadonlyArray<HTMLElement | null>>([]);
  const paint = useCallback((force: boolean) => {
    const root = contentRef.current;
    const scroller = scrollRef.current;
    if (!root || !scroller) return;
    const hides = hiddenRef.current;
    const rows = unreadRef.current.filter((u) => !hides || !hides(u))
      .map((u) => ({ u, el: rowOf(root, u) }))
      .filter(({ u, el }) => el || !u.itemId || !laterRef.current?.(u.itemId))
      .map(({ el }) => el);
    if (!force && rows.length === rowsThen.current.length && rows.every((el, i) => el === rowsThen.current[i])) return;
    rowsThen.current = rows;

    const view = viewOf(scroller);
    const leadRow = rows[leadIndex(rows.map((el) => (el ? el.getBoundingClientRect().top : null)))] ?? null;
    const lead = leadRow ? lineHostOf(leadRow) : null;
    const heldEl = lineOn.current?.isConnected ? lineOn.current : null;
    const inView = (el: HTMLElement | null) => !!el && sideOf(spanOf(el), view) === 'in';
    const choice = chooseLine({
      held: !!heldEl, heldInView: inView(heldEl), heldIsLead: !!heldEl && heldEl === lead,
      lead: !!lead, leadInView: inView(lead), pinned: pinnedRef.current(),
    });
    const line = choice === 'held' ? heldEl : choice === 'lead' ? lead : null;
    if (line === lineOn.current) return;
    lineOn.current?.removeAttribute('data-unread-first');
    lineOn.current?.removeAttribute('data-unread-label');
    line?.setAttribute('data-unread-first', '');
    line?.setAttribute('data-unread-label', labelFor.current());
    lineOn.current = line;
    setLineShown(!!line);
  }, [contentRef, scrollRef]);
  useLayoutEffect(() => { paint(false); });

  // Looked at again when something can have changed, never on a free-running clock (the window
  // rules, super-surface.test.ts): the only timer runs while a unit is being dwelled on, or a
  // missing row waits out GONE_TICKS, and it ends with them.
  const started = useRef(new Map<string, number>());
  const missing = useRef(new Map<string, number>());
  const tickRef = useRef<() => void>(() => {});
  const hasUnread = unread.length > 0;
  // A line outlives the last unread until it leaves the screen, and only a look can see that.
  const watching = hasUnread || lineShown;
  useEffect(() => {
    if (!watching) {
      setBelow(0);
      started.current = new Map();
      missing.current = new Map();
      return undefined;
    }
    let timer: ReturnType<typeof setTimeout> | null = null;
    const tick = () => {
      if (timer) { clearTimeout(timer); timer = null; }
      const scroller = scrollRef.current;
      const root = contentRef.current;
      if (!scroller || !root) return;
      if (glidingRef.current()) return; // it looks when it lands
      paint(true);
      const box = scroller.getBoundingClientRect();
      const view = viewOf(scroller);
      const shown = box.width > 0 && view.bottom > view.top;
      const onTop = shown ? document.elementFromPoint(box.left + box.width / 2, (view.top + view.bottom) / 2) : null;
      const activity = getWindowActivity();
      const canRead = ownerCanRead({
        docVisible: activity.visible,
        focused: activity.focused,
        paneShown: !!onTop && scroller.contains(onTop),
      });
      const hides = hiddenRef.current;
      const units = hides ? unreadRef.current.filter((u) => !hides(u)) : unreadRef.current;
      const rows = units.map((u) => rowOf(root, u));
      const firstMounted = firstMountedRow(units, rows.map(Boolean));
      const visible: string[] = [];
      const gone: UnreadUnit[] = [];
      // Rebuilt each look, so only a unit still waiting can keep the timer alive.
      const waiting = new Map<string, number>();
      let under = 0;
      units.forEach((u, i) => {
        const el = rows[i];
        if (!el) {
          if (u.itemId && laterRef.current?.(u.itemId)) { under += 1; return; }
          // Behind the window's ceiling it can be revealed; below the first mounted row there is
          // nothing to reveal (a block that drew nothing), and it must not hold a count for ever.
          if (firstMounted < 0 || i < firstMounted) return;
          const n = (missing.current.get(unitId(u)) ?? 0) + 1;
          // Filtered: nothing is gone (its row may simply not be drawn here).
          if (n >= GONE_TICKS && canRead && !hides) gone.push(u);
          else waiting.set(unitId(u), n);
          return;
        }
        const row = spanOf(el);
        // Seen needs the START on screen (owner 2026-11-12): the end of a tall message filling
        // the view is not a read, and its arrow points at where it begins.
        if (startSeen(row, view)) { visible.push(unitId(u)); return; }
        if (readSide(row, view) === 'below') under += 1;
      });
      missing.current = waiting;
      setBelow(under);
      const step = advanceDwell(started.current, canRead ? visible : [], Date.now());
      started.current = step.started;
      const seen = new Set(step.seen);
      markRead([...units.filter((u) => seen.has(unitId(u))), ...gone]);
      if (started.current.size > 0 || (canRead && missing.current.size > 0)) timer = setTimeout(tick, TICK_MS);
    };
    tickRef.current = tick;
    const soon = () => { if (!timer) timer = setTimeout(tick, TICK_MS); };
    const scroller = scrollRef.current;
    scroller?.addEventListener('scroll', soon, { passive: true });
    const sized = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(soon);
    if (scroller) sized?.observe(scroller);
    if (contentRef.current) sized?.observe(contentRef.current);
    const offActivity = onWindowActivity(soon);
    // What covered the pane has no event of its own; closing it is a gesture.
    window.addEventListener('pointerup', soon, true);
    window.addEventListener('keyup', soon, true);
    tick();
    return () => {
      if (timer) clearTimeout(timer);
      tickRef.current = () => {};
      scroller?.removeEventListener('scroll', soon);
      sized?.disconnect();
      offActivity();
      window.removeEventListener('pointerup', soon, true);
      window.removeEventListener('keyup', soon, true);
    };
  }, [watching, scrollRef, contentRef, markRead, paint]);
  // By what is unread, not by the array: `items` is a new list on every streamed token, and a
  // height it grew is already the ResizeObserver's above.
  const unreadKey = unread.map(unitId).join('\n');
  useEffect(() => { tickRef.current(); }, [unreadKey, filtering, hidden]);
  const look = useCallback(() => { tickRef.current(); }, []);

  return { count, units: unread, below, ready: enabled && !!marks, rowOf: rowOfUnit, look };
}
