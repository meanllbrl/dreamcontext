/**
 * The Super page's tabs (owner 25 Nov, Telegram: "her sunumu önce sonrasını ayrı tab olarak açman
 * çok kötü... 5 kere çarpıya basacak"; maketler "Onayla, yap"). One rule: a presentation behaves
 * like a Chrome tab. Its pictures are walked INSIDE the tab, the tab closes with one ×, a right
 * click closes the rest, and it can leave for its own window.
 *
 * The server holds one view and a queue; the tabs are the window's own memory on top of them:
 *  - every presentation the owner has seen keeps its tab (`kept`), after the view moved on;
 *  - a presentation waiting in the queue is a tab with a dot (it never takes the focus);
 *  - a page the Super put side by side is a tab; a job opened from Today is a tab of its own and
 *    never replaces the presentation (before, `openJob` turned the view into it).
 * A closed presentation is never deleted: its cards stay on the record (Others) and its row stays
 * in the chat. Pure: tests/unit/super-present-tabs.test.ts.
 */
import type { PresentQueue, SuperView } from '../../../lib/superTypes';

export type PageTabKind = 'present' | 'job' | 'half';

export interface PageTab {
  /** Stable key: `p:` + the sorted card set, `j:` / `h:` + the card id. */
  key: string;
  kind: PageTabKind;
  /** The cards it shows, in their order. */
  cards: string[];
  /** A presentation still waiting in the queue: its item id (its click shows it, its × drops it). */
  queued?: string;
  /** The server's view shows it right now. */
  live?: boolean;
  /** The Super presented it while he stayed on another tab: its dot until he opens it. */
  unseen?: boolean;
}

/** The order-free key of a presentation. */
export function presentKey(cards: readonly string[]): string {
  return `p:${[...cards].sort().join('|')}`;
}

export function sameSet(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id) => b.includes(id));
}

const contains = (big: readonly string[], small: readonly string[]) => small.length > 0 && small.every((id) => big.includes(id));

/**
 * The window's kept presentations once the view shows `view`: a presentation he sees joins them
 * (at the end), and one that grew in place (the Super added a picture) replaces its smaller self
 * where it stood. Cards no longer on the record are dropped, and a set left empty leaves.
 */
export function keptAfter(kept: readonly (readonly string[])[], view: SuperView, known: ReadonlySet<string>): string[][] {
  const live = (k: readonly string[]) => k.filter((id) => known.has(id));
  const out: string[][] = [];
  for (const k of kept) {
    const cards = live(k);
    if (cards.length && !out.some((o) => sameSet(o, cards))) out.push(cards);
  }
  const shown = view.mode === 'present' ? live(view.cards ?? []) : [];
  if (!shown.length) return out;
  // The same set, or a smaller one it grew from, is replaced where it stood.
  const at = out.findIndex((o) => contains(shown, o));
  if (at < 0) return [...out, shown];
  const first = out[at];
  return out.filter((o) => o === first || !contains(shown, o)).map((o) => (o === first ? shown : o));
}

/**
 * The tab row, left to right: the kept presentations (the live one among them), the presentations
 * waiting in the queue, a page the Super put side by side, then the jobs he opened.
 */
export function pageTabs(input: {
  view: SuperView;
  queue?: PresentQueue;
  kept: readonly (readonly string[])[];
  jobs: readonly string[];
  known: ReadonlySet<string>;
  /** Presentations he closed whose close is still on its way: no tab at all, neither live nor
   *  waiting (owner 29 Nov recording: the closed one came back as a waiting tab with a dot, whose
   *  click and × changed nothing on the server). */
  closing?: ReadonlySet<string>;
}): PageTab[] {
  const { view, queue, jobs, known, closing } = input;
  const kept = keptAfter(input.kept, view, known);
  const shown = view.mode === 'present' ? (view.cards ?? []).filter((id) => known.has(id)) : [];
  const tabs: PageTab[] = kept.map((cards) => ({
    key: presentKey(cards), kind: 'present', cards,
    ...(shown.length && sameSet(cards, shown) ? { live: true } : {}),
  }));
  for (const item of queue?.items ?? []) {
    const cards = item.cards.filter((id) => known.has(id));
    if (!cards.length || closing?.has(presentKey(cards))) continue;
    const same = tabs.find((t) => t.kind === 'present' && sameSet(t.cards, cards));
    if (same) {
      // The item on screen is the live tab; one he kept and the Super queued again waits on it.
      if (!same.live) same.queued = item.id;
      continue;
    }
    tabs.push({ key: presentKey(cards), kind: 'present', cards, queued: item.id });
  }
  if (view.mode === 'half' && view.card && known.has(view.card) && !jobs.includes(view.card)) {
    tabs.push({ key: `h:${view.card}`, kind: 'half', cards: [view.card], live: true });
  }
  for (const id of jobs) if (known.has(id)) tabs.push({ key: `j:${id}`, kind: 'job', cards: [id] });
  return tabs;
}

/**
 * The tab the panel shows: his pick when it is still there, `today` for Today, else (null, follow
 * the view) the live tab. A pick that closed falls to its right neighbour, then its left (Chrome).
 */
export function activeTab(tabs: readonly PageTab[], pick: string | null, before?: readonly PageTab[]): PageTab | null {
  if (pick === 'today') return null;
  if (pick) {
    const t = tabs.find((x) => x.key === pick);
    if (t) return t;
    const was = before?.findIndex((x) => x.key === pick) ?? -1;
    if (was >= 0) {
      const right = before!.slice(was + 1).find((x) => tabs.some((t2) => t2.key === x.key));
      const left = [...before!.slice(0, was)].reverse().find((x) => tabs.some((t2) => t2.key === x.key));
      const n = right ?? left;
      if (n) return tabs.find((x) => x.key === n.key) ?? null;
      return null;
    }
  }
  return tabs.find((t) => t.live) ?? null;
}

/** What closing these tabs asks of the server and keeps in the window. */
export interface CloseIntent {
  /** Leave the live presentation (the set-guarded exit). */
  exit?: boolean;
  /** Float a side by side page. */
  float?: boolean;
  /** Show these cards as his own presentation (Close others on a tab that is not live). */
  present?: string[];
  /** The queue's step: drop one waiting tab, clear every one not on screen, or show the waiting
   *  tab picked next. */
  queue?: { op: 'drop' | 'clear' | 'show'; item: string };
  /** The tab shown after closing the active one ('today' only when no other tab is left). */
  next?: string;
  /** The kept presentations and the jobs that stay. */
  kept: string[][];
  jobs: string[];
  /** The presentations closed, newest last (Reopen closed tab). */
  closed: string[][];
}

/**
 * Close one tab (×, ⌘W), every other tab (Close others) or all of them (⌥⌘W). Nothing is deleted:
 * a presentation's cards stay on the record. One body to the server: an exit and the queue's clear
 * travel together, so closing everything never opens the next queued presentation on the way.
 */
export function closeTabs(tabs: readonly PageTab[], target: string | null, scope: 'one' | 'others' | 'all', ctx: {
  kept: readonly (readonly string[])[];
  jobs: readonly string[];
  queue?: PresentQueue;
  /** The tab on screen: closing it picks its neighbour (Chrome). */
  active?: string | null;
  /** Tabs in their own window: never the neighbour picked here. */
  hidden?: ReadonlySet<string>;
}): CloseIntent {
  const keep = scope === 'one' ? tabs.filter((t) => t.key !== target)
    : scope === 'others' ? tabs.filter((t) => t.key === target) : [];
  const gone = tabs.filter((t) => !keep.includes(t));
  const out: CloseIntent = {
    kept: ctx.kept.filter((k) => !gone.some((t) => t.kind === 'present' && sameSet(t.cards, k))).map((k) => [...k]),
    jobs: ctx.jobs.filter((id) => !gone.some((t) => t.kind === 'job' && t.cards[0] === id)),
    closed: gone.filter((t) => t.kind === 'present').map((t) => [...t.cards]),
  };
  const kept = keep[0];
  const liveGone = gone.some((t) => t.live && t.kind === 'present');
  const halfGone = gone.some((t) => t.live && t.kind === 'half');
  const queuedGone = gone.filter((t) => t.queued);
  const head = ctx.queue?.items[0]?.id;
  if (scope === 'one') {
    if (liveGone) out.exit = true;
    else if (halfGone) out.float = true;
    else if (queuedGone[0]?.queued) out.queue = { op: 'drop', item: queuedGone[0].queued };
    if (target && target === ctx.active) {
      // Closing the tab on screen shows its neighbour (owner 26 Nov: "kapattığımda direkt sıradaki
      // seçili olurdu"): the presentation to its right, else to its left, else any tab; Today only
      // when none is left. That presentation is put on screen in the same body.
      const at = tabs.findIndex((t) => t.key === target);
      const side = (ok: (t: PageTab) => boolean) =>
        tabs.slice(at + 1).find(ok) ?? [...tabs.slice(0, Math.max(0, at))].reverse().find(ok);
      const here = (t: PageTab) => t.key !== target && !ctx.hidden?.has(t.key);
      const next = side((t) => t.kind === 'present' && here(t)) ?? side(here);
      out.next = next?.key ?? 'today';
      if (next?.kind === 'present' && !next.live) {
        if (next.queued) out.queue = { op: 'show', item: next.queued };
        else out.present = [...next.cards];
      }
    }
    return out;
  }
  // Close others on a presentation the view does not show: it becomes his presentation.
  if (scope === 'others' && kept?.kind === 'present' && !kept.live) out.present = [...kept.cards];
  else if (liveGone) out.exit = true;
  else if (halfGone) out.float = true;
  if (queuedGone.length && head) out.queue = { op: 'clear', item: head };
  return out;
}

/** The newest closed presentation whose cards are still on the record (Reopen closed tab, ⇧⌘T). */
export function reopenable(closed: readonly (readonly string[])[], known: ReadonlySet<string>): { cards: string[]; rest: string[][] } | null {
  for (let i = closed.length - 1; i >= 0; i--) {
    const cards = closed[i].filter((id) => known.has(id));
    if (cards.length) return { cards, rest: closed.slice(0, i).map((c) => [...c]) };
  }
  return null;
}

const SEP = /\s*[:·—–|-]\s*/;

/**
 * A presentation's name (the tab, the chat row, the window's title): its group's name when it shows
 * one, else what its cards' titles share before a separator ("Ödeme: önce", "Ödeme: sonra" →
 * "Ödeme"), else the first card's title.
 */
export function presentName(titles: readonly string[], group?: string): string {
  if (group) return group;
  const first = titles[0] ?? '';
  if (titles.length < 2) return first;
  const heads = titles.map((t) => t.split(SEP)[0]?.trim() ?? '');
  if (heads[0] && heads.every((h) => h === heads[0]) && titles.every((t) => SEP.test(t))) return heads[0];
  // A bare before / after pair (owner 26 Nov, "önce sonra tek bir tab olmalı"): the tab is named
  // for both, never for its first picture alone.
  if (opensSideBySide(titles)) return `${titles[0]} / ${titles[1]}`;
  return first;
}

/** `title` starts with `name` as a whole word: "Paket" heads "Paket · bugün", never "Paketlerim · bugün". */
const headsWith = (title: string, name: string) => !!name && title.startsWith(name) && (title.length === name.length || /[\s:·—–|-]/.test(title.charAt(name.length)));

/** A picture's short label inside its presentation: its title after the shared name ("Önce"). */
export function slideLabel(title: string, name: string): string {
  let rest = title;
  if (headsWith(title, name) && title.length > name.length) rest = title.slice(name.length).replace(/^\s*[:·—–|-]\s*/, '');
  const t = rest.trim() || title;
  // A word cased on purpose ("iPhone") keeps its case; any other first letter goes up ("bugün" → "Bugün").
  return /^\p{Ll}\p{Lu}/u.test(t) ? t : t.charAt(0).toLocaleUpperCase('tr') + t.slice(1);
}

/**
 * Every picture's label inside its presentation (the strip, the window), each by what tells it
 * apart: the head the titles share drops off even when the tab shows its group's name
 * ("Images 2" over "Paketlerim · bugün", "Paketlerim · öneri: liste" → "Bugün", "Öneri: liste";
 * owner 2026-12-10, the strip read "Paketlerim · b…" three times). A group name the titles do
 * start with drops off instead.
 */
export function slideLabels(titles: readonly string[], group?: string): string[] {
  const name = group && titles.every((t) => headsWith(t, group)) ? group : presentName(titles);
  return titles.map((t) => slideLabel(t, name));
}

const BEFORE = /^(önce|before|eski|old|şimdi|current|bugün|today)\b/i;
const AFTER = /^(sonra|after|yeni|new|hedef|target)\b/i;

/** The presentation opens side by side: the Super gave it a compare layout, or its first two
 *  pictures are a "before / after" pair. */
export function opensSideBySide(labels: readonly string[], layout?: string): boolean {
  if (labels.length < 2) return false;
  if (layout === 'compare') return true;
  return BEFORE.test(labels[0]) && AFTER.test(labels[1]);
}

/** The step from `at` by `d` through `n` pictures, wrapping (← on the first goes to the last). */
export function stepIndex(at: number, d: -1 | 1, n: number): number {
  if (n <= 0) return 0;
  return (((at + d) % n) + n) % n;
}

/** The two cards side by side for the picked one: it and the next (the last pairs with the one before). */
export function pairOf(cards: readonly string[], selected: string | null): [string, string] | null {
  if (cards.length < 2) return null;
  const i = Math.max(0, selected ? cards.indexOf(selected) : 0);
  return i >= cards.length - 1 ? [cards[cards.length - 2], cards[cards.length - 1]] : [cards[i], cards[i + 1]];
}
