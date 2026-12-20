import { useEffect, useMemo, useReducer, useRef, useState } from 'react';
import type { PresentQueue, SuperView } from '../../../lib/superTypes';
import type { LayoutPatch } from './superLayout';
import type { PageOptions } from './superPage';
import {
  activeTab, closeTabs, keptAfter, opensSideBySide, pageTabs, pairOf, presentKey, reopenable, sameSet, stepIndex,
  type PageTab,
} from './presentTabs';

/**
 * The Super page's tabs as window state (owner 25 Nov, "bir sunum bir sekme"): what the window
 * keeps on top of the server's one view and queue (presentTabs.ts holds the rules, pure). Kept
 * presentations and opened jobs survive a reload (localStorage, per vault and Super); the closed
 * stack (⇧⌘T), the picture picked in each presentation and its Tek / Yan yana are this window's.
 */
export interface PageTabsInput {
  on: boolean;
  storeKey: string;
  view: SuperView;
  queue?: PresentQueue;
  /** Every card on the record. */
  known: ReadonlySet<string>;
  /** A presentation's picture labels, in order (opensSideBySide reads them). */
  labelsOf: (cards: readonly string[]) => string[];
  /** Cards the record keeps in Others: they float when he reopens their presentation. */
  inOthers: (id: string) => boolean;
  /** May answer the save (resolved once the server's answer, or its failure, is applied). */
  onLayout: (patch: LayoutPatch) => void | Promise<unknown>;
  exitPatch: () => LayoutPatch;
  /** Tabs in their own window: off the row, never the active one. */
  hidden?: ReadonlySet<string>;
  /** A member's page (plan uye-ekrani-jakob 6d): he is typing in its panel (a rating note), so a
   *  presentation arriving meanwhile waits with its dot instead of taking the panel. */
  holdToday?: boolean;
  /** A presentation that may join the kept tabs (absent: every one). A member page never keeps a
   *  set of its own cards (an old stage view of them, floated once). */
  keepable?: (cards: readonly string[]) => boolean;
}

export interface PageTabs {
  tabs: PageTab[];
  active: PageTab | null;
  /** The cards the active tab draws (one picture, two side by side, a job's chat; empty = Today). */
  show: string[];
  pair: boolean;
  /** The active presentation's picked picture. */
  slide: string | null;
  plan: NonNullable<PageOptions['tabs']>;
  pick: (key: string | 'today') => void;
  close: (key: string | null, scope: 'one' | 'others' | 'all') => void;
  reopen: () => boolean;
  canReopen: boolean;
  step: (d: -1 | 1) => void;
  setSlide: (id: string) => void;
  setPair: (pair: boolean) => void;
  openJob: (cardId: string) => void;
}

interface Mem { kept: string[][]; jobs: string[] }

const FLOAT: SuperView = { mode: 'float' };

const readMem = (key: string): Mem => {
  try {
    const raw = JSON.parse(localStorage.getItem(key) ?? 'null') as Partial<Mem> | null;
    const ok = (a: unknown): a is string[] => Array.isArray(a) && a.every((x) => typeof x === 'string');
    return {
      kept: Array.isArray(raw?.kept) ? raw!.kept.filter(ok).slice(-40) : [],
      jobs: ok(raw?.jobs) ? raw!.jobs.slice(-20) : [],
    };
  } catch { return { kept: [], jobs: [] }; }
};

export function usePageTabs(input: PageTabsInput): PageTabs {
  const { on, storeKey, view, queue, known, onLayout } = input;
  const [mem, setMemState] = useState<Mem>(() => (on ? readMem(storeKey) : { kept: [], jobs: [] }));
  const memKeyRef = useRef(storeKey);
  useEffect(() => {
    if (memKeyRef.current === storeKey) return;
    memKeyRef.current = storeKey;
    setMemState(on ? readMem(storeKey) : { kept: [], jobs: [] });
  }, [storeKey, on]);
  const setMem = (next: Mem) => {
    next = { kept: next.kept.slice(-40), jobs: next.jobs.slice(-20) };
    setMemState(next);
    try { localStorage.setItem(storeKey, JSON.stringify(next)); } catch { /* private mode: window only */ }
  };
  const [closed, setClosed] = useState<string[][]>([]);
  const [pickKey, setPickKey] = useState<string | null>(null);
  const [slides, setSlides] = useState<Record<string, string>>({});
  const [pairs, setPairs] = useState<Record<string, boolean>>({});
  // Presentations the Super opened while he stayed on a tab of his own (Chrome's background tab):
  // their tab carries the dot until he opens it.
  const [unseen, setUnseen] = useState<ReadonlySet<string>>(() => new Set());
  // Presentations he closed whose save is still on its way (owner 29 Nov, recording: the closed
  // one came back as a waiting tab with a dot, whose click and × did nothing). The window draws the
  // view floating at once, but the queue is the server's to answer: its item on screen, or the one
  // he dropped, would read as waiting. Each is left out of the row from his gesture until THAT
  // save is answered (or failed and read again); from then on the record is the truth, so a close
  // the server did not take shows its tab again, live, and its × works.
  const heldRef = useRef(new Map<string, number>());
  const [, heldChanged] = useReducer((x: number) => x + 1, 0);
  // A save that answers nothing (none sent): the old hold, until the view stops showing it.
  const closingRef = useRef(new Set<string>());

  const knownKey = [...known].sort().join(',');
  const shownKey = view.mode === 'present' ? presentKey(view.cards ?? []) : '';
  if (!shownKey || !closingRef.current.has(shownKey)) {
    for (const k of [...closingRef.current]) if (k !== shownKey) closingRef.current.delete(k);
  }
  const heldKey = [...heldRef.current.keys(), ...closingRef.current].sort().join('\n');
  const closingKeys = useMemo(() => (heldKey ? new Set(heldKey.split('\n')) : undefined), [heldKey]);
  const pinned = shownKey && closingKeys?.has(shownKey) ? shownKey : '';
  const effView: SuperView = pinned ? FLOAT : view;

  // Every presentation he sees joins the kept tabs.
  useEffect(() => {
    if (!on) return;
    const keep = input.keepable;
    const next = keptAfter(mem.kept, effView, known).filter((k) => !keep || keep(k));
    const same = next.length === mem.kept.length && next.every((k, i) => sameSet(k, mem.kept[i]));
    if (!same) setMem({ ...mem, kept: next });
  }, [on, shownKey, knownKey, pinned]); // eslint-disable-line react-hooks/exhaustive-deps

  const allTabs = useMemo(
    () => (on ? pageTabs({ view: effView, queue, kept: mem.kept, jobs: mem.jobs, known, closing: closingKeys }) : []),
    [on, effView, queue, mem, known, closingKeys], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const hidden = input.hidden;
  const tabs = useMemo(() => {
    const row = hidden?.size ? allTabs.filter((t) => !hidden.has(t.key)) : allTabs;
    return unseen.size ? row.map((t) => (unseen.has(t.key) ? { ...t, unseen: true } : t)) : row;
  }, [allTabs, hidden, unseen]);
  const prevTabs = useRef<PageTab[]>(tabs);
  // The tab he was on at the last commit (null = Today).
  const wasActive = useRef<string | null>(null);
  // Held on Today (a note being typed): the Super's new view never takes the panel, not even for
  // the one render before the view effect below pins it (the field would lose its focus).
  const held = !!input.holdToday && pickKey === null && wasActive.current === null && view.by !== 'owner';
  const active = activeTab(tabs, held ? 'today' : pickKey, prevTabs.current);
  useEffect(() => { prevTabs.current = tabs; }, [tabs]);

  // A new view: his own press follows it; the Super's new presentation opens unless he is on a tab
  // of his own (then it waits with its tab, Chrome's background tab).
  const viewKey = `${view.mode}:${view.mode === 'half' ? view.card ?? '' : shownKey}@${view.by === 'owner' ? view.ownerAt ?? 0 : ''}`;
  const firstView = useRef(true);
  useEffect(() => {
    if (firstView.current) { firstView.current = false; return; }
    // His own press that shows something is followed; his close (the view floats) keeps the tab
    // he is on (the neighbour the close picked).
    if (view.by === 'owner' && view.mode !== 'float') { setPickKey(null); return; }
    if (view.by === 'owner') return;
    // The Super's new tab: a presentation, or a page it put side by side (owner 2026-12-06: the
    // report it opened beside his own tab had no dot, so he never saw it).
    const newKey = shownKey || (view.mode === 'half' && view.card ? `h:${view.card}` : '');
    if (input.holdToday && wasActive.current === null) {
      setPickKey('today');
      if (newKey) setUnseen((u) => (u.has(newKey) ? u : new Set([...u, newKey])));
      return;
    }
    const kept = pickKey && pickKey !== 'today' && tabs.some((t) => t.key === pickKey) ? pickKey : null;
    setPickKey(kept);
    // He stays on his tab: the Super's new presentation or page waits there, marked.
    if (kept && newKey && newKey !== kept) setUnseen((u) => (u.has(newKey) ? u : new Set([...u, newKey])));
  }, [viewKey]); // eslint-disable-line react-hooks/exhaustive-deps
  // Opened is seen.
  const activeKey = active?.key ?? null;
  useEffect(() => { wasActive.current = activeKey; }, [activeKey]);
  useEffect(() => {
    if (activeKey && unseen.has(activeKey)) setUnseen((u) => new Set([...u].filter((k) => k !== activeKey)));
  }, [activeKey, unseen]);

  const labels = active?.kind === 'present' ? input.labelsOf(active.cards) : [];
  const slide = active?.kind === 'present'
    ? (slides[active.key] && active.cards.includes(slides[active.key]) ? slides[active.key] : active.cards[0] ?? null)
    : null;
  const pair = active?.kind === 'present' && active.cards.length >= 2
    ? pairs[active.key] ?? opensSideBySide(labels, view.mode === 'present' && active.live ? view.layout : undefined)
    : false;
  const show = !active ? []
    : active.kind !== 'present' ? [...active.cards]
    : pair ? [...(pairOf(active.cards, slide) ?? [])] : slide ? [slide] : [];

  const showPresentation = (cards: readonly string[]) => {
    const float = cards.filter(input.inOthers).map((id) => ({ id, place: 'float' as const }));
    onLayout({ ...(float.length ? { cards: float } : {}), view: { mode: 'present', cards: [...cards] } });
  };

  const pick = (key: string | 'today') => {
    if (key === 'today') { setPickKey('today'); return; }
    const t = tabs.find((x) => x.key === key);
    if (!t) return;
    if (t.queued) onLayout({ queue: { op: 'show', item: t.queued } });
    else if (t.kind === 'present' && !t.live) showPresentation(t.cards);
    setPickKey(key);
  };

  const close = (key: string | null, scope: 'one' | 'others' | 'all') => {
    const target = key ?? active?.key ?? null;
    if (scope !== 'all' && !target) return;
    // A tab in its own window closes by its key (its window went away); the row's menu closes the row's.
    const intent = closeTabs(scope === 'one' ? allTabs : tabs, target, scope, { kept: mem.kept, jobs: mem.jobs, queue, active: active?.key ?? null, hidden });
    const patch: LayoutPatch = {};
    if (intent.exit) Object.assign(patch, input.exitPatch());
    else if (intent.float) patch.view = { mode: 'float' };
    if (intent.present) {
      const float = intent.present.filter(input.inOthers).map((id) => ({ id, place: 'float' as const }));
      if (float.length) patch.cards = float;
      patch.view = { mode: 'present', cards: intent.present };
    }
    if (intent.queue) patch.queue = intent.queue;
    const saved = (Object.keys(patch).length ? onLayout(patch) : undefined) as Promise<unknown> | undefined;
    // Every presentation this gesture closed (the one on screen, a dropped or cleared waiting one)
    // stays off the row until the save is answered; one he shows now (its neighbour) never.
    const shownNow = intent.present ? presentKey(intent.present) : '';
    const gone = intent.closed.map(presentKey).filter((k) => k !== shownNow);
    if (saved && typeof saved.then === 'function' && gone.length) {
      for (const k of gone) heldRef.current.set(k, (heldRef.current.get(k) ?? 0) + 1);
      heldChanged();
      const release = () => {
        for (const k of gone) {
          const n = (heldRef.current.get(k) ?? 0) - 1;
          if (n > 0) heldRef.current.set(k, n); else heldRef.current.delete(k);
        }
        heldChanged();
      };
      saved.then(release, release);
    } else if (intent.exit && shownKey) closingRef.current.add(shownKey);
    setMem({ kept: intent.kept, jobs: intent.jobs });
    if (intent.closed.length) setClosed((c) => [...c, ...intent.closed].slice(-20));
    // The tab shown next: Chrome's neighbour for one, the kept one for "others", Today for all.
    if (scope === 'all') setPickKey('today');
    else if (scope === 'others') setPickKey(target);
    else if (intent.next) setPickKey(intent.next);
  };

  const reopenNext = reopenable(closed, known);
  const reopen = () => {
    if (!reopenNext) return false;
    // Opened again: no longer held off the row while its close is answered.
    if (heldRef.current.delete(presentKey(reopenNext.cards))) heldChanged();
    setClosed(reopenNext.rest);
    setMem({ ...mem, kept: [...mem.kept.filter((k) => !sameSet(k, reopenNext.cards)), reopenNext.cards] });
    showPresentation(reopenNext.cards);
    setPickKey(presentKey(reopenNext.cards));
    return true;
  };

  const setSlide = (id: string) => { if (active?.kind === 'present') setSlides((s) => ({ ...s, [active.key]: id })); };
  const step = (d: -1 | 1) => {
    if (active?.kind !== 'present' || active.cards.length < 2) return;
    const at = Math.max(0, slide ? active.cards.indexOf(slide) : 0);
    setSlide(active.cards[stepIndex(at, d, active.cards.length)]);
  };
  const setPair = (p: boolean) => { if (active?.kind === 'present') setPairs((s) => ({ ...s, [active.key]: p })); };
  const openJob = (cardId: string) => {
    if (!mem.jobs.includes(cardId)) setMem({ ...mem, jobs: [...mem.jobs, cardId] });
    setPickKey(`j:${cardId}`);
  };

  const cardsKey = [...new Set(tabs.flatMap((t) => t.cards))].join('\n');
  const showKey = show.join('\n');
  const count = active?.kind === 'present' ? active.cards.length : 0;
  const plan = useMemo(() => ({
    cards: cardsKey ? cardsKey.split('\n') : [],
    show: showKey ? showKey.split('\n') : [],
    ...(count ? { present: { count } } : {}),
  }), [cardsKey, showKey, count]);
  return {
    tabs, active, show, pair, slide, plan,
    pick, close, reopen, canReopen: !!reopenNext, step, setSlide, setPair, openJob,
  };
}
