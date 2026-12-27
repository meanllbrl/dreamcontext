/**
 * The Super Agent's state — one project's lead chat while the owner has handed the Chat screen
 * over to it (task chat-gets-a-super-agent-mode-sub-agents-as-containers-one-question-queue,
 * plan-r7 D2). The server is the ONLY writer (`store.ts`); the window renders what the server
 * pushes as `_meta{subtype:'super_state'}` and never polls.
 *
 * MIRRORED in `dashboard/src/lib/superTypes.ts` (the shapes and lists the window needs). Change
 * one, change the other; `tests/unit/super-types-mirror.test.ts` pins the pair.
 */

import { OWNER_TEXT_MAX_CHARS } from '../automations/types.js';
import { both } from '../telegram/both.js';
import type { RunningRow } from './running-work.js';
import type { OwnerCardKind, OwnerWaitKind } from './owner-wait.js';
import type { CardSpec } from '../cards/public.js';
import { parseViewBlock } from '../chat-view-spec.js';
import type { OwnerLanguage } from './owner-language.js';
import { MAX_TASK_SLUG_LENGTH } from '../task-slug.js';
import type { OutwardGrant } from './outward.js';
import type { WhereAt, WhereTarget } from './where.js';
import type { AskStep } from './step-card.js';
import type { BoardFocus, DesignShown } from '../whiteboards/design-shown.js';

export const SUPER_STATE_VERSION = 1 as const;

/**
 * The tool a child runs on besides Claude: a registered tool's stored id (plan gemini-esitlik D2,
 * `jobs.ts` `childToolOf`); each is refused with no live write gate.
 */
export type SuperChildTool = string;

/** What a container can show. `chat` is a child chat's card; `agenda` the super's own agenda
 *  (Waiting on you / Now / Done / Up next, one per stage); the rest are read-only views. */
export const CONTAINER_KINDS = ['chat', 'insight', 'task', 'knowledge', 'whiteboard', 'board', 'web', 'image', 'pdf', 'video', 'browser', 'team', 'agenda', 'member', 'studio'] as const;
export type ContainerKind = typeof CONTAINER_KINDS[number];

/**
 * A MEMBER stage's own cards (plan r4 K1): its routines, its instructions (soul + job) and its
 * settings (on/off, delete). One kind with the sub-type in `ref`, on a member's record only. They
 * are the owner's: no agent verb opens, moves, resizes or closes one, no sweep closes or retires
 * one, and a missing one comes back at its default place (`ensureMemberCards`).
 */
export const MEMBER_CARD_REFS = ['routines', 'instructions', 'settings', 'scorecard'] as const;
export type MemberCardRef = typeof MEMBER_CARD_REFS[number];
/** First-open defaults (K5, G2): Rutinler large, Talimatlar small, Üye small in Others. */
export const MEMBER_CARD_DEFAULTS: Readonly<Record<MemberCardRef, { size: ContainerSize; place: ContainerPlace }>> = {
  routines: { size: 'large', place: 'float' },
  instructions: { size: 'small', place: 'float' },
  settings: { size: 'small', place: 'others' },
  // The owner's scorecard of the member's runs (plan uye-karnesi D1).
  scorecard: { size: 'medium', place: 'float' },
};
export const isMemberCardRef = (r: unknown): r is MemberCardRef => typeof r === 'string' && (MEMBER_CARD_REFS as readonly string[]).includes(r);
/** The one member card MAIN's stage keeps (plan super-yildiz D8): the Super's own Scorecard, in
 *  Others until his head chip opens it. Every other member card stays off main's record. */
export const MAIN_MEMBER_CARD_REF: MemberCardRef = 'scorecard';

/** The agenda card's one ref: there is one agenda per stage (owner 2026-10-22: "a card, not a
 *  column"). The hand-over opens it; the owner reopens it from the centre's head. */
export const AGENDA_REF = 'agenda';
/** The size the agenda opens at: a 2x2 tile holds its four sections. */
export const AGENDA_SIZE: ContainerSize = 'large';

/** A card's recorded shape, square (1:1) or tall (3:4): plan-r8 F1 and stage v2. Since the
 *  2026-10-20 redesign every FLOATING card is drawn as one 1:1 tile whatever its shape; the field
 *  stays so older records and scripts read and run unchanged. */
export const CONTAINER_SHAPES = ['square', 'tall'] as const;
export type ContainerShape = typeof CONTAINER_SHAPES[number];

/** A floating card's size preset, the way a widget is sized (owner 2026-10-22): units of the
 *  stage's 1:1 tile, wide by tall. A card with no size is `small`, so every record written
 *  before sizes reads as the 1:1 tile it was. */
export const CONTAINER_SIZES = ['small', 'medium', 'large', 'wide'] as const;
export type ContainerSize = typeof CONTAINER_SIZES[number];
export const SIZE_UNITS: Readonly<Record<ContainerSize, { w: number; h: number }>> = {
  small: { w: 1, h: 1 }, medium: { w: 2, h: 1 }, large: { w: 2, h: 2 }, wide: { w: 3, h: 2 },
};

/** Floating around the centre, or in the bottom-right "Others" stack (plan-r8 F1, O4). */
export const CONTAINER_PLACES = ['float', 'others'] as const;
export type ContainerPlace = typeof CONTAINER_PLACES[number];

/** How the stage is arranged: floating cards, one card side by side (half page), or the
 *  presentation (the agent left, 1-4 cards right). plan-r8 F1, O5, O8. */
export const VIEW_MODES = ['float', 'half', 'present'] as const;
export type ViewMode = typeof VIEW_MODES[number];

/** Every card the record holds, Others and group members included (jarvis plan r9): the 49th
 *  is refused. The stage limit is {@link MAX_FLOAT}. */
export const MAX_CONTAINERS = 48;
/** Top-level FLOATING items an `open` may add to: an ungrouped floating card, or a group (one
 *  item, however many cards). Others does not count. Applied only when opening. */
export const MAX_FLOAT = 12;
/** A presentation shows at most this many cards. */
export const MAX_PRESENT = 4;
/** Live children (starting/working/asking) `super delegate` may run at once (D11). The ONLY
 *  limit a new delegation has: the machine's facts are information, never a hold (owner,
 *  2026-10-21: 15, up from 8). The briefing, the guide and the CLI text name this number. */
export const MAX_LIVE_CHILDREN = 15;

/** A card's default shape: a chat and a web page are tall, everything else square (a live
 *  browser card is a 1:1 tile like the rest). */
export function defaultShape(kind: ContainerKind): ContainerShape {
  return kind === 'chat' || kind === 'web' ? 'tall' : 'square';
}

/** A page (a site, a project web page, a child's live browser) is opened to be LOOKED AT (owner
 *  2026-10-22: "it opened as a small card; it should have shown it directly"): an agent or the
 *  server never sizes one under this. The owner's own size is his and is never raised. */
export function minSizeFor(kind: ContainerKind): ContainerSize {
  return kind === 'web' || kind === 'browser' ? 'large' : 'small';
}

/** A media card (a picture, a PDF, a clip): a project file shown as it is. Several opened in
 *  one call group themselves, and `--for <child>` links them to a child's job (image-group.ts,
 *  tidy.ts). */
export function isMediaKind(kind: ContainerKind): boolean {
  return kind === 'image' || kind === 'pdf' || kind === 'video';
}

/** The size a card opens at when the agent names none: the agenda at the size that holds its
 *  four sections, a clip wide (16:9 fits a 3x2 tile), a PDF large (a page reads at 2x2). */
export function defaultSizeFor(kind: ContainerKind): ContainerSize {
  if (kind === 'agenda') return AGENDA_SIZE;
  if (kind === 'video') return 'wide';
  return kind === 'pdf' ? 'large' : 'small';
}

/** The larger of two sizes (the list runs small → wide). */
export function atLeastSize(size: ContainerSize, min: ContainerSize): ContainerSize {
  return CONTAINER_SIZES.indexOf(size) >= CONTAINER_SIZES.indexOf(min) ? size : min;
}

/** A page card: opening one shows it side by side (`isPageKind`), see `super open`. */
export function isPageKind(kind: ContainerKind): boolean {
  return kind === 'web' || kind === 'browser';
}

export interface SuperContainer {
  /** Stable id, `[a-z0-9-]{1,40}`. */
  id: string;
  kind: ContainerKind;
  /** What it shows: a session id (chat), an insight/task/knowledge/whiteboard/board slug, a
   *  URL (web) or a project-relative path (image, pdf, video). Validated per kind at `open`. */
  ref: string;
  shape: ContainerShape;
  /** The size preset it floats at (absent = small). */
  size?: ContainerSize;
  /** The owner chose the size: an agent verb never changes it (only the owner's own layout). */
  sizeBy?: 'owner';
  /** He brought it back from Others: the Others sweep never closes it (tidy.ts). */
  keptBy?: 'owner';
  place: ContainerPlace;
  /** Where the OWNER dropped it: the card's top-left as fractions (0..1) of the stage's free
   *  area. Absent = placed automatically. No agent verb writes it. */
  pos?: { x: number; y: number };
  title?: string;
  /** Opened by the server itself (a child's dev-server pin, its live browser), never by a verb:
   *  only the server writes it; the agent's `open` and the owner's layout cannot carry it. */
  by?: 'auto';
  /** The child an automatic card belongs to (its dev server, its browser): the card goes to
   *  Others when the child withdraws the pin or ends. Server-written, like `by`. */
  of?: string;
  /** The agenda only: minimised to the pill in the stage's bottom-left corner (owner 2026-10-22
   *  23:44: its close collapses it there, it never leaves the stage). Its place, drop and size
   *  stay as they were, so a restore puts it back where it stood. */
  min?: true;
  /** A live child's chat card the OWNER put away himself (dragged to Others or grouped), epoch
   *  ms: it stays there until that run finishes (live.ts). Server-written from his layout only. */
  heldAt?: number;
  /** A picture, PDF or clip the super showed for a child's job (`super open image|pdf|video …
   *  --for <child>`): it goes to Others once that job moves on after `forAt` (tidy.ts
   *  `jobMovedOn`). Media cards only (`isMediaKind`). */
  forChild?: string;
  /** When it was (last) shown for that job (epoch ms), beside `forChild`. */
  forAt?: number;
  /** A picture's width/height (3 decimals), read by the SERVER from the file's header whenever
   *  an agent opens, presents or asks with it (image-aspect.ts); never written by the owner's
   *  layout. Images only, in [ASPECT_MIN, ASPECT_MAX]; absent = unknown (drawn as today). */
  aspect?: number;
  /** A whiteboard that is a design: the screens it shows and what is new in each, computed at the
   *  open (whiteboards/design-changes.ts). Read back by `readDesignShown`; absent on an older card. */
  design?: { screens: DesignShown[] };
  /** A plain whiteboard: the place it opens at (`super open whiteboard … --at`, else the last agent
   *  write). Read back by `readBoardFocus`. */
  focus?: BoardFocus;
}

/**
 * A picture question's cards (task a-picture-question…, D2): the question `item` shows `cards`
 * on the stage while it is the owner's head question, and puts them back after his answer.
 * `opened` = the pictures that go back with it (to Others after it): those it created from its
 * previews, or every card `--show` named; `via` = where the cards came from (`--show`, the option
 * previews; `recent` only on an entry an older server wrote).
 * Server-written by `super ask` / `super queue ask`, settled on every write (ask-show.ts).
 */
/** How a question's cards were named. `recent` (the old time guess: pictures opened in the last
 *  10 minutes) is no longer written (owner 2026-11-17: an unrelated old picture set opened beside
 *  a question); it is still read, so an entry an older server wrote is put back on its close. */
export const ASK_SHOW_VIAS = ['show', 'preview', 'recent'] as const;
export type AskShowVia = typeof ASK_SHOW_VIAS[number];
export interface AskShow {
  item: string;
  cards: string[];
  opened: string[];
  via: AskShowVia;
  presented?: true;
  skipped?: 'owner_layout';
}
/** One per question that can be open at once: each live child's and the Super's own (end review:
 *  a cap under that dropped the presented head's entry, and its pictures never went back). */
export const MAX_ASK_SHOWS = MAX_LIVE_CHILDREN + 1;

/** A picture's aspect outside this is dropped, never clamped (a 1:30 strip is not a mockup). */
export const ASPECT_MIN = 0.05;
export const ASPECT_MAX = 20;

/** The owner closed an automatic card: the same (kind, ref) is not opened again automatically
 *  until `until` (G5). */
export interface SuperDismissed { kind: ContainerKind; ref: string; until: number }
export const MAX_DISMISSED = 50;

/**
 * Cards put together, drawn on the stage as ONE tile (owner decision 2026-10-20): the owner
 * drops a card on another (or on a group), the agent runs `super group`. Membership lives here,
 * never on the card: a card is in at most one group, a group holds at least two cards, and it
 * stands in the record where its FIRST card stands (so grouping moves no other card to the other
 * side). Others is not one of these: it is the stage's own group, derived from `place`.
 */
export interface SuperGroup {
  /** `grp-…`: never a container id (those start with their kind). */
  id: string;
  name: string;
  /** Its cards in order; the first one's place in the record is the group's. */
  cards: string[];
  place: ContainerPlace;
  /** The owner's drop, like a card's. */
  pos?: { x: number; y: number };
  /** He brought it back from Others: the Others sweep never closes it (tidy.ts). */
  keptBy?: 'owner';
}

export const GROUP_ID_RE = /^grp-[a-z0-9-]{1,36}$/;
export const MAX_GROUP_NAME = 60;
export const MIN_GROUP_CARDS = 2;

/** The stage's arrangement. `card` names the half-page card; `cards` the presented ones. */
export interface SuperView {
  mode: ViewMode;
  card?: string;
  cards?: string[];
  /** `half` only: the SERVER put this page side by side on its own (a dev server or a child's
   *  browser appeared), so automation may take it back when that page settles. Any view the
   *  owner or the agent sets carries no mark. */
  auto?: true;
  /** `present` only: its layout (always resolved by the store, {@link resolveLayout}). */
  layout?: PresentLayout;
  /** `present` only: the OWNER picked this layout for these cards; an agent `present` of the same
   *  set keeps it. */
  layoutBy?: 'owner';
  /** `present` only: the owner folded the agent's chat to its composer bar. */
  chat?: 'bar';
  /** `present` only: the queue item whose pictures this presentation shows (ask-show.ts): the
   *  stage floats when that question closes. Server-written; a raw owner view drops it. */
  ask?: string;
  /** `half`/`present`: the OWNER set this view himself (a side by side, a presentation from his
   *  window). Stamped only by his layout POST. A picture question leaves it only while it is
   *  his current intent ({@link ownerViewHeld}). */
  by?: 'owner';
  /** When the owner last set this view or picked its layout (epoch ms, server-stamped with `by` /
   *  `layoutBy`). A mark with no time (written before it existed) is not current. */
  ownerAt?: number;
}

/**
 * How long the owner's own arrangement of the stage (a side by side or a presentation he set, a
 * layout he picked) is his current intent (owner 2026-11-08: "a presentation stays open and
 * another does not replace it, so I never saw what you talked about"). Past this, or pinned to a
 * job that ended, it no longer keeps a new thing the Super presents off his screen.
 */
export const OWNER_VIEW_HOLD_MS = 5 * 60_000;

/** The cards a view shows. */
export function viewCards(v: SuperView): string[] {
  return v.mode === 'half' && v.card ? [v.card] : v.mode === 'present' ? [...(v.cards ?? [])] : [];
}

/**
 * The owner's own arrangement is his CURRENT intent: he set the view (or picked its layout)
 * within {@link OWNER_VIEW_HOLD_MS}, and it does not show the chat of a job that is over (ended,
 * handed on, or gone from the record). Only then does it keep a new presentation off his screen.
 */
export function ownerViewHeld(
  s: Pick<SuperState, 'view' | 'containers' | 'children'>, now: number, holdMs: number = OWNER_VIEW_HOLD_MS,
): boolean {
  const v = s.view;
  if (!(v.by === 'owner' || (v.mode === 'present' && v.layoutBy === 'owner'))) return false;
  if (typeof v.ownerAt !== 'number' || now - v.ownerAt >= holdMs) return false;
  for (const id of viewCards(v)) {
    const k = s.containers.find((c) => c.id === id);
    if (k?.kind !== 'chat') continue;
    const ch = Object.prototype.hasOwnProperty.call(s.children, k.ref) ? s.children[k.ref] : undefined;
    if (!ch || ch.endedAt !== undefined || ch.succeededBy) return false;
  }
  return true;
}

/**
 * The view once these cards leave it (owner 2026-10-22: "Move to Others on a presented card did
 * not leave the presentation"): a card the owner or the agent moves to Others, closes, groups or
 * resizes is no longer shown. A half page on one floats again; a presentation goes on with the
 * cards it has left, and floats once it has none.
 */
export function viewWithout(view: SuperView, ids: ReadonlySet<string>): SuperView {
  if (!ids.size) return view;
  if (view.mode === 'half') return view.card && ids.has(view.card) ? { mode: 'float' } : view;
  if (view.mode === 'present') {
    const cards = (view.cards ?? []).filter((id) => !ids.has(id));
    if (!cards.length) return { mode: 'float' };
    return cards.length === (view.cards ?? []).length ? view : { ...view, cards };
  }
  return view;
}

/**
 * A presentation's named layout (task super-sahnesinde-adli-sunum-duzenleri…, owner 2026-10-23:
 * "sometimes we want the site wide"): `spotlight` one big card with the agent as a small square
 * bottom-left, `compare` two equal cards, `grid` 2-4, `filmstrip` one big card over a strip of
 * the rest, `review` a child's page with its chat (and browser) under it.
 */
export const PRESENT_LAYOUTS = ['spotlight', 'compare', 'grid', 'filmstrip', 'review'] as const;
export type PresentLayout = typeof PRESENT_LAYOUTS[number];
/** A filmstrip shows at most this many cards (owner 2026-10-29: "the strip must not be limited":
 *  a group is presented whole, its strip scrolls); every other layout {@link MAX_PRESENT}. */
export const MAX_FILMSTRIP = MAX_CONTAINERS;
/** A picture question shows at most this many pictures (its previews or `--show`). */
export const MAX_ASK_PICTURES = 8;
/** A picture at least this much wider than tall is landscape (16:9 is 1.78, 4:3 1.33). */
export const LANDSCAPE_ASPECT = 1.3;

/** How many cards a layout shows. */
export function presentRange(layout: PresentLayout): { min: number; max: number } {
  switch (layout) {
    case 'spotlight': return { min: 1, max: 1 };
    case 'compare': return { min: 2, max: 2 };
    case 'grid': return { min: 2, max: MAX_PRESENT };
    case 'filmstrip': return { min: 2, max: MAX_FILMSTRIP };
    case 'review': return { min: 2, max: 3 };
  }
}

type LayoutCard = Pick<SuperContainer, 'kind' | 'ref' | 'of'> & { aspect?: number };

/**
 * A child's page under review: exactly one chat, plus that child's site (a web card it owns,
 * `of`) and/or its live browser (`ref` = the chat's session), and nothing else. The agenda never
 * makes one.
 */
export function isReviewSet(cards: readonly LayoutCard[]): boolean {
  if (cards.length < 2 || cards.length > 3) return false;
  const chats = cards.filter((c) => c.kind === 'chat');
  if (chats.length !== 1) return false;
  const child = chats[0].ref;
  let web = 0;
  let browser = 0;
  for (const c of cards) {
    if (c.kind === 'chat') continue;
    if (c.kind === 'web' && c.of === child) web += 1;
    else if (c.kind === 'browser' && c.ref === child) browser += 1;
    else return false;
  }
  return web <= 1 && browser <= 1 && web + browser >= 1;
}

/** Does this layout take these cards (its count, and for review what they are)? */
export function layoutFits(layout: PresentLayout, cards: readonly LayoutCard[]): boolean {
  const r = presentRange(layout);
  if (cards.length < r.min || cards.length > r.max) return false;
  return layout !== 'review' || isReviewSet(cards);
}

/** The layout the cards pick when none is given (owner 2026-11-15: filmstrip over grid): 1
 *  spotlight, a child's page with its chat review, 2 compare, 3+ filmstrip; 2+ pictures or clips
 *  (images and videos only) a filmstrip. Grid only when asked for (a side-by-side comparison). */
export function defaultLayout(cards: readonly LayoutCard[]): PresentLayout {
  if (cards.length <= 1) return 'spotlight';
  // Pictures and clips: one big card over a strip of the rest, whatever their shape.
  if (cards.length <= MAX_FILMSTRIP && cards.every((c) => c.kind === 'video' || c.kind === 'image')) return 'filmstrip';
  if (isReviewSet(cards)) return 'review';
  return cards.length === 2 ? 'compare' : 'filmstrip';
}

/** The ONE resolver (store, route and window): an asked layout that takes the cards, else the
 *  cards' default. */
export function resolveLayout(asked: unknown, cards: readonly LayoutCard[]): PresentLayout {
  return typeof asked === 'string' && (PRESENT_LAYOUTS as readonly string[]).includes(asked)
    && layoutFits(asked as PresentLayout, cards) ? asked as PresentLayout : defaultLayout(cards);
}

/**
 * A present view read against the record: up to {@link MAX_FILMSTRIP} known cards, the layout
 * resolved, then cut to that layout's most. The owner's mark and the chat bar stay only while the
 * layout read is the layout kept (a closed card that changed it drops both). Null: no card left.
 */
export function resolvePresent(raw: { cards?: unknown; layout?: unknown; layoutBy?: unknown; chat?: unknown; ask?: unknown; by?: unknown; ownerAt?: unknown }, containers: readonly (LayoutCard & { id: string })[]): SuperView | null {
  const byId = new Map(containers.map((c) => [c.id, c] as const));
  const cards: string[] = [];
  for (const x of Array.isArray(raw.cards) ? raw.cards : []) {
    if (typeof x === 'string' && byId.has(x) && !cards.includes(x)) cards.push(x);
    if (cards.length >= MAX_FILMSTRIP) break;
  }
  if (!cards.length) return null;
  const layout = resolveLayout(raw.layout, cards.map((id) => byId.get(id)!));
  const shown = cards.slice(0, presentRange(layout).max);
  const kept = raw.layout === layout;
  return {
    mode: 'present', cards: shown, layout,
    ...(kept && raw.layoutBy === 'owner' ? { layoutBy: 'owner' as const } : {}),
    ...(kept && raw.chat === 'bar' ? { chat: 'bar' as const } : {}),
    // The question it shows and the owner's mark stay while any card does (ask-show.ts).
    ...(typeof raw.ask === 'string' && QUEUE_ID_RE.test(raw.ask) ? { ask: raw.ask } : {}),
    ...(raw.by === 'owner' ? { by: 'owner' as const } : {}),
    ...((raw.by === 'owner' || (kept && raw.layoutBy === 'owner')) && typeof raw.ownerAt === 'number' && Number.isFinite(raw.ownerAt)
      ? { ownerAt: raw.ownerAt } : {}),
  };
}

/**
 * One presentation on the stage's queue (task super-sahnesinde-sunum-sirasi…, owner 2026-11-14:
 * "I was looking at one, you opened this and mine was gone; it should have joined the queue").
 * Every presentation the Super makes (`present`, `open --present`, a picture question) is an item;
 * the head is the one on screen when {@link PresentQueue.showing} names it. Items are UNSEEN: one
 * leaves only by the owner's gesture (next, close, leave the queue), its cards closing, or its
 * question closing. No count cap (D5): the same card set again updates its item.
 */
export interface PresentItem {
  /** `pq<seq>`. */
  id: string;
  cards: string[];
  layout?: PresentLayout;
  /** The owner picked `layout` for this item (D8): an agent re-present of it keeps it. */
  layoutBy?: 'owner';
  /** The picture question this item shows (ask-show.ts). */
  ask?: string;
  at: number;
}

export interface PresentQueue {
  /** Unseen items, in arrival order; the head is the next (or current) one. */
  items: PresentItem[];
  /** Items passed in this run (the counter's i = seen + 1, N = seen + items); 0 once empty. */
  seen: number;
  /** The last item number handed out. */
  seq: number;
  /** The head's id while the stage shows it. Absent: no item on screen (left, or another view). */
  showing?: string;
}

export const PRESENT_ITEM_ID_RE = /^pq[0-9]{1,9}$/;

/** The queue's counter, as the window and the CLI say it. */
export function queueCounter(q: PresentQueue | undefined): { at: number; of: number; waiting: number; showing: boolean } {
  const items = q?.items ?? [];
  const showing = !!q?.showing && items[0]?.id === q.showing;
  return { at: (q?.seen ?? 0) + 1, of: (q?.seen ?? 0) + items.length, waiting: items.length - (showing ? 1 : 0), showing };
}

/** Cards an unseen queue item still has to show: tidy, Others and the room never take them (AC6). */
export function queuedCards(s: Pick<SuperState, 'presentQueue'>): Set<string> {
  return new Set((s.presentQueue?.items ?? []).flatMap((i) => i.cards));
}

/** The raw view of an item (the store resolves its layout against the record). */
export function presentItemView(item: PresentItem): SuperView {
  return {
    mode: 'present', cards: [...item.cards], ...(item.layout ? { layout: item.layout } : {}),
    ...(item.layout && item.layoutBy === 'owner' ? { layoutBy: 'owner' as const } : {}),
    ...(item.ask ? { ask: item.ask } : {}),
  };
}

/** The view shows this item: a presentation of its cards (a layout may show fewer of them), and
 *  for a picture question, that question's. */
function viewShowsItem(v: SuperView, item: PresentItem | undefined): boolean {
  const shown = v.mode === 'present' ? v.cards ?? [] : [];
  if (!item || !shown.length || !shown.every((id) => item.cards.includes(id))) return false;
  return !item.ask || v.ask === item.ask;
}

/** The head is on screen right now (its `showing` mark, and the view still shows it). */
function headShowing(s: Pick<SuperState, 'view' | 'presentQueue'>): boolean {
  const q = s.presentQueue;
  return !!q?.showing && q.items[0]?.id === q.showing && viewShowsItem(s.view, q.items[0]);
}

/** Put the head on screen (or float the stage when the queue is empty). Mutates `s`. */
function showHead(s: Pick<SuperState, 'view' | 'presentQueue'>): void {
  const q = s.presentQueue;
  const head = q?.items[0];
  if (!q || !head) { s.view = { mode: 'float' }; if (q) { delete q.showing; q.seen = 0; } return; }
  s.view = presentItemView(head);
  q.showing = head.id;
}

/** Is the owner looking at something a new presentation must not replace (D1, D6)? Any
 *  presentation, whoever opened it; a side by side only while it is his current intent. */
function stageTaken(s: Pick<SuperState, 'view' | 'containers' | 'children'>, now: number): boolean {
  if (s.view.mode === 'present' && (s.view.cards ?? []).length) return true;
  return s.view.mode === 'half' && ownerViewHeld(s, now);
}

export interface PresentResult {
  /** The owner's own layout for these same cards stayed. */
  kept: boolean;
  /** On his screen now. False: it waits in the queue at `at` of `of`. */
  shown: boolean;
  at: number;
  of: number;
}

/**
 * Present these cards (the `present` verb's write, `open --present`, a picture question's,
 * ask-show.ts). The cards float. The same cards already on screen are updated in place (the
 * owner's layout pick and chat bar stay); the same cards waiting in the queue update their item
 * (D5). Otherwise a new item: shown at once when nothing is presented (D6), else it joins the
 * END of the queue and what he looks at stays (D1, AC1). Mutates `s`.
 */
export function presentCards(
  s: Pick<SuperState, 'containers' | 'view' | 'children' | 'presentQueue'>, ids: readonly string[], layout?: PresentLayout, ask?: string,
  now: number = Date.now(),
): PresentResult {
  for (const k of s.containers) if (ids.includes(k.id)) k.place = 'float';
  const q: PresentQueue = s.presentQueue ?? (s.presentQueue = { items: [], seen: 0, seq: 0 });
  const prev = s.view;
  const counter = (item: PresentItem, shown: boolean): PresentResult => {
    const i = q.items.indexOf(item);
    // Waiting behind a presentation that is not a queue item (his own, or one from before the
    // queue): that one counts as the first (AC1: "1/2").
    const ahead = !shown && s.view.mode === 'present' && !headShowing(s) ? 1 : 0;
    return { kept: false, shown, at: q.seen + ahead + (i < 0 ? 1 : i + 1), of: q.seen + ahead + Math.max(q.items.length, 1) };
  };
  if (prev.mode === 'present' && sameCardSet(prev.cards ?? [], ids)) {
    const question = ask ?? prev.ask;
    const item = headShowing(s) ? q.items[0] : undefined;
    // The owner's pick for these same cards is his (plan-r2 D10): the agent's order is written,
    // the layout and the chat bar stay. The same cards again with no layout keep theirs.
    const ownerKept = prev.layoutBy === 'owner';
    const lay = ownerKept ? prev.layout : layout ?? prev.layout;
    s.view = ownerKept
      ? { ...prev, cards: [...ids], ...(question ? { ask: question } : {}) }
      : {
        mode: 'present', cards: [...ids], ...(lay ? { layout: lay } : {}), ...(prev.chat === 'bar' ? { chat: 'bar' as const } : {}),
        ...(question ? { ask: question } : {}),
      };
    if (item) {
      item.cards = [...ids];
      if (!item.layoutBy && lay) item.layout = lay;
      if (question) item.ask = question;
    }
    return { ...(item ? counter(item, true) : { shown: true, at: q.seen + 1, of: q.seen + Math.max(q.items.length, 1) }), kept: ownerKept };
  }
  // A picture question asked again (its cards replaced), or the same cards again, keep their one
  // item (D5): updated where it waits, or opened now when nothing else is presented (D6).
  const same = (ask ? q.items.find((x) => x.ask === ask) : undefined) ?? q.items.find((x) => sameCardSet(x.cards, ids));
  if (same) {
    const onScreen = same === q.items[0] && headShowing(s);
    same.cards = [...ids];
    if (layout && !same.layoutBy) same.layout = layout;
    if (ask) same.ask = ask;
    if (onScreen || !stageTaken(s, now)) {
      q.items = [same, ...q.items.filter((x) => x !== same)];
      showHead(s);
      return counter(same, true);
    }
    return counter(same, false);
  }
  q.seq += 1;
  const item: PresentItem = { id: `pq${q.seq}`, cards: [...ids], ...(layout ? { layout } : {}), ...(ask ? { ask } : {}), at: now };
  if (stageTaken(s, now)) {
    q.items.push(item);
    return counter(item, false);
  }
  // Nothing presented: it opens now, ahead of whatever waits (D6).
  q.items.unshift(item);
  showHead(s);
  return counter(item, true);
}

/**
 * Put these cards in the presentation queue WITHOUT showing them, whatever is on screen: a page
 * the Super opened that could not take his panel (his chat or picture stays side by side, a
 * presentation is on) waits there as its own tab with a dot, one click opens it (owner
 * 2026-12-06: "rapor açık diyor ama benim önceden açtığım rapor var hala"). The same cards
 * already waiting keep their item. Mutates `s`.
 */
export function queueCards(
  s: Pick<SuperState, 'view' | 'presentQueue'>, ids: readonly string[], now: number = Date.now(),
): PresentResult {
  const q: PresentQueue = s.presentQueue ?? (s.presentQueue = { items: [], seen: 0, seq: 0 });
  let item = q.items.find((x) => sameCardSet(x.cards, ids));
  if (!item) {
    q.seq += 1;
    item = { id: `pq${q.seq}`, cards: [...ids], at: now };
    q.items.push(item);
  }
  const ahead = s.view.mode === 'present' && !headShowing(s) ? 1 : 0;
  return { kept: false, shown: false, at: q.seen + ahead + q.items.indexOf(item) + 1, of: q.seen + ahead + q.items.length };
}

/** The owner's queue gestures: `next`, `leave`, `resume`, `drop` (a waiting tab's ✕), `show` (a
 *  waiting presentation's tab clicked: it opens now, ahead of the others) and `clear` (Close all,
 *  Close others: every item not on screen leaves). */
export type QueueStepOp = 'next' | 'leave' | 'resume' | 'drop' | 'show' | 'clear';
export const QUEUE_STEP_OPS: readonly QueueStepOp[] = ['next', 'leave', 'resume', 'drop', 'show', 'clear'];

/**
 * An item waiting this long, never seen, is stale (owner 2026-11-18, "şu takılı kalıyor": a picture
 * question's presentation from 03:40 still waited at 21:40): the store drops it on its next read.
 */
export const PRESENT_ITEM_STALE_MS = 12 * 60 * 60 * 1000;

/**
 * The owner's queue gesture (D2, AC2, AC5), guarded by the item his window showed: `next` (also
 * closing the presentation) passes the head and opens the next, `leave` passes it and floats the
 * stage with the rest waiting, `resume` opens the head, `drop` (the waiting strip's ✕) takes the
 * head off the queue without showing it and leaves the stage as it is. An item he has seen or
 * dismissed is gone for good, even while its picture question is still open (owner 2026-11-18:
 * re-queueing it made "1 presentation waiting" come back after every close): the question stays
 * open on its own card. Returns whether anything changed.
 */
export function ownerQueueStep(
  s: Pick<SuperState, 'view' | 'presentQueue'>, op: QueueStepOp, item: string,
): boolean {
  const q = s.presentQueue;
  const head = q?.items[0];
  // A presentation tab (owner 25 Nov, "bir sunum bir sekme"): any waiting item opens on its tab's
  // click, and its ✕ drops it without showing it. The one on screen before it is passed (it keeps
  // its tab in the window), never back in the queue as unseen.
  const any = q?.items.find((x) => x.id === item);
  if (q && any && op === 'clear') {
    const keep = headShowing(s) ? q.items[0] : undefined;
    if (!keep) delete q.showing;
    q.items = keep ? [keep] : [];
    if (!q.items.length) q.seen = 0;
    return true;
  }
  if (q && any && any !== head && (op === 'show' || op === 'drop')) {
    if (op === 'drop') { q.items = q.items.filter((x) => x !== any); return true; }
    if (q.showing && head?.id === q.showing) { q.items.shift(); q.seen += 1; delete q.showing; }
    q.items = [any, ...q.items.filter((x) => x !== any)];
    showHead(s);
    return true;
  }
  if (!q || !head || head.id !== item) return false;
  if (op === 'resume' || op === 'show') { showHead(s); return true; }
  const onScreen = headShowing(s);
  if (op !== 'drop' && !onScreen) return false;
  q.items.shift();
  q.seen += 1;
  delete q.showing;
  if (!q.items.length) q.seen = 0;
  // A dismissed item that was not on screen leaves the stage alone.
  if (op === 'drop' && !onScreen) return true;
  if (op === 'next' && q.items.length) showHead(s);
  else s.view = { mode: 'float' };
  return true;
}

/**
 * The owner presents a set himself (a kept tab's Close others, Reopen closed tab, a chat row's
 * Aç): a waiting item holding that same set is seen, so it leaves the queue (owner 25 Nov, "5
 * kere çarpıya basacak": left there, closing his presentation brought its tab back with a dot).
 * The item on screen is never touched here. Returns whether anything changed. Mutates `s`.
 */
export function passOwnerShown(s: Pick<SuperState, 'view' | 'presentQueue'>): boolean {
  const q = s.presentQueue;
  const v = s.view;
  // The owner's raw view can be malformed (null, a string): the store floats it afterwards.
  // A page he put side by side himself (its chip, his press) passes its waiting tab too
  // (queueCards): never a second tab of the same page (owner 2026-12-06).
  const shown = v && typeof v === 'object' && v.by === 'owner'
    ? v.mode === 'present' ? v.cards ?? [] : v.mode === 'half' && typeof v.card === 'string' ? [v.card] : []
    : [];
  if (!q || !shown.length) return false;
  const onScreen = headShowing(s) ? q.items[0] : undefined;
  const gone = q.items.filter((x) => x !== onScreen && sameCardSet(x.cards, shown));
  if (!gone.length) return false;
  q.items = q.items.filter((x) => !gone.includes(x));
  if (gone.some((x) => x.id === q.showing)) delete q.showing;
  q.seen = q.items.length ? q.seen + gone.length : 0;
  return true;
}

/** The Super ends its presentation (`present --off`): the item on screen is withdrawn (it is the
 *  Super's to take back), the stage floats, and what waits keeps waiting. Mutates `s`. */
export function withdrawPresent(s: Pick<SuperState, 'view' | 'presentQueue'>): void {
  const q = s.presentQueue;
  if (q && headShowing(s)) {
    q.items.shift();
    delete q.showing;
    if (!q.items.length) q.seen = 0;
  }
  s.view = { mode: 'float' };
}

/** The owner picked a layout on the item on screen (D8): it is that item's, nothing else moves. */
export function notePresentLayout(s: Pick<SuperState, 'view' | 'presentQueue'>): void {
  const q = s.presentQueue;
  const v = s.view;
  if (!q || !headShowing(s) || v.mode !== 'present' || v.layoutBy !== 'owner' || !v.layout) return;
  q.items[0].layout = v.layout;
  q.items[0].layoutBy = 'owner';
}

/** A question closed (ask-show.ts): its item leaves the queue; on screen, the next opens. */
export function dropAskItem(s: Pick<SuperState, 'view' | 'presentQueue'>, ask: string): void {
  const q = s.presentQueue;
  if (!q) return;
  const gone = q.items.filter((x) => x.ask === ask);
  if (!gone.length) return;
  // On screen only while the view still shows it (the Super may have presented over it since).
  const wasShowing = headShowing(s) && gone.includes(q.items[0]);
  q.items = q.items.filter((x) => x.ask !== ask);
  if (wasShowing) { q.seen += 1; delete q.showing; showHead(s); }
  else if (!q.items.length) q.seen = 0;
}

/**
 * The queue read against the record (store sanitize): known cards only, an item left with none
 * leaves (D5: its cards closed), the same set once. `showing` holds only while the view shows
 * the head's cards; when the head's own cards closed under it the next opens (AC2: a card's ✕).
 * Returns the queue (absent when empty) and the view to use.
 */
export function settlePresentQueue(
  raw: unknown, view: SuperView, containers: readonly (LayoutCard & { id: string })[],
  opts: { now?: number; askClosed?: (ask: string) => boolean } = {},
): { queue?: PresentQueue; view: SuperView } {
  const rec = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : null;
  if (!rec || !Array.isArray(rec.items)) return { view };
  const known = new Set(containers.map((c) => c.id));
  const rawIds: string[] = [];
  const retired = new Set<string>();
  const items: PresentItem[] = [];
  for (const x of rec.items as unknown[]) {
    const r = x && typeof x === 'object' && !Array.isArray(x) ? x as Record<string, unknown> : null;
    if (!r || typeof r.id !== 'string' || !PRESENT_ITEM_ID_RE.test(r.id) || rawIds.includes(r.id)) continue;
    rawIds.push(r.id);
    const cards = Array.isArray(r.cards) ? [...new Set((r.cards as unknown[]).filter((id): id is string => typeof id === 'string' && known.has(id)))].slice(0, MAX_FILMSTRIP) : [];
    if (!cards.length || items.some((i) => sameCardSet(i.cards, cards))) continue;
    const ask = typeof r.ask === 'string' && QUEUE_ID_RE.test(r.ask) ? r.ask : undefined;
    const at = typeof r.at === 'number' && Number.isFinite(r.at) ? r.at : 0;
    // No longer valid (owner 2026-11-18): its question is over, or it waited unseen past
    // PRESENT_ITEM_STALE_MS (so a stale item never survives a restart). The one on screen stays.
    const onScreen = r.id === rec.showing && !items.length && viewShowsItem(view, { id: r.id, cards, ...(ask ? { ask } : {}), at });
    if (!onScreen && ((ask && opts.askClosed?.(ask)) || (opts.now !== undefined && opts.now - at > PRESENT_ITEM_STALE_MS))) { retired.add(r.id); continue; }
    const layout = typeof r.layout === 'string' && (PRESENT_LAYOUTS as readonly string[]).includes(r.layout) ? r.layout as PresentLayout : undefined;
    items.push({
      id: r.id, cards, ...(layout ? { layout } : {}), ...(layout && r.layoutBy === 'owner' ? { layoutBy: 'owner' as const } : {}),
      ...(ask ? { ask } : {}), at,
    });
  }
  const num = (v: unknown, max: number) => (typeof v === 'number' && Number.isFinite(v) && v > 0 && v < max ? Math.floor(v) : 0);
  const q: PresentQueue = {
    items, seen: items.length ? num(rec.seen, 1e6) : 0,
    seq: Math.max(num(rec.seq, 1e9), ...items.map((i) => Number(i.id.slice(2)))),
  };
  let next = view;
  const showing = typeof rec.showing === 'string' ? rec.showing : undefined;
  if (showing) {
    const head = items[0];
    if (head?.id === showing && viewShowsItem(view, head)) q.showing = showing;
    else if (head?.id === showing) {
      // He saw it and left it another way (a chat side by side, his own presentation, a group):
      // it is passed, never back in the queue as unseen (owner 2026-11-21: "eski sunumlar ekran
      // açılınca sürekli önüme çıkıyor"). What he moved to stays; the rest keep waiting.
      q.items.shift();
      q.seen += 1;
    } else if (rawIds.includes(showing) && !retired.has(showing) && !items.some((i) => i.id === showing)) {
      // The item on screen lost its cards (closed): it is passed, and the next opens. Only when
      // the stage was left floating by it, never over another view.
      if (view.mode === 'float') {
        q.seen += 1;
        if (head) {
          const shown = resolvePresent(presentItemView(head), containers);
          if (shown) { next = shown; q.showing = head.id; }
        } else next = { mode: 'float' };
      }
    }
  }
  if (!q.items.length) return { view: next, ...(q.seq ? { queue: { items: [], seen: 0, seq: q.seq } } : {}) };
  return { queue: q, view: next };
}

/**
 * A group shown all at once (owner 2026-10-27: "open every picture of the group together"): its
 * cards the record still holds, in group order, at most {@link MAX_FILMSTRIP}. `super present
 * <group>` and the window's "open all" both present these.
 */
export function groupPresentCards(g: Pick<SuperGroup, 'cards'>, containers: readonly Pick<SuperContainer, 'id'>[]): string[] {
  const known = new Set(containers.map((c) => c.id));
  return [...new Set(g.cards)].filter((id) => known.has(id)).slice(0, MAX_FILMSTRIP);
}

/** The group a presentation shows whole, if any: "back to the group" returns there. */
export function presentedGroup<G extends Pick<SuperGroup, 'id' | 'cards'>>(shown: readonly string[], groups: readonly G[], containers: readonly Pick<SuperContainer, 'id'>[]): G | undefined {
  if (shown.length < 2) return undefined;
  return groups.find((g) => sameCardSet(groupPresentCards(g, containers), shown));
}

/** Two card lists name the same cards (in any order). */
export function sameCardSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const s = new Set(a);
  return b.every((id) => s.has(id));
}

/** What a layout takes, in words (the `present` refusal names it). */
export function layoutRule(layout: PresentLayout): string {
  if (layout === 'review') return 'review shows a child\'s page (web or browser) with that child\'s chat, optionally its browser: 2-3 cards';
  const r = presentRange(layout);
  return r.min === r.max ? `${layout} shows exactly ${r.min} card${r.min === 1 ? '' : 's'}` : `${layout} shows ${r.min}-${r.max} cards`;
}

/**
 * The owner's presentation gestures, each naming the cards he SAW (plan-r2 D9, R2-E3): the
 * layout he picked, the chat folded to its bar or opened again, and leaving the presentation.
 * Each applies only to a presentation of that same set, so one that lands after the agent
 * presented other cards is dropped, never laid over them.
 */
export interface OwnerViewFields {
  presentLayout?: { layout: PresentLayout; cards: string[] };
  chat?: { value: 'bar' | null; cards: string[] };
  /** `closing`: cards his window closed in a request still on its way (close, then Esc). */
  exit?: { cards: string[]; closing: string[] };
}

const idList = (v: unknown, max: number): string[] | null =>
  Array.isArray(v) && v.length <= max && v.every((x) => typeof x === 'string') ? [...v as string[]] : null;

/** The fields read from a layout body; a malformed one is left out. */
export function readOwnerViewFields(body: Record<string, unknown>): OwnerViewFields {
  const out: OwnerViewFields = {};
  const rec = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null);
  const pl = rec(body.presentLayout);
  const plCards = pl ? idList(pl.cards, MAX_FILMSTRIP) : null;
  if (pl && plCards && typeof pl.layout === 'string' && (PRESENT_LAYOUTS as readonly string[]).includes(pl.layout)) {
    out.presentLayout = { layout: pl.layout as PresentLayout, cards: plCards };
  }
  const ch = rec(body.chat);
  const chCards = ch ? idList(ch.cards, MAX_FILMSTRIP) : null;
  if (ch && chCards && (ch.value === 'bar' || ch.value === null)) out.chat = { value: ch.value, cards: chCards };
  const ex = rec(body.exit);
  const exCards = ex ? idList(ex.cards, MAX_FILMSTRIP) : null;
  const closing = ex && ex.closing !== undefined ? idList(ex.closing, MAX_CONTAINERS) : [];
  if (ex && exCards && closing) out.exit = { cards: exCards, closing };
  return out;
}

/** The view after the owner's fields: unchanged unless it presents the set they name. */
export function applyOwnerViewFields(view: SuperView, f: OwnerViewFields, now?: number): SuperView {
  // A malformed whole view (null, a string) is left for the store's sanitize, which floats it.
  if (!view || typeof view !== 'object' || view.mode !== 'present') return view;
  const shown = view.cards ?? [];
  // An exit also lands when a close he made just before it has not reached the record yet.
  if (f.exit && (sameCardSet(shown, f.exit.cards)
    || sameCardSet(shown.filter((id) => !f.exit!.closing.includes(id)), f.exit.cards))) return { mode: 'float' };
  let next = view;
  if (f.presentLayout && sameCardSet(shown, f.presentLayout.cards)) {
    next = { ...next, layout: f.presentLayout.layout, layoutBy: 'owner', ...(now !== undefined ? { ownerAt: now } : {}) };
  }
  if (f.chat && sameCardSet(shown, f.chat.cards)) {
    next = { ...next };
    if (f.chat.value === 'bar') next.chat = 'bar'; else delete next.chat;
    // A touch of his own arrangement renews it as his current intent (ownerViewHeld).
    if (now !== undefined && (next.by === 'owner' || next.layoutBy === 'owner')) next.ownerAt = now;
  }
  return next;
}

/** Pruned children remembered as the Super's (newest kept): `SuperState.formerChildren`. */
export const MAX_FORMER_CHILDREN = 500;

export interface SuperChild {
  /** The chat's pin id (what the chat registry and the tab roster key it by). */
  sessionId: string;
  /** The one-line reminder its container shows (`super brief`); the tab title until then. */
  brief: string;
  /** The owner's own chat, adopted at hand-over or by `super adopt` on his word (true), or
   *  started by `super delegate` (false). */
  adopted: boolean;
  /** Its own worktree, when `super delegate --worktree` made one: under `~/.claude-worktrees/`. */
  worktree?: string;
  /** `super/<slug>`: its work's branch. Kept on its own, also after the worktree is gone (K9):
   *  `super merge` and `super resume` reach a dal-yalnız child through it. */
  branch?: string;
  /** The linked repo it works in (`delegate --worktree <repo>`). Absent in an older record:
   *  derived from the one linked repo holding `branch` (childCheckout). */
  repo?: string;
  /** The `super/*` branch its worktree was on when the sweep removed it (it may have moved past
   *  `branch`). */
  lastBranch?: string;
  /** A non-`super/*` branch its worktree had moved to when the sweep removed it (report only). */
  movedTo?: string;
  startedAt: number;
  /** The job list's row (plan r4 D5, D6, D15): written by the SERVER from the registry, never
   *  by an agent verb. Absent in an older record: derived from the live status until reconciled. */
  row?: ChildRow;
  /** When `row` last moved (epoch ms). */
  rowAt?: number;
  /** The 30 s settle window after a turn end is running (the list's "bitiyor" chip). */
  settling?: boolean;
  /** The app restarted while this child was mid-job (epoch ms of that boot; field 2026-11-08:
   *  eight children came back idle and read `done`). Its row stays `working`, it never settles,
   *  until a turn of its own runs again (the server's continue turn, outbox.ts) or
   *  RESUME_MAX_MS passes with none (then `stuck`). */
  resuming?: number;
  /** When the server asked it once to re-run its reviewer on the final commit (review-gate.ts):
   *  a reviewer FAILed, commits followed, no PASS after the last one. Cleared by its next done. */
  reviewNudgedAt?: number;
  /** The re-run turn could not be queued for it: its done says the nudge did not go out. */
  reviewNudgeFailed?: true;
  /** The end (epoch ms) of the last turn the settle step read, a wait or a result: the next
   *  turn's result is looked for in what the child wrote after it (inbox.ts `waitsOnBackground`). */
  turnReadAt?: number;
  /** The end (epoch ms) of a turn read as a WAIT: it ended with its own background work still
   *  open and handed back nothing new, so it is no `done` and owes the owner nothing (owner
   *  2026-12-12). Its row stays working until a turn hands back a result, that work closes, or
   *  WAIT_RESULT_MAX_MS passes. */
  waitTurnEnd?: number;
  /** The end (epoch ms) of the FIRST turn held as a wait since the last result: WAIT_RESULT_MAX_MS
   *  counts from it, so a chain of wake turns never restarts the limit. Cleared with a done. */
  waitSince?: number;
  /** The end (epoch ms) of a turn whose result went to the Super while the child's own background
   *  work still ran: the row keeps working (telling a result is not the end of the job) and rests
   *  in `done`, untold, once that work closes with no newer turn. */
  toldEnd?: number;
  /** The task this job belongs to (`super brief --task`, `delegate --task`): a slug under state/. */
  task?: string;
  /** Why the row is `stuck`: an error turn, a working turn silent past the stale bar, or a child
   *  that never started. */
  stuckReason?: StuckReason;
  /** Why this child never started, in the server's words; it goes when the row leaves `stuck`. */
  startError?: string;
  /** The owner waits on this job's result: the super agent started it in the owner's own turn,
   *  not in an event turn. Its done/stuck/gone event asks the super to tell him; spent when that
   *  turn ends. */
  awaited?: true;
  /** The app's one-time first read of this project (plan ilk-acilis C15a): set by the server's
   *  delegate core only. Its spawn is decided by the server (auto, no MCP); its done item lets
   *  the Super write one short message (C16). */
  firstRead?: true;
  /** The id of the first done item of that first read that was delivered: only THAT item carries
   *  the one-message allowance (C16); a later done item of the same child carries none. */
  firstReadAnnounced?: string;
  /** The owner message it answers (`msgRef`, the turn's `<owner-msg ref>`): its awaited=owner
   *  events carry `origin=<ref>`, so the result the super writes links under that message. */
  origin?: string;
  /** A member Super's child: whose work it does (`delegate --for`, else the issuing turn's). */
  workOrigin?: SuperWorkOrigin;
  /** Somebody else's request started it or moved it on (izin-varsayilan): its result is still their
   *  turn, and what spends, publishes or deletes in it asks the owner. Gone once he sends it on himself. */
  others?: true;
  /** Main Super promised a member this child's result (`super team answer <item> --after <child>`,
   *  uye-bekleme-haber, owner 2026-12-05: Micheal waited 1-2 h on a promise kept only in text).
   *  When its done, stuck or gone event reaches main, the server writes the child's last reply
   *  into the member's queue as a `reply` on `request` itself, then drops this. */
  reportTo?: ChildReportTo;
  /** The push, PR or deploy his own message named that this child was told it may run
   *  (`delegate --outward`, outward.ts); a `--succeeds` successor carries it on. */
  outward?: OutwardGrant;
  /** Started with `delegate --job sleep`: the one delegated child that may run `sleep start`. */
  sleep?: true;
  /** The job it runs (start-claim.ts `jobKeyOf`): the same job is not delegated again while it lives. */
  jobKey?: string;
  /** C3 (plan iyilesme-360 D3): the conversation keys of the Super chat that delegated it (its pin
   *  id and the record's session), stamped at delegate, copied on `--succeeds`. `learn` in this
   *  child treats a quote of that chat as "here" (owner-quote.ts delegatingKeys). At most 8. */
  delegatedBy?: string[];
  /** C11: what its job was accepted with (origin, pictures, policy); `--succeeds` inherits it. */
  context?: JobContext;
  /** The agent migration task ids this child runs (`super delegate --migration`): written ONLY by
   *  the server, never by a verb's argument. One such child per project at a time. */
  migration?: string[];
  /** When its job last FINISHED (epoch ms): stamped by `setRow` only when the row moves from
   *  not finished (working, asking, stuck, none) to done or gone, never on done <-> gone. The
   *  agenda's "new until seen" compares against it (task super-agent-ajandasi-…). */
  finishedAt?: number;
  /** The owner saw that result in the agenda: the finish key the window showed when he clicked
   *  (`POST /api/super/seen`, the owner's door only). New while `!(seenAt >= finishedAt)`. */
  seenAt?: number;
  /** What it runs with (`super delegate`, then `super update --mode/--model/--effort`), so
   *  `super resume` reopens it the same way. Absent = basic, the default model and effort. */
  mode?: string;
  model?: string;
  effort?: string;
  /** Eco Plus lowered its model at spawn (plan eco-plus K3, Measurement): the quality study
   *  splits children on this, not on the setting. */
  lowered?: boolean;
  /** The MCP servers its job named (`delegate --mcp`) plus what its card was granted. Since owner
   *  2026-11-26 they never narrow it: a delegated child starts with the project's whole set. */
  mcp?: string[];
  /** The child runs on this tool (Track T W4). Absent = Claude. */
  tool?: SuperChildTool;
  /** `super end` closed it (epoch ms): no process, no tab, no card; the transcript stays and
   *  `super resume` reopens it (which clears this). Absent = a child that may be running. */
  endedAt?: number;
  /** `super delegate --succeeds` handed its card, brief and task to this child (one job, one
   *  owner); it is ended, and `super state` warns while it still runs. */
  succeededBy?: string;
  /** When it handed its job on (`--succeeds`, epoch ms): the pictures it showed go (`forChild`). */
  succeededAt?: number;
  /** When the super last handed it work (`super send`, epoch ms): the pictures it showed for
   *  the job before then go to Others (`forChild`). */
  sentAt?: number;
  /** When the owner marked its result seen, on the server's clock (`POST /api/super/seen`, epoch
   *  ms; `seenAt` is the finish key his window showed): the grace of the pictures that result
   *  turned down counts from here (`forChild`). */
  seenMarkedAt?: number;
  /** Outward actions this child completed that the Super has not told yet (`sentOutwards`:
   *  a push, a publish, a PR, a deploy, an MCP send), written by the server from its frames.
   *  Its next delivered event item carries them (`sent=`), opens one result debt holding them,
   *  and clears this. At most MAX_SENT. */
  sent?: string[];
  /** When its row last moved INTO `working` from done, stuck, gone, waiting or none (never from
   *  `asking`: a question it asked does not restart its job), epoch ms (`setRow`). The progress
   *  clock's start (super-sessiz-kalmaz C4); absent = `startedAt`. */
  workingSince?: number;
  /** When the Super last told the owner about this job (a section under its origin, or under one
   *  of his messages), epoch ms: the progress clock restarts (C4). */
  toldAt?: number;
  /** When a written `progress` delivery last named it, epoch ms (C3). */
  progressAt?: number;
  /** Where the owner wants its result (`delegate --target`, where.ts): a done short of it opens a
   *  step debt (K2). Absent = none named. */
  target?: WhereTarget;
  /** The step debt this child was started to carry out (`delegate --step <owed id>`): its done at
   *  that debt's target closes it. */
  step?: string;
  /** Its last finished reply (the queue item that carried it, and when it finished): where it says the result is (where.ts),
   *  whether it named something nobody looked at, and when the Super told the owner THAT result (a
   *  section closed its debt). The agenda closes the job's line by itself only on this evidence
   *  (pad.ts `padToldAt`). */
  outcome?: { item: string; doneAt: number; at: WhereAt; unchecked?: true; told?: number };
}

/** Ended children the record keeps (newest first); older ones drop out of it, except one that
 *  still holds its identity (a worktree or a branch not yet home, K9 `holdsIdentity`): the
 *  janitor releases it once its branch reaches home. */
export const MAX_ENDED_CHILDREN = 30;

/** A child's row in the job list. `asking` = the super agent is handling its question.
 *  `waiting` = its turn ended on something only the OWNER can do (an `owner` item is open for
 *  it): never done, never settled, until he does it (task a-super-child-waiting-on-the-owner-…). */
export const CHILD_ROWS = ['working', 'asking', 'done', 'stuck', 'gone', 'waiting'] as const;
export type ChildRow = typeof CHILD_ROWS[number];
/** The longest `startError` a record keeps. */
export const MAX_START_ERROR = 600;
export const STUCK_REASONS = ['error', 'stale', 'no_start'] as const;
export type StuckReason = typeof STUCK_REASONS[number];

/**
 * What reaches the queue. `idle` left with plan r4 (a child's turn end updates its row and spends
 * no super turn); an older record's idle items drop on first read. `done` = settled idle for
 * DONE_SETTLE_MS, `stuck` = an error turn or a stale one, `ask` = the super agent's own question
 * to the owner (`super ask`). `ended` = `super end` closed the child: born `done`, a record of
 * its last brief, never delivered as a turn. `approval`: an AI Team member the super gave a job to
 * is not approved on this machine. The server writes it (never the super agent's words, like a
 * permission) and the owner settles it on its card (its stage, "Üyeleri yönet"); it closes once the member is approved, turned
 * off or gone, or by `super queue done`. `fresh`: the owner pressed "New session" — one solo
`[super fresh]` turn in which the super writes its handoff file, after which its pane rotates into
a fresh session (super/fresh-session.ts). Its `sessionId` is the super's own.
`owner`: a child left something only the owner can do (an unrun `run` card, an unsubmitted
`secret` or `checklist`; super/owner-wait.ts). The server writes it
the moment the card appears in the child's stream; it is the owner's (Waiting on you, the bar)
from birth, reaches the super as an event that says the child waits on him, stays open
(`escalated`) after that turn, and closes when his answer reaches the child.
`automation`: the owner approved or rejected, on its chat card, an automation the Super Agent's
crew set up (`automation` names it, `decision` says which). The server writes it, never the
super's words; its `sessionId` is the super's own. Delivered in the next batch with the
automation's live state and next run, then done.
`request` (plan-r10 1, Wave 2): a job the project's MAIN Super gave a member Super (`super team ask`),
written by the server into the MEMBER's queue (never the main Super's words as a user message):
`text` is the job, `model`/`effort`/`light` ride to the child it opens, `acceptedAt` is the end of
the turn that carried it, `result` is what the member's `super team done` said. Never pruned while
open; only `team done` closes it. `reply`: main Super's answer (`super team answer`) to a member's
question about a request, written into the member's queue; its delivery closes the member's ask
(`answers` names it). Both are solo: one per turn, never batched with another origin.
`owed` (owed.ts): a natural turn end left owner debts open (`SuperState.owed`); one solo `[super owed]`
turn names them (`owed` = their ids). Re-decided at delivery: dropped when none is still open.
Its `sessionId` is the super's own.
`restarted`: the app went down while this child was mid-job; the server resumes it with a continue
turn of its own (outbox.ts) and its row stays `working` (`SuperChild.resuming`). One line in the next
batch, never a `done`; the Super has nothing to send.
`member` (owner 2026-11-10, "üyenin izni kimseye düşmüyor"): something the owner must answer that
sits in an AI Team member's OWN Super record (its `super ask`, a child's question, a permission, a
card only he can act on), MIRRORED into MAIN's queue by the server (`syncMemberMirrors`, inbox.ts,
on every write of a member record), so it reaches his bar, the Super chat, Telegram and the Super
Agent like any other item of his. `member` names the member, `answers` the member item it mirrors,
`of` that item's kind; `ownerText`/`ask`/`requestId` are copied from it. Born `pending` (one event
line to the Super Agent), then `escalated` until the member's item closes, whoever answered it.
OWN items (uye-bildirim K1, `own: true`): a `question`, `permission` or `owner` item whose
`sessionId` is the record's OWN session, not a child's. A member Super's own AskUserQuestion, tool
permission, owner card, refusal or silent stop has no child row to hang on, yet the owner must
see it; it is mirrored into main like any member item. Main's own refusals are own items too,
born `escalated` (no event to itself). Answered through that session's own window, never through
the child verbs.
`owner` items now also wait on a `refusal` (a tool call the safety check, a settings rule or the
bridge refused, read from the stream: K2) and a `stalled` member (it stopped without closing its
job or asking: K6). Both are the server's facts, never an agent's words.
`nudge` (K6): the server's one solo turn into a member Super that stopped without closing its
request or asking ("close it with team done, or ask properly"). In the MEMBER's queue; never
mirrored, never counted on any surface.
`progress` (super-sessiz-kalmaz D2): the owner waits on jobs and has heard nothing about them for
PROGRESS_DUE_MS while he is present (his newest message within OWNER_PRESENT_MS). Derived by the
sweep from facts only, in MAIN's record only: ONE pending item names every due job (`progress.jobs`),
its `sessionId` the Super's own. Pruned again at delivery (a job no longer live or due is dropped,
an empty item is never delivered); a written delivery stamps each named job's `progressAt`. It
opens no result debt and never moves a child's `sent` list.
`routine` (K7): something a routine (an automation) waits on the owner for, derived from disk by
`syncRoutineNeeds`, the ONLY writer that opens or closes it: a pending question, an approval or
review, a blocked or orphaned run, a light run's denials, an unanswered owner card. In MAIN's
queue, never a `member` mirror: `routine` names it, `fact` the fact on disk it stands for (its id
is derived from both), `member` the routine's member only when it has one, `ownerText` its line,
`shown` once it has rung (a coalesced fact never rings twice).
`migration` (task her-ozellik-eski-kullaniciyi-..., C4): agent migration work is waiting after an
update (the installed CLI's `migrations pending --json`). In MAIN's queue only, written by the
server (`checkMigrationDue`, super/migration-event.ts), never the Super's words; its `sessionId` is
the Super's own and `migration` names the due task ids. One event line asks the Super to start ONE
child with `super delegate --migration`; at most one is open, and none while a migration child is
live, starting or held in the pool.
`thread-job` (Threads C5): the owner handed this Super a post in Threads (a mention, or a plain
reply on its own session post). Created ONLY by the server's owner-proven `say` route
(`enqueueThreadJob`), never by a CLI or `super` verb. Team mail: wakes a closed Super at once and
rides its own one-item turn; the post and thread are quoted as data. `thread` names the post, the
hand-off and its intent; `owner` is his relayed words. It stays open (delivered, `acceptedAt` once
its turn ended = on it) until the Super's `threads reply` closes it (`closeThreadJob`).
 */
export const QUEUE_KINDS = ['permission', 'question', 'done', 'gone', 'stuck', 'ask', 'recap', 'handover', 'ended', 'approval', 'fresh', 'owner', 'automation', 'request', 'reply', 'owed', 'restarted', 'schedule', 'member', 'nudge', 'routine', 'parked', 'owner-result', 'member-note', 'progress', 'migration', 'thread-job', 'project-result', 'start-failed', 'pool'] as const;
export type QueueKind = typeof QUEUE_KINDS[number];

/** A thread-job's hand-off id. (Its post ref's shape is `splitRef` in threads/ref-shape.ts, the one
 *  canonical checker; any registered vault name, spaces included, is a valid ref.) */
export const THREAD_HANDOFF_RE = /^[A-Za-z0-9_-]{1,64}$/;

export const QUEUE_STATES = ['pending', 'delivered', 'escalated', 'done'] as const;
export type QueueState = typeof QUEUE_STATES[number];

export interface SuperQueueItem {
  id: string;
  /** The child it is about (`recap`/`handover`/`fresh` items name the super session itself). */
  sessionId: string;
  kind: QueueKind;
  /** The pending AskUserQuestion / permission request it answers. */
  requestId?: string;
  state: QueueState;
  /** What the super agent wrote for the owner (`super queue ask`). Never on a permission. */
  ownerText?: string;
  createdAt: number;
  /** Delivered turns that ended with this question unsettled (server-only bookkeeping). */
  attempts?: number;
  /** A child's done whose reviewer FAILed, was committed past, and never PASSed on the final
   *  commit, even after the one nudge (review-gate.ts): its line says `review=not-rerun`. */
  reviewStale?: true;
  /** With `reviewStale`: the server's one re-run turn never reached the child's queue. */
  reviewNudgeFailed?: true;
  /** The `[super events]` turn that carried it (or, on an `ask`, the turn it was asked in). */
  batch?: string;
  /** An `ask`'s answers, each one line of at most MAX_ASK_OPTION characters (never cut). Derived
   *  from `ask` when that is one single-choice question with short labels (the notch's buttons). */
  options?: string[];
  /** An `ask` in AskUserQuestion's own shape (`cleanAskSpec`): the chat draws it with the same
   *  card a normal agent's question gets. An older record has only `ownerText`/`options`. */
  ask?: SuperAskSpec;
  /** An `ask` opened with `--step` (K4, step-card.ts): the exact command its first option approves,
   *  and his answer as the server recorded it. Kept after the card closes (the grant reads it). */
  step?: AskStep;
  /** A `request` that carries an outward step the owner approved (`team ask --outward`, K4): the
   *  member passes it on to the child that runs it (`delegate --for <item> --outward`). */
  outward?: OutwardGrant;
  /** It is somebody else's work (`SuperChild.others`): a request passed on or a question asked while
   *  working for them, and what answers or comes of one. Stamped by every write (inbox.ts). */
  others?: true;
  /** When a child of the member took that step (`delegate --for <item> --outward`): one request,
   *  one child (K4). */
  outwardUsed?: number;
  /** Process exits that ended a turn carrying it (server-only, plan r4 D10). */
  exits?: number;
  /** An `ended` item's record of the child's last brief (who and when are `sessionId` and
   *  `createdAt`). Born `done`: a record, never delivered as a turn. */
  brief?: string;
  /** An `approval` item's AI Team member (its agent slug), or an `automation` item's member when
   *  the owner decided on a MEMBER's approval (then it has no `automation`). Its `sessionId` is the super's own. */
  member?: string;
  /** An `automation` item's automation slug. */
  automation?: string;
  /** An `automation` item's owner decision on the card. */
  decision?: 'approved' | 'rejected';
  /** An `owner` item's wait: which card of the child he must act on. Its `ownerText`
   *  is the server's plain line of what he is asked to do (from the child's card: untrusted).
   *  Copied onto the item's `member` mirror (`of: 'owner'`), so a surface can tell a refusal it
   *  answers in place from a card that only opens the member. */
  wait?: { kind: OwnerWaitKind; id: string; key?: string; refusal?: RefusalFact };
  /** A team job's `done`/`stuck`/`question` item: the job's id (`SuperTeamJob.id`). Its
   *  `sessionId` is the super's own: a team member is not a child. */
  team?: string;
  /** A team item: what it delivers of the job's posts, fixed when it was queued, so the same post
   *  never rides two events. `upto` absent: nothing new. Absent on a record from before this. */
  posts?: { after?: string; upto?: string };
  /** A team `done` item that is an answer of a job still going, or a late one (`event=answer`):
   *  it ends nothing, and no ending replaces it. */
  partial?: true;
  /** W3 C15: a team job's `done` that asks the owner to rate its run (`<member>::<runId>`),
   *  decided once, when the ending was queued. Its line says `rate=ask` while the run is unrated. */
  rateRun?: string;
  /** A child's `question` shown to the OWNER from birth (owner 2026-10-27): its card is on his
   *  bar at once, with a button that opens the child's chat, while the Super hears it in its next
   *  event turn and may answer it first. Whoever answers, the child leaves `asking` and the item
   *  closes for both. It never holds the single-question rule. Never on a team item. */
  direct?: true;
  /** The Super put this child's question to the owner itself (`queue ask`, its own words): the
   *  one kind of child question Telegram carries (owner 2026-11-15). */
  superAsked?: true;
  /** With `superAsked`: when the Super escalated it (ms). Telegram takes the short finding its
   *  turn wrote just before into the card's message only when this falls in the running turn
   *  (owner 2026-12-02: the finding first, never after the card). */
  superAskedAt?: number;
  /** The owner is talking to this member himself (owner 2026-11-15, "Ben Conor ile konuşuyorum
   *  neden sana geliyor bildirimler?"): on a member Super's own `ask`, it was asked in a turn of
   *  HIS conversation with the member (`memberTurnOrigin` = owner), not in work the project's
   *  Super Agent gave it; on its `member` mirror in main's queue, the mirror is his alone
   *  (`memberItemForOwnerOnly`): born on his list, never an event for the Super Agent, never held
   *  for its turn, and on Telegram through the member's own bot when it has one. */
  ownerTalk?: true;
  /** A `gone` item of a child whose finished result (its `done` item, after its row went done) was
   *  already queued: the process closing after it is no news for the owner (owner 25 Nov, "telegram
   *  mesajları hala kalabalık ve tekrara düşüyor"). Never awaited=owner, never a result debt. */
  afterDone?: true;
  /** A Super `ask`'s report cards: the `--show` cards the owner READS to answer it (a page, a
   *  task, knowledge, a board; `isReadKind`), so his question card points at them ("To read:
   *  <card> →", owner 2026-10-30). Server-written by `super ask`; at most MAX_ASK_READS. */
  read?: string[];
  /** A `request`'s job (main Super's words: untrusted for the member) or a `reply`'s answer. */
  /** A `request` that answers one of his messages (plan global-uye-ogrenme C5): that message as the
   *  ASKING Super's conversation recorded it in the ledger (server-filled, never the Super's text).
   *  Shown to the member in an `<owner-relay>` block; one relay ledger line is written at delivery. */
  owner?: { ref: string; turn: string; via: 'composer' | 'phone' | 'telegram' | 'slack'; own: string; at: string; vault: string; session: string };
  text?: string;
  /** A `request`'s per-job model, effort and light flag (`team ask --model/--effort/--light`):
   *  for the child the member opens for it, never the member's own. */
  model?: string;
  effort?: string;
  light?: true;
  /** A `request`'s result, from the member's `super team done` (then `done`). */
  result?: string;
  /** When the turn that carried a `request` ended (epoch ms): it is the member's work from then. */
  acceptedAt?: number;
  /** When a `request` closed (`team done` or `team cancel`, epoch ms): the member handed it back. */
  doneAt?: number;
  /** A `stalled` owner item raised for the job its turn worked on (`jobOfTurn`): never settled by
   *  the read-time rule that closes items the older oldest-open-request check raised. */
  ofTurn?: true;
  /** A `reply`: the member's `ask` item it answers. */
  answers?: string;
  /** A `reply` that tells the member the Super Agent cancelled its request (`super team cancel`):
   *  stop its work; the request is closed, nothing more to report. */
  cancels?: true;
  /** A `reply` about main's own child (uye-bekleme-haber): `after` = the answer linked a child
   *  whose result comes later by itself (end the turn, record nothing); `result` = that child
   *  ended and `text` is its last reply; `partial` = its turn ended with background work still running, so more comes and the request still waits on main. A `request`: `awaitsMain` = epoch ms since main's
   *  linked child works on its part; the member's turn ending meanwhile is no stall. */
  promise?: 'after' | 'result' | 'partial';
  awaitsMain?: number;
  /** Whose work this item is about (plan-r10 1, owner `wnfvtj`): absent = the owner's (as today). */
  workOrigin?: SuperWorkOrigin;
  /** A team item whose Super could not be started was told to the owner once: never again. */
  wakeTold?: true;
  /** A `permission` of a child the owner runs in Bypass (`permissionGoesToSuper`): the Super
   *  decides it first (`super allow`), so it is no owner head, notch row or phone card while this
   *  holds. Escalated (`super queue ask`) or unanswered past SUPER_PERMISSION_GRACE_MS, it loses
   *  the flag and is the owner's like any permission. Never on another kind. */
  toSuper?: true;
  /** A result debt was opened for this item when it reached the Super (owed.ts): never twice. */
  owedAt?: number;
  /** A `gone` whose process ended while its background work still ran (the work died with it)
   *  and the server could not bring it back: no result, the Super resumes it. Never on another kind. */
  cut?: true;
  /** A `gone` whose process the APP closed (a park, never the child's own end): why, and the heavy
   *  step it was waiting on or running then, which may go on without it. On a `parked` (its card waits on
   *  the owner) only when a step was left. Never on another kind. */
  stopped?: SuperStopped;
  /** An `owed` item's debts (`SuperOwed.id`), fixed when it was queued. */
  owed?: string[];
  /** A `recap` / `handover` / `fresh` item: when the absence it sums up began (ms), captured when it
   *  was queued, before `away` resets. Its text lists only children that are live or changed since
   *  then (talimat-yuku C3); the rest fold into one line. Absent on an older record. */
  awaySince?: number;
  /** A `schedule` item's fire (ISO): the Super automation's turn the owner scheduled (`automation`
   *  names it). The job text is read from the approved manifest at delivery, never stored here. */
  fire?: string;
  /** A `schedule` item's condition output (kosullu-otomasyon C6): data the turn fences. */
  conditionData?: string;
  /** A `schedule` item that carries the once-told tidy note (onay-paneli D5): its lines, fixed
   *  when it was queued (what was marked told is what is said). */
  tidy?: string[];
  /** A `member` item: the kind of the member's item it mirrors (`answers` names that item). */
  of?: MemberItemOf;
  /** An OWN item (K1): its `sessionId` is the record's own session. Only on `question`,
   *  `permission` and `owner`; the answer goes through that session's own window. */
  own?: true;
  /** A `routine` item's routine (automation) slug and the fact on disk it stands for (K7). */
  routine?: string;
  fact?: string;
  /** A `routine` item has rung once (banner, Telegram): never again for the same fact. */
  shown?: true;
  /** What a surface may offer for this item (K3, G2): server-computed for a `permission` item or
   *  an `owner` item whose wait is a refusal, copied onto its `member` mirror. A surface draws
   *  exactly the sizes it lists, never more; absent = Allow once and Deny / Not needed only. */
  offer?: GrantOffer;
  /** A `permission` item's call: the tool and its CANONICAL input (grants `canonicalInput`), cut to
   *  MAX_REFUSAL_INPUT (= PERMISSION_FULL_CAP) with `whole` false when longer. The server copies it
   *  onto the item's `member` mirror, because a surface that answers a member's item in place must
   *  SHOW the call whole before it offers any Allow (consent matches display, G2). Absent on an
   *  older record: a surface then offers no Allow, only Open. */
  call?: { tool: string; input: string; whole: boolean };
  /** The owner already allowed this item at this size and it waits for the call to run (its chat
   *  is closed, say: "Allowed, runs when its chat is open"). A surface then shows that line and no
   *  Allow buttons, so a second tap cannot write a second grant. Only on what can be allowed (a
   *  permission, a refusal, or their `member` mirror, where the server copies it). */
  allowed?: GrantSize;
  /** An `owner` item of a crew child whose wait is a CARD (sahip-karti-yerinde K1): the record
   *  it stands for, so every surface draws the card from the record and every card action
   *  resolves it with no live chat (`ensureCardsFor`). Copied onto the item's `member` mirror.
   *  Server-written only; the spec inside is the child's (untrusted, drawn as data). */
  card?: OwnerCardHandle;
  /** Telegram's "Mac'e dönünce hatırlat" (K7): when the owner asked to be reminded. The next
   *  owner-at-Mac raises one notification naming the marked cards, then the mark clears. */
  remindAt?: number;
  /** Where the result of the owner's last action on this card is (K6/K7): the slot's one true
   *  line. Server-written. */
  delivery?: OwnerDeliveryState;
  /** An `owner-result` item (K6): one per owner action on a child's card. Its `sessionId` is the
   *  child's. A `parked` item names the open card in `wait`. */
  ownerResult?: OwnerResultFact;
  /** A `member-note` item (`super team tell`, owner 2026-11-19): the owner himself asked the member,
   *  in a turn of HIS conversation with it, to pass this on. Server-written. */
  ownerAsked?: true;
  /** A `member-note` about a request of main's to that member (`--for <item>`): that request's id.
   *  Never a `workOrigin`: the note sits in MAIN's own record, where `main:*` would read as a member's
   *  work for main and fold the turn away from the owner. Server-written. */
  forRequest?: string;
  /** A `request` the member's OWN chat in the Global team gave it (`super project`, owner 14 Dec:
   *  "global team'deki agent neden iş yapamıyor veya paslayamıyor"): the owner's ask, run here as
   *  this project's member; its `team done` goes back to that Global chat, never to main.
   *  Server-written. */
  global?: true;
  /** A `project-result` item in a global member's Global team record: the project that ran the
   *  job, its request there, and whether this is its result (`done`) or a note that it is still
   *  open. Server-written. */
  project?: { name: string; request: string; done: boolean };
  /** A `member-note` about a request of main's (`--for <item>`) whose team job answers an owner
   *  message: that message's ref, so the Super's text about it stands under it. Server-written. */
  origin?: string;
  /** A `progress` item's jobs (super-sessiz-kalmaz C3): each a child or a team job, with the ref
   *  its section opens with (its origin, else `owedRef(item.id)`). Server-written. */
  progress?: { jobs: ProgressJob[] };
  /** A `thread-job` item (Threads C5): the post ref (`<vault>:<author>:<postId>`), the hand-off id
   *  and its intent (job: work, then answer; fyi: note or learn it, answer one line). Server-written
   *  by the `say` route only; the post's text rides `text`, quoted as data. */
  thread?: { ref: string; handoff: string; intent: 'job' | 'fyi' };
  /** A `request` that comes from a post in Threads (`team ask --post`): that post's ref, the one
   *  link between the Super Agent's job and what the owner said under the post. */
  post?: string;
  /** A `migration` item's due agentTask ids (the installed CLI's list). Server-written. */
  migration?: string[];
}

/** One job a `progress` item names: a child (`child`) or a team job (`team`), never both. */
export interface ProgressJob { child?: string; team?: string; ref: string }
/** The longest list one progress item holds (a hidden bound on a record field, never a rule:
 *  the facts decide which jobs are due). */
export const MAX_PROGRESS_JOBS = 40;

// ─── Owner cards a child leaves, done where the owner is (sahip-karti-yerinde K1-K7; MIRRORED in
// dashboard/src/lib/superTypes.ts, pinned by tests/unit/owner-card-types.test.ts) ──────────────

/**
 * The card handle an owner item carries (K1). The RECORD stays under the posting session for
 * ever (cardRef = sha256(posting session, message uuid, fence index, spec)); the handle says how
 * to find it again with no live chat: the posting session, its vault, and the transcript the
 * card is in (`postingConversationId`, which a `/clear` rotation does not move). `childRecordId`
 * is the Super record that owns the child ('main' or `m:<member>`), `childId` the child that
 * posted it, `deliverTo` the child its result goes to (the posting child, then its successor).
 */
export interface OwnerCardHandle {
  cardRef: string;
  postingSession: string;
  vault: string;
  postingConversationId: string;
  /** The card's validated spec (src/lib/chat-view-spec.ts `parseViewBlock`, the chat's own parse
   *  and caps). Untrusted: it came from the child's assistant frame. */
  spec: CardSpec;
  childRecordId: string;
  childId: string;
  deliverTo: string;
}

/** A Super record id a receipt names: main's, or a member Super's (`m:<slug>`). */
export const OWNER_RECEIPT_RECORD_RE = /^(?:main|m:[a-z0-9][a-z0-9-]{0,79})$/;
/** A child id a receipt names (a session id or a roster id; never a dot, slash or colon). */
export const OWNER_RECEIPT_CHILD_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

/** What a wake of a not-live child did (K6 `wakeForOwnerCard`). `held:*` keeps the receipt held
 *  and is retried on the edge that clears it. */
export const OWNER_WAKE_OUTCOMES = ['woken', 'live', 'held:cap', 'held:no_window', 'held:phone', 'ended'] as const;
export type OwnerWakeOutcome = typeof OWNER_WAKE_OUTCOMES[number];

/** What `deliverOwnerReceipt` did: `delivered` (written into the live child), `nothing` (no
 *  verified entry to send), `held` (no deliverer could act; kept), or the wake's outcome. */
export type OwnerDeliverOutcome = 'delivered' | 'nothing' | 'held' | OwnerWakeOutcome;

/** The slot's one true line for a card's result (K7): running (he pressed ▶ Run, the result
 *  goes to the child at the exit: run-bildirim-hemen), finished (its run ended and its result
 *  had no line yet: a held send, a restart), sent, waking a paused child, held (and
 *  why), or the child was ended and the Super has it. */
// `allowed` / `not_needed`: a run card settled by his answer to the refusal of the same command
// (run-kart-altta): Allow let the child run it itself; Not needed declined it.
export const OWNER_DELIVERY_STATES = ['running', 'finished', 'sent', 'waking', 'held:cap', 'held:no_window', 'held:phone', 'ended', 'allowed', 'not_needed'] as const;
export type OwnerDeliveryState = typeof OWNER_DELIVERY_STATES[number];

/** An `owner-result` event's fact (K6): one per owner action. `text` is the receipt's KEPT form
 *  (no typed secret), then `redactSecrets`; absent tail when the owner withheld the output.
 *  `outcome` is the run's exit code (null: ended without one) or `submitted`. */
export interface OwnerResultFact {
  card: OwnerCardKind;
  cardRef: string;
  outcome: number | null | 'submitted';
  text: string;
}

/** One held receipt on disk (K6), `~/.dreamcontext/cards/receipts/<record>__<child>.json`. One
 *  entry per ACTION: `id` is the runId for a run, a fresh submit id for a secret or a checklist.
 *  `text` is the KEPT form. `pending`: a run's cut-off placeholder, held at its start. `mac`:
 *  HMAC-SHA256 under this boot's in-memory key; an entry that does not verify proves nothing. */
export interface OwnerReceiptEntry {
  id: string;
  cardRef: string;
  kind: OwnerCardKind;
  text: string;
  at: number;
  pending?: true;
  mac: string;
}

/**
 * A held receipt as a surface may draw it (K6/K7), never with its MAC:
 *  - `held`: proven in this boot, waiting for its child;
 *  - `running`: a run's placeholder while the run lives in this boot;
 *  - `kept`: does not verify (from before a restart, or written by hand): drawn read-only as
 *    plain text, "Kept from before a restart; not checked", with its time;
 *  - `cut_off`: an unverified run placeholder: "The run was cut off by a restart" only.
 */
export const OWNER_RECEIPT_VIEW_STATES = ['held', 'running', 'kept', 'cut_off'] as const;
export type OwnerReceiptViewState = typeof OWNER_RECEIPT_VIEW_STATES[number];
export interface OwnerReceiptView {
  id: string;
  cardRef: string;
  kind: OwnerCardKind;
  at: number;
  state: OwnerReceiptViewState;
  text: string;
}

/** The card actions a desktop ws ticket can carry (K4): every card-mode upgrade of
 *  `/api/agent/terminal`. */
export const CARD_TICKET_ACTIONS = ['start', 'attach', 'rerun'] as const;
export type CardTicketAction = typeof CARD_TICKET_ACTIONS[number];
/** How long a ticket lives, single use. */
export const CARD_TICKET_TTL_MS = 30_000;
/** `POST /api/agent/card-ticket` (owner page only): `shown` is the command the surface DREW. */
export interface CardTicketMintRequest { session: string; card: string; action: CardTicketAction; shown: string }
export interface CardTicketMintResponse { ticket: string; expiresAt: number }
/** Why a ticket was refused (never told apart to a caller beyond a 403; kept for logs and tests). */
export const CARD_TICKET_REFUSALS = ['missing', 'unknown', 'spent', 'expired', 'wrong_project', 'wrong_card', 'wrong_action', 'shown_mismatch'] as const;
export type CardTicketRefusal = typeof CARD_TICKET_REFUSALS[number];

/** The kind sentence Telegram sends with a child's card (K7): a run card says what ▶ Çalıştır
 *  does (run-kart-telefon K1); the others say plainly they are a Mac step. */
export const OWNER_CARD_TELEGRAM_LINE = both<Record<OwnerCardKind, string>>({
  tr: {
    run: "▶ Çalıştır'a basarsan komut işin klasöründe çalışır, sonucu işe gider. Şifre isterse telefon linkinden girersin; tarayıcı açarsa giriş Mac'te yapılır.",
    secret: "Şifre Telegram'a yazılmaz; Mac'te girilir.",
    checklist: "Mac'te yapılır.",
    mcp: "Mac'te yapılır.",
  },
  en: {
    run: "If you press ▶ Run, the command runs in the job's folder and the result goes to the job. If it asks for a password, you enter it from the phone link; if it opens a browser, you sign in on the Mac.",
    secret: 'A password is not written on Telegram; it is entered on the Mac.',
    checklist: 'Done on the Mac.',
    mcp: 'Done on the Mac.',
  },
});
/** A child's run card Telegram cannot offer Run for (a hidden character, a secret the redactor
 *  would rewrite, too long for the message, or a folder not proven): the Mac runs it. */
export const OWNER_CARD_TELEGRAM_RUN_MAC_LINE = both({
  tr: "Bu komut burada olduğu gibi gösterilemiyor; Mac'te çalıştır.",
  en: "This command can't be shown here as it is; run it on the Mac.",
});

/**
 * Re-validate a stored card handle (the record store's sanitizer calls this for `card` on an
 * `owner` item and its `member` mirror): every id of its fixed shape, and the spec parsed again
 * with the chat's own rules (`parseViewBlock`), so a hand-edited record cannot widen a card.
 * Undefined when anything is off.
 */
export function cleanOwnerCardHandle(v: unknown): OwnerCardHandle | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const o = v as Record<string, unknown>;
  const str = (x: unknown, re: RegExp): string | null => (typeof x === 'string' && re.test(x) ? x : null);
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const cardRef = str(o.cardRef, /^[0-9a-f]{32}$/);
  const postingSession = str(o.postingSession, UUID);
  const vault = typeof o.vault === 'string' && o.vault.length > 0 && o.vault.length <= 200 && !/[\r\n]/.test(o.vault) ? o.vault : null;
  const postingConversationId = str(o.postingConversationId, /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/);
  const childRecordId = str(o.childRecordId, OWNER_RECEIPT_RECORD_RE);
  const childId = str(o.childId, OWNER_RECEIPT_CHILD_RE);
  const deliverTo = str(o.deliverTo, OWNER_RECEIPT_CHILD_RE);
  if (!cardRef || !postingSession || !vault || !postingConversationId || !childRecordId || !childId || !deliverTo) return undefined;
  let spec: CardSpec | null = null;
  try {
    const { view } = parseViewBlock(JSON.stringify(o.spec));
    if (view && (view.type === 'run' || view.type === 'secret' || view.type === 'checklist' || view.type === 'mcp')) spec = view;
  } catch { spec = null; }
  if (!spec) return undefined;
  return { cardRef, postingSession, vault, postingConversationId, spec, childRecordId, childId, deliverTo };
}

/** Re-validate a stored `owner-result` fact (the store's sanitizer). */
export function cleanOwnerResultFact(v: unknown): OwnerResultFact | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const o = v as Record<string, unknown>;
  const card = o.card;
  if (card !== 'run' && card !== 'secret' && card !== 'checklist' && card !== 'mcp') return undefined;
  if (typeof o.cardRef !== 'string' || !/^[0-9a-f]{32}$/.test(o.cardRef)) return undefined;
  const outcome = o.outcome === 'submitted' || o.outcome === null || (typeof o.outcome === 'number' && Number.isInteger(o.outcome)) ? (o.outcome as number | null | 'submitted') : undefined;
  if (outcome === undefined || typeof o.text !== 'string') return undefined;
  return { card, cardRef: o.cardRef, outcome, text: o.text.slice(0, MAX_OWNER_RESULT_TEXT) };
}
/** The most of a receipt's kept form an `owner-result` fact keeps (a run report is ~6 KB). */
export const MAX_OWNER_RESULT_TEXT = 8000;

/** A refused tool call the owner may allow (K2), as the registry read it from the stream. The
 *  input is the CANONICAL input (grants `canonicalInput`), cut to PERMISSION_FULL_CAP: `whole`
 *  false means it was cut, and no surface may offer a grant for it (consent matches display). */
export const REFUSAL_SOURCES = ['classifier', 'rule', 'mode', 'bridge', 'safety', 'unknown'] as const;
export type RefusalSource = typeof REFUSAL_SOURCES[number];
export interface RefusalFact {
  tool: string;
  input: string;
  whole: boolean;
  source: RefusalSource;
  /** The classifier's category, when the classifier refused it. */
  category?: string;
  /** The stream's own message, capped (MAX_REFUSAL_REASON). */
  reason?: string;
  /** The pinned script's sha256: filled by the server (W5), never by the registry. */
  scriptSha?: string;
  /** The interpreter the session's own PATH resolved when the refusal was born (server-filled):
   *  the grant is built from it later, so a session no longer running, or a server whose PATH
   *  finds another binary, still pins what the session's hook will find. */
  interpreter?: { name: string; path: string };
  /** The folder the session worked in when the refusal was born (server-filled, the server's own
   *  record of the session's checkout): a relative script is resolved there, as its hook does. */
  cwd?: string;
}
export const MAX_REFUSAL_REASON = 300;
/** The words Claude Code's own refusal opens with when one of its built-in safety checks stopped a
 *  call (2.1.325: a removal it cannot resolve, `circuitBreaker: dangerousRemoval`). Only a person at
 *  its own prompt may pass such a check; a PreToolUse allow (every grant) cannot. */
export const SAFETY_CHECK_RE = /built-in Claude Code safety check/i;
/** The words of Claude Code's auto-mode refusal that is NOT a judgment: its classifier gave no
 *  verdict (a hook changed the input after the review, the classifier was unreachable). The model
 *  already has the refusal and a plain retry is the way on: nothing for the owner to allow. */
export const NO_VERDICT_RE = /^\s*(?:Error:\s*)?The server-side auto mode classifier gave no verdict for /;
/** A refusal no grant can lift: born `safety`, or born before that source existed (`unknown`) with
 *  Claude Code's own safety-check words in its reason. */
export function isSafetyRefusal(r: Pick<RefusalFact, 'source' | 'reason'> | null | undefined): boolean {
  return !!r && (r.source === 'safety' || (typeof r.reason === 'string' && SAFETY_CHECK_RE.test(r.reason)));
}
/** What the owner reads on such a card, in place of a size to allow. */
export const SAFETY_REWRITE_REASON = "Claude Code's own safety check stopped it, and no Allow can lift that check. Ask the agent to rewrite it safely.";
/** The most of a refused input a record keeps: the registry's PERMISSION_FULL_CAP (the same
 *  number, pinned equal in a test; the record cannot import the registry). */
export const MAX_REFUSAL_INPUT = 16_000;
/** A classifier category or a tool name as a record keeps it. */
export const REFUSAL_WORD_RE = /^[A-Za-z0-9_.:/-]{1,120}$/;
/** A `routine` item's fact id (automations/needs.ts `RoutineNeed.fact`): a stable id of a fact on
 *  disk (a run id, a question id, a post id), never free text. */
export const ROUTINE_FACT_RE = /^[A-Za-z0-9_.:@-]{1,200}$/;

// ─── Owner answers and grants on the wire (uye-bildirim K3-K5; MIRRORED in
// dashboard/src/lib/superTypes.ts) ─────────────────────────────────────────────────────────

/** How far an Allow reaches: this call once, this job (the asking session), this member. */
export const GRANT_SIZES = ['once', 'job', 'member'] as const;
export type GrantSize = typeof GRANT_SIZES[number];

/** The owner's answer to one item, whatever surface it came from (K5 `answerOwnerItem`). */
export type OwnerAnswer =
  | { kind: 'question'; answers: Record<string, string> }
  | { kind: 'permission'; behavior: 'allow' | 'deny'; size?: GrantSize }
  | { kind: 'refusal'; action: 'allow' | 'not_needed' | 'rewrite'; size?: GrantSize }
  | { kind: 'ask'; text: string }
  | { kind: 'dismiss' };

export const OWNER_ANSWER_VIAS = ['bar', 'chat', 'member-chat', 'phone', 'telegram'] as const;
export type OwnerAnswerVia = typeof OWNER_ANSWER_VIAS[number];

/** `record`: 'main' or a member slug. The server builds any grant from the STORED item, never
 *  from text in this request (G2). */
export interface OwnerAnswerRequest {
  record: string; item: string; answer: OwnerAnswer; via: OwnerAnswerVia;
  /** An Allow carries the call the surface DREW (its tool and input as shown), or `shownKey`, the
   *  `shownKeyOf` of it (Telegram keeps the key of what its card showed). The server allows only
   *  when it equals what it would allow now: the record is agent-writable, so a call rewritten
   *  between his look and his tap is refused as `changed`, never allowed unseen (G2). */
  shown?: { tool: string; input: string };
  shownKey?: string;
}

export type OwnerAnswerResult =
  | { ok: true; outcome: 'answered' | 'allowed' | 'allowed_waiting' | 'rewrite_asked' | 'dismissed' }
  | { ok: false; error: 'already_answered' | 'not_found' | 'owner_page_only' | 'not_offered' | 'no_window' | 'invalid' | 'changed'; message: string };

/** What a surface may offer for one item (computed by the server, drawn by the window). */
export interface GrantOffer {
  sizes: GrantSize[]; onceOnlyReason?: string; notChecked?: string; rule?: string;
  /** A built-in Claude Code safety check refused it (source `safety`): no grant can lift it, so no
   *  Allow is offered; the card offers "Ask it to rewrite" (refusal action `rewrite`) instead. */
  rewrite?: true;
}

/** One saved "always allowed" rule in a member profile's Permissions list (`rule` redacted). */
export interface PermissionRuleView { id: string; member: string; form: 'script'; rule: string; createdAt: number }

/** The member items a `member` mirror stands for: everything the owner answers in a member's record. */
export const MEMBER_ITEM_OF = ['ask', 'question', 'permission', 'owner', 'approval'] as const;
export type MemberItemOf = typeof MEMBER_ITEM_OF[number];

/**
 * Which super a record, a token or a verb belongs to (plan-r10 1): the project's own Super Agent
 * (`main`, its record unchanged on disk) or an AI Team member's Super (`m:<member slug>`, its record
 * under `state/.super/members/`). Absent anywhere = `main`, so every older caller is main's.
 * The parser is `parseSuperId` (store.ts: the member slug is the agent slug charset).
 */
export type SuperId = 'main' | `m:${string}`;
export const MEMBER_SUPER_PREFIX = 'm:';

/**
 * Whose work a member Super's turn, child or question is (owner `wnfvtj`): the owner's (he typed on
 * the member's stage), a routine's (a scheduled automation of the member), or main Super's (a
 * `request` item, `main:<itemId>`). `main:*` work is between the member and main only.
 */
export type SuperWorkOrigin = 'owner' | 'routine' | `main:${string}`;
/** Whose job main's child reports to (`SuperChild.reportTo`): the member, its request item (in the
 *  member's queue) and main's team job of it. */
export interface ChildReportTo { member: string; request: string; team: string; at: number }
/** `main:` takes any queue item id (QUEUE_ID_RE's shape): a stricter pattern would let the sanitizer
 *  drop a real main origin, and an item with no origin is the OWNER's (it would be announced). */
export const WORK_ORIGIN_RE = /^(owner|routine|main:[a-z0-9-]{1,40})$/;
export function parseWorkOrigin(raw: unknown): SuperWorkOrigin | null {
  return typeof raw === 'string' && WORK_ORIGIN_RE.test(raw) ? raw as SuperWorkOrigin : null;
}

/** The vault-wide ceiling: every super record's live children together (a safety bound). A
 *  member has no cap of its own (owner 2026-12-25: no count caps). */
export const MAX_VAULT_LIVE_CHILDREN = 15;
/** Open `request` items one member's queue may hold (`team ask` answers 429 `member_queue_full`). */
export const MAX_OPEN_REQUESTS = 20;
/** The longest `request` text / `reply` text / `result` a record keeps. */
export const MAX_REQUEST_TEXT = 16_000;
export const MAX_REQUEST_RESULT = 4_000;
/** A `thread-job`'s quoted post: the owner's own words in it go whole (a long voice note). */
export const MAX_THREAD_JOB_TEXT = MAX_REQUEST_TEXT + OWNER_TEXT_MAX_CHARS;

/**
 * One member as `GET /api/agent/sessions?summary=1` lists it (plan-r10 1, 1f; Wave 3 reads it):
 * derived on the server from the member's record, counting only `owner` and `routine` work.
 * `superOnly`: it works only for main Super right now (the Ekip list's "Super için" tag, no count).
 */
export interface SuperMemberSummary {
  slug: string;
  /** A global member (`~/.dreamcontext/agents/`), Super in this project. */
  global: boolean;
  /** The member's `call.enabled`. */
  enabled: boolean;
  /** Owner- or routine-origin jobs running now. */
  ownerWorking: number;
  /** An owner-facing question is open. */
  asking: boolean;
  /** Its one approval card waits (a synced or widening change). */
  approval: boolean;
  /** Owner-origin turns he has not read. */
  unread: number;
  superOnly: boolean;
  /** Its newest activity (epoch ms), 0 = never. */
  lastAt: number;
  /** Its `request` and `reply` queue items still `pending` (waiting for its Super to be attached):
   *  the window spawns a cold member's Super when this is above 0 and no live chat holds it
   *  (plan-r10 1 "Spawning a cold member"). Never an owner-facing count. */
  pending: number;
  /** The Team list row's line (ekip-penceresi-v2 C8): an open owner-facing question's first line,
   *  else its newest reply's last line in this place. Absent = none known. */
  lastLine?: string;
  /** Its routines' newest finished run, sent to the phone only when it has no `lastLine`: the row
   *  of a member he never talked to says that its routine ran. */
  lastRun?: { at: number; ok: boolean };
  /** Its Super conversation (the record's `session`), absent before it was ever born. The phone
   *  opens the member's chat on it at once (its history loads while the member is woken) and
   *  never lists a tab holding it as one of the owner's chats. */
  session?: string;
}

/** The cards a question can point at to be read: what carries information, never a picture
 *  set (that is a picture question's own presentation), a chat, a browser or the agenda. */
export const READ_KINDS = ['web', 'knowledge', 'task', 'insight', 'whiteboard', 'board', 'pdf'] as const;
export function isReadKind(kind: ContainerKind): boolean {
  return (READ_KINDS as readonly string[]).includes(kind);
}
/** At most this many report cards a question points at. */
export const MAX_ASK_READS = 3;

/**
 * A job the super gave one of the project's AI Team members (`super team ask`): it went into the
 * member's OWN thread through the AI Team's say path, so the member's model, approval and queue
 * rule it. The record names where it landed; its status and last line are read from that thread
 * (`lib/super/team.ts`), never stored.
 */
export interface SuperTeamJob {
  /** `team-…`, also its card's id. */
  id: string;
  /** The member's agent slug (the say target). */
  member: string;
  /** The thread run it landed in: a fresh run, or the member's live run when it was busy. */
  runId: string;
  /** Its own entry in that run (the ask), when the say path named it. */
  entryId?: string;
  /** The say path's job: a fresh `run`, or a `reply` resuming the member's session (a busy
   *  member's queue, or a scheduled member's last conversation). Its id answers while the job is
   *  in memory; the thread answers after that. */
  jobKind: 'run' | 'reply';
  jobId?: string;
  /** The member was busy: the job waits in its own queue behind the run in flight. */
  queued: boolean;
  brief: string;
  startedAt: number;
  /** A reply job's own ending, recorded when the say path's job settles: the member's thread
   *  cannot tell a queued reply's ending from the busy turn's it waited behind. */
  outcome?: 'done' | 'failed';
  /** When that reply got the member's lock and when it settled (ms): its last line is the
   *  member's posts between the two. */
  deliveredAt?: number;
  endedAt?: number;
  /** The owner asked for it through the super, in his own turn: its result goes to him. */
  awaited?: true;
  /** The owner message it answers (`msgRef`): every awaited=owner event of it says `origin=<ref>`. */
  origin?: string;
  /** Given in a turn that worked for somebody else (`SuperChild.others`). */
  others?: true;
  /** Where the owner wants its result (`team ask --target`, where.ts K1): a done short of it opens a step debt. */
  target?: WhereTarget;
  /** The Threads post it comes from (`team ask --post`): its ref. */
  post?: string;
  /** The task it works for (`team ask --task`): its decision ledger rode the brief (K3). */
  task?: string;
  /** The model and effort this job runs on: its own (`team ask --model/--effort`), else the
   *  member's settings at the time. Recorded, never written to the member. */
  model?: string;
  effort?: string;
  /** A light job (`team ask --light`): read-only tools, no start-up reading. */
  light?: true;
  /** The last event its ending already put on the queue: the same one is never queued twice. */
  told?: TeamJobEvent;
  /** With `told: 'question'`: which of its run's questions that was (each one is its own event). */
  toldQuestion?: string;
  /** Its ending (done or stuck) is still owed to the super: watched until it comes, from the
   *  record after a restart. Set when the job is given, cleared by its done or stuck. */
  open?: true;
  /** A stuck its watch concluded itself: the member left the AI Team, or its turn was lost with
   *  the server (no record of an ending, nothing running it); or the Super Agent cancelled it
   *  (`super team cancel`). Final: nothing about the job is told again. */
  concluded?: TeamJobConclusion;
  /** The one-line notes about a request job already told to the super (`noteRequestToMain`: quiet
   *  for 30 minutes, never started, the member off or unapproved). On the record, so a restart
   *  never tells the same note again (Acme 2026-11-21: one "has not closed" line per restart). */
  saidNotes?: TeamSaidNote[];
  /** The newest post of this job's run the super was given (on the chain's first job): every post
   *  reaches it once, whichever event carries it. */
  toldPost?: string;
  /** When its done or stuck was told: a late post is still watched for `TEAM_TRAIL_MS`. */
  toldEndAt?: number;
  /** W3 C15: its `done` asked the owner to rate its run; no later job of that run asks again. */
  rateAsked?: true;
  /** A follow-up on this job's own conversation: the job it continues (the chain's root). It has
   *  no card of its own: the member's one card shows the chain. */
  followUpOf?: string;
  /** Who wrote the follow-up: `super` when the Super Agent asked the same member again
   *  (`team ask` continuing its conversation, plan-r10 1b). Absent = the owner wrote it. */
  by?: 'super';
  /** A job given to the member's OWN Super (plan-r10 1, Wave 2): the `request` item's id in the
   *  member's record. Its card and status read that record; no thread holds it. */
  request?: string;
  /** When the sweep first read it `running` (epoch ms): the progress clock's start
   *  (super-sessiz-kalmaz C4). Kept across `asking`; cleared on `queued`, `done` or `failed`. */
  liveSince?: number;
  /** When the Super last told the owner about it, and when a written `progress` delivery last
   *  named it (epoch ms), as on a child. */
  toldAt?: number;
  progressAt?: number;
}

/** What a team job's ending tells the super: it finished, failed, or its run stopped to ask the owner. */
export type TeamJobEvent = 'done' | 'stuck' | 'question';
/** Why a team job's watch concluded it stuck (`SuperTeamJob.concluded`). */
export type TeamJobConclusion = 'gone' | 'lost' | 'cancelled';
export const TEAM_JOB_CONCLUSIONS: readonly TeamJobConclusion[] = ['gone', 'lost', 'cancelled'];
/** A request job's one-time notes (`SuperTeamJob.saidNotes`). */
export type TeamSaidNote = 'stale' | 'unstarted' | 'off' | 'unapproved';
export const TEAM_SAID_NOTES: readonly TeamSaidNote[] = ['stale', 'unstarted', 'off', 'unapproved'];

/** What a team job's card and `super state` say, read from the member's thread. */
export const TEAM_JOB_STATUSES = ['queued', 'running', 'asking', 'done', 'failed'] as const;
export type TeamJobStatus = typeof TEAM_JOB_STATUSES[number];

/** Team jobs the record keeps (newest first). */
export const MAX_TEAM_JOBS = 30;

/**
 * The record's team list, newest first, cut to MAX_TEAM_JOBS (plan-r10 1b): over the cap the
 * OLDEST follow-ups go first, then the oldest roots; a member's CURRENT root (its newest job with
 * no `followUpOf`, the one its card shows) is never dropped. Pure; `team` sorted newest first.
 */
export function trimTeamJobs(team: SuperTeamJob[], max: number = MAX_TEAM_JOBS): SuperTeamJob[] {
  if (team.length <= max) return team;
  const current = new Set<string>();
  const seen = new Set<string>();
  for (const j of team) {
    // A job whose request in a member's Super is still open is never cut: its `team done` must
    // find it (plan-r10 1), or main never hears the result.
    if (j.request && j.open) current.add(j.id);
    if (j.followUpOf || seen.has(j.member)) continue;
    seen.add(j.member);
    current.add(j.id);
  }
  const drop = new Set<string>();
  let over = team.length - max;
  // Oldest first: follow-ups, then roots that are no longer a member's current one.
  for (const pass of [(j: SuperTeamJob) => !!j.followUpOf && !current.has(j.id), (j: SuperTeamJob) => !j.followUpOf && !current.has(j.id)]) {
    for (let i = team.length - 1; i >= 0 && over > 0; i--) {
      const j = team[i];
      if (drop.has(j.id) || !pass(j)) continue;
      drop.add(j.id);
      over--;
    }
  }
  return team.filter((j) => !drop.has(j.id));
}
export const TEAM_JOB_ID_RE = /^team-[a-z0-9-]{1,35}$/;

/**
 * A job the super agent keeps for later (`super pool add`, or a `delegate` refused at the cap):
 * the list's "Havuz". `worktree` here is the REPO to make a worktree in, as `delegate --worktree`
 * takes it; `startedIn`/`startedBranch` name the worktree a `delegate --from` that the window did
 * not confirm may have opened (`maybeStarted`).
 */
/**
 * C11 (plan iyilesme-360): what a job was accepted with, resolved once at acceptance (`delegate`,
 * `pool add`, the capacity keep) and carried by its pool row and its child: the owner message it
 * answers and the pictures that ride with it (C8, D8). `policy` (C10) is written by the model and
 * effort check. A row or child without it (made before this build) starts as today.
 */
export interface JobContext {
  origin?: { ref: string; at: number; words: string };
  /** Absolute paths under the project's `tmp/agent-drops/`, at most 8. */
  pictures: string[];
  policy?: JobPolicy;
}
/** C10: the settings the job is allowed to run with and what allowed them. */
export interface JobPolicy {
  model: string;
  effort: string;
  risk?: JobRisk;
  allowedBy: 'flags' | 'risk' | 'full' | 'words';
  /** His words that allowed a setting (newest last, at most 4). */
  grants: Array<{ ref: string; words: string; at: number }>;
}
export const JOB_RISKS = ['security', 'money', 'migration', 'contract'] as const;
export type JobRisk = typeof JOB_RISKS[number];

export interface SuperPoolItem {
  /** Where the owner wants its result, and the step debt it carries out (K1, K2). */
  target?: WhereTarget;
  step?: string;
  id: string;
  title: string;
  prompt: string;
  /** sha1 of the prompt: the same job is pooled once. */
  hash: string;
  note?: string;
  task?: string;
  mode?: string;
  model?: string;
  effort?: string;
  worktree?: string;
  slug?: string;
  base?: string;
  mcp?: string[];
  /** The child runs on this tool (Track T W4). Absent = Claude. */
  tool?: SuperChildTool;
  /** `delegate --fast|--full`: written into the worktree when the job starts (lane-intent.ts). */
  laneIntent?: 'fast' | 'full';
  /** `delegate --job sleep`: kept with the job so a pool start still marks the child. */
  sleep?: true;
  /** The push, PR or deploy his own message named, checked when the job was kept (outward.ts):
   *  it starts with the job, however late, never re-read from the owed ledger. */
  outward?: OutwardGrant;
  /** Kept in a turn that worked for somebody else: its child starts so (`SuperChild.others`). */
  others?: true;
  /** C11: what the job was accepted with; a reused row (same prompt) takes the new one's. */
  context?: JobContext;
  /** Kept because `delegate` hit the cap. */
  held?: boolean;
  /** Its member was woken to start it (a `pool` event); cleared when the cap holds it again. */
  woken?: boolean;
  /** That wake started nothing because it failed: its member may be woken again from here. */
  wakeAfter?: number;
  /** A member Super's job kept at its cap: whose work it does (as its child's `workOrigin`), so
   *  the card of the request it serves shows it waiting. */
  workOrigin?: SuperWorkOrigin;
  /** A migration child's job kept at the cap (`delegate --migration`): its due task ids, carried
   *  onto the child by `delegate --from`. Server-written; `super pool add` never sets it. */
  migration?: string[];
  /** A `delegate --from` went unconfirmed: the child may be running. */
  maybeStarted?: boolean;
  startedIn?: string;
  startedBranch?: string;
  createdAt: number;
}

/** The pause before a member is woken again for a job whose wake or late start failed. */
export const POOL_WAKE_RETRY_MS = 15 * 60_000;
/** A wake that failed is not spent: the job may wake its member again after the pause. */
export function poolWakeFailed(p: SuperPoolItem, now = Date.now()): void {
  if (!p.woken) return;
  delete p.woken;
  p.wakeAfter = now + POOL_WAKE_RETRY_MS;
}

/** The note a child's next OWNER message carries (D17). */
export const SUPER_NOTES = ['handover', 'takeback'] as const;
export type SuperNote = typeof SUPER_NOTES[number];

export interface SuperState {
  v: typeof SUPER_STATE_VERSION;
  /** The vault's one super session (pin id), minted by the first hand-over and resumed after. */
  session: string | null;
  /** Handed over right now. */
  enabled: boolean;
  /** Children the record no longer holds, still the Super's: a chat window never shows them. */
  formerChildren?: string[];
  /** Children alive when the owner turned the Super Agent off: his chats from then on, whatever
   *  happens to their process (parked, taken over by a phone). Cleared by the next hand-over. */
  released?: string[];
  /** The `formerChildren` that were the owner's adopted chats: a phone's History still lists them. */
  formerAdopted?: string[];
  containers: SuperContainer[];
  /** Cards drawn together as one tile (2026-10-20). Absent in an older record = none. */
  groups: SuperGroup[];
  view: SuperView;
  children: Record<string, SuperChild>;
  queue: SuperQueueItem[];
  notes: Record<string, SuperNote>;
  /** The cut-return card asked per topic (`super returns ask`, D16): one entry per topic. The same
   *  `key` answered is never asked again. */
  returnsAsked?: Record<string, ReturnsAsked>;
  /** The owner's absence, for the return recap (D13). */
  away: { since: number | null; events: number };
  /** Automatic cards the owner closed, not reopened automatically for a while (G5). */
  dismissed: SuperDismissed[];
  /** Jobs kept for later (plan r4 D9). Absent in an older record = none. */
  pool: SuperPoolItem[];
  /** Batch ids of event turns in which the super agent asked the owner something (`queue ask`,
   *  `super ask`): those turns render in full. A ring of MAX_OWNER_BATCHES, never mutated after. */
  ownerBatches: string[];
  /** Jobs given to AI Team members (`super team ask`), newest first. Absent in an older record = none. */
  team: SuperTeamJob[];
  /** What piled up while the owner had a question open (`SuperHeldEvent`): told to the super agent
   *  with his answer, never dropped silently. Absent = none. */
  held?: SuperHeldEvent[];
  /** The owner's agenda: the super agent's own notepad (`super note`), oldest first. Absent = empty. */
  pad?: SuperPadItem[];
  /** The last pad id handed out (`n<padSeq>`): ids are never reused, so a stale id names nothing. */
  padSeq?: number;
  /** The language the owner writes to this Super in, decided by the server from his messages
   *  (owner-language.ts) and named in every turn. Absent: not known yet. */
  ownerLanguage?: OwnerLanguage;
  /** A member record's one-time close of questions an older version left open after his message
   *  (`movedPastAsks`, 2026-11-15) ran: never again (a later debt may be a Telegram run report). */
  movedPastDone?: true;
  /** Picture questions' cards (ask-show.ts), at most MAX_ASK_SHOWS (the presented one never dropped). Absent = none. */
  askShows?: AskShow[];
  /** The stage's presentation queue (`PresentQueue`). Absent = never used. */
  presentQueue?: PresentQueue;
  /** A member Super's record (`state/.super/members/<slug>.json`): its member slug. Absent = main. */
  member?: string;
  /** Batch ids of a member Super's turns that were main Super's work (`main:*`): the owner's unread
   *  skips them. A ring of MAX_MAIN_BATCHES beside `ownerBatches`. Absent = none. */
  mainBatches?: string[];
  /** Batch ids of event turns whose verdict raised the owner's unread count (notice.ts, plan
   *  okunmadi-sayisi C4): the Mac's unread line counts an event turn only when it is here. A ring
   *  of MAX_COUNT_BATCHES. Absent = none. */
  countBatches?: string[];
  /** What the Super still owes the owner (owed.ts): every open debt, the newest MAX_OWED_CLOSED
   *  closed ones. Absent = none. */
  owed?: SuperOwed[];
  /** The channel requests written into this Super (`SuperRoomRef`). Absent until the first. */
  roomRefs?: SuperRoomRef[];
  /** The last debt number handed out (`o<owedSeq>`, its `seq`): monotonic. */
  owedSeq?: number;
  /** When this record started keeping debts (the first write after the upgrade): an item older
   *  than this is never owed. Absent = now. */
  owedSince?: number;
  /** What the owner did by hand since his last message (owner-marks.ts). Never in the Super's
   *  own `super state` view: it hears them only in the fenced block. Absent = none. */
  ownerMarks?: OwnerMark[];
  /** The last owner mark number handed out. */
  ownerMarkSeq?: number;
  /** Rows the owner put off until a time (later.ts, task bekleyen-sonra): one entry per row key.
   *  Only the main record keeps any (sanitize drops a member record's). Absent = none. */
  later?: SuperLaterEntry[];
}

/** One AI Team job on the owner's Today (team.ts `teamTodayRows`): live, or ended today. */
export interface TeamTodayRow {
  /** The job id (the chain's newest open job when one continues it). */
  id: string;
  status: TeamJobStatus;
  lastLine: string;
  member: string;
  brief: string;
  startedAt: number;
  /** When it ended (ms): set on a `done`/`failed` row. */
  endedAt?: number;
  /** The member's one stage card (`memberTeamCardId`): pressing the row opens its conversation. */
  card: string;
}

/** One row the owner put in "Later" (later.ts): its row key and when it comes back (ms). */
export interface SuperLaterEntry {
  /** The row's key: `q:<item id>`, a pad row `n:n<id>`, an owner-wait `o:<id>`: only rows this
   *  record holds, so an entry lives exactly as long as its row is open (store.ts sanitizeLater;
   *  end review r1: an approval's `agent:<slug>` key is reused by the member's next request, and an
   *  inbox row closes outside the record). */
  key: string;
  /** When it comes back (ms). */
  until: number;
  /** When he put it off (ms). */
  at: number;
}

/** The keys a Later entry may hold (the Mac rows' own keys, record rows only). */
export const LATER_KEY_RE = /^(n:n[1-9][0-9]{0,5}|q:[A-Za-z0-9_-]{1,64}|o:[A-Za-z0-9_-]{1,64})$/;
/** The longest a row may be put off: 8 days (Next week Mon 09:00 from a Sunday evening fits). */
export const LATER_MAX_MS = 8 * 24 * 60 * 60 * 1000;
/** Storage guard on the list (never a cap on what he may put off in practice). */
export const LATER_MAX_ENTRIES = 200;

/**
 * One thing the Super owes the owner (task super-hicbir-konuyu-kacirmaz): his message (`msg`), or
 * a result he waits on or an outward action of a child (`result`). Opened by the server from
 * facts only, closed only by evidence: a line-start `<!-- re:<ref> -->` section in a Super text
 * (`mark`), his own drop (`owner`), or his take-back (`takeback`).
 */
export interface SuperOwed {
  /** `o<seq>`. */
  id: string;
  /** `step` (K2): a job finished short of the place the owner wants it (`target`): the last
   *  step (publish, merge, deploy, look on the phone) is owed. No section of the Super closes it;
   *  only the step really done, his answer on the card linked to it (`card`), or his drop. */
  kind: 'msg' | 'result' | 'step' | 'room';
  /** A `room` debt (kanal-sonuc-borcu): a job a channel request started finished, and the channel has
   *  not heard it. Its request (`super room say <request>`), the channel, and a hash of the result
   *  told (the same result again owes nothing). Closed only by a `room say` that went through after
   *  it opened (`done`), his drop, his take-back, or a request nobody can write to any more (`gone`). */
  request?: string;
  room?: string;
  result?: string;
  /** A `room` debt of the request itself (slack-cevapsiz): a person's request reached the Super and
   *  no `room say` has answered it yet. Closed as any `room` debt. */
  asked?: true;
  /** A `step` debt: where he wants it, where it stands, and what nobody looked at. */
  target?: WhereTarget;
  where?: WhereAt;
  unchecked?: string;
  /** A `step` debt: the Super's card that asks him for that step (`super ask --step <id>`). */
  card?: string;
  /** The reference a section closes it with (`msgRef`, the child's origin, or a synthetic one). */
  ref: string;
  /** A multi-part message's part refs: a section under any of them closes it too. */
  parts?: string[];
  /** A `msg` somebody else wrote (a channel request; never the owner's word for an outward step), or
   *  a debt of a job that is somebody else's: the turn that takes it up is theirs. */
  others?: true;
  /** Its number (`owedSeq` when opened): a turn end decides only debts at or under its ceiling. */
  seq: number;
  at: number;
  /** A result's queue item, child, team job. */
  item?: string;
  child?: string;
  team?: string;
  /** What it is about (his words, or the job's line): server-cut, always shown fenced. */
  gist: string;
  /** The outward actions of that job (`SuperChild.sent`). */
  sent?: string[];
  /** The start of each text the Super wrote while it was open (newest MAX_OWED_SAID): the
   *  `[super owed]` turn quotes them, so "it is told above" is checked against what was really
   *  written (2026-11-17: a plan summary composed only in its thinking was called "above"). */
  said?: { at: number; head: string }[];
  /** `[super owed]` turns that named it. At OWED_NUDGES it shows on his agenda instead. */
  nudges: number;
  /** Left open by an end he stopped (`stop`) or a limit refused (`limit`): shown after OWED_PARK_MS. */
  parked?: 'stop' | 'limit';
  parkedAt?: number;
  /** `done`: a step debt whose step went (the job reached its target, or its push or deploy went). */
  closed?: { at: number; by: 'mark' | 'owner' | 'takeback' | 'done' | 'gone' };
  /** A `msg` debt: his questions that were open beside this message (queue ids: the Super's own
   *  `ask`, a child's question put to him). The Super reads his words against each and decides:
   *  they answer it (`super queue answer`) or not (`super queue keep`). While one is undecided and
   *  still open, a section under its ref does not close the debt, so a turn never ends with his
   *  written answer unread in silence (owner 2026-12-09, "soruyu kapatsın"). */
  asks?: string[];
  /** A section answered this `msg` debt while one of its `asks` was still undecided: it closes as
   *  soon as the last one is decided or closed. */
  marked?: number;
  /** C8 (plan iyilesme-360 D8): a `msg` debt's pictures (absolute paths under the project's
   *  `tmp/agent-drops/`, checked at intake and again before any copy). At most 8. */
  pictures?: string[];
}
/**
 * A channel request (Slack channel, Telegram group) written into this Super: the message ref its
 * jobs carry as their `origin`, and the request a `super room say` names. Late files of a request
 * are a second ref of the same request.
 */
export interface SuperRoomRef {
  ref: string;
  request: string;
  room: string;
  at: number;
  /** The jobs (child or team job ids, newest) whose result it heard or he dropped: such a job, moved
   *  on by another message later, is no longer its. Per job: one job's `room say` settles no other. */
  settled?: string[];
}
/** How long a request's ref is remembered (longer than any follow-up is taken, runner.ts). */
export const ROOM_REF_KEEP_MS = 14 * 24 * 3_600_000;
export const MAX_ROOM_SETTLED = 40;
export const OWED_ID_RE = /^o[1-9][0-9]{0,8}$/;
/** Closed debts the record keeps (newest). Every open one is kept up to MAX_OWED_OPEN. */
export const MAX_OWED_CLOSED = 40;
/** A hidden ceiling on open debts, so a record cannot grow without bound; never a real limit. */
export const MAX_OWED_OPEN = 200;
/** `[super owed]` turns per debt before it is the owner's to see. */
export const OWED_NUDGES = 2;
/** A debt parked by his Stop or a limit shows on his agenda after this long with no natural end. */
export const OWED_PARK_MS = 10 * 60_000;
export const MAX_OWED_MSG_GIST = 300;
export const MAX_OWED_RESULT_GIST = 120;
/** Texts a debt remembers (`SuperOwed.said`), newest kept, and how much of each. */
export const MAX_OWED_SAID = 4;
export const MAX_OWED_SAID_HEAD = 160;
/** Outward actions one child or debt holds (`SuperChild.sent`, `SuperOwed.sent`). */
export const MAX_SENT = 8;
/** One outward action's label (`outwardAction`): fixed words or a sanitized MCP tool name. */
export const SENT_RE = /^[A-Za-z0-9 _./:-]{1,80}$/;

/**
 * The agenda is a NOTEPAD the super agent writes itself (owner 2026-10-22 19:15: "like a
 * person's sticky notepad: what is being done now, what finished, for this session or today;
 * the agent knows when to reset it"), never a mirror of its children: the owner sees those in
 * ten other places. Plain, high-level lines in the owner's words, in three sections:
 * - `now`: what it is doing ("Fixing how pictures group on the stage");
 * - `waiting`: what it expects from the owner ("Your pick between the two paywall designs");
 * - `done`: what finished this session or today.
 * The super keeps it true (`super note add|done|drop|clear`) and clears it when a new day or a
 * new piece of work starts. Only the server writes the record; the window draws it.
 */
export const PAD_SECTIONS = ['now', 'waiting', 'done'] as const;
export type PadSection = typeof PAD_SECTIONS[number];
export interface SuperPadItem {
  /** `n<k>`: short, so the agent can name it (`super note done n3`). */
  id: string;
  section: PadSection;
  text: string;
  /** When it was written, or moved to its section, or kept (`super note keep`) (ms). */
  at: number;
  /** The job this line is about (`note add now --for <child>`, `delegate --note`): a child's
   *  session id. While the line is the server's to move, it follows that job: when the job is
   *  done, ended or gone it stays where it is, marked `by: 'auto'` for the super to close or keep
   *  (a job ending is not the owner's outcome, 2026-12-02); the mark goes when it works again. */
  for?: string;
  /** `waiting` (`note add waiting --for <child>`, owner 2026-11-27: "henüz bitmeyen iş waiting
   *  on you'da duruyor"): what he does once that job ends. Stored as a Now line about the job,
   *  so it waits on the job, never on him; when the job ends the server moves it to Waiting
   *  (`by: 'auto'`) instead of Done. Only with `for`. */
  then?: 'waiting';
  /** Who last moved or marked it, when not the super: `auto` = the server, because its job
   *  finished (`why`; a Now line stays in Now, marked, a Waiting-after-the-job line moved); `owner` = the owner by hand in the card, after which the server never moves it. */
  by?: 'auto' | 'owner';
  why?: PadAutoWhy;
  /** A Done line the super closed (`note done --reached`): what is now true FOR HIM, in its words.
   *  Required to close a line tied to a job (pad.ts `padDoneNeedsReached`): a job ending, even a
   *  clean one, is not his outcome (2026-12-03, Acme: "Tema ayrı tahta" closed by the super's own
   *  `note done` while its child had reported it could not be done, and the super later blamed the
   *  system). Kept only on a Done line: a line that leaves Done loses it. */
  reached?: string;
  /** A Now line kept after its job ended (`note keep --left`): what is left and who does it, in the
   *  Super's words; the card shows it under the line. */
  left?: string;
  /** When an event batch last told the super about this line (its auto move or its stale flag). */
  toldAt?: number;
  /** When it was FIRST asked about the line as it stands (`toldAt` moves with each day's question). */
  askedAt?: number;
  /** When it was first written (ms): its day. Absent = `at` (stamped once by the store). */
  bornAt?: number;
  /** A Now line's stage (the five statuses, `padStatus`): `todo` = Not started, `almost` =
   *  Almost done, absent = In progress. Only in `now`. */
  stage?: PadStage;
  /** `owner` = the owner wrote it himself (`POST /api/super/pad/add`): the server's automatic
   *  rules never act on it (pad.ts `ownerLine`). Absent = the Super's. */
  author?: 'owner';
  /** The owner messages that moved this line's work (ajanda-filtre C1): each `ref` is his
   *  `<owner-msg ref>`, `at` the time that message ARRIVED at the Super. Appended by `note add`,
   *  `delegate --note` and `send`/`resume` in his turn (or with `--origin`), never by the server's
   *  own lines. The dashboard filters the Super chat to these (lineThread.ts). Oldest first. */
  refs?: PadRef[];
}
/** One owner message that moved a line's work (`SuperPadItem.refs`). */
export interface PadRef { ref: string; at: number }
/** A guard against a corrupt record, not a budget: the oldest go past it. */
export const MAX_PAD_REFS = 200;
/** What the phone digest carries per line: the newest ones. */
export const MAX_DIGEST_PAD_REFS = 20;
export const PAD_STAGES = ['todo', 'almost'] as const;
export type PadStage = typeof PAD_STAGES[number];
/** The five statuses a line shows; `section` (+ `stage`) stays the stored truth (pad.ts). */
export const PAD_STATUSES = ['not-started', 'in-progress', 'almost-done', 'waiting', 'done'] as const;
export type PadStatus = typeof PAD_STATUSES[number];

/** One thing the owner did by hand since his last message (owner-marks.ts): carried once, in a
 *  `<super-owner-marks>` block on his next message to the Super, then cleared. */
export interface OwnerMark {
  /** `pad:<id>` or `task:<slug>`: one entry per thing, newer marks coalesce into it. */
  key: string;
  kind: OwnerMarkKind;
  /** What it is about, one line (a pad line's text, a task's title). */
  text: string;
  from?: string;
  to?: string;
  at: number;
  /** Monotonic per record: the carry clears by it, never by time alone. */
  seq?: number;
}
export const OWNER_MARK_KINDS = ['pad-status', 'pad-add', 'pad-remove', 'task-created', 'task-status'] as const;
export type OwnerMarkKind = typeof OWNER_MARK_KINDS[number];
/** `task:` takes every slug a task file can have (task-slug.ts, MAX_TASK_SLUG_LENGTH): a shorter
 *  cap dropped a long task's marks silently (edge-cases review, round 1). Keeps `.` and `_`:
 *  a hand-named task file (fix_bug.md) is a task too. */
export const OWNER_MARK_KEY_RE = new RegExp(`^(pad:n[1-9][0-9]{0,5}|task:[a-z0-9][a-z0-9._-]{0,${MAX_TASK_SLUG_LENGTH - 1}})$`);
/** Stored marks are bounded by bytes, not count: past this the oldest are dropped. */
export const MAX_OWNER_MARKS_BYTES = 64 * 1024;
/** `told`: closed by the server, the job's result reached its place and the owner was told it. */
export const PAD_AUTO_WHY = ['done', 'ended', 'gone', 'answered', 'told'] as const;
export type PadAutoWhy = typeof PAD_AUTO_WHY[number];
/** A Now line with no job behind it that has not changed for this long is stale: `super state`
 *  flags it and the next event batch asks the super to keep (`note keep`) or close it. */
export const PAD_STALE_MS = 2 * 60 * 60 * 1000;
export const PAD_ID_RE = /^n[1-9][0-9]{0,5}$/;
export const MAX_PAD = 40;
export const MAX_PAD_TEXT = 160;

/** A pad line as stored: one line, no control characters, at most MAX_PAD_TEXT. */
export function cleanPadText(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_PAD_TEXT).trim();
}

/**
 * The owner wrote ABOUT one agenda line (its "Write about this" icon, owner 2026-10-23): his
 * message opens with this header, then (a note only) `line: "<the note as he saw it>"`, then his
 * words. `note=` names a pad note, `item=` an open question's queue item (its words are a
 * child's, so they never ride in his message: the super reads them fenced from `super state`).
 * `section=` is where the line stood when he wrote. Not `[super `: never an injected turn.
 */
export const ABOUT_AGENDA_RE = /^\[About agenda line (note|item|owed)=([A-Za-z0-9_-]{1,40}) section=(waiting|now|done|unanswered)\]/;
/** The `line:` a note's About block carries, at most this long. */
export const MAX_ABOUT_LINE = 200;

/**
 * A message's REFERENCE (owner 2026-10-23: which answer is to which of his messages). Nothing in
 * a transcript has a stable id for a text, so the reference is derived from the words: FNV-1a 32
 * over the trimmed text (UTF-16 code units), folded into six base-36 characters. The server
 * hashes the text a turn received, the window the text it sent: the same string, no
 * normalisation. MIRRORED in dashboard/src/lib/superTypes.ts (super-types-mirror.test.ts).
 */
export function msgRef(text: string): string {
  let h = 0x811c9dc5;
  const s = (text ?? '').trim();
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return (h % MSG_REF_SPACE).toString(36).padStart(6, '0');
}
/** A message reference as written: six base-36 characters. */
export const MSG_REF_RE = /^[0-9a-z]{6}$/;
/** 36^6: every reference is exactly six characters. */
const MSG_REF_SPACE = 2_176_782_336;
/** The block every owner message to the Super carries (agent-chat.ts writeOwnerTurn): his
 *  message's reference, starting with `<` so the replay drops it. A message with two or more
 *  parts (`aboutHeads`) also lists each part's reference, in order (`partRefs`); with one or
 *  none the block is what it always was, byte for byte. */
export function ownerMsgBlock(text: string, opts?: { ref: string; via: 'telegram' }): string {
  // A Telegram turn (B1): the hub drew the ref (unique even for two identical "evet"s) and it
  // is the base of the part refs too (E1). `via` sits on the server's own block only.
  const ref = opts && MSG_REF_RE.test(opts.ref) ? opts.ref : msgRef(text);
  const via = opts && MSG_REF_RE.test(opts.ref) ? ` via="${opts.via}"` : '';
  const parts = partRefs(text, opts && MSG_REF_RE.test(opts.ref) ? opts.ref : undefined);
  return parts.length ? `<owner-msg ref="${ref}" parts="${parts.join(' ')}"${via}/>` : `<owner-msg ref="${ref}"${via}/>`;
}
/** The server's Telegram owner block, as `ownerMsgBlock` writes it: `ref` and nothing forged
 *  about it (the block is the whole text, written by the server, never typed). */
export const TELEGRAM_OWNER_BLOCK_RE = /^<owner-msg ref="([0-9a-z]{6})"(?: parts="[0-9a-z ]{6,}")? via="telegram"\/>$/;
/** The owner replies to one message (its ↩): his message opens with this header, then
 *  `quote: "<at most MAX_REPLY_QUOTE characters of it>"`, then his words. `ref=` is a scroll
 *  anchor for the window; the super knows its own words by the quote. Not `[super `. */
export const REPLY_TO_RE = /^\[Reply to message ref=([0-9a-z]{6}) from=(super|owner)\]/;
export const MAX_REPLY_QUOTE = 100;
/**
 * A passage he selected and commented on (owner 2026-10-31). In a message it is that message's
 * `[Reply to message …]` header with the passage as `quote:` (a passage may run longer than the
 * first words a ↩ quotes); on a stage card it is this header, then the same `quote:` line. The
 * quote is what the page showed him: data, never his instruction. Not `[super `.
 */
export const ABOUT_CARD_RE = /^\[About card @card:([A-Za-z0-9_-]{1,64})\]/;
/** The task a member stage's strip is about (plan-r10 1c): the header alone, no second line. The
 *  task-slug charset, no 64 cap (slugs reach ~100 characters). Never closes an open ask. */
export const ABOUT_TASK_RE = /^\[About task ([a-z0-9][a-z0-9-]{0,251})\]/;
export const MAX_SELECTION_QUOTE = 1000;

/** A hidden technical ceiling on references (agenda lines, replied messages) in one owner
 *  message, so a malformed or hostile message cannot make the parser walk without bound; a
 *  header past it is plain text. Owner 2026-11-04: he never sees a limit, so it sits far above
 *  any real message and no surface ever names it. */
export const MAX_MESSAGE_REFS = 100;
/** One reference header in an owner message: what it names, where it starts, and where its
 *  block (the header and its `line:`/`quote:` line) ends. */
export interface AboutHead { kind: 'note' | 'item' | 'owed' | 'reply' | 'card' | 'task'; id: string; at: number; end: number }

/**
 * Every reference header in an owner message, in order (owner 2026-10-24: several references in
 * one message). One rule on both sides of the wire: a header counts only at offset 0 or right
 * after a blank line (`\n\n`); a note's header must be followed by its well-formed `line:` JSON
 * line, a reply's and a card's by its `quote:` line; an item's header has no second line; and the block
 * ends the text or a line. Anything else is plain text. At most MAX_MESSAGE_REFS (hidden). MIRRORED in
 * dashboard/src/lib/superTypes.ts (super-types-mirror.test.ts).
 */
export function aboutHeads(text: string): AboutHead[] {
  const out: AboutHead[] = [];
  if (typeof text !== 'string') return out;
  const starts = [0];
  for (let i = text.indexOf('\n\n'); i >= 0; i = text.indexOf('\n\n', i + 1)) starts.push(i + 2);
  for (const at of starts) {
    if (out.length >= MAX_MESSAGE_REFS) break;
    const s = text.slice(at);
    const a = ABOUT_AGENDA_RE.exec(s);
    const c = a ? null : ABOUT_CARD_RE.exec(s);
    const t = a || c ? null : ABOUT_TASK_RE.exec(s);
    const r = a || c || t ? null : REPLY_TO_RE.exec(s);
    if (!a && !c && !t && !r) continue;
    const kind = a ? (a[1] as 'note' | 'item' | 'owed') : c ? 'card' : t ? 'task' : 'reply';
    let len = (a ?? c ?? t ?? r as RegExpExecArray)[0].length;
    const second = /^\n(line|quote): ([^\n]*)/.exec(s.slice(len));
    if (kind === 'item' || kind === 'owed' || kind === 'task') {
      if (second?.[1] === 'line') continue;
    } else {
      if (!second || second[1] !== (kind === 'note' ? 'line' : 'quote')) continue;
      try { if (typeof JSON.parse(second[2]) !== 'string') continue; } catch { continue; }
      len += second[0].length;
    }
    if (len < s.length && s[len] !== '\n') continue;
    out.push({ kind, id: a ? a[2] : (c ?? t ?? r as RegExpExecArray)[1], at, end: at + len });
  }
  return out;
}

/** Each part's reference, in order, for a message with two or more parts (`aboutHeads`): the
 *  message reference with `#<i>` hashed again. [] for a message with one part or none, whose
 *  sections the super marks with the message reference as before. MIRRORED in the window. */
export function partRefs(text: string, baseRef?: string): string[] {
  const n = aboutHeads(text).length;
  if (n < 2) return [];
  const base = baseRef && /^[0-9a-z]{6}$/.test(baseRef) ? baseRef : msgRef(text);
  return Array.from({ length: n }, (_, i) => msgRef(`${base}#${i + 1}`));
}
/**
 * The page the owner wrote from (super dock, owner 2026-10-25): a message sent from the dock
 * ends with this block as its WHOLE last paragraph (`\n\n` + the block, end of text), so the
 * About/Reply heads at the start still match. A reference to what he looked at, never an
 * instruction; nothing is expanded server-side. Ids are slugs; `view=` is the tasks view's name,
 * quoted, control characters and `"` `]` removed, at most MAX_PAGE_VIEW. MIRRORED in
 * dashboard/src/lib/superTypes.ts (super-types-mirror.test.ts).
 */
export const PAGE_CONTEXT_RE = /\n\n\[On page ([a-z][a-z-]{0,31})(?: view="([^"\]\n]{1,200})")?(?: filters=([0-9]{1,3}))?(?: board=([a-z0-9][a-z0-9-]{0,63}))?(?: insight=([a-z0-9][a-z0-9-]{0,63}))?(?: sel=([1-9][0-9]{0,3}) box=(-?[0-9]{1,7}),(-?[0-9]{1,7}),([0-9]{1,7}),([0-9]{1,7}) ids=([A-Za-z0-9_-]{1,64}(?:,[A-Za-z0-9_-]{1,64}){0,11}))?(?: area=(-?[0-9]{1,7}),(-?[0-9]{1,7}),([0-9]{1,7}),([0-9]{1,7}))?(?: place="([^"\]\n]{1,240})")?\]$/;
/** 200, not 60 (blocker 6, 9 Dec): a Studio asset slug reaches 121 characters. */
export const MAX_PAGE_VIEW = 200;
/** The owner's place on the page (Studio: `asset=<slug> v=<n> t=<s> region=x,y,w,h`; design:
 *  `screen=<flow/key> size=<device>`): plain key=value words, quoted like `view`. */
export const MAX_PAGE_PLACE = 240;
/** A whiteboard selection the owner had when he wrote (board writing field, 2026-11-11): `n` the
 *  true count of selected units, `box` their scene bounds [x, y, w, h], `ids` topmost first. */
export interface PageSelection { n: number; box: [number, number, number, number]; ids: string[] }
/** `area`: an EMPTY board region the owner dragged out ("put it exactly here"), scene [x, y, w, h]. */
export interface PageContextRef { page: string; view?: string; filters?: number; board?: string; insight?: string; sel?: PageSelection; area?: [number, number, number, number]; place?: string }
/** At most this many element ids ride a page block; `n` and `box` carry the rest. */
export const MAX_PAGE_SEL_IDS = 12;
const PAGE_SEL_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const PAGE_SEL_COORD_MAX = 9_999_999;
/** The selection's wire tail (` sel=… box=… ids=…`), or '' when no id survives the charset: the
 *  writing field hides its selection chip on exactly this '' (one predicate). */
export function pageSelectionTail(sel: PageSelection | null | undefined): string {
  if (!sel || !Array.isArray(sel.ids) || !Array.isArray(sel.box) || sel.box.length !== 4) return '';
  const ids = sel.ids.filter((id) => typeof id === 'string' && PAGE_SEL_ID_RE.test(id)).slice(0, MAX_PAGE_SEL_IDS);
  if (ids.length === 0) return '';
  const nRaw = typeof sel.n === 'number' && Number.isFinite(sel.n) ? Math.round(sel.n) : ids.length;
  const n = Math.min(9999, Math.max(ids.length, nRaw));
  const clamp = (v: number, min: number) => Math.min(PAGE_SEL_COORD_MAX, Math.max(min, Math.round(Number.isFinite(v) ? v : 0)));
  const [x, y, w, h] = sel.box;
  return ` sel=${n} box=${clamp(x, -PAGE_SEL_COORD_MAX)},${clamp(y, -PAGE_SEL_COORD_MAX)},${clamp(w, 0)},${clamp(h, 0)} ids=${ids.join(',')}`;
}
/** The region's wire tail (` area=x,y,w,h`), or '' when it is not four finite numbers with a size. */
export function pageAreaTail(area: readonly number[] | null | undefined): string {
  if (!Array.isArray(area) || area.length !== 4 || !area.every((v) => typeof v === 'number' && Number.isFinite(v))) return '';
  const clamp = (v: number, min: number) => Math.min(PAGE_SEL_COORD_MAX, Math.max(min, Math.round(v)));
  const [x, y, w, h] = [clamp(area[0], -PAGE_SEL_COORD_MAX), clamp(area[1], -PAGE_SEL_COORD_MAX), clamp(area[2], 0), clamp(area[3], 0)];
  if (w < 1 || h < 1) return '';
  return ` area=${x},${y},${w},${h}`;
}
const PAGE_ID_RE = /^[a-z][a-z-]{0,31}$/;
const PAGE_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** The block for a page, or '' when the page is not a page id. A field that is not clean is left out. */
export function pageContextBlock(ctx: PageContextRef | null | undefined): string {
  if (!ctx || !PAGE_ID_RE.test(ctx.page)) return '';
  let out = `[On page ${ctx.page}`;
  const view = typeof ctx.view === 'string' ? ctx.view.replace(/[\u0000-\u001f\u007f"\]]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_PAGE_VIEW).trim() : '';
  if (view) out += ` view="${view}"`;
  if (typeof ctx.filters === 'number' && Number.isInteger(ctx.filters) && ctx.filters > 0 && ctx.filters < 1000) out += ` filters=${ctx.filters}`;
  if (typeof ctx.board === 'string' && PAGE_SLUG_RE.test(ctx.board)) out += ` board=${ctx.board}`;
  if (typeof ctx.insight === 'string' && PAGE_SLUG_RE.test(ctx.insight)) out += ` insight=${ctx.insight}`;
  out += pageSelectionTail(ctx.sel);
  out += pageAreaTail(ctx.area);
  const place = typeof ctx.place === 'string' ? ctx.place.replace(/[\u0000-\u001f\u007f"\]]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_PAGE_PLACE).trim() : '';
  if (place) out += ` place="${place}"`;
  return `${out}]`;
}
/** A message's words and the page block it ends with (null: none, the text is unchanged). */
export function splitPageContext(text: string): { text: string; page: PageContextRef | null } {
  const raw = text ?? '';
  const m = PAGE_CONTEXT_RE.exec(raw);
  if (!m) return { text: raw, page: null };
  const page: PageContextRef = { page: m[1] };
  if (m[2]) page.view = m[2];
  if (m[3]) page.filters = Number(m[3]);
  if (m[4]) page.board = m[4];
  if (m[5]) page.insight = m[5];
  if (m[6]) page.sel = { n: Number(m[6]), box: [Number(m[7]), Number(m[8]), Number(m[9]), Number(m[10])], ids: m[11].split(',') };
  if (m[12]) page.area = [Number(m[12]), Number(m[13]), Number(m[14]), Number(m[15])];
  if (m[16]) page.place = m[16];
  return { text: raw.slice(0, m.index), page };
}
/**
 * The super's mark on an answer: the FIRST line of a text block may name the owner messages it
 * answers, `<!-- re:k3f9q0 -->` (1-3 refs asked; any `<!-- re:… -->` line is ours and never
 * shown, its well-formed refs counted, so a mark naming five or written `K3F9Q0, A1B2C3` still
 * goes). An HTML comment, so a surface that never parses it
 * draws nothing; a surface that keeps the text strips it (`stripReplyMark`). The window's
 * streaming parser is dashboard/src/lib/replyMark.ts.
 */
export const REPLY_MARK_RE = /^\s*<!--\s*re:([^\n>]*?)-->[ \t]*(?:\r?\n)?/;
/** Longer than any real mark line; a comment still open past this is not one. */
export const REPLY_MARK_HEAD_MAX = 120;
/** A mark on its own line anywhere in a block: one block answering several messages opens a
 *  section per message (measured with the real model, 2026-10-23). */
/** A mark line keeps its newline when the next line is another mark, so marks stacked one per
 *  line (a section answering several parts, rev 12) are each read; one would otherwise eat the
 *  newline the next one starts with. */
export const REPLY_MARK_LINE_RE = /(^|\n)[ \t]*<!--\s*re:([^\n>]*?)-->[ \t]*(?:\r?\n(?![ \t]*<!--\s*re:))?/g;
/** The text without its reply marks (the server's text readers: chat-registry). */
export function stripReplyMark(raw: string): string {
  return (raw ?? '').replace(REPLY_MARK_LINE_RE, '$1');
}

/** The next pad id: one past the last handed out and past every id the pad holds. */
export function nextPadId(pad: readonly Pick<SuperPadItem, 'id'>[], seq = 0): { id: string; seq: number } {
  const top = pad.reduce((m, p) => Math.max(m, Number(p.id.slice(1)) || 0), Math.max(0, Math.floor(seq)));
  return { id: `n${top + 1}`, seq: top + 1 };
}

/**
 * One event that arrived while a question was open with the owner (the single-question rule
 * holds every event turn back). The ledger outlives the queue item's own life: an item the pump
 * later finds stale (the child moved on) is still told, as moved on, never dropped unseen.
 * The Super ajanda reads it from the record as "while you were asked".
 */
export interface SuperHeldEvent {
  /** The queue item. */
  item: string;
  /** The child it is about. */
  child: string;
  kind: 'question' | 'done' | 'stuck' | 'gone' | 'owner';
  at: number;
  /** The Super was told at once that it waits behind his open card (`heldNoticeBlock`): never
   *  twice. Its full event still comes with his answer. */
  noticed?: true;
}
export const MAX_HELD = 40;

export function emptySuperState(): SuperState {
  return { v: SUPER_STATE_VERSION, session: null, enabled: false, containers: [], groups: [], view: { mode: 'float' }, children: {}, queue: [], notes: {}, away: { since: null, events: 0 }, dismissed: [], pool: [], ownerBatches: [], team: [] };
}

// ─── Groups (MIRRORED in the window, behaviour pinned by super-types-mirror.test.ts) ──

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const clampUnit = (n: unknown): number | undefined => (typeof n === 'number' && Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : undefined);

/** A group's name as stored: one line, no control characters, at most MAX_GROUP_NAME. */
export function cleanGroupName(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_GROUP_NAME).trim();
}

/** "Group N" with the smallest N no group is named. */
export function nextGroupName(groups: readonly Pick<SuperGroup, 'name'>[], word = 'Group'): string {
  const used = new Set(groups.map((g) => g.name));
  for (let n = 1; ; n++) if (!used.has(`${word} ${n}`)) return `${word} ${n}`;
}

/**
 * The groups a record may hold, against its cards: an id once, a card in one group at most (the
 * first group that names it keeps it), a closed card dropped from its group. A group left with
 * fewer than two cards dissolves; its one remaining card takes the group's place and spot, so
 * the tile the owner was looking at stays where it was. Pure: returns new lists.
 */
export function normalizeGroups(containers: readonly SuperContainer[], raw: unknown): { containers: SuperContainer[]; groups: SuperGroup[] } {
  const out = containers.map((c) => ({ ...c }));
  const byId = new Map(out.map((c) => [c.id, c] as const));
  const taken = new Set<string>();
  const seen = new Set<string>();
  const groups: SuperGroup[] = [];
  for (const g of Array.isArray(raw) ? raw : []) {
    if (!isObj(g) || typeof g.id !== 'string' || !GROUP_ID_RE.test(g.id) || seen.has(g.id)) continue;
    seen.add(g.id);
    const cards: string[] = [];
    for (const id of Array.isArray(g.cards) ? g.cards : []) {
      if (typeof id === 'string' && byId.has(id) && !taken.has(id) && !cards.includes(id)) cards.push(id);
    }
    const place: ContainerPlace = (CONTAINER_PLACES as readonly unknown[]).includes(g.place) ? g.place as ContainerPlace : 'float';
    const px = isObj(g.pos) ? clampUnit(g.pos.x) : undefined;
    const py = isObj(g.pos) ? clampUnit(g.pos.y) : undefined;
    const pos = px !== undefined && py !== undefined ? { x: px, y: py } : undefined;
    if (cards.length < MIN_GROUP_CARDS) {
      const last = cards.length === 1 ? byId.get(cards[0]) : undefined;
      if (last) {
        last.place = place;
        if (pos) last.pos = pos; else delete last.pos;
      }
      continue;
    }
    for (const id of cards) taken.add(id);
    groups.push({ id: g.id, name: cleanGroupName(g.name) || nextGroupName(groups), cards, place, ...(pos ? { pos } : {}), ...(g.keptBy === 'owner' ? { keptBy: 'owner' as const } : {}) });
  }
  return { containers: out, groups };
}

/** Put cards in a group: `id` names an existing group (they join it; `name` renames it) or a new
 *  one (made of them, standing where its first card stood). A card leaves any other group. */
export interface GroupOp { id: string; cards: readonly string[]; name?: string }

/** A card leaving its group floats again, placed automatically. */
export function leaveGroups(state: { containers: SuperContainer[]; groups: SuperGroup[] }, ids: readonly string[]): void {
  const gone = new Set(ids);
  const left = new Set<string>();
  for (const g of state.groups) {
    for (const c of g.cards) if (gone.has(c)) left.add(c);
    g.cards = g.cards.filter((c) => !gone.has(c));
  }
  for (const c of state.containers) if (left.has(c.id)) { c.place = 'float'; delete c.pos; }
}

/** Apply a GroupOp in place (unknown cards ignored); `normalizeGroups` settles the rest. */
export function applyGroupOp(state: { containers: SuperContainer[]; groups: SuperGroup[] }, op: GroupOp): void {
  if (!GROUP_ID_RE.test(op.id)) return;
  const live = new Set(state.containers.map((c) => c.id));
  const cards = [...new Set(op.cards)].filter((id) => live.has(id));
  // A card in a group is drawn as the group's tile, never also as the agenda's pill.
  for (const c of state.containers) if (cards.includes(c.id)) delete c.min;
  const name = cleanGroupName(op.name);
  for (const g of state.groups) if (g.id !== op.id) g.cards = g.cards.filter((c) => !cards.includes(c));
  const have = state.groups.find((g) => g.id === op.id);
  if (have) {
    for (const id of cards) if (!have.cards.includes(id)) have.cards.push(id);
    if (name) have.name = name;
    return;
  }
  if (!cards.length) return;
  const first = state.containers.find((c) => c.id === cards[0]);
  state.groups.push({
    id: op.id, name: name || nextGroupName(state.groups), cards,
    place: first?.place ?? 'float', ...(first?.pos ? { pos: { ...first.pos } } : {}),
  });
}

/** Dissolve groups: their cards take the group's place, the first one its spot too. */
export function dissolveGroups(state: { containers: SuperContainer[]; groups: SuperGroup[] }, ids: readonly string[]): void {
  for (const g of state.groups.filter((x) => ids.includes(x.id))) {
    g.cards.forEach((id, i) => {
      const c = state.containers.find((k) => k.id === id);
      if (!c) return;
      c.place = g.place;
      if (i === 0 && g.pos) c.pos = { ...g.pos }; else delete c.pos;
    });
  }
  state.groups = state.groups.filter((g) => !ids.includes(g.id));
}

/** Top-level floating items on the stage: ungrouped floating cards plus floating groups (a
 *  group is ONE item). Others is not counted. Pure. */
export function floatCount(state: { containers: readonly SuperContainer[]; groups: readonly SuperGroup[] }): number {
  const grouped = new Set(state.groups.flatMap((g) => g.cards));
  return state.containers.filter((c) => c.place === 'float' && !c.min && !grouped.has(c.id)).length
    + state.groups.filter((g) => g.place === 'float').length;
}

/** Each member card's container id: `containerIdFor('member', ref)`, precomputed so the window can
 *  draw a missing card with the id the server will give it (a test holds them equal). */
export const MEMBER_CARD_IDS: Readonly<Record<MemberCardRef, string>> = {
  routines: 'member-82c37c372770',
  instructions: 'member-31a808660056',
  settings: 'member-3cc1d5a427a4',
  scorecard: 'member-aa68f9a3b402',
};

/**
 * The member cards a stage lacks, at their defaults (plan uye-karnesi C7): one pure rule for the
 * record (`ensureMemberCards`, persisted) and the window (drawn, never saved). A default `float`
 * card goes to Others once the stage already floats {@link MAX_FLOAT} items. Present cards are never
 * touched: the owner's layout stands.
 */
export function missingMemberCards(state: { containers: readonly SuperContainer[]; groups?: readonly SuperGroup[] }, main = false): SuperContainer[] {
  const out: SuperContainer[] = [];
  const have = new Set(state.containers.filter((c) => c.kind === 'member').map((c) => c.ref));
  let floating = floatCount({ containers: state.containers, groups: state.groups ?? [] });
  // Main's stage: the Super's Scorecard alone, in Others (his head chip brings it out).
  for (const ref of main ? [MAIN_MEMBER_CARD_REF] : MEMBER_CARD_REFS) {
    if (have.has(ref)) continue;
    const d = MEMBER_CARD_DEFAULTS[ref];
    const place: ContainerPlace = main ? 'others' : d.place === 'float' && floating >= MAX_FLOAT ? 'others' : d.place;
    if (place === 'float') floating++;
    out.push({ id: MEMBER_CARD_IDS[ref], kind: 'member', ref, shape: 'square', ...(d.size !== 'small' ? { size: d.size } : {}), place });
  }
  return out;
}

// ─── Identifiers ────────────────────────────────────────────────────────────────

/** A session id as the chat registry and the roster hold it. */
export const SESSION_ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
export const CONTAINER_ID_RE = /^[a-z0-9-]{1,40}$/;
export const QUEUE_ID_RE = /^[a-z0-9-]{1,40}$/;
/** A child's branch: the only branches `super` verbs ever create or merge into (D12). */
export const SUPER_BRANCH_RE = /^super\/[a-z0-9-]{1,60}$/;

/** One `super returns ask` card: the report's key, when it was asked, the ask's queue id, and the
 *  owner's answer once he gave one (`"done"` when the Super closed it with `super queue done`). */
export interface ReturnsAsked { key: string; at: number; askId: string; answer?: string }

const BASE_RE = /^[A-Za-z0-9._/-]{1,200}$/;
/** A ref as typed (a base, a branch a worktree moved to): a ref/sha character set, never an
 *  option, never a range. Import-free here so store.ts and worktrees.ts share it. */
export function validBase(b: unknown): b is string {
  return typeof b === 'string' && BASE_RE.test(b) && !b.startsWith('-') && !b.includes('..');
}
/** A worktree slug or a merge topic (D12). */
export const SUPER_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,59}$/;
export const MAX_BRIEF = 200;
export const MAX_TITLE = 120;
export const MAX_REF = 2048;
export const MAX_OWNER_TEXT = 2000;
export const MAX_QUEUE = 200;
/** A child row's task link: a task slug, its file `state/<slug>.md` (checked at the verb). */
export { TASK_SLUG_RE } from '../task-slug.js';
export const POOL_ID_RE = /^p-[a-z0-9-]{1,40}$/;
/** The pool (plan r4 D9): rows, one prompt's UTF-8 bytes, and the pool's serialized total. */
export const MAX_POOL = 30;
export const MAX_POOL_PROMPT = 16_384;
export const MAX_POOL_BYTES = 524_288;
export const MAX_OWNER_BATCHES = 100;
/** `mainBatches`' ring (a member Super's main-origin turns). */
export const MAX_MAIN_BATCHES = 100;
/** `countBatches`' ring (event turns that raised the unread count). */
export const MAX_COUNT_BATCHES = 100;
/** `super ask`: at most this many options, each at most this many characters (refused, never cut). */
export const MAX_ASK_OPTIONS = 4;
export const MAX_ASK_OPTION = 24;
/** A child's turn end is "done" once it has stayed idle this long (plan r4 D5). Short: the
 *  registry flips to idle on the turn's own `result` frame, and a queued message starts within
 *  it. A background job's notification does NOT (its turn shows only at its first output,
 *  14-21 s later): that end waits BACKGROUND_WAKE_MS (inbox.ts, `wakeOwedAt`). Owner 2026-10-27: 30 s made the Super hear every finished job half a minute
 *  late (measured: done item 30.5 s after the turn end at the median, 61 s at p90). */
export const DONE_SETTLE_MS = 2_000;
/** The window for a turn the OWNER stopped (or a limit switch ended): he is about to write the
 *  correction, or the account is being switched, so the job is not done; the old long window. */
export const STOPPED_SETTLE_MS = 30_000;
/** The longest card subject (a run card's command, a title) an owner item keeps to match his
 *  receipt by after a restart; longer ones match by kind alone. */
export const MAX_WAIT_KEY = 300;
/** How often the stale sweep looks at working rows (plan r4 D17). */
export const STALE_SWEEP_MS = 60_000;
/** How long a Bypass child's permission waits on the Super Agent before it goes to the owner. */
export const SUPER_PERMISSION_GRACE_MS = 3 * 60_000;
/** At most this many events go in one `[super events]` turn (plan r4 D10). */
export const MAX_BATCH = 8;

/** An `ask` text or option as one clean line: the invisible Unicode format characters
 *  (zero-width, bidi overrides and isolates, BOM) removed, control characters made spaces. */
export function askLine(raw: string): string {
  // eslint-disable-next-line no-control-regex
  // Every Unicode format character (Cf: zero-width, bidi marks and isolates, soft hyphen, BOM)
  // goes; C0 and C1 controls become a space (security review Minor 2).
  return raw.replace(/\p{Cf}/gu, '').replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim();
}

/** One `ask` option as stored: format characters stripped, one line, trimmed. Empty or longer
 *  than MAX_ASK_OPTION = refused (null), never cut. */
export function cleanAskOption(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const v = askLine(raw);
  return v && [...v].length <= MAX_ASK_OPTION ? v : null;
}

/** An `ask`'s options, or null when any of them is refused (empty, too long, a duplicate, too many). */
export function cleanAskOptions(raw: unknown): string[] | null {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > MAX_ASK_OPTIONS) return null;
  const out: string[] = [];
  for (const o of raw) {
    const v = cleanAskOption(o);
    if (!v || out.includes(v)) return null;
    out.push(v);
  }
  return out;
}

// ─── `super ask` in AskUserQuestion's shape (MIRRORED in the window's superTypes.ts) ──

export interface SuperAskOption { label: string; description?: string; preview?: string }
export interface SuperAskQuestion {
  question: string;
  header?: string;
  description?: string;
  multiSelect?: boolean;
  /** None = a question answered in words (the card's text box). */
  options: SuperAskOption[];
}
/** AskUserQuestion's input: `title`, `questions[]`, `metadata.source` (stored as `source`), and
 *  `body`: what the answer is about (a draft a send would send, word for word; the finding),
 *  markdown drawn INSIDE the card on every surface (owner 2026-12-15: a card said "the draft is
 *  right above" with nothing above it on his phone). */
export interface SuperAskSpec { title?: string; questions: SuperAskQuestion[]; source?: string; body?: string }

/** A picture an option preview points at: its raw `src` and the option's label. */
export interface PreviewImage { src: string; label: string }
/** One tag's `src` (the tag alone is matched: linear in its length). */
const TAG_SRC_RE = /(?:^|\s)src\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i;
/** The longest `<img …>` tag read; a longer one is skipped. */
const MAX_IMG_TAG = 4096;

/**
 * Every `<img src>` in these options' previews, in option order, deduped, at most MAX_ASK_PICTURES
 * (D1.2): the raw src (≤ 1024 characters) and the option's label. `srcset` is not read. Pure;
 * the route normalises and checks each src against the project. A child's previews reach here
 * uncapped (`readPendingQuestion`), so only the first MAX_ASK_PREVIEW characters of each and
 * MAX_ASK_PREVIEWS in all are read, tag by tag (`indexOf`, never a regex over the whole text).
 */
export function imagesInPreviews(questions: readonly { options?: readonly { label?: unknown; preview?: unknown }[] }[]): PreviewImage[] {
  const out: PreviewImage[] = [];
  let budget = MAX_ASK_PREVIEWS;
  for (const q of questions) {
    for (const o of q.options ?? []) {
      if (typeof o?.preview !== 'string' || budget <= 0) continue;
      const text = o.preview.slice(0, Math.min(MAX_ASK_PREVIEW, budget));
      budget -= text.length;
      const lower = text.toLowerCase();
      const label = typeof o.label === 'string' ? o.label : '';
      for (let at = lower.indexOf('<img'); at >= 0; at = lower.indexOf('<img', at + 4)) {
        const next = text[at + 4];
        if (next !== undefined && !/[\s/>]/.test(next)) continue;
        const end = text.indexOf('>', at);
        const tag = text.slice(at + 4, end < 0 ? text.length : end);
        if (tag.length > MAX_IMG_TAG) continue;
        const m = TAG_SRC_RE.exec(tag);
        const src = (m?.[1] ?? m?.[2] ?? m?.[3] ?? '').trim();
        if (!src || src.length > 1024 || out.some((x) => x.src === src)) continue;
        out.push({ src, label });
        if (out.length >= MAX_ASK_PICTURES) return out;
      }
    }
  }
  return out;
}

export const MAX_ASK_QUESTIONS = 4;
export const MAX_ASK_LABEL = 60;
export const MAX_ASK_HEADER = 24;
export const MAX_ASK_TITLE = 160;
export const MAX_ASK_DESCRIPTION = 600;
export const MAX_ASK_PREVIEW = 16_384;
export const MAX_ASK_PREVIEWS = 32_768;
/** A card's `body` (a draft of a few messages, a finding): it fits one Telegram message. */
export const MAX_ASK_BODY = 3_000;

const askObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** An optional one-line field: absent/empty = undefined; over `max` characters = refused. */
function askField(raw: unknown, max: number, what: string): { v?: string; err?: string } {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'string') return { err: `${what} must be text` };
  const v = askLine(raw);
  if (!v) return {};
  return [...v].length <= max ? { v } : { err: `${what} is at most ${max} characters (never cut)` };
}

/**
 * A `super ask` in AskUserQuestion's own input shape — `{title, questions: [{question, header,
 * description, multiSelect, options: [{label, description, preview}]}], metadata: {source}}` —
 * or the reason it is refused. Every line is one clean line (`askLine`); a preview is HTML the
 * card draws in its sandbox, kept whole. Anything too long is refused, never cut.
 */
export function cleanAskSpec(raw: unknown): { ok: true; spec: SuperAskSpec } | { ok: false; error: string } {
  if (!askObj(raw)) return { ok: false, error: 'the question must be an object: {"questions":[…]}' };
  const title = askField(raw.title, MAX_ASK_TITLE, 'title');
  if (title.err) return { ok: false, error: title.err };
  if (!Array.isArray(raw.questions) || raw.questions.length < 1 || raw.questions.length > MAX_ASK_QUESTIONS) {
    return { ok: false, error: `1-${MAX_ASK_QUESTIONS} questions` };
  }
  const questions: SuperAskQuestion[] = [];
  const asked = new Set<string>();
  let previews = 0;
  for (const rq of raw.questions as unknown[]) {
    if (!askObj(rq)) return { ok: false, error: 'each question is an object' };
    const q = typeof rq.question === 'string' ? askLine(rq.question) : '';
    if (!q) return { ok: false, error: 'each question needs its `question` text' };
    if (q.length > MAX_OWNER_TEXT) return { ok: false, error: `a question is at most ${MAX_OWNER_TEXT} characters` };
    if (asked.has(q)) return { ok: false, error: 'two questions with the same text' };
    asked.add(q);
    const header = askField(rq.header, MAX_ASK_HEADER, 'header');
    const description = askField(rq.description, MAX_ASK_DESCRIPTION, 'description');
    if (header.err || description.err) return { ok: false, error: (header.err ?? description.err) as string };
    const rawOpts = rq.options === undefined ? [] : rq.options;
    if (!Array.isArray(rawOpts) || rawOpts.length > MAX_ASK_OPTIONS) return { ok: false, error: `at most ${MAX_ASK_OPTIONS} options a question` };
    const options: SuperAskOption[] = [];
    for (const ro of rawOpts as unknown[]) {
      const o = typeof ro === 'string' ? { label: ro } : ro;
      if (!askObj(o)) return { ok: false, error: 'each option is an object with a `label`' };
      const label = typeof o.label === 'string' ? askLine(o.label) : '';
      if (!label || [...label].length > MAX_ASK_LABEL) return { ok: false, error: `each option label is one line of 1-${MAX_ASK_LABEL} characters (never cut)` };
      if (options.some((x) => x.label === label)) return { ok: false, error: 'two options with the same label' };
      const od = askField(o.description, MAX_ASK_DESCRIPTION, 'option description');
      if (od.err) return { ok: false, error: od.err };
      let preview: string | undefined;
      if (o.preview !== undefined && o.preview !== null) {
        if (typeof o.preview !== 'string') return { ok: false, error: 'a preview is HTML text' };
        if (o.preview.length > MAX_ASK_PREVIEW) return { ok: false, error: `a preview is at most ${MAX_ASK_PREVIEW} characters` };
        previews += o.preview.length;
        if (o.preview.trim()) preview = o.preview;
      }
      options.push({ label, ...(od.v ? { description: od.v } : {}), ...(preview ? { preview } : {}) });
    }
    if (previews > MAX_ASK_PREVIEWS) return { ok: false, error: `the previews together are at most ${MAX_ASK_PREVIEWS} characters` };
    questions.push({
      question: q,
      ...(header.v ? { header: header.v } : {}),
      ...(description.v ? { description: description.v } : {}),
      ...(rq.multiSelect === true && options.length > 1 ? { multiSelect: true } : {}),
      options,
    });
  }
  const meta = askObj(raw.metadata) ? raw.metadata : {};
  const rawSource = typeof raw.source === 'string' ? raw.source : meta.source;
  const source = typeof rawSource === 'string' && /^[a-z][a-z0-9-]{0,23}$/.test(rawSource) ? rawSource : undefined;
  // The body keeps its lines (a draft of several messages); only the ends are trimmed.
  let body: string | undefined;
  if (raw.body !== undefined && raw.body !== null) {
    if (typeof raw.body !== 'string') return { ok: false, error: 'body is markdown text' };
    const v = raw.body.replace(/\r\n?/g, '\n').trim();
    if ([...v].length > MAX_ASK_BODY) return { ok: false, error: `body is at most ${MAX_ASK_BODY} characters (never cut): put a longer one in a report and give its gist here` };
    if (v) body = v;
  }
  return { ok: true, spec: { ...(title.v ? { title: title.v } : {}), questions, ...(source ? { source } : {}), ...(body ? { body } : {}) } };
}

/** A card's text that points at ITSELF as where the content is ("Taslak bu kartın hemen üstünde",
 *  "the draft is right above this card"): only "this card", never a layout question about cards,
 *  drafts or previews ("Kartın altında bir not alanı olsun mu?", "the preview above the editor"). */
const POINTS_AWAY_RES = [
  /\bbu\s+kart(?:ın|in)\s+(?:hemen\s+)?(?:[üu]st[üu]nde|yukar[ıi]s[ıi]nda|alt[ıi]nda|a[şs]a[ğg][ıi]s[ıi]nda)(?!\p{L})/iu,
  /\b(?:right\s+|just\s+)?(?:above|below)\s+this\s+(?:card|question)\b/i,
];

/**
 * Owner 2026-12-15 (4 times in one day): a card that sends something says the draft is "right
 * above" or "in the tab", and on his phone nothing is there. A card stands alone on every surface,
 * so one whose title, question or description points away while it carries no `body` is refused,
 * naming the fix. Null when it may go. Pure.
 */
export function askPointsAway(spec: SuperAskSpec): string | null {
  if (spec.body) return null;
  const texts = [spec.title ?? '', ...spec.questions.flatMap((q) => [q.question, q.description ?? ''])];
  if (!texts.some((t) => POINTS_AWAY_RES.some((re) => re.test(t)))) return null;
  return 'the card points at content outside itself ("above", "in the tab"), but he answers it cold on his phone and in Telegram, where nothing is above it and there is no stage: put what he decides on (the draft a send would send, word for word, or the finding) into the card with --body "<markdown>" (or "body" in --json), and say nothing about where it is';
}

/** The old `super ask "<text>" --options a|b`, in the same shape. */
export function askSpecFromLegacy(text: string, options: readonly string[]): SuperAskSpec {
  return { questions: [{ question: text, options: options.map((label) => ({ label })) }] };
}

/** What the notch, a banner, a phone push and the event texts show of an `ask`: its first
 *  question (one line), and its labels as buttons when they are one short single choice. */
export function askSummary(spec: SuperAskSpec): { ownerText: string; options: string[] } {
  const [first] = spec.questions;
  const more = spec.questions.length - 1;
  const ownerText = more > 0 ? `${first.question} (+${more})` : first.question;
  const labels = first.options.map((o) => o.label);
  const short = spec.questions.length === 1 && !first.multiSelect && labels.length > 0
    && labels.every((l) => [...l].length <= MAX_ASK_OPTION);
  return { ownerText, options: short ? labels : [] };
}

// ─── The agent's verbs (`dreamcontext super <verb>` → POST /api/super/v/:verb) ────

export const SUPER_VERBS = [
  'state', 'delegate', 'open', 'shape', 'half', 'present', 'stack', 'float', 'close', 'group', 'ungroup', 'brief', 'read',
  'answer', 'allow', 'send', 'queue-list', 'queue-ask', 'queue-done', 'queue-answer', 'queue-keep', 'queue-allow', 'merge', 'worktree-list', 'worktree-remove',
  'pool-add', 'pool-remove', 'pool-list', 'ask', 'returns-ask',
  'end', 'resume', 'update', 'adopt',
  'clean', 'team-ask', 'team-amend', 'team-cancel',
  'note-add', 'note-done', 'note-drop', 'note-clear', 'note-keep', 'note-status', 'note-link', 'note-unlink',
  // A member's Super closes main's request; main answers a member's question (plan-r10 1).
  'team-done', 'team-answer',
  // A member tells the project's Super something on its own (owner 2026-11-19): member only.
  'team-tell',
  // The owner's scheduled jobs (super-rutin plan C4): main Super only.
  'schedule',
  // A Telegram group's approved request (tg-grup C5): the Super that got it posts the result once.
  'room-say',
  // A file of that request's Slack thread by its id, read with the agent's own app.
  'room-file',
  // The owner's own request: one message to a channel the agent's own Slack app is in.
  'room-post',
  // Threads (C3): a Super (main or member) posts into its own vault's posts, or answers a post it
  // owns or holds an open thread-job for. Allowed for main and member records alike.
  'thread-post', 'thread-reply', 'thread-channel',
  // A global member's own Global team chat runs a job in a project as that project's member
  // (owner 14 Dec): its result comes back to the Global chat.
  'project-ask',
] as const;
export type SuperVerb = typeof SUPER_VERBS[number];

/** The verbs the WINDOW runs (sent down the super chat's own socket as `super_command`). */
export const SUPER_WINDOW_VERBS = ['delegate', 'answer', 'resume', 'allow'] as const;
export type SuperWindowVerb = typeof SUPER_WINDOW_VERBS[number];

// ─── Frames (`_meta` subtypes on the super chat's socket) ──────────────────────

export const SUPER_FRAME_COMMAND = 'super_command' as const;
export const SUPER_FRAME_RESULT = 'super_command_result' as const;
export const SUPER_FRAME_STATE = 'super_state' as const;
export const SUPER_FRAME_EVENT = 'super_event' as const;
/** A verb landed: what the window shows for it (AC16), `{verb, ids}`. */
export const SUPER_FRAME_CUE = 'super_cue' as const;

/** The prefixes an injected super turn starts with; history replay renders them as event lines.
 *  `[super event]` stays for a transcript written before plan r4. */
export const SUPER_EVENT_PREFIXES = ['[super event]', '[super recap]', '[super handover]', '[super events]', '[super fresh]', '[super owed]', '[super schedule]'] as const;

/** What a `super_event` frame says about the turn it opened: `batch` since plan r4 (the other
 *  kinds stay for replay of older transcripts). */
/** Why the app closed a child's process. */
export const STOP_WHYS = ['low-memory', 'low-disk', 'idle', 'time-cap', 'app'] as const;
export interface SuperStopped { why: (typeof STOP_WHYS)[number]; step?: { id?: string; what?: string } }

export const SUPER_EVENT_KINDS = ['question', 'idle', 'gone', 'recap', 'handover', 'batch', 'fresh'] as const;
export type SuperEventKind = typeof SUPER_EVENT_KINDS[number];

// ─── Server-side constants (wave 2; not mirrored: the window never needs them) ───

/**
 * The fixed, server-authored note a child's next OWNER message carries (D17), as a second text
 * block starting with `<` so history replay drops it and the owner's bubble keeps his text.
 * Nothing is interpolated.
 */
export const SUPER_NOTE_TEXT: Record<SuperNote, string> = {
  handover: '<super-agent-note> From now on the owner talks to you through the Super Agent; it relays your questions and answers. Ask it with AskUserQuestion (the card goes to its queue); never look for it with ListAgents or SendMessage. </super-agent-note>',
  takeback: '<super-agent-note> The Super Agent mode is over; you talk directly with the owner again. </super-agent-note>',
};

/**
 * The Super Agent briefing's revision (jarvis plan r9, K9) lives in src/server/chat-modes.ts
 * (`SUPER_BRIEF_REV`, `SUPER_BRIEF_MARKER`): it is DERIVED from the briefing text, so nobody bumps
 * it and two branches that change the briefing never conflict on a counter (speed audit, unit 6:
 * 21 conflict hunks on the old hand-bumped number). Its history up to rev 67 is in git.
 */

/** S4-S8: show, don't tell. */
export const SUPER_SHOW_SECTION = `## Show, don't tell
- The owner asks to see a set of things ("show my tasks", insights, boards): every item is a
  card. More than 3: ONE group, \`dreamcontext super open task <slug…> --group "Tasks"\`. Never
  write the items as a list in the chat, and never name them in a sentence either, not even
  three: the cards show them. At most two sentences ("5 open tasks are on the stage, in
  'Tasks'"). A full stage: \`super stack\` finished or idle cards into Others first; never close a
  card to make room, never skip an item, never say what you moved. Only a full record
  (\`limit: record\`): open what fits and say in one sentence how many did not.
- A dreamcontext whiteboard opens with \`super open whiteboard <slug>\`, never \`board\`. Never its export PNG.
  A design: its drawn or changed screens, \`super open studio <flow>/<screen> …\`.
  Pictures, PDFs and clips open in ONE call as one group, \`--for <child>\` when they are a child's
  work; pictures you show as a result take \`--present\` (a group card alone is not showing).
  Every card gets a short human \`--title\`; what is decided or finished goes to Others
  (\`super stack\`); a live job's card always floats.
- A tracked metric comes up: \`super open insight <slug>\` instead of writing the number. Your
  answer would describe something he can look at: open it and write one line.
- A visual decision: \`super ask --json\` with \`<img src>\` previews (or \`--show <cards…>\`); the
  server presents them while he decides: never \`super present\` or \`--off\` around a question.
- A child's pinned dev server and live browser open by themselves: never reopen or describe them.
- Groups, sizes, layouts and each verb's answers: the guide's §7 and §8.`;

/** The spoken reply rule (K1). The block rides only while the owner's speech switch is on
 *  (the composer's speaker button), so with it off a dictated message is answered like a typed
 *  one: the rule must not ask for a short reply to every message the owner happened to say. */
export const SUPER_VOICE_SECTION = `## Voice
Only a message carrying an \`<owner-voice>\` block is read aloud: answer it in one or two short
sentences, any detail on a card. Every other message, typed or dictated, gets your usual reply,
as long as it needs. Never open an answer with a \`dream-voice\` block here (only Telegram has one).
A spoken file he asks for ("sesli anlat"): \`dreamcontext voice speak --file <text.md> --out <name>.mp3\`, never macOS \`say\`.
A dictated \`<voice-take ref=…>\` message is nonsense: \`dreamcontext voice retry <ref>\`
once (\`--language <code>\`), act only on sensible text, else ask him to say it again.`;

/** Rides on a spoken owner message to the super agent (a second block, never stored). */
export const OWNER_VOICE_TEXT = '<owner-voice> The owner spoke this message; your reply is read aloud. Answer in one or two short spoken sentences; put any detail on a card. </owner-voice>';

/** The owner typed in the super composer this recently: no event is delivered (D7). */
export const OWNER_LEASE_MS = 15_000;
/** `super read` never reads more than this from the end of a transcript (D10). */
export const MAX_READ_BYTES = 256 * 1024;
/** After a server restart, a recorded child absent from the registry has this long to register
 *  again before it is reported `gone` (D7). */
export const READOPT_GRACE_MS = 2 * 60_000;
/** The same grace for a child the relaunch cut off MID-JOB (`resuming`): its tab may take longer
 *  than {@link READOPT_GRACE_MS} to come back on a loaded Mac, and a child read as gone that early
 *  had its job delegated a second time (AC14, owner 2026-11-21: two sessions of one job). */
export const READOPT_RESUME_GRACE_MS = 10 * 60_000;
/** A delegated child that opened no chat by now is reported gone, not left `working`. */
export const CHILD_ARRIVE_MS = 60_000;

/**
 * The state the window gets (`super_state`): the store's record and the vault it belongs to.
 * A child's live status and last line come from its own `ChatSession` in the window (D10: 0
 * requests per card), not from here. `brief` is the super agent's words about a child, rendered
 * as text, never as markup.
 */
export interface SuperStateView extends SuperState {
  vault: string;
  /** Each AI Team job on the stage (a `team` card): its status and last line, read now from the
   *  member's thread. Absent when no team card is open. */
  teamLive?: Record<string, { status: TeamJobStatus; lastLine: string }>;
  /** The owner window's Today rows for AI Team jobs (team.ts `teamTodayRows`): live ones and the
   *  ones that ended today. Never in the Super's own `super state`. Absent: none. */
  teamToday?: TeamTodayRow[];
  /** What this Super works on now, whatever started it (running-work.ts). Absent: nothing. */
  runningNow?: RunningRow[];
  /** Queue items whose banner the server posted (lib/super/owner-question.ts): the job bar posts
   *  no second one. Absent: none. */
  bannered?: string[];
  /** The super's pane is rotating into a fresh session ("New session"): the window greys the
   *  button and nothing is delivered until it has answered. Absent: false. */
  rotating?: boolean;
  /** Events have waited undelivered for SUPER_BLOCKED_VISIBLE_MS or longer: why (the pump's
   *  blocker: `no_socket`, `no_chat`, `busy`, `rotating`, `not_written`, …) and since when (ms).
   *  The pump keeps looking meanwhile. Absent: nothing waits that long. */
  blocked?: { reason: string; since: number };
  /** The tool this super's own conversation lives in (plan codex-her-yerde D12), so the window
   *  reopens it there: '' = the default tool. Absent: no conversation yet. */
  tool?: string;
}
