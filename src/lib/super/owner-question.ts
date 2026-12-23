import { agentDisplayName } from '../agent-identity.js';
import { buildAppLink } from '../app-link.js';
import { isSafetyRefusal, type SuperQueueItem, type SuperState } from './types.js';
import { laterKeys } from './later.js';
import { shownQuestion } from './question-text.js';
import { getChat, pendingRequest } from '../assistant/chat-registry.js';

/**
 * A question the Super Agent puts to the owner REACHES him (Acme, 2026-10-21: three `super
 * queue ask`s in one morning sat as a line in the job bar while the agent told him "I asked
 * you"). The job bar draws the question and rings once, but only while the Super stage is
 * mounted, and the turn that escalated is no notch row or banner of its own. So the announcement
 * lives HERE, on the server, at the queue head's edge, whatever page the window shows:
 *
 *   banner — a routable macOS banner to the Super Agent's stage while he is not looking at this
 *            project (another app, another project); the job bar then rings without a banner
 *   phone  — a hands-free `question` push to the super chat while Mac mode exposes the project
 *   notch  — the glance already lists the head (`superGlanceRows`); a notch that polled it
 *            lately shows the row within its 3 s tick
 *   screen — he is looking at this project's window right now (the bar, the notch peek)
 *
 * Every head the owner must answer but a permission (a child's own request, drawn and rung by
 * the window from that request): an escalated child question, the agent's own `ask`, an AI Team
 * approval. ONCE per item per process; a head already open when the server boots is seeded
 * silently. What reached him is kept per item, so `super queue ask` / `super ask` can tell the
 * agent the truth (`reached`, `via`, `note`) instead of "escalated: true".
 *
 * The sinks are injected at boot (src/server/index.ts, the hands-free route), so this module
 * imports neither the notch inbox nor the push notifier.
 */

export type OwnerChannel = 'screen' | 'notch' | 'banner' | 'phone' | 'telegram';

export interface OwnerQuestionReach {
  /** At the head of his bar now. False = waiting behind `ahead` items he must answer first. */
  shown: boolean;
  ahead: number;
  /** What carried it to him. */
  via: OwnerChannel[];
  /** Shown, and at least one channel carried it. */
  reached: boolean;
  /** For the agent: what that means and what to do. */
  note: string;
  /** The server held its banner back because the open notch shows this head (and wrote the
   *  history row): the window's job bar posts none of its own either. Not a channel that
   *  reached him, so it is not in `via`. */
  held?: true;
  /** Not reached: why, in one plain line for the agent (owner 2026-11-09: `reached:false` names
   *  why). Telegram's own part is in `telegram`. */
  why?: string;
  /** Its Telegram copy: `sent` (a message of it landed), `sending` (queued, not landed yet),
   *  `failed` (Telegram refused it; offered again later), `at_mac` (he is at the Mac: the Mac card
   *  only, it goes the moment he writes from Telegram), `no_bot` (no Super bot bound to this
   *  project). Absent: no Telegram part for this item. */
  telegram?: TelegramReach;
}

export type TelegramReach = 'sent' | 'sending' | 'after_turn' | 'failed' | 'at_mac' | 'no_bot';
/** What the Telegram sink says of one item: taken (it sends it on its own), taken and held until
 *  the asking turn ends (`after_turn`: the Super's own card goes under that turn's text, owner
 *  2026-12-01), or why not. */
export type TelegramTake = boolean | 'after_turn' | 'at_mac' | 'no_bot';

export interface OwnerQuestionPush {
  vault: string;
  /** The super session (registry id and Claude id). */
  sessionId: string;
  key: string;
  title: string;
  body: string;
  /** Who asks: the project's main agent, or an AI Team member (the phone draws its face). */
  who?: 'super' | 'member';
  /** Does it still wait on him? Read when he leaves the Mac, before the phone is rung. */
  open?: () => boolean;
}

export interface OwnerQuestionSinks {
  /** Which project, and which chat in it, the owner is looking at (notch-inbox presence). */
  presence: () => { vault: string | null; session: string | null };
  /** Post a routable banner; true when one was posted, `held` when the open notch shows it
   *  (no banner, the history row written: owner 2026-11-09, never twice). */
  banner: (title: string, body: string, link: string | null) => boolean | 'held';
  /** Push to the hands-free phones; how many devices it goes to (0 = Mac mode off). */
  push: (q: OwnerQuestionPush) => number;
  /** The project's Super bot (W2): true when a bound bot takes it (it sends on its own and
   *  reports the outcome with {@link noteTelegramSend}), else why not. Called for EVERY open item
   *  the owner answers, not only the head (owner 2026-11-09: a question behind another reached
   *  Telegram only on his next message). Idempotent per item. */
  telegram: (q: { vault: string; sessionId: string; item: SuperQueueItem }) => TelegramTake;
  /** An item it took is closed (answered anywhere, or gone): its Telegram copy says so. */
  telegramClosed: (q: { vault: string; id: string }) => void;
}

const NONE: OwnerQuestionSinks = {
  presence: () => ({ vault: null, session: null }),
  banner: () => false,
  push: () => 0,
  telegram: () => false,
  telegramClosed: () => {},
};
let sinks: OwnerQuestionSinks = NONE;

export function setOwnerQuestionSinks(next: Partial<OwnerQuestionSinks>): void {
  sinks = { ...sinks, ...next };
}

/** A notch that read the glance this recently lists the head within its next tick. */
export const NOTCH_LIVE_MS = 10_000;
let notchPolledAt = 0;
export function noteNotchPoll(now = Date.now()): void {
  notchPolledAt = now;
}

const BODY_CHARS = 180;
/** A job's name in a direct question's banner title. */
const JOB_CHARS = 60;
const ANNOUNCED_CAP = 500;
/** Item id → what reached him. Insertion-ordered, the oldest dropped first. */
const announced = new Map<string, OwnerQuestionReach>();

function remember(id: string, reach: OwnerQuestionReach): void {
  announced.delete(id);
  announced.set(id, reach);
  while (announced.size > ANNOUNCED_CAP) announced.delete(announced.keys().next().value as string);
}

/** Announced heads that still wait on him: item id → the record that asks (its project, and the
 *  member's name when it is a member's; never the session, which a fresh start replaces). */
const openHeads = new Map<string, string>();

const recordOf = (vault: string, memberTitle?: string): string => `${vault}\u0000${memberTitle ?? ''}`;

/** Drop the announced heads this record no longer holds open (answered, gone, put in Later). */
function closeHeads(record: string, state: Pick<SuperState, 'queue'> & Partial<Pick<SuperState, 'later' | 'member'>>): void {
  let later: ReadonlySet<string> | null = null;
  for (const [id, r] of [...openHeads]) {
    if (r !== record) continue;
    const item = state.queue.find((q) => q.id === id) ?? null;
    if (announces(item) && !(later ??= laterKeys(state)).has(`q:${id}`)) continue;
    openHeads.delete(id);
  }
}

// ─── Held rings (uye-bildirim K9) ─────────────────────────────────────────────
//
// A member's own question is on his bar at once, but its banner and Telegram copy wait until the
// Super Agent had its turn at it (at most 90 s). The inbox holds and releases; a hold carries its
// own deadline, so one whose release never comes frees itself at the next write.

const holds = new Map<string, number>();
const HOLDS_CAP = 500;

/** Hold this item's banner and Telegram copy until `until` (epoch ms) or {@link releaseOwnerRing}. */
export function holdOwnerRing(id: string, until: number): void {
  holds.set(id, until);
  while (holds.size > HOLDS_CAP) holds.delete(holds.keys().next().value as string);
}

/** Its hold is over: the next announce rings it (the caller announces again). */
export function releaseOwnerRing(id: string): void {
  holds.delete(id);
}

/** Is this item's ring held right now? */
export function ringHeld(id: string, now = Date.now()): boolean {
  const until = holds.get(id);
  if (until === undefined) return false;
  if (until <= now) { holds.delete(id); return false; }
  return true;
}

/**
 * Never ring this item in this process: the Super answered it inside its window (K9), or a
 * routine fact rang once already (K7, its `shown` marker survives a restart). Its Telegram part
 * reads as carried, so no later write offers it again; `vault` names it for that part.
 */
export function muteOwnerRing(id: string, vault?: string): void {
  holds.delete(id);
  if (!announced.has(id)) remember(id, { shown: true, ahead: 0, via: [], reached: false, note: '', why: 'the Super Agent or an earlier ring already settled it' });
  if (vault !== undefined && !tgItems.has(id)) tgItems.set(id, { vault, state: 'sent', tries: 0 });
}

/** Does the owner answer this item (not a permission: the window rings that one)? The exception is
 *  a Bypass child's permission its Super handed him (`escalated`, `permissionToOwner`): the
 *  registry's own ring for it went to the Super, so it is announced here, once. */
export function announces(item: SuperQueueItem | null): item is SuperQueueItem {
  // Main Super's work in a member's Super (`main:*`, plan-r10 1) is never the owner's to answer.
  if (typeof item?.workOrigin === 'string' && item.workOrigin.startsWith('main:')) return false;
  if (item?.kind === 'owner') return item.state !== 'done';
  // A routine stopped on him (K7): his until its fact leaves the disk.
  if (item?.kind === 'routine') return item.state !== 'done';
  // A member Super's OWN permission (K1): no window of his rings it, so the server does.
  if (item?.kind === 'permission' && item.own === true) return item.state !== 'done';
  // An AI Team member's item mirrored into main's queue (owner 2026-11-10): his until it closes.
  // Its banner and push went out from the member's own record (with the member's name); here it
  // is what Telegram offers and what counts ahead of a later question.
  if (item?.kind === 'member') return item.state !== 'done';
  if (item?.kind === 'permission') return item.state === 'escalated' && !item.toSuper;
  // A child's question shown to him from birth (`direct`): announced when it is asked.
  if (item?.kind === 'question' && item.direct === true && !item.team) return item.state !== 'done';
  return !!item && item.state === 'escalated' && (item.kind === 'question' || item.kind === 'ask' || item.kind === 'approval');
}

function clip(s: string): string {
  const flat = s.replace(/\s+/g, ' ').trim();
  return flat.length > BODY_CHARS ? `${flat.slice(0, BODY_CHARS - 1).trimEnd()}…` : flat;
}

function bodyOf(item: SuperQueueItem): string {
  if (item.kind === 'approval') return `An AI Team member needs your approval${item.member ? `: ${item.member}` : ''}.`;
  if (item.kind === 'routine') return clip(item.ownerText ?? 'A routine is waiting for you.');
  // A refused call: the tool's NAME only, like a permission (the push rule), never its command.
  if (item.kind === 'owner' && item.wait?.kind === 'refusal') {
    const tool = item.wait.refusal?.tool ?? item.wait.key ?? '';
    // The answers the card really offers (field 2026-11-26), read from the refusal fact the record
    // keeps (a sanitized record drops an empty offer): a safety check no Allow lifts asks for a
    // rewrite; a cut command or one a settings rule forbids has no Allow (allowRefusal refuses it).
    const r = item.wait.refusal;
    const ask = isSafetyRefusal(r) || item.offer?.rewrite ? 'Ask it to rewrite it safely or say it is not needed.'
      : !r || !r.whole || r.source === 'rule' ? 'Open it, or say it is not needed.'
      : 'Allow it once or say it is not needed.';
    return clip(`A job was refused ${/^[A-Za-z0-9_.:-]{1,80}$/.test(tool) ? tool : 'a tool'} and waits for you. ${ask}`);
  }
  if (item.kind === 'owner' && item.wait?.kind === 'stalled') return clip(`A member stopped without finishing or asking: ${item.ownerText ?? ''}`);
  if (item.kind === 'owner') return clip(`A job needs you: ${item.ownerText ?? 'something only you can do'}`);
  // The tool's NAME only (the push rule, dashboard-server-security §7): never its command or path,
  // and never the Super's words, which it wrote from that command. Those show on the phone card.
  if (item.kind === 'permission') {
    const tool = pendingRequest(getChat(item.sessionId), item.requestId)?.toolName ?? '';
    return clip(`A job asks to use ${/^[A-Za-z0-9_.:-]{1,80}$/.test(tool) ? tool : 'a tool'}. Allow or deny it on your phone or the Mac.`);
  }
  return clip(shownQuestion(item.ownerText)) || 'A question is waiting for your answer.';
}

function noteFor(item: SuperQueueItem, shown: boolean, ahead: number, via: OwnerChannel[], reached: boolean, why?: string, afterTurn = false): string {
  const answer = item.kind === 'question'
    ? 'His pick goes to the child directly, or he writes to you.'
    : 'His answer is his next message to you.';
  // Held for this turn's end: his phone gets this turn's text first, then the card under it.
  const onTelegram = afterTurn ? 'Goes to his Telegram with its buttons when this turn ends, under the text you write in it' : 'Reached him on Telegram, with its buttons';
  if (!shown) {
    if (via.includes('telegram')) {
      return `${onTelegram}. On the Mac it is a card in your chat and waits in his bar behind ${ahead} item(s). The card carries the choice: write no line that a question waits and never repeat it in your text; end your turn. ${answer}`;
    }
    return `Not shown yet: ${why ?? `in his bar it waits behind ${ahead} item(s)`}. It is a card in your chat and is announced when it comes up. He has not seen it: do not tell him you asked.`;
  }
  if (!reached) {
    return `NOT seen: ${why ?? 'nothing reached him'}${via.includes('notch') ? ' (only the notch lists it)' : ''}. It waits as a card in your chat and at the head of his bar. One short line that a card waits is allowed here, never the choice itself: your reply reaches him when he is back. ${answer}`;
  }
  if (afterTurn) return `${onTelegram}; it waits as a card in your chat and at the head of his bar. The card carries the choice: write no line that a question waits and never repeat it in your text; end your turn; never wait for it. ${answer}`;
  return `Reached him (${via.join(', ')}): it waits as a card in your chat and at the head of his bar, with its buttons. The card carries the choice: write no line that a question waits and never repeat it in your text; end your turn; never wait for it. ${answer}`;
}

/** How many owner items come before a question at the head: every open permission, then the
 *  older questions (`superQueueHead`'s order). */
function aheadOf(state: Pick<SuperState, 'queue' | 'later' | 'member'>, item: SuperQueueItem): number {
  // A row he put in Later is not ahead of anything (task bekleyen-sonra C5).
  const later = laterKeys(state);
  return state.queue.filter((q) => q.id !== item.id && !later.has(`q:${q.id}`)
    && ((q.kind === 'permission' && q.state !== 'done' && !q.toSuper) || (announces(q) && q.createdAt < item.createdAt))).length;
}

/**
 * A write left `head` at the head of a handed-over vault's queue: announce it, once (banner,
 * phone). Telegram is separate: EVERY open item he answers goes to the Super bot while he is away,
 * head or not (owner 2026-11-09: a question behind another reached Telegram only on his next
 * message), and an item Telegram took that is now closed is told to the bot, so its copy says it
 * was answered. Called from every record write (`afterSuperWrite`); `vaultOf` is read only past
 * the cheap guards.
 */
export function announceOwnerHead(vaultOf: () => string, state: Pick<SuperState, 'enabled' | 'session' | 'queue'> & Partial<Pick<SuperState, 'later' | 'member'>> & { children?: SuperState['children'] }, head: SuperQueueItem | null, memberTitle?: string): void {
  // A member's child doing main Super's work never asks the owner (plan-r10 1).
  if (head && memberTitle !== undefined) {
    const ch = state.children && Object.prototype.hasOwnProperty.call(state.children, head.sessionId) ? state.children[head.sessionId] : undefined;
    if (typeof ch?.workOrigin === 'string' && ch.workOrigin.startsWith('main:')) return;
  }
  let vault: string | null = null;
  const v = (): string => (vault ??= vaultOf());
  if (openHeads.size) closeHeads(recordOf(v(), memberTitle), state);
  // A member's Super has no Telegram part here (its member bot has its own rule).
  if (memberTitle === undefined && tgItems.size) closeTelegramItems(v, state.queue);
  if (!state.enabled || !state.session) return;
  const session = state.session;
  // A row he put in Later reaches Telegram only when it returns (C11). Offered BEFORE the head is
  // announced, so the phone push follows what Telegram really did with it (owner 8 Dec 2026: one
  // channel per agent; end review r6): never guessed twice by two rules.
  if (memberTitle === undefined) offerOpenItems(v, session, state.queue, false, laterKeys(state));
  // A held head (K9) rings later, when its hold ends: nothing is remembered for it yet.
  if (announces(head) && !announced.has(head.id) && !ringHeld(head.id)) announceHead(v(), session, state, head, memberTitle);
}

/** Telegram took this item (sending, sent, or certain to go at the turn's end): its bot carries
 *  it, so the phone is not pushed for it too. */
function telegramTook(id: string): boolean {
  const s = tgItems.get(id)?.state;
  return s === 'sending' || s === 'sent' || s === 'after_turn';
}

function announceHead(vault: string, session: string, state: { children?: SuperState['children'] }, head: SuperQueueItem, memberTitle?: string): void {
  const via: OwnerChannel[] = [];
  let held = false;
  let looking: { vault: string | null; session: string | null } = { vault: null, session: null };
  try { looking = sinks.presence(); } catch { /* nobody known to be looking */ }
  // In this project's window: no banner over it (the attention rule). On screen only when that
  // window shows the Super Agent itself (its stage); another page of the project is not.
  const here = looking.vault === vault;
  if (here && looking.session === session) via.push('screen');
  if (Date.now() - notchPolledAt <= NOTCH_LIVE_MS) via.push('notch');
  // A child's own question names its job and opens ITS chat, one click (owner 2026-10-27).
  const direct = head.kind === 'question' && head.direct === true;
  const job = direct ? clip(state.children?.[head.sessionId]?.brief ?? '').slice(0, JOB_CHARS) : '';
  // A member's Super speaks under the member's own name (plan-r10 2.3): "Rota · acme-storefront".
  const title = memberTitle !== undefined ? `${clip(memberTitle).slice(0, JOB_CHARS) || 'A member'} · ${vault}`
    : head.kind === 'routine' ? `A routine waits on you · ${vault}`
    : head.kind === 'permission' ? `Permission needed · ${vault}`
    : head.kind === 'owner' ? `A job needs you · ${vault}`
      // The project's main agent IS the project (agent-identity.ts): titled with its name alone,
      // as a message from it, never "Super Agent".
      : direct ? `${job || 'A job'} asks · ${vault}` : agentDisplayName({ target: 'super', projectName: vault });
  const body = bodyOf(head);
  if (!here) {
    let link: string | null = null;
    try { link = buildAppLink({ kind: 'session', vault, claudeId: direct ? head.sessionId : session }); } catch { link = null; }
    try {
      const posted = sinks.banner(title, body, link);
      if (posted === 'held') held = true;
      else if (posted) via.push('banner');
    } catch { /* the other channels still stand */ }
  }
  // Telegram took it (offered just before): its bot carries it, the phone is not pushed too.
  const tgCarries = memberTitle === undefined && telegramTook(head.id);
  openHeads.set(head.id, recordOf(vault, memberTitle));
  while (openHeads.size > ANNOUNCED_CAP) openHeads.delete(openHeads.keys().next().value as string);
  try { if (!tgCarries && sinks.push({ vault, sessionId: session, key: `super-ask:${head.id}`, title, body, who: memberTitle !== undefined ? 'member' : 'super', open: () => openHeads.has(head.id) }) > 0) via.push('phone'); } catch { /* idem */ }
  // Telegram is composed in at read time (`ownerQuestionReach`), from its real outcome.
  remember(head.id, { shown: true, ahead: 0, via, reached: via.some((x) => x !== 'notch'), note: '', ...(held ? { held: true as const } : {}) });
}

// ─── Telegram: every open item, its real outcome, its close ──────────────────

/** Telegram's part per item: the sink took it (and how the send went), or why it did not. */
interface TgItem { vault: string; state: TelegramReach; why?: string; tries: number; nextAt?: number; settle?: Promise<void>; done?: () => void }
const tgItems = new Map<string, TgItem>();
/** A send Telegram refused is offered again by record writes at most this many times, each no
 *  sooner than its backoff; a proof that he is reachable (he turned away: his Telegram message,
 *  a hands-free start) re-offers it with a fresh budget (review r1: an outage burnt every try in
 *  seconds and nothing ever sent it again). */
export const TG_TRIES = 3;
/** The wait after a refusal: Telegram's `retry_after` when it gives one, else 15 s doubling. */
export const TG_BACKOFF_MS = 15_000;

function offerOpenItems(v: () => string, session: string, queue: readonly SuperQueueItem[], reachable = false, later: ReadonlySet<string> = new Set()): void {
  const now = Date.now();
  for (const q of queue) {
    // A child's permission has its own Telegram card (İzin ver / Reddet), never this one.
    if (!announces(q) || q.kind === 'permission') continue;
    // In Later (C11): nothing is recorded, so it is offered as new when it returns.
    if (later.has(`q:${q.id}`)) continue;
    // Held for the Super Agent's turn (K9): offered when the hold ends.
    if (ringHeld(q.id, now)) continue;
    const t = tgItems.get(q.id);
    if (t && (t.state === 'sent' || t.state === 'sending' || t.state === 'after_turn')) continue;
    if (t?.state === 'failed' && !reachable && (t.tries >= TG_TRIES || now < (t.nextAt ?? 0))) continue;
    let took: TelegramTake = false;
    try { took = sinks.telegram({ vault: v(), sessionId: session, item: q }); } catch { took = false; }
    if (took === true) {
      let done: () => void = () => {};
      const settle = new Promise<void>((r) => { done = r; });
      tgItems.delete(q.id);
      tgItems.set(q.id, { vault: v(), state: 'sending', tries: (reachable ? 0 : t?.tries ?? 0) + 1, settle, done });
    } else if (took === 'after_turn') {
      // Certain to go once the turn that asked it ends: nothing to wait on now (`settleOwnerReach`
      // would hold the asking call itself). The send's outcome still lands by `noteTelegramSend`.
      tgItems.delete(q.id);
      tgItems.set(q.id, { vault: v(), state: 'after_turn', tries: (reachable ? 0 : t?.tries ?? 0) + 1 });
    } else if (took === 'at_mac' || took === 'no_bot') {
      if (t?.state !== 'failed') tgItems.set(q.id, { vault: v(), state: took, tries: t?.tries ?? 0 });
    } else if (t && t.state !== 'failed') {
      tgItems.delete(q.id);
    }
  }
  while (tgItems.size > ANNOUNCED_CAP) tgItems.delete(tgItems.keys().next().value as string);
}

/**
 * The Telegram sender's report for an item it took: `ok` = a message of it landed; `why` =
 * Telegram refused it (said to the agent; offered again on a later write, at most
 * {@link TG_TRIES} sends in all); `skipped` = it closed before it went (nothing to tell).
 */
export function noteTelegramSend(id: string, outcome: { ok: true } | { ok: false; why: string; retryAfterS?: number } | { skipped: true }): void {
  const t = tgItems.get(id);
  if (!t) return;
  if ('skipped' in outcome) tgItems.delete(id);
  else if (outcome.ok) { t.state = 'sent'; delete t.why; delete t.nextAt; }
  else {
    t.state = 'failed';
    t.why = outcome.why;
    const wait = outcome.retryAfterS && outcome.retryAfterS > 0 ? outcome.retryAfterS * 1000 : TG_BACKOFF_MS * 2 ** Math.max(0, t.tries - 1);
    t.nextAt = Date.now() + wait;
  }
  t.done?.();
}

/** Waits (at most `ms`) for this item's Telegram send to land or fail, so the reply to
 *  `super ask` / `super queue ask` says what really happened, not what was queued. */
export async function settleOwnerReach(id: string, ms = 8000): Promise<void> {
  const settle = tgItems.get(id)?.settle;
  if (!settle) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([settle, new Promise<void>((r) => { timer = setTimeout(r, ms); })]);
  if (timer) clearTimeout(timer);
}

/** Items Telegram carries that this vault's record no longer holds open: told to the bot, once. */
function closeTelegramItems(v: () => string, queue: readonly SuperQueueItem[]): void {
  for (const [id, t] of [...tgItems]) {
    if (t.vault !== v()) continue;
    const item = queue.find((q) => q.id === id);
    if (item && announces(item)) continue;
    tgItems.delete(id);
    if (t.state === 'sent' || t.state === 'sending' || t.state === 'after_turn') {
      try { sinks.telegramClosed({ vault: t.vault, id }); } catch { /* best-effort */ }
    }
  }
}

/** He turned away (a Telegram message, a hands-free start): every open item of this main Super
 *  that Telegram does not carry yet is offered now (the same path a record write takes). */
export function offerOwnerItemsToTelegram(vault: string, state: Pick<SuperState, 'enabled' | 'session' | 'queue'> & Partial<Pick<SuperState, 'later' | 'member'>>): void {
  const v = (): string => vault;
  if (tgItems.size) closeTelegramItems(v, state.queue);
  if (state.enabled && state.session) offerOpenItems(v, state.session, state.queue, true, laterKeys(state));
}

const TG_WHY: Record<Exclude<TelegramReach, 'sent' | 'after_turn'>, string> = {
  sending: 'the message is still on its way (it may land in a moment; nothing confirmed it yet)',
  failed: 'Telegram refused the message; it goes again with the next change of the queue after a short wait, and at once when he next writes from Telegram',
  at_mac: 'he is at the Mac, so Telegram gets nothing; it goes there the moment he writes from Telegram',
  no_bot: 'no Super Telegram bot is bound to this project',
};

/** The queue items whose banner the server posted, or held back for the open notch: the window's
 *  job bar posts none of its own for those, and posts its own for every other (a Mac without the
 *  notifier bundle). */
export function serverBannered(queue: readonly SuperQueueItem[]): string[] {
  return queue.filter((q) => { const a = announced.get(q.id); return !!a && (a.via.includes('banner') || a.held === true); }).map((q) => q.id);
}

/** At boot: the head already open is not news. */
export function seedOwnerHead(head: SuperQueueItem | null): void {
  if (announces(head) && !announced.has(head.id)) {
    remember(head.id, { shown: true, ahead: 0, via: [], reached: false, note: '', why: 'it was already open when the app started' });
  }
}

/** What reached the owner of `itemId` (after the write that put it on the queue): the head's
 *  channels, plus its Telegram copy as it stands NOW (a send that failed is not a reach). */
export function ownerQuestionReach(state: Pick<SuperState, 'queue'> & Partial<Pick<SuperState, 'later' | 'member'>>, itemId: string): OwnerQuestionReach {
  const item = state.queue.find((q) => q.id === itemId);
  const known = announced.get(itemId);
  if (!item) return { shown: false, ahead: 0, via: [], reached: false, note: 'That item is no longer on the queue.', why: 'it is no longer on the queue' };
  const ahead = known ? 0 : aheadOf(state, item);
  const shown = !!known || ahead === 0;
  const t = tgItems.get(itemId);
  // He is away and Telegram was meant to carry it (`sending`, `failed`): what the Mac showed (its
  // screen, banner, notch) is not him seeing it (owner 2026-11-16: `reached: true` came back while
  // his phone showed no card). Only his phone counts then.
  const away = t?.state === 'sending' || t?.state === 'failed' || t?.state === 'after_turn';
  const via: OwnerChannel[] = (known?.via ?? []).filter((x) => !away || x === 'phone');
  // Only a send that LANDED is a reach (review r1): one still on its way is said as such. A card
  // held for the asking turn's end goes for certain, under that turn's text: a reach, said so.
  const afterTurn = t?.state === 'after_turn';
  if (t?.state === 'sent' || afterTurn) via.push('telegram');
  const reached = via.some((x) => x !== 'notch');
  const tg = t && t.state !== 'sent' && t.state !== 'after_turn' ? `Telegram: ${TG_WHY[t.state]}${t.why ? ` (${t.why})` : ''}` : null;
  let why: string | undefined;
  if (!reached) {
    why = [
      !shown ? `in his bar it waits behind ${ahead} item(s) he must answer first` : known?.why ?? 'he is not on your stage and no banner or phone push reached him',
      tg,
    ].filter(Boolean).join('; ');
  }
  return {
    shown, ahead, via, reached,
    note: noteFor(item, shown, ahead, via, reached, why, afterTurn),
    ...(known?.held ? { held: true as const } : {}),
    ...(why ? { why } : {}),
    ...(t ? { telegram: t.state } : {}),
  };
}

/** Test-only. */
export function _resetOwnerQuestions(): void {
  announced.clear();
  tgItems.clear();
  holds.clear();
  notchPolledAt = 0;
  sinks = NONE;
}
