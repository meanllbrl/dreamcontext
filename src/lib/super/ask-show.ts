/**
 * A picture question presents its pictures by itself and puts them back after the answer (task
 * a-picture-question…, D2). `super ask` / `super queue ask` record which cards a question shows
 * (`SuperState.askShows`); this settles those entries on EVERY record write (`writeSuper`), so
 * every way a question closes (the owner's click or typed answer, `queue done`, `super answer`,
 * a child answering itself, the stale sweep, a hand-over or fresh session) and every way one
 * reaches the head (a permission ahead clears, a first question closes, a restart) is caught:
 *
 * - a closed question: its item leaves the presentation queue (on screen, the next item opens),
 *   and the pictures it opened go to Others (a group of them as its group tile), unless the
 *   owner placed or sized them, the view still shows them, or another queued item waits on them;
 * - the head question: its cards are presented once (`view.ask` = the item) through the
 *   presentation queue (types.ts presentCards): on screen when nothing is presented, else at the
 *   end of the queue, so what the owner looks at stays (task super-sahnesinde-sunum-sirasi, D3).
 *
 * Pure: never imports inbox.js (inbox imports this).
 */
import {
  MAX_ASK_SHOWS, MAX_ASK_PICTURES, dropAskItem, leaveGroups, presentCards, queuedCards,
  type AskShow, type SuperQueueItem, type SuperState,
} from './types.js';

/** A question still open with the owner (or waiting to reach him). */
function isOpen(q: SuperQueueItem | undefined): boolean {
  return !!q && q.state === 'escalated' && (q.kind === 'ask' || q.kind === 'question');
}

/** What the view shows right now, and what a queued presentation still has to show. */
function shownNow(s: SuperState): Set<string> {
  const v = s.view;
  const out = queuedCards(s);
  for (const id of v.mode === 'half' && v.card ? [v.card] : v.mode === 'present' ? v.cards ?? [] : []) out.add(id);
  return out;
}

/** A closed question's pictures to Others (D2a). */
function putBack(s: SuperState, e: AskShow): void {
  dropAskItem(s, e.item);
  if (s.view.mode === 'present' && s.view.ask === e.item) s.view = { mode: 'float' };
  const shown = shownNow(s);
  // Its cards now and what it opened before a repeat ask replaced them (D2).
  const moving = new Set([...new Set([...e.cards, ...e.opened])].filter((id) => {
    const k = s.containers.find((c) => c.id === id);
    if (!k || k.kind !== 'image' || k.by === 'auto') return false;
    if (!(e.opened.includes(id) || k.forChild !== undefined || e.via === 'recent')) return false;
    return !shown.has(id) && !k.pos && k.sizeBy !== 'owner';
  }));
  if (!moving.size) return;
  const solo: string[] = [];
  const handled = new Set<string>();
  for (const g of s.groups) {
    const mine = g.cards.filter((id) => moving.has(id));
    if (!mine.length) continue;
    mine.forEach((id) => handled.add(id));
    // A group the owner placed is his: none of its cards move.
    if (g.pos) continue;
    if (g.cards.every((id) => moving.has(id))) { g.place = 'others'; continue; }
    solo.push(...mine);
  }
  if (solo.length) leaveGroups(s, solo);
  for (const id of [...moving].filter((x) => !handled.has(x)).concat(solo)) {
    const k = s.containers.find((c) => c.id === id);
    if (k) k.place = 'others';
  }
}

/** Settle every picture question against the record (D2 a-c). Mutates `s`. */
export function settleAskShows(s: SuperState, head: SuperQueueItem | null, now: number = Date.now(), later: ReadonlySet<string> = new Set()): void {
  if (!s.askShows?.length) return;
  let entries = [...s.askShows];
  // a. Closed questions.
  for (const e of [...entries]) {
    if (isOpen(s.queue.find((q) => q.id === e.item))) continue;
    putBack(s, e);
    entries = entries.filter((x) => x !== e);
  }
  // a2. A presented question he put in Later leaves the stage (C12): its entry stays, unpresented,
  //     so it presents again when it is the head after its time.
  for (const e of [...entries]) {
    if (!e.presented || !later.has(`q:${e.item}`)) continue;
    putBack(s, e);
    entries = entries.map((x) => (x === e ? (({ presented: _p, ...rest }) => rest)(x) : x));
  }
  // b. The head question, once.
  const e = head ? entries.find((x) => x.item === head.id) : undefined;
  if (e && !e.presented && !e.skipped) {
    const cards = e.cards.filter((id) => s.containers.some((c) => c.id === id)).slice(0, MAX_ASK_PICTURES);
    if (!cards.length) entries = entries.filter((x) => x !== e);
    else {
      presentCards(s, cards, undefined, e.item, now);
      entries = entries.map((x) => (x === e ? { ...x, cards, presented: true as const } : x));
    }
  }
  // c. At most MAX_ASK_SHOWS: the oldest that is not presented goes (never the head's).
  entries = capAskShows(entries, later);
  if (entries.length) s.askShows = entries; else delete s.askShows;
}

/** What `show.state` says about a question right after its write. */
export function askShowState(s: SuperState, item: string): 'presented' | 'queued' | 'waiting' | 'skipped' | 'none' {
  const e = s.askShows?.find((x) => x.item === item);
  if (!e) return 'none';
  if (e.skipped) return 'skipped';
  if (!e.presented) return 'waiting';
  // Handed to the stage: on his screen, or waiting its turn in the presentation queue.
  return s.view.mode === 'present' && s.view.ask === item ? 'presented'
    : (s.presentQueue?.items ?? []).some((x) => x.ask === item) ? 'queued' : 'presented';
}

/**
 * Record a question's cards (the routes, inside the same write as the queue item). A repeat
 * `queue ask` of the same item replaces its cards and keeps what it opened before (D2), and is
 * presented again.
 */
export function recordAskShow(s: SuperState, item: string, cards: readonly string[], opened: readonly string[], via: AskShow['via']): void {
  const prev = s.askShows?.find((x) => x.item === item);
  const rest = (s.askShows ?? []).filter((x) => x.item !== item);
  const entry: AskShow = { item, cards: [...cards], opened: [...new Set([...(prev?.opened ?? []), ...opened])], via };
  s.askShows = capAskShows([...rest, entry]);
}

/** At most MAX_ASK_SHOWS entries, the oldest NOT presented dropped first: a presented entry is
 *  the one whose pictures must go back when it closes. */
export function capAskShows(entries: readonly AskShow[], later: ReadonlySet<string> = new Set()): AskShow[] {
  const out = [...entries];
  while (out.length > MAX_ASK_SHOWS) {
    // A question he put in Later keeps its pictures over new picture asks (it comes back).
    const j = out.findIndex((e) => !e.presented && !later.has(`q:${e.item}`));
    const i = j >= 0 ? j : out.findIndex((e) => !e.presented);
    out.splice(i >= 0 ? i : 0, 1);
  }
  return out;
}
