/**
 * THE rule for what raises the owner's unread count (plan okunmadi-sayisi, owner 18 Dec: "değeri
 * düşük bildirim sayıyı artırmaz"). One verdict per Super turn, decided once on the server and
 * read by every surface (the phone list, the Mac drawer and rail, the Team row, the phone push, the
 * Mac notch and banner, Telegram's sound):
 *
 *   The count rises only for what comes back to him: the Super's answer to a message he wrote (at
 *   most once per message), the result of work he asked for at the moment a line of his agenda
 *   enters Done or Waiting on you, and a question put to him (red, counted elsewhere as today).
 *   Everything else stays visible in the chat and adds nothing, and nothing else rings.
 *
 * Pure: the turn state lives in inbox.ts, which hands its facts here.
 */

/** Where a Super turn came from, as the server delivered it. */
export type NoticeOrigin =
  /** A message he wrote (Mac, phone, Telegram text). */
  | 'owner'
  /** His card answer (`[super answer]`). */
  | 'answer'
  /** An `[super owed]` turn: messages of his still owed an answer. */
  | 'owed'
  /** A server event turn (`[super event(s)]`, schedule, routine, progress, a child's end). */
  | 'event'
  /** A turn no delivery started (a task notification, a late answer): inherits the last origin's refs. */
  | 'continuation'
  /** A retelling for the Mac, a hand-over, a fresh session: never news. */
  | 'recap' | 'handover' | 'fresh';

export interface NoticeTurnFacts {
  origin: NoticeOrigin;
  /** The owner messages (or card answers) this turn answers. */
  refs: readonly string[];
  /** Is this ref still uncounted (never raised the count before)? */
  uncounted: (ref: string) => boolean;
  /** The turn wrote text. */
  wrote: boolean;
  /** A line of his agenda entered Done or Waiting (not by his own hand) during the turn or for its batch. */
  agendaMoved: boolean;
  /** A member Super's turn for main Super: main's work, never his news. */
  mainWork: boolean;
}

const ANSWERS: ReadonlySet<NoticeOrigin> = new Set(['owner', 'answer', 'owed', 'continuation']);
const NEVER: ReadonlySet<NoticeOrigin> = new Set(['recap', 'handover', 'fresh']);

/** What the turn would count as before `wrote` is known (Telegram decides at emit time). */
export function countsSoFar(t: Omit<NoticeTurnFacts, 'wrote'>): boolean {
  if (t.mainWork || NEVER.has(t.origin)) return false;
  if (t.agendaMoved) return true;
  return ANSWERS.has(t.origin) && t.refs.some((r) => t.uncounted(r));
}

/** The turn's verdict at its end: does it raise the count (and ring) or stay silent? */
export function turnCounts(t: NoticeTurnFacts): boolean {
  return t.wrote && countsSoFar(t);
}
