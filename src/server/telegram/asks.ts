/**
 * The Super's questions to the owner, on its Telegram bot (plan "Answering", A4, M2, M6; P3).
 *
 *  - Every open item he answers (the Super's own ask, a child's escalated or direct question, an
 *    AI Team approval, a job that needs him), head of his bar or not, goes once through the
 *    `telegram` sink while he is away (`owner-question.ts` offers them; owner 2026-11-09: a
 *    question behind another reached Telegram only on his next message). At the Mac: nothing
 *    (`at_mac`), and the turn-away flush offers them then.
 *  - Each send re-reads the record first: an item answered meanwhile is not sent. Its outcome is
 *    reported back (`noteTelegramSend`), so `super ask` says what LANDED, and written to
 *    `~/.dreamcontext/logs/telegram-asks.log`; a refused send is offered again later.
 *  - One clean message per question: the card's title once, the job's name, the question, its
 *    description, its option notes; an option's drawing as a picture (rich-asks.ts).
 *  - Answered anywhere else (the Mac card, the Super's `answer`, another device), its Telegram
 *    copy is edited to "✓ Cevaplandı: <seçim>" and its buttons go.
 *  - A question is ONE message that never moves (owner 2026-11-25, "sabit çubuk"): its drawings
 *    as one album right above it, the Super's finding inside it, and the message pinned while it
 *    waits, so the bar above the chat takes him to it in one tap. Answered, it is edited in place
 *    and unpinned. Nothing sends it again below later messages.
 *  - Its messages are a unit of the bot's phone ledger (phone-ledger.ts): a reply to it after a
 *    restart still finds the question.
 *  - A child's PERMISSION (never offered by the sink): when a child of a bound Super starts
 *    asking one and its queue item is open, "İzin ver (bir kez)" / "Reddet".
 *
 * Answers:
 *  - the Super's own ask → owner text `superAnswerText(...)` injected under a fresh Telegram ref;
 *  - a child question → `answerChildQuestion` (the window's `super answer` verb);
 *  - a child permission → `answerChildPermission` (the window's `super allow`, `by: 'owner'`).
 * Each through a single-use, message-bound button record (hub.sendButtons).
 *
 * A CHILD's owner card (sahip-karti-yerinde K7: an `owner` item, or its `member` mirror, that
 * carries a card handle) is one message: the job, the card's command or title (escaped, secrets
 * redacted), the kind's one sentence, and "Mac'e dönünce hatırlat" (marks the item; his next
 * words on the Mac raise ONE desktop notification naming the marked cards) and "Gerek yok"
 * (closes the item). A run card it can show whole also gets its folder and ▶ Çalıştır
 * (run-kart-telefon), pressed in runs.ts `pressChildRun`. Never a field.
 */
import { grantLineIn } from '../../lib/grants/words.js';
import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { buildAppLink } from '../../lib/app-link.js';
import { laterKeyOf, laterKeys, onLaterReturned } from '../../lib/super/later.js';
import type { CardSpec } from '../../lib/cards/public.js';
import { onOwnerAtMac, postOwnerCardRemind } from '../../lib/telegram/back-at-mac.js';
import { closeOwnerItemForCard, dropOwnerReceipts, ownerCardLookup } from '../owner-receipts.js';
import { join } from 'node:path';
import { getChat, onChatChange, onRequestAnswered, pendingRequest, type ChatEntry } from '../../lib/assistant/chat-registry.js';
import { announces, noteTelegramSend, offerOwnerItemsToTelegram, setOwnerQuestionSinks } from '../../lib/super/owner-question.js';
import { readSuperState, superIdOfMember, updateSuperState } from '../../lib/super/store.js';
import { answerChildQuestion, answerOwnerItem, memberMirrorTarget, recordStepAnswer, superAnswerText, shownKeyOf } from '../../lib/super/answer.js';
import { answerMemberPick, pickLine, sizeLine } from './member-picks.js';
import { memberTitle, itemCall } from '../../lib/super/inbox.js';
import { askSpecFromLegacy, isReadKind, OWNER_CARD_TELEGRAM_LINE, OWNER_CARD_TELEGRAM_RUN_MAC_LINE, type GrantOffer, type GrantSize, type RefusalFact, type SuperAskSpec, type SuperQueueItem } from '../../lib/super/types.js';
import {
  buildQuestionPicks, OWNER_CARD_SAYS, type ButtonRecord,
} from '../../lib/telegram/contract.js';
import { formatAskCardMessages, formatAskQuestionHtml, withDrawingNotes, type AskCardQuestion, type DrawnOption } from '../../lib/telegram/ask-format.js';
import { escapeHtml, redactSecrets, toTelegramMessages } from '../../lib/telegram/format.js';
import { ALLOW_LABELS, PERMISSION_ASKS, cardAbout, closedCardHtml } from '../../lib/telegram/system-lines.js';
import { agendaItemBlock } from '../../lib/telegram/headers.js';
import { LINES, NOT_SHOWN_WHOLE_LINE, editFailureOf, shownWhole, visibleCommand, type ActiveBinding, type EditFailure, type TelegramHub } from './hub.js';
import { richQuestionsOf, type RichAsks, type RichQuestion, type RichTarget } from './rich-asks.js';
import { wireTelegramAppRequests } from './app-requests.js';
import { appendAskLog } from './ask-log.js';
import { readCopies, writeCopies, type StoredButtons, type StoredCopy, type StoredRich } from './copies-store.js';
import { childRunOffer, RUN_LINES } from './runs.js';
import { langOf } from '../rooms/owner-lang.js';
import { both } from '../../lib/telegram/both.js';
import type { RoomLang } from '../../lib/telegram/room-lines.js';

/** W5 rich asks (multi-select, several questions, previews): set by `wireTelegramW5`. */
let rich: RichAsks | null = null;
export function setRichAsks(r: RichAsks | null): void { rich = r; }

type Obj = Record<string, unknown>;

/** Items taken for Telegram (per process): one send at a time per item; a failed one is let go. */
const sentItems = new Set<string>();

/** What an item's Telegram copy is: its messages, so an answer elsewhere can close them.
 *  `pinned`: its question message, pinned while it waits (`pinCopy`). `again` is only read from
 *  copies written before 2026-11-25 (a card sent again below; nothing sends one now). */
interface Copy { ab: ActiveBinding; sessionId?: string; requestId?: string; askId?: string; kind?: SuperQueueItem['kind']; messages: CopyMessage[]; turn?: true; sentAt?: number; again?: true; rich?: StoredRich; pinned?: number }
/** One message of a copy; `buttons` binds its buttons again after a restart (copies-store.ts). */
interface CopyMessage { messageId: number; html: string; question?: string; buttons?: StoredButtons }

/** A member's item or a refused call goes one at a time (K5): the next after his answer. */
function oneAtATime(item: SuperQueueItem): boolean {
  return item.kind === 'member' || (item.kind === 'owner' && item.wait?.kind === 'refusal');
}
/** Is one such card of this project still open on Telegram (another than `id`)? */
function turnOpen(projectName: string, id: string): boolean {
  for (const [cid, c] of copies) if (cid !== id && c.turn && c.ab.projectName === projectName) return true;
  return false;
}
const copies = new Map<string, Copy>();
const COPIES_CAP = 200;
/** The kind of each item being sent, so its copy knows whether a reply to it answers it. */
const kindOf = new Map<string, SuperQueueItem['kind']>();
/** The asks whose body already went to Telegram (a retry of the card never sends it twice). */
const bodySent = new Set<string>();

/**
 * The open question a Telegram reply answers: a reply to a message of a question card's copy
 * (the Super's own ask, or a child's question) on this bot. Its header (`[About agenda line
 * item=<id> section=waiting]`) is what closes it, exactly like the Mac's "write about this" on
 * its row (owner 2026-11-11: only a tap or an answer written about the card closes it).
 */
export function cardReplyItem(ab: Pick<ActiveBinding, 'key'> & Partial<Pick<ActiveBinding, 'transport' | 'binding'>>, replyToMessageId: number): string | null {
  if (!Number.isSafeInteger(replyToMessageId) || replyToMessageId <= 0) return null;
  for (const [id, c] of copies) {
    if (c.ab.key !== ab.key || (c.kind !== 'ask' && c.kind !== 'question')) continue;
    if (c.messages.some((m) => m.messageId === replyToMessageId)) return id;
  }
  // Not held in memory (a restart, before its item was offered again): the phone ledger knows
  // which question that message belongs to; only a question still open is kept there.
  const unit = ab.transport?.ledger && ab.binding ? ab.transport.ledger.unitOfMessage(ab.binding.chatId, replyToMessageId, 'question') : null;
  return unit?.startsWith('item:') ? unit.slice(5) : null;
}

/** The phone ledger's unit of an item's question copy. */
const unitOf = (itemId: string): string => `item:${itemId}`;
const isQuestionKind = (k: SuperQueueItem['kind'] | undefined): boolean => k === 'ask' || k === 'question';

/** The Super's finding taken into a card that did not land yet: it goes with the card's next try. */
const findings = new Map<string, string>();

type SendOutcome = { ok: true } | { ok: false; why: string; retryAfterS?: number } | { skipped: true };

/** The one card a W2 message can carry as buttons: one question, single-select, 1-8 options.
 *  A card with a `--show` report (`hasShowReport`) takes the rich path, the one place that sends
 *  reports (ask-format D8). */
function simpleCard(spec: SuperAskSpec | null | undefined, o: { hasShowReport?: boolean } = {}): { question: string; labels: string[]; card: AskCardQuestion } | null {
  const qs = spec?.questions ?? [];
  if (qs.length !== 1 || qs[0].multiSelect || !qs[0].options?.length || qs[0].options.length > 8) return null;
  if (rich && o.hasShowReport) return null;
  // Option previews are pictures (W5 M3): the rich path sends them before the buttons.
  if (rich && qs[0].options.some((o) => typeof (o as { preview?: unknown }).preview === 'string' && (o as { preview: string }).preview.trim())) return null;
  return { question: qs[0].question, labels: qs[0].options.map((o) => o.label), card: qs[0] };
}

/** Does this item's question carry a `--show` report (a READ-kind card named with `--show`)? */
async function hasShowReport(ab: ActiveBinding, itemId: string): Promise<boolean> {
  if (!ab.contextRoot) return false;
  const s = await readSuperState(ab.contextRoot).catch(() => null);
  const show = s?.askShows?.find((x) => x.item === itemId);
  return show?.via === 'show' && show.cards.some((id) => s!.containers.some((c) => c.id === id && isReadKind(c.kind)));
}

/** One line per send to `~/.dreamcontext/logs/telegram-asks.log` (the server's stdout is
 *  /dev/null in the app: without this a lost question leaves no trace). Rotated at 512 KB. */
function logSend(hub: TelegramHub, item: SuperQueueItem, outcome: SendOutcome): void {
  const what = 'skipped' in outcome ? 'skipped (answered before it went)' : outcome.ok ? 'sent' : `FAILED ${outcome.why}`;
  appendAskLog(hub.home, `${item.id} ${item.kind} ${what}`);
}

/** Questions sent as text with no picture: each option's drawing says it is on the Mac, and the
 *  log says the pictures did not go (never a silent loss). */
function macDrawn<Q extends AskCardQuestion>(hub: TelegramHub, id: string, qs: readonly Q[], lang: RoomLang): Q[] {
  const wanted = qs.reduce((n, q) => n + ((q.options ?? []) as readonly DrawnOption[]).filter((o) => o.preview?.trim()).length, 0);
  if (wanted) appendAskLog(hub.home, `${id} pictures 0/${wanted} NOT ALL SENT (sent as text: this card has no picture path)`);
  return qs.map((q, i) => (q.options ? withDrawingNotes({ ...q, options: q.options }, i, new Set<string>(), lang) : q));
}

function failure(err: unknown): string {
  return redactSecrets(String((err as Error)?.message ?? err ?? 'unknown')).replace(/\s+/g, ' ').slice(0, 200);
}

/** One queue item to its bot, once at a time. True = taken (the outcome is reported later);
 *  `after_turn` = taken and held until the asking turn ends (hub.ts `sendAfterTurn`). */
function offerItem(hub: TelegramHub, ab: ActiveBinding, sessionId: string, item: SuperQueueItem): true | 'after_turn' {
  if (sentItems.has(item.id)) return true;
  sentItems.add(item.id);
  // A text after the Super's own question card that re-says its answer is not sent (sent-once.ts).
  if (item.kind === 'ask' || item.superAsked === true) hub.noteQuestionCard(sessionId);
  // The Super's own ask that LANDS is its turn speaking (no "göndermeden bitti" after it); sent
  // in line with its texts. A child's item or an approval is not the Super's turn speaking.
  // Marked before it is queued: the turn's texts queued after it know a card came first.
  const own = item.kind === 'ask' ? hub.ownAskOffered(sessionId, item.createdAt) : null;
  // A child's question the Super escalated in this turn (`queue ask`) is its card too: the finding
  // it wrote just before rides inside it, never after it (owner 2026-12-02). Not the turn speaking.
  const escalatedNow = item.kind === 'question' && item.superAsked === true && hub.inRunningTurn(sessionId, item.superAskedAt);
  // The running turn's own card: a short line it held just before (hub.ts `tails`) is its
  // finding, carried INSIDE the card's message (owner 2026-11-25); one the gate holds goes first.
  // Read here, in line with the texts written before the call, not when the card goes.
  // A retry in the same turn keeps the finding its first try took (never a later line instead).
  if (own?.inTurn || escalatedNow) hub.queueSend(sessionId, async () => { if (!findings.has(item.id)) { const f = await hub.takeTail(sessionId); if (f) findings.set(item.id, f); } return false; });
  // The card itself goes once the turn's text is final (hub.ts `sendAfterTurn`): the text that
  // explains it, written before the call or after it, reaches the phone first (owner 2026-12-01).
  const job = async (): Promise<boolean> => {
    let outcome: SendOutcome;
    let fresh = false;
    try {
      const adopted = await adoptCopy(hub, ab, item);
      fresh = !adopted;
      outcome = adopted ?? await sendItem(hub, ab, sessionId, item, findings.get(item.id));
    } catch (err) {
      const retry = (err as { retryAfter?: unknown })?.retryAfter;
      outcome = { ok: false, why: failure(err), ...(typeof retry === 'number' && retry > 0 ? { retryAfterS: retry } : {}) };
    }
    // Not sent (refused, or closed before it went): let go, so a later offer is a real send.
    if ('skipped' in outcome || !outcome.ok) sentItems.delete(item.id);
    // The finding went with it (or its card closed): never kept past that.
    if ('skipped' in outcome || outcome.ok) findings.delete(item.id);
    // A question that just went is pinned while it waits (the bar above the chat, one tap to it).
    if (fresh && 'ok' in outcome && outcome.ok) await pinCopy(hub, item.id);
    logSend(hub, item, outcome);
    noteTelegramSend(item.id, outcome);
    // Answered while it was going: close it at once.
    if ('ok' in outcome && outcome.ok && !(await stillOpen(ab, item))) await closeCopy(hub, item.id, null);
    if (own && 'ok' in outcome && outcome.ok) own.landed = true;
    return item.kind === 'ask' && 'ok' in outcome && outcome.ok;
  };
  // Held: the reply to `super ask` says it goes under this turn's text (owner-question.ts
  // `after_turn`), never waits on a send its own turn holds back.
  if (own?.inTurn && hub.sendAfterTurn(sessionId, job)) return 'after_turn';
  if (!own?.inTurn) hub.queueSend(sessionId, job);
  return true;
}

/** Is this item still the owner's to answer (its record open; a child's question still asked)? */
async function stillOpen(ab: ActiveBinding, item: SuperQueueItem): Promise<boolean> {
  if (!ab.contextRoot) return false;
  const s = await readSuperState(ab.contextRoot).catch(() => null);
  const now = s?.queue.find((q) => q.id === item.id);
  if (!s?.enabled || !now || !announces(now)) return false;
  // A routine is open until its fact leaves the disk (its `shown` marker only stops a second ring).
  if (now.kind === 'routine') return now.state !== 'done';
  if (now.kind === 'question') {
    const pq = pendingRequest(getChat(now.sessionId), now.requestId);
    return !!pq && !pq.isPermission;
  }
  return true;
}

function remember(itemId: string, copy: Copy, item?: SuperQueueItem): void {
  copies.delete(itemId);
  copy.kind ??= kindOf.get(itemId);
  copy.sentAt ??= Date.now();
  copies.set(itemId, item && oneAtATime(item) ? { ...copy, turn: true } : copy);
  while (copies.size > COPIES_CAP) {
    const old = copies.keys().next().value as string;
    const gone = copies.get(old);
    copies.delete(old);
    if (gone?.pinned) void gone.ab.transport.call('unpinChatMessage', { chat_id: gone.ab.binding.chatId, message_id: gone.pinned }).catch(() => undefined);
  }
  save(copy.ab.contextRoot);
  // A question's messages are its unit in the phone ledger: a reply to one finds it after a restart.
  if (isQuestionKind(copy.kind)) copy.ab.transport.ledger?.noteUnit(copy.ab.binding.chatId, unitOf(itemId), 'question', copy.messages.map((m) => m.messageId));
}

/** The question message of a copy that just went, pinned (owner 2026-11-25, "sabit çubuk"): the
 *  last message that carries a question (its buttons). Kept on the copy, so its close unpins it. */
async function pinCopy(hub: TelegramHub, itemId: string): Promise<void> {
  const c = copies.get(itemId);
  if (!c || c.pinned) return;
  const asks = c.kind === 'ask' || c.kind === 'question' || (c.kind === 'member' && c.messages.some((m) => m.question));
  const target = asks ? [...c.messages].reverse().find((m) => m.messageId > 0 && (m.question || m.buttons)) : undefined;
  if (!target || !(await hub.pinQuestion(c.ab, target.messageId))) return;
  // Answered while it was being pinned: unpinned at once.
  if (copies.get(itemId) !== c) { await hub.unpinQuestion(c.ab, target.messageId); return; }
  c.pinned = target.messageId;
  save(c.ab.contextRoot);
}

// ─── Copies kept across a restart (copies-store.ts) ───────────────────────────────────────────
// Every change to `copies` is written to the project's `state/.super/telegram-copies.json`. After
// a start, what the file holds waits in `kept` until its item is offered again: then its copy is
// taken back (buttons bound again on the same messages) and nothing is sent; an item that closed
// meanwhile has its copy closed. One live copy of a card, restart or not.

/** Where the ask log lives (the wired hub's home): a copy that could not be saved says so there. */
let logHome: string | null = null;

/** Read back from disk after a start, not yet taken back: per project root, by item id. */
const kept = new Map<string, Map<string, StoredCopy>>();
function keptOf(root: string): Map<string, StoredCopy> {
  let m = kept.get(root);
  if (!m) { m = new Map(Object.entries(readCopies(root))); kept.set(root, m); }
  return m;
}

function stored(c: Copy): StoredCopy {
  return {
    key: c.ab.key, botId: c.ab.binding.botId, chatId: c.ab.binding.chatId, sentAt: c.sentAt ?? Date.now(),
    ...(c.kind ? { kind: c.kind } : {}), ...(c.sessionId ? { sessionId: c.sessionId } : {}), ...(c.requestId ? { requestId: c.requestId } : {}),
    ...(c.turn ? { turn: true as const } : {}), ...(c.again ? { again: true as const } : {}), ...(c.rich ? { rich: c.rich } : {}),
    ...(c.pinned ? { pinned: c.pinned } : {}),
    messages: c.messages.filter((m) => m.messageId > 0).map((m) => ({ messageId: m.messageId, html: m.html, ...(m.question ? { question: m.question } : {}), ...(m.buttons ? { buttons: m.buttons } : {}) })),
  };
}

/** This project's copies to disk: the live ones and those still waiting to be taken back. */
function save(root: string | null | undefined): void {
  if (!root) return;
  const out: Record<string, StoredCopy> = Object.fromEntries(keptOf(root));
  for (const [id, c] of copies) if (c.ab.contextRoot === root && c.messages.some((m) => m.messageId > 0)) out[id] = stored(c);
  if (!writeCopies(root, out) && logHome) appendAskLog(logHome, `telegram copies NOT saved under ${root}: a restart may send open cards again`);
}

/** A rich ask's copy, as it is kept (the target reduced to the ids its answer uses). */
function richOf(target: RichTarget, questions: readonly RichQuestion[]): StoredRich {
  const t = target.kind === 'super-ask' ? { kind: 'super-ask', item: { id: target.item.id, kind: target.item.kind, sessionId: target.item.sessionId } } : { ...target };
  return { target: t, questions: questions.map((q) => ({ ...q })) as unknown as Record<string, unknown>[] };
}

/** Each message of a kept copy becomes its one line (`line` of its text, telegram-sade), its
 *  buttons gone (records die with the edit).
 *  Null once every message is closed or gone; else the passing failure that stopped it (the
 *  copy stays kept and is tried again: never a second copy beside a live one). */
async function closeKept(hub: TelegramHub, ab: ActiveBinding, s: StoredCopy, line: (html: string) => string): Promise<Extract<EditFailure, { gone: false }> | null> {
  for (const m of s.messages) {
    const r = await hub.closeEdit(ab, m.messageId, line(m.html)).catch((err) => editFailureOf(err));
    if (r !== true && !r.gone) return r;
  }
  return null;
}

/** A kept copy whose card closed while nobody held it: the one closed line, its subject kept. */
const keptClosedLine = (lang: RoomLang) => (html: string): string => closedCopyLine(null, cardAbout(html), lang);

/** Is this item still the owner's to answer, as its Telegram copy sees it? A child's permission
 *  is his while it is not done, not handed to the Super, and the child still asks it (the bar's
 *  rule); every other kind as {@link stillOpen}. */
async function copyOpen(ab: ActiveBinding, item: SuperQueueItem): Promise<boolean> {
  if (item.kind !== 'permission' || item.own === true) return stillOpen(ab, item);
  if (item.state === 'done' || item.toSuper) return false;
  return !!pendingRequest(getChat(item.sessionId), item.requestId)?.isPermission;
}

/**
 * The copy this item had before a restart, taken back: its buttons bound again on the same
 * messages, nothing sent. Null = nothing kept for this bot and chat, or the old copy is gone
 * (Telegram no longer has a message of it): the caller sends the card as new, and what is left
 * of the old copy has lost its buttons and points down. A PASSING failure (a flood limit, a
 * timeout) is `ok: false`: the copy stays kept and the offer tries again; no second copy.
 * The kept entry leaves the disk only once it is taken back, closed, or replaced.
 */
async function adoptCopy(hub: TelegramHub, ab: ActiveBinding, item: SuperQueueItem): Promise<SendOutcome | null> {
  const root = ab.contextRoot;
  if (!root) return null;
  const k = keptOf(root);
  const s = k.get(item.id);
  if (!s || s.key !== ab.key || s.botId !== ab.binding.botId || s.chatId !== ab.binding.chatId) return null;
  const drop = (): void => { if (k.get(item.id) === s) k.delete(item.id); save(root); };
  const later = (f: Extract<EditFailure, { gone: false }>): SendOutcome => {
    appendAskLog(hub.home, `${item.id} ${item.kind} kept copy not taken back yet (${f.why}): tried again, nothing sent`);
    return { ok: false, why: `its earlier copy could not be taken back yet: ${f.why}`, ...(f.retryAfterS ? { retryAfterS: f.retryAfterS } : {}) };
  };
  // Gone: what is left of the old copy points down, then the card goes as new.
  const replace = async (): Promise<SendOutcome | null> => {
    const f = await closeKept(hub, ab, s, () => movedCopyLine(langOf(ab)));
    if (f) return later(f);
    drop();
    appendAskLog(hub.home, `${item.id} ${item.kind} kept copy is gone from the chat: sent as new`);
    return null;
  };
  if (!(await copyOpen(ab, item))) {
    const f = await closeKept(hub, ab, s, keptClosedLine(langOf(ab)));
    if (f) return later(f);
    drop();
    return { skipped: true };
  }
  let askId: string | undefined;
  if (s.rich) {
    const r = rich ? await rich.adopt(ab, s.rich.target as unknown as RichTarget, s.rich.questions as unknown as RichQuestion[], s.messages).catch((err) => editFailureOf(err)) : { gone: true as const };
    if (typeof r !== 'string') return r.gone === false ? later(r) : replace();
    askId = r;
  } else {
    for (const m of s.messages) {
      if (!m.buttons) continue;
      const r = await hub.rebindButtons(ab, m.messageId, m.html, m.buttons.rows, m.buttons.rec, m.buttons.data).catch((err) => editFailureOf(err));
      if (r !== true) return r.gone === false ? later(r) : replace();
    }
  }
  if (k.get(item.id) === s) k.delete(item.id);
  kindOf.set(item.id, item.kind);
  remember(item.id, {
    ab, messages: s.messages, sentAt: s.sentAt, ...(askId ? { askId } : {}), ...(s.rich ? { rich: s.rich } : {}),
    ...(s.sessionId ? { sessionId: s.sessionId } : {}), ...(s.requestId ? { requestId: s.requestId } : {}),
    ...(s.again ? { again: true as const } : {}), ...(s.turn ? { turn: true as const } : {}), ...(s.pinned ? { pinned: s.pinned } : {}),
  });
  appendAskLog(hub.home, `${item.id} ${item.kind} kept after a restart (its copy taken back, not sent again)`);
  return { ok: true };
}

/** After a start: every kept copy of this bot whose item closed while the server was down says
 *  so and loses its buttons (no offer will ever come for it). One that could not be edited yet
 *  stays kept for the next pass. */
async function closeKeptClosed(hub: TelegramHub, ab: ActiveBinding): Promise<void> {
  const root = ab.contextRoot;
  if (!root) return;
  const k = keptOf(root);
  const mine = [...k].filter(([, s]) => s.key === ab.key && s.botId === ab.binding.botId && s.chatId === ab.binding.chatId);
  if (!mine.length) return;
  const st = await readSuperState(root).catch(() => null);
  if (!st) return;
  for (const [id, s] of mine) {
    const item = st.queue.find((q) => q.id === id);
    if (item && (await copyOpen(ab, item))) continue;
    if (await closeKept(hub, ab, s, keptClosedLine(langOf(ab)))) continue;
    if (s.pinned) await hub.unpinQuestion(ab, s.pinned);
    ab.transport.ledger?.dropUnit(ab.binding.chatId, unitOf(id));
    if (k.get(id) === s) k.delete(id);
  }
  save(root);
}


const ASK_LINES = both({
  tr: {
    answered: 'Cevaplandı',
    closed: 'Bu kart kapandı',
    moved: '↓ Aşağıda yeniden soruldu.',
    question: 'Bir sorum var',
    routine: 'Bir rutin seni bekliyor',
    routineOnMac: "Mac'te, Agents sayfasında karar verirsin.",
    approval: (member: string | null) => `Onay bekliyor: ${member ?? 'ekip üyesi'}`,
    waits: (who: string | null) => `${who ?? 'Bir iş'} seni bekliyor`,
    aMember: 'Bir ekip üyesi',
    rule: 'Kural',
    refused: 'Reddedildi',
    rewrite: 'Yeniden yazsın',
    folder: 'Klasör',
  },
  en: {
    answered: 'Answered',
    closed: 'This card is closed',
    moved: '↓ Asked again below.',
    question: 'I have a question',
    routine: 'A routine is waiting for you',
    routineOnMac: 'You decide on the Mac, on the Agents page.',
    approval: (member: string | null) => `Waiting for approval: ${member ?? 'team member'}`,
    waits: (who: string | null) => `${who ?? 'A job'} is waiting for you`,
    aMember: 'A team member',
    rule: 'Rule',
    refused: 'Refused',
    rewrite: 'Rewrite it',
    folder: 'Folder',
  },
});

/** The line a closed copy ends with: "✓ Cevaplandı" only with the pick it was answered with.
 *  A close that carries no answer (the record closed it: a message of his taken as the answer,
 *  a new session, a hand-over) says only that the card closed, never that he answered it
 *  (owner 2026-11-10: a card stamped "Cevaplandı" while the Super still waited on him). */
export function closedCopyLine(pick: string | null, about: string, lang: RoomLang): string {
  // ONE line once closed (telegram-sade, Doc C3): the question goes, the answer and its subject stay.
  return pick ? closedCardHtml(`✓ ${ASK_LINES[lang].answered}: ${pick.replace(/\s+/g, ' ')}`, about) : closedCardHtml(ASK_LINES[lang].closed, about);
}

/** Closed elsewhere: each message of its copy says how, buttons gone. */
async function closeCopy(hub: TelegramHub, itemId: string, answers: Record<string, string> | null): Promise<void> {
  const c = copies.get(itemId);
  if (!c) return;
  copies.delete(itemId);
  save(c.ab.contextRoot);
  if (c.askId) rich?.close(c.askId);
  // Answered: it leaves the bar, and a reply to it no longer answers it.
  if (c.pinned) await hub.unpinQuestion(c.ab, c.pinned);
  c.ab.transport.ledger?.dropUnit(c.ab.binding.chatId, unitOf(itemId));
  const all = answers ? Object.values(answers).filter(Boolean).join(' · ') : '';
  for (const m of c.messages) {
    if (!m.messageId) continue;
    // A permission tapped on Telegram already says what he chose (the hub's edit): kept.
    if (c.kind === 'permission' && m.buttons && !hub.buttonsLive(c.ab, m.messageId)) continue;
    // One message holds the whole card (a rich ask, telegram-sade): its line carries every answer.
    const pick = c.messages.length === 1 ? all : answers && m.question ? answers[m.question] ?? '' : '';
    await hub.closeAnswered(c.ab, m.messageId, closedCopyLine(pick || null, cardAbout(m.html), langOf(c.ab)));
  }
}

/** What an old copy of a card becomes when Telegram will not delete it (older than 48 h). */
export const movedCopyLine = (lang: RoomLang): string => `<i>${escapeHtml(ASK_LINES[lang].moved)}</i>`;

/**
 * A member's item from the owner's OWN conversation with that member (`ownerTalk` on its mirror,
 * owner 2026-11-15): it goes on the member's own bot, under its name, when that bot is bound to
 * this project; else on the Super bot as before. Its answer reads main's record through the
 * binding's project root, so only a project-bound member bot carries it.
 */
export function ownerTalkBinding(hub: Pick<TelegramHub, 'bindingOfSuper'>, vault: string, item: SuperQueueItem): ActiveBinding | null {
  if (item.kind !== 'member' || item.ownerTalk !== true || !item.member) return null;
  const ab = hub.bindingOfSuper(vault, superIdOfMember(item.member));
  return ab && !ab.disabled && ab.target !== 'super' && ab.contextRoot ? ab : null;
}

export function wireTelegramAsks(hub: TelegramHub): () => void {
  logHome = hub.home;
  setOwnerQuestionSinks({
    // At the Mac (`hub.awayFor(ab)` false: he did not last write THIS agent on Telegram) the Mac card is the only one: `at_mac`, nothing taken,
    // so the turn-away flush below sends it once he is away.
    telegram: ({ vault, sessionId, item }) => {
      // Owner 2026-11-15: a child's question never goes to Telegram by itself. The Super reads it
      // (`event=question`), answers it, or asks in its own words (`super ask`, `queue ask`): only
      // those reach here (`superAsked`).
      if (item.kind === 'question' && item.superAsked !== true) return false;
      // The same for a member Super's child question mirrored into main's queue (owner decision
      // 2026-11-15), even inside his own talk with that member: the member's Super asks with its
      // own `super ask`, which is a member `ask`.
      if (item.kind === 'member' && item.of === 'question') return false;
      const ab = ownerTalkBinding(hub, vault, item) ?? hub.superBindingOfVault(vault);
      if (!ab) return 'no_bot';
      if (!(item.kind === 'member' && item.member ? hub.awayForAgentOn(ab, superIdOfMember(item.member)) : hub.awayFor(ab))) return 'at_mac';
      // One at a time: not taken now, offered again by the write his answer makes.
      if (oneAtATime(item) && turnOpen(ab.projectName, item.id)) return false;
      return offerItem(hub, ab, sessionId, item);
    },
    // Closed: its copy says so, and the item is no longer counted as carried, so the same item
    // reopened later (a member's mirror, K8) is offered again.
    telegramClosed: ({ id }) => { sentItems.delete(id); void closeCopy(hub, id, null).catch(() => {}); },
  });
  const off = onChatChange((c) => { void onChildAsking(hub, c.entry).catch(() => {}); });
  // A child's question answered through its window (Mac card, `super answer`, a tap): its pick.
  const offAnswered = onRequestAnswered((a) => {
    for (const [id, c] of copies) {
      if (c.sessionId === a.sessionId && c.requestId === a.requestId) { void closeCopy(hub, id, a.answers).catch(() => {}); break; }
    }
  });
  // He turned away: every question still open on this Super goes (oldest first), each once; and
  // every child permission still open.
  const flush = async (ab: ActiveBinding): Promise<void> => {
    // A copy kept from before a restart whose item closed meanwhile: closed now, on any bot.
    await closeKeptClosed(hub, ab).catch(() => {});
    // The main Super's queue, on the main Super's bot only (a member's bot never carries it, B2).
    if (ab.target !== 'super' || !ab.contextRoot || !hub.awayForProject(ab)) return;
    const s = await readSuperState(ab.contextRoot);
    if (!s.enabled || !s.session) return;
    offerOwnerItemsToTelegram(ab.projectName, s);
    for (const q of [...s.queue].sort((a, b) => a.createdAt - b.createdAt)) {
      if (q.kind !== 'permission') continue;
      const child = q.state !== 'done' ? getChat(q.sessionId) : null;
      if (child) await onChildAsking(hub, child).catch(() => {});
    }
  };
  hub.awayFlushers.add(flush);
  // A row he put in Later came back while he is away (bekleyen-sonra C11): the same flush, so an
  // item that never reached Telegram goes now as its first message, once.
  const offReturned = onLaterReturned((root) => {
    if (!hub.ownerAway()) return;
    for (const ab of hub.active.values()) if (ab.target === 'super' && !ab.disabled && ab.contextRoot === root && hub.awayForProject(ab)) void flush(ab).catch(() => {});
  });
  const prev = hub.extraButton;
  hub.extraButton = async (ab, rec, idx) => rec.kind === 'owner-card'
    ? onOwnerCardButton(ab, rec, idx)
    : (rec.kind === 'question' && rec.data?.queue === true) || (rec.kind === 'permission' && rec.data?.queue === true)
      ? onQueueButton(hub, ab, rec, idx)
      : prev ? prev(ab, rec, idx) : LINES[langOf(ab)].stale;
  // A reply to a question card's message is written about that question: its header goes first.
  const prevPrefix = hub.turnPrefix;
  hub.turnPrefix = (ab, msg) => {
    const pre = prevPrefix ? prevPrefix(ab, msg) : '';
    const reply = msg.reply_to_message as Obj | undefined;
    const item = ab.target === 'super' ? cardReplyItem(ab, Number(reply?.message_id)) : null;
    const head = item ? agendaItemBlock(item, 'waiting') : '';
    return [head, pre].filter(Boolean).join('\n\n');
  };
  // An agent's app request card (app-onay-karti C6): its own away rule and button kind.
  const offApps = wireTelegramAppRequests(hub);
  // "Mac'e dönünce hatırlat" (K7): his next words on the Mac name every marked card, once.
  // "Remind me at the Mac": only words typed ON the Mac, never the phone app's.
  const offRemind = onOwnerAtMac((_at, where) => { if (where === 'mac') void remindMarkedCards(hub).catch(() => {}); });
  return () => {
    offRemind(); offApps(); off(); offAnswered(); offReturned(); hub.awayFlushers.delete(flush);
    setOwnerQuestionSinks({ telegram: () => false, telegramClosed: () => {} });
    hub.extraButton = prev;
    hub.turnPrefix = prevPrefix;
  };
}

/** One message with buttons; its message id kept for the copy. */
async function buttons(hub: TelegramHub, ab: ActiveBinding, html: string, labels: string[], rec: Parameters<TelegramHub['sendButtons']>[3], data: Obj): Promise<CopyMessage> {
  return buttons2(hub, ab, html, labels.map((l) => [l]), rec, data);
}

/** Plain messages (answered on the Mac): every one must land, else it is a failure. */
async function plain(hub: TelegramHub, ab: ActiveBinding, htmls: string[]): Promise<{ messageId: number; html: string }[]> {
  const out: { messageId: number; html: string }[] = [];
  for (const html of htmls) {
    const sent = await hub.send(ab, html);
    out.push({ messageId: Number(sent?.message_id) || 0, html });
  }
  return out;
}

/** An ask's body (the draft a yes sends, the finding) goes whole right above its card, once per
 *  card: what he decides on is in front of him, never only on the Mac (owner 2026-12-15). */
async function sendBody(hub: TelegramHub, ab: ActiveBinding, id: string, body: string | undefined): Promise<void> {
  if (!body || bodySent.has(id)) return;
  for (const html of toTelegramMessages(body, { lang: langOf(ab) })) await hub.send(ab, html);
  bodySent.add(id);
  if (bodySent.size > COPIES_CAP) bodySent.delete(bodySent.values().next().value as string);
}

/**
 * Sends one queue item, if it is still open. Throws (or answers `ok: false`) when Telegram did
 * not take it; `skipped` when it closed before it went (owner 2026-11-09: a card arrived a minute
 * after the Super had answered it).
 */
async function sendItem(hub: TelegramHub, ab: ActiveBinding, superSession: string, item: SuperQueueItem, finding?: string): Promise<SendOutcome> {
  if (!(await stillOpen(ab, item))) return { skipped: true };
  kindOf.set(item.id, item.kind);
  if (kindOf.size > COPIES_CAP) kindOf.delete(kindOf.keys().next().value as string);
  if (item.kind === 'ask') {
    const spec = item.ask ?? askSpecFromLegacy(item.ownerText ?? '', item.options ?? []);
    await sendBody(hub, ab, item.id, spec.body);
    const card = simpleCard(spec, { hasShowReport: await hasShowReport(ab, item.id) });
    if (card) {
      const m = await buttons(hub, ab, formatAskQuestionHtml(macDrawn(hub, item.id, [card.card], langOf(ab))[0], { title: spec.title, project: ab.projectName, lang: langOf(ab), finding }), card.labels,
        { kind: 'question', requestId: item.id, sessionId: superSession, singleUse: true },
        { queue: true, item: item.id, itemKind: 'ask', session: superSession, question: card.question, labels: card.labels, questions: spec.questions });
      remember(item.id, { ab, messages: [{ ...m, question: card.question }] });
      return { ok: true };
    }
    const target: RichTarget = { kind: 'super-ask', item };
    const rqs = richQuestionsOf(spec.questions);
    const r = rich ? await rich.send(ab, target, rqs, { title: spec.title, sessionId: superSession, itemId: item.id, finding }) : false;
    if (r) {
      remember(item.id, { ab, askId: r.askId, rich: richOf(target, rqs), messages: r.messages.map((m, i) => ({ ...m, question: spec.questions[i]?.question })) });
      return { ok: true };
    }
    const htmls = spec.questions.length
      ? formatAskCardMessages(macDrawn(hub, item.id, spec.questions, langOf(ab)), { title: spec.title, project: ab.projectName, lang: langOf(ab), finding, footer: escapeHtml(LINES[langOf(ab)].waitingOnMac) })
      : [escapeHtml(`❓ ${redactSecrets(item.ownerText ?? ASK_LINES[langOf(ab)].question)}\n${LINES[langOf(ab)].waitingOnMac}`)];
    remember(item.id, { ab, messages: (await plain(hub, ab, htmls)).map((m, i) => ({ ...m, question: spec.questions[i]?.question })) });
    return { ok: true };
  }
  if (item.kind === 'question') {
    const pq = pendingRequest(getChat(item.sessionId), item.requestId);
    const qs = pq && !pq.isPermission ? pq.questions ?? [] : [];
    if (!qs.length || !item.requestId) return { skipped: true };
    // Who asks: the job's name, once (never `ownerText`, which already joins every question).
    const s = ab.contextRoot ? await readSuperState(ab.contextRoot).catch(() => null) : null;
    // The job's name (ask-format jobLabel drops its model/effort group; shown only without a title).
    const job = s?.children?.[item.sessionId]?.brief?.trim() || undefined;
    const base = { ab, sessionId: item.sessionId, requestId: item.requestId };
    const card = simpleCard({ questions: qs as SuperAskSpec['questions'] }, { hasShowReport: await hasShowReport(ab, item.id) });
    if (card) {
      const m = await buttons(hub, ab, formatAskQuestionHtml(macDrawn(hub, item.id, [card.card], langOf(ab))[0], { title: pq?.title, job, project: ab.projectName, lang: langOf(ab), finding }), card.labels,
        { kind: 'question', requestId: item.requestId, sessionId: item.sessionId, singleUse: true },
        { queue: true, item: item.id, itemKind: 'question', question: card.question, labels: card.labels, questions: qs });
      remember(item.id, { ...base, messages: [{ ...m, question: card.question }] });
      return { ok: true };
    }
    const target: RichTarget = { kind: 'child-question', item: item.id, requestId: item.requestId };
    const rqs = richQuestionsOf(qs);
    const r = rich ? await rich.send(ab, target, rqs, { title: pq?.title, job, sessionId: superSession, itemId: item.id, finding }) : false;
    if (r) {
      remember(item.id, { ...base, askId: r.askId, rich: richOf(target, rqs), messages: r.messages.map((m, i) => ({ ...m, question: qs[i]?.question })) });
      return { ok: true };
    }
    const htmls = formatAskCardMessages(macDrawn(hub, item.id, qs, langOf(ab)), { title: pq?.title, job, project: ab.projectName, lang: langOf(ab), finding, footer: escapeHtml(LINES[langOf(ab)].waitingOnMac) });
    remember(item.id, { ...base, messages: (await plain(hub, ab, htmls)).map((m, i) => ({ ...m, question: qs[i]?.question })) });
    return { ok: true };
  }
  // A child's owner card (K7): a Mac step, said plainly, with Remind and Not needed.
  if (item.kind === 'owner' && item.card) return sendOwnerCard(hub, ab, item, null);
  if (item.kind === 'member') return sendMemberItem(hub, ab, superSession, item);
  // A refused call (K2): the whole command and the sizes he may give it, or the Mac line.
  if (item.kind === 'owner' && item.wait?.kind === 'refusal' && item.wait.refusal) {
    return sendAllowCard(hub, ab, item, { refusal: item.wait.refusal, offer: item.offer, who: null, record: 'main', kind: 'refusal' });
  }
  // A routine stopped on him (K7): its own title and line; approval and review need the change in view.
  if (item.kind === 'routine') {
    remember(item.id, { ab, messages: await plain(hub, ab, [escapeHtml(`⏰ ${redactSecrets(item.ownerText ?? ASK_LINES[langOf(ab)].routine)}\n${ASK_LINES[langOf(ab)].routineOnMac}`)]) });
    return { ok: true };
  }
  // Approvals (G1) and jobs that need him: shown, answered on the Mac in W2.
  const line = item.kind === 'approval' ? `✋ ${ASK_LINES[langOf(ab)].approval(item.member ?? null)}` : `✋ ${item.ownerText ?? ASK_LINES[langOf(ab)].waits(null)}`;
  remember(item.id, { ab, messages: await plain(hub, ab, [escapeHtml(`${redactSecrets(line)}\n${LINES[langOf(ab)].waitingOnMac}`)]) });
  return { ok: true };
}

/**
 * An AI Team member waiting on him (a `member` mirror, owner 2026-11-10), as its own kind would
 * go: its own question or a job's question with their options as buttons, a job's permission with
 * "İzin ver (bir kez)" / "Reddet", anything else as a line answered on the Mac. Every message is
 * led by the member's name; every button answers the MEMBER's item (`onQueueButton`).
 */
async function sendMemberItem(hub: TelegramHub, ab: ActiveBinding, superSession: string, item: SuperQueueItem): Promise<SendOutcome> {
  const who = ab.contextRoot ? memberTitle(ab.contextRoot, item.member ?? '') : item.member ?? '';
  const asker = who.slice(0, 80) || ASK_LINES[langOf(ab)].aMember;
  const data = { queue: true, item: item.id, itemKind: 'member' };
  if (item.of === 'permission') {
    const pq = pendingRequest(getChat(item.sessionId), item.requestId);
    if (!pq?.isPermission || !item.requestId) return { skipped: true };
    const command = pq.fullText ?? pq.text;
    const { html, rows, choices } = permissionCard(`${escapeHtml(who.slice(0, 60))} · `, pq.toolName, command, item.offer?.sizes ?? ['once'], who, item.offer, langOf(ab));
    const shownCall = itemCall(pq);
    const m = await buttons2(hub, ab, html, rows,
      { kind: 'permission', requestId: item.requestId, sessionId: item.sessionId, singleUse: true }, { ...data, choices, shown: shownKeyOf(shownCall.tool, shownCall.input) });
    remember(item.id, { ab, messages: [m] }, item);
    return { ok: true };
  }
  if (item.of === 'owner' && item.card) return sendOwnerCard(hub, ab, item, who);
  if (item.of === 'owner') {
    // The member's item behind it holds the refused call (its mirror carries only the line).
    const t = ab.contextRoot ? await memberMirrorTarget(ab.contextRoot, item.id) : null;
    const r = t?.item.kind === 'owner' && t.item.wait?.kind === 'refusal' ? t.item.wait.refusal : undefined;
    if (r) return sendAllowCard(hub, ab, item, { refusal: r, offer: item.offer, who, record: 'main', kind: 'refusal', data });
  }
  let questions: SuperAskSpec['questions'] = [];
  let title: string | undefined;
  if (item.of === 'ask') {
    const spec = item.ask ?? askSpecFromLegacy(item.ownerText ?? '', []);
    await sendBody(hub, ab, item.id, spec.body);
    questions = spec.questions;
    title = spec.title;
  } else if (item.of === 'question') {
    const pq = pendingRequest(getChat(item.sessionId), item.requestId);
    if (!pq || pq.isPermission) return { skipped: true };
    questions = (pq.questions ?? []) as SuperAskSpec['questions'];
    title = pq.title;
  }
  if (questions.length) {
    const card = simpleCard({ questions });
    if (card) {
      const m = await buttons(hub, ab, formatAskQuestionHtml(card.card, { title, asker, project: ab.projectName, lang: langOf(ab) }), card.labels,
        { kind: 'question', requestId: item.id, sessionId: item.sessionId, singleUse: true },
        { ...data, question: card.question, labels: card.labels, questions });
      remember(item.id, { ab, messages: [{ ...m, question: card.question }] }, item);
      return { ok: true };
    }
    const target: RichTarget = { kind: 'member', mirror: item.id };
    const rqs = richQuestionsOf(questions);
    const r = rich ? await rich.send(ab, target, rqs, { title, asker, sessionId: superSession, itemId: item.id }) : false;
    if (r) {
      remember(item.id, { ab, askId: r.askId, rich: richOf(target, rqs), messages: r.messages.map((m, i) => ({ ...m, question: questions[i]?.question })) }, item);
      return { ok: true };
    }
    const htmls = formatAskCardMessages(questions, { title, asker, project: ab.projectName, lang: langOf(ab), footer: escapeHtml(LINES[langOf(ab)].waitingOnMac) });
    remember(item.id, { ab, messages: (await plain(hub, ab, htmls)).map((m, i) => ({ ...m, question: questions[i]?.question })) }, item);
    return { ok: true };
  }
  const line = `✋ ${ASK_LINES[langOf(ab)].waits(who || ASK_LINES[langOf(ab)].aMember)}${item.ownerText ? `: ${item.ownerText}` : ''}`;
  remember(item.id, { ab, messages: await plain(hub, ab, [escapeHtml(`${redactSecrets(line)}\n${LINES[langOf(ab)].waitingOnMac}`)]) }, item);
  return { ok: true };
}

// ─── The Allow card: once, this job, the member, deny or not needed (uye-bildirim K4) ─────────

/** Consent matches display: ONE rule for every card that offers an Allow (hub.ts), so a
 *  permission, a refusal and the Super's own prompt can never disagree on what he saw. */
export { shownWhole } from './hub.js';

/** A permission's card: Allow only when the command is shown whole (else Reddet and the Mac line),
 *  the command drawn with its hidden characters as visible escapes. */
function permissionCard(lead: string, tool: string, command: string, offered: readonly GrantSize[], who: string | null, offer: GrantOffer | undefined, lang: RoomLang): { html: string; rows: string[][]; choices: string[] } {
  const whole = shownWhole(command);
  const sizes: GrantSize[] = whole ? [...offered] : [];
  const { rows, choices } = allowRows(sizes, who, 'deny', lang);
  const html = `🔐 ${lead}${PERMISSION_ASKS[lang]}: <b>${escapeHtml(tool)}</b>\n<pre>${escapeHtml(visibleCommand(command))}</pre>${whole ? ruleLine(offer, sizes, lang) : `\n${escapeHtml(NOT_SHOWN_WHOLE_LINE[lang])}`}`;
  return { html, rows, choices };
}

/** Two rows of two: the sizes offered, then the closing choice. `choices` maps a tap's index. */
export function allowRows(sizes: readonly GrantSize[], who: string | null, last: 'deny' | 'not_needed', lang: RoomLang): { rows: string[][]; choices: string[] } {
  const label = (z: GrantSize) => (z === 'once' ? ALLOW_LABELS[lang].once : z === 'job' ? ALLOW_LABELS[lang].job : ALLOW_LABELS[lang].member((who || ALLOW_LABELS[lang].aMember).slice(0, 30)));
  const flat = [...sizes.filter((z) => z !== 'member' || !!who).map((z) => ({ label: label(z), choice: z as string })), { label: last === 'deny' ? ALLOW_LABELS[lang].deny : ALLOW_LABELS[lang].notNeeded, choice: last }];
  const rows: string[][] = [];
  for (let i = 0; i < flat.length; i += 2) rows.push(flat.slice(i, i + 2).map((x) => x.label));
  return { rows, choices: flat.map((x) => x.choice) };
}

/** The rule an always choice writes, in the message itself (what a tap allows is what he read). */
function ruleLine(offer: GrantOffer | undefined, sizes: readonly GrantSize[], lang: RoomLang, whyOnce = false): string {
  // A permission that can only be allowed once reads as it always did; a refused call says why.
  if (!offer || sizes.length < 2) return whyOnce && offer?.onceOnlyReason ? `\n<i>${escapeHtml(grantLineIn(offer.onceOnlyReason, lang))}</i>` : '';
  return `${offer.rule ? `\n${ASK_LINES[lang].rule}: <code>${escapeHtml(visibleCommand(offer.rule).slice(0, 300))}</code>` : ''}${offer.notChecked ? `\n<i>${escapeHtml(grantLineIn(offer.notChecked, lang))}</i>` : ''}`;
}

async function buttons2(hub: TelegramHub, ab: ActiveBinding, html: string, rows: string[][], rec: Parameters<TelegramHub['sendButtons']>[3], data: Obj): Promise<CopyMessage> {
  const shown = rows.map((r) => r.map((l) => l.slice(0, 60)));
  const id = await hub.sendButtons(ab, html, shown, rec, data);
  // What binds the same buttons again on this message after a restart (adoptCopy).
  return { messageId: hub.buttonMessageId(id) ?? 0, html, buttons: { rows: shown, rec, data } };
}

/** A refused call as a card: its whole command and his choices, or "on the Mac" when the message
 *  cannot show it whole (too long, a secret in it, hidden characters): then no Allow at all. */
async function sendAllowCard(hub: TelegramHub, ab: ActiveBinding, item: SuperQueueItem, o: { refusal: RefusalFact; offer?: GrantOffer; who: string | null; record: string; kind: 'refusal'; data?: Obj }): Promise<SendOutcome> {
  const r = o.refusal;
  const lead = o.who ? `${escapeHtml(o.who.slice(0, 60))} · ` : '';
  const shown = r.whole && shownWhole(r.input);
  const head = `⛔ ${lead}${ASK_LINES[langOf(ab)].refused}: <b>${escapeHtml(r.tool)}</b>`;
  if (!shown) {
    const html = `${head}\n<pre>${escapeHtml(visibleCommand(r.input).slice(0, 300))}…</pre>\n${escapeHtml(NOT_SHOWN_WHOLE_LINE[langOf(ab)])}`;
    const m = await buttons2(hub, ab, html, [[ALLOW_LABELS[langOf(ab)].notNeeded]], { kind: 'permission', sessionId: item.sessionId, singleUse: true },
      { ...(o.data ?? {}), queue: true, item: item.id, itemKind: o.data ? 'member' : 'refusal', refusal: true, choices: ['not_needed'] });
    remember(item.id, { ab, messages: [m] }, item);
    return { ok: true };
  }
  const sizes = o.offer ? o.offer.sizes : (['once'] as GrantSize[]);
  // A built-in safety check no Allow can lift: the one choice that works, asking for a rewrite.
  const { rows, choices } = o.offer?.rewrite
    ? { rows: [[ASK_LINES[langOf(ab)].rewrite, ALLOW_LABELS[langOf(ab)].notNeeded]], choices: ['rewrite', 'not_needed'] }
    : allowRows(sizes, o.who, 'not_needed', langOf(ab));
  const why = r.reason ? `\n${escapeHtml(redactSecrets(r.reason).slice(0, 300))}` : '';
  const html = `${head}${why}\n<pre>${escapeHtml(visibleCommand(r.input))}</pre>${ruleLine(o.offer, sizes, langOf(ab), true)}`;
  const m = await buttons2(hub, ab, html, rows, { kind: 'permission', sessionId: item.sessionId, singleUse: true },
    { ...(o.data ?? {}), queue: true, item: item.id, itemKind: o.data ? 'member' : 'refusal', refusal: true, choices, shown: shownKeyOf(r.tool, r.input) });
  remember(item.id, { ab, messages: [m] }, item);
  return { ok: true };
}

/** A child of a bound Super starts asking a permission: buttons, once per request (A4). */
async function onChildAsking(hub: TelegramHub, entry: ChatEntry): Promise<void> {
  const pq = entry.pendingQuestion;
  if (entry.status !== 'asking' || !pq?.isPermission) return;
  // Only the project's Super bot he last wrote on Telegram (owner 8 Dec 2026: per agent). Else the
  // Mac card (and the phone's push) only, nothing claimed (the turn-away flush sends it).
  const bots = [...hub.active.values()].filter((ab) => ab.target === 'super' && !ab.disabled && !!ab.contextRoot && entry.vault === ab.projectName && hub.awayFor(ab));
  if (!bots.length) return;
  // Claimed before any await: two `asking` emits for one request send one message.
  const claim = `req:${entry.sessionId}:${pq.requestId}`;
  if (sentItems.has(claim)) return;
  sentItems.add(claim);
  for (const ab of bots) {
    if (!ab.contextRoot) continue;
    const s = await readSuperState(ab.contextRoot);
    if (!s.enabled || !s.session || !Object.prototype.hasOwnProperty.call(s.children, entry.sessionId)) continue;
    const item = s.queue.find((q) => q.kind === 'permission' && q.state !== 'done' && q.sessionId === entry.sessionId && q.requestId === pq.requestId);
    if (!item) { sentItems.delete(claim); return; }
    // In Later (C11): nothing is claimed, so it goes when it returns (the flush, or a later change).
    if (laterKeys(s).has(laterKeyOf(item))) { sentItems.delete(claim); return; }
    if (sentItems.has(item.id)) return;
    sentItems.add(item.id);
    // Its copy from before a restart: taken back, never sent a second time. Not taken back YET
    // (a passing failure): let go, so the next change or flush tries again; nothing is sent.
    const kept = await adoptCopy(hub, ab, item).catch((err): SendOutcome => ({ ok: false, why: failure(err) }));
    if (kept && !('skipped' in kept) && !kept.ok) { sentItems.delete(claim); sentItems.delete(item.id); return; }
    if (kept) return;
    const job = s.children[entry.sessionId]?.brief ? `${escapeHtml(s.children[entry.sessionId].brief.slice(0, 60))} · ` : '';
    const command = pq.fullText ?? pq.text;
    // Main's own crew has no member: "for this job" at most (`who` null drops the member size).
    const { html, rows, choices } = permissionCard(job, pq.toolName, command, item.offer?.sizes ?? ['once'], null, item.offer, langOf(ab));
    const shownCall = itemCall(pq);
    const m = await buttons2(hub, ab, html, rows,
      { kind: 'permission', requestId: pq.requestId, sessionId: entry.sessionId, singleUse: true },
      { queue: true, item: item.id, choices, shown: shownKeyOf(shownCall.tool, shownCall.input) });
    kindOf.set(item.id, item.kind);
    remember(item.id, { ab, sessionId: entry.sessionId, requestId: pq.requestId, messages: [m] });
    return;
  }
}

async function onQueueButton(hub: TelegramHub, ab: ActiveBinding, rec: ButtonRecord & { data?: Obj }, idx: number): Promise<string | null> {
  const d = rec.data ?? {};
  const root = ab.contextRoot;
  if (!root) return LINES[langOf(ab)].stale;
  // A tap's choice: what the card listed at that index (two rows of two), else the old two buttons.
  const choices = Array.isArray(d.choices) ? (d.choices as string[]) : null;
  const choice = choices ? choices[idx] : idx === 0 ? 'once' : 'deny';
  const size = (choice === 'once' || choice === 'job' || choice === 'member' ? choice : undefined) as GrantSize | undefined;
  // What the card showed (its key, kept when it was sent): an Allow lands only on that call.
  const shownKey = typeof d.shown === 'string' ? { shownKey: d.shown } : {};
  if (d.itemKind === 'member') {
    if (rec.kind === 'permission' && d.refusal === true) return answerMemberPick(hub, ab, String(d.item), { kind: 'refusal', allow: !!size, ...(size ? { size } : {}), ...(choice === 'rewrite' ? { rewrite: true as const } : {}), ...shownKey });
    if (rec.kind === 'permission') return answerMemberPick(hub, ab, String(d.item), { kind: 'permission', allow: !!size, ...(size ? { size } : {}), ...shownKey });
    const labels = Array.isArray(d.labels) ? (d.labels as string[]) : [];
    const label = labels[idx];
    if (typeof label !== 'string') return LINES[langOf(ab)].stale;
    const question = String(d.question ?? '');
    const questions = Array.isArray(d.questions) ? (d.questions as { question: string }[]) : [{ question }];
    return answerMemberPick(hub, ab, String(d.item), { kind: 'question', questions, picked: { [question]: label } });
  }
  // A refused call of main's own crew (K2): Allow once / for this job, or not needed.
  if (rec.kind === 'permission' && d.itemKind === 'refusal') {
    const r = await answerOwnerItem(root, { record: 'main', item: String(d.item), via: 'telegram', answer: choice === 'rewrite' ? { kind: 'refusal', action: 'rewrite' } : { kind: 'refusal', action: size ? 'allow' : 'not_needed', ...(size ? { size } : {}) }, ...shownKey });
    return pickLine(r, sizeLine(size ?? 'not_needed', langOf(ab)), langOf(ab));
  }
  if (rec.kind === 'permission') {
    const r = await answerOwnerItem(root, { record: 'main', item: String(d.item), via: 'telegram', answer: { kind: 'permission', behavior: size ? 'allow' : 'deny', ...(size ? { size } : {}) }, ...shownKey });
    if (!r.ok && r.error === 'already_answered') return LINES[langOf(ab)].stale;
    return pickLine(r, sizeLine(size ?? 'deny', langOf(ab)), langOf(ab));
  }
  const labels = Array.isArray(d.labels) ? (d.labels as string[]) : [];
  const label = labels[idx];
  if (typeof label !== 'string') return LINES[langOf(ab)].stale;
  const question = String(d.question ?? '');
  if (d.itemKind === 'question') {
    const picked = buildQuestionPicks([{ question, options: labels.map((l) => ({ label: l })) }], { [question]: [label] });
    const r = await answerChildQuestion(root, 'main', { item: String(d.item), requestId: String(rec.requestId), picked });
    if (!r.ok) return r.error === 'no_window' ? LINES[langOf(ab)].waitingOnMac : LINES[langOf(ab)].stale;
    return `✓ ${label}`;
  }
  // The Super's own ask: still open? Then its answer is an owner turn under a Telegram ref.
  const s = await readSuperState(root);
  const item = s.queue.find((q) => q.id === d.item && q.kind === 'ask' && q.state !== 'done');
  if (!item || !s.enabled || !s.session) return LINES[langOf(ab)].stale;
  const questions = Array.isArray(d.questions) ? (d.questions as { question: string }[]) : [{ question }];
  const text = superAnswerText(item, questions, { [question]: label });
  // A step card (K4): his authorised tap is recorded on the card by the server before its text
  // goes; the text itself never approves anything.
  if (item.step) await recordStepAnswer(root, 'main', item.id, { kind: 'question', answers: { [question]: label } });
  const ok = await hub.injectText(ab, hub.syntheticUpdateId(), text, s.session);
  return ok ? `✓ ${label}` : null;
}

// ─── A child's owner card (sahip-karti-yerinde K7, D3) ─────────────────────────────────────

/** The card's own line as Telegram draws it: the command (hidden characters as visible escapes,
 *  secrets redacted) or the title, escaped. */
export function ownerCardLineHtml(spec: CardSpec): string {
  switch (spec.type) {
    case 'run': return `<pre>${escapeHtml(visibleCommand(spec.command))}</pre>`;
    case 'secret': return escapeHtml(redactSecrets(`🔑 ${spec.title} → ${spec.file}`));
    case 'checklist': return escapeHtml(redactSecrets(`📋 ${spec.title}`));
    case 'mcp': return escapeHtml(redactSecrets(`🔌 ${spec.servers.join(', ')}`));
    default: { const never: never = spec; void never; return ''; }
  }
}

/** The card's name in the reminder (plain text, one line). */
function ownerCardName(spec: CardSpec): string {
  switch (spec.type) {
    case 'run': return redactSecrets(spec.command).replace(/\s+/g, ' ').slice(0, 80);
    case 'secret': case 'checklist': return redactSecrets(spec.title).slice(0, 80);
    case 'mcp': return redactSecrets(spec.servers.join(', ')).slice(0, 80);
    default: { const never: never = spec; void never; return ''; }
  }
}

/** One message per child card: the job, the card's line, the kind's sentence, Remind and Not
 *  needed; a run card it can show whole adds its folder and ▶ Çalıştır first (run-kart-telefon). */
async function sendOwnerCard(hub: TelegramHub, ab: ActiveBinding, item: SuperQueueItem, who: string | null): Promise<SendOutcome> {
  const h = item.card;
  if (!h) return { skipped: true };
  let job = who ?? '';
  if (!job && ab.contextRoot) {
    const s = await readSuperState(ab.contextRoot).catch(() => null);
    job = s?.children?.[h.childId]?.brief?.trim() ?? '';
  }
  const lead = `✋ ${escapeHtml(ASK_LINES[langOf(ab)].waits(redactSecrets(job.slice(0, 80)) || null))}`;
  // A run card: ▶ Çalıştır when it can be shown whole, as written, in a proven folder (the button
  // keeps that folder and the command's hash: the press runs exactly them or nothing).
  const got = h.spec.type === 'run'
    ? await childRunOffer(ab, h, item.id).catch(() => ({ none: 'unavailable' as const }))
    : null;
  const offer = got && !('none' in got) ? got : null;
  const none = got && 'none' in got ? got.none : null;
  // Each card without Run says its own reason: a command it cannot show, a folder not proven, else the Mac.
  const line = h.spec.type !== 'run' ? OWNER_CARD_TELEGRAM_LINE[langOf(ab)][h.spec.type]
    : offer ? OWNER_CARD_TELEGRAM_LINE[langOf(ab)].run
      : none === 'not_showable' ? OWNER_CARD_TELEGRAM_RUN_MAC_LINE[langOf(ab)] : none === 'no_folder' ? RUN_LINES[langOf(ab)].noFolder : RUN_LINES[langOf(ab)].childMacOnly;
  const html = [lead, ownerCardLineHtml(h.spec), ...(offer ? [`${ASK_LINES[langOf(ab)].folder}: <code>${escapeHtml(offer.folder)}</code>`] : []), escapeHtml(line)].join('\n');
  const rows = offer
    ? [[OWNER_CARD_SAYS[langOf(ab)].run], [OWNER_CARD_SAYS[langOf(ab)].remind], [OWNER_CARD_SAYS[langOf(ab)].notNeeded]]
    : [[OWNER_CARD_SAYS[langOf(ab)].remind], [OWNER_CARD_SAYS[langOf(ab)].notNeeded]];
  const data: Obj = offer
    ? { item: item.id, choices: ['run', 'remind', 'not_needed'], cmdHash: offer.cmdHash, root: offer.root }
    : { item: item.id, choices: ['remind', 'not_needed'] };
  const m = await buttons2(hub, ab, html, rows,
    { kind: 'owner-card', sessionId: h.postingSession, cardRef: h.cardRef, singleUse: true }, data);
  remember(item.id, { ab, messages: [m] }, item);
  return { ok: true };
}

/** The open item a child-card button names: still open, still that very card. */
function openCardItem(queue: readonly SuperQueueItem[], itemId: string, rec: ButtonRecord): SuperQueueItem | undefined {
  return queue.find((q) => q.id === itemId && q.state !== 'done' && !!q.card && q.card.cardRef === rec.cardRef && q.card.postingSession === rec.sessionId);
}

/** A tap on a child card's message (authorised and single use: the hub checked the binding, the
 *  chat, the message and its text). Remind marks the item; Not needed closes it. Its ▶ Çalıştır
 *  is runs.ts's (`pressChildRun`, ahead of this handler): reaching here, it runs nothing. A
 *  message from before `choices` reads its two buttons by index. */
async function onOwnerCardButton(ab: ActiveBinding, rec: ButtonRecord & { data?: Obj }, idx: number): Promise<string | null> {
  const root = ab.contextRoot;
  if (ab.target !== 'super' || ab.disabled || !root) return LINES[langOf(ab)].stale;
  const itemId = String(rec.data?.item ?? '');
  const choices = Array.isArray(rec.data?.choices) ? rec.data.choices as string[] : ['remind', 'not_needed'];
  const choice = choices[idx];
  const s = await readSuperState(root).catch(() => null);
  if (!s?.enabled || !openCardItem(s.queue, itemId, rec)) return LINES[langOf(ab)].stale;
  if (choice === 'remind') {
    const got = { marked: false };
    await updateSuperState(root, (draft) => {
      const q = openCardItem(draft.queue, itemId, rec);
      if (q) { q.remindAt = Date.now(); got.marked = true; }
    });
    return got.marked ? OWNER_CARD_SAYS[langOf(ab)].remindDone : LINES[langOf(ab)].stale;
  }
  if (choice === 'not_needed') {
    const l = ownerCardLookup(rec.sessionId ?? '', rec.cardRef ?? '');
    if (!l || !(await closeOwnerItemForCard(l, 'not_needed'))) return LINES[langOf(ab)].stale;
    dropOwnerReceipts(l.target, { cardRef: l.handle.cardRef });
    return OWNER_CARD_SAYS[langOf(ab)].notNeededDone;
  }
  return LINES[langOf(ab)].stale;
}

/**
 * He is back at the Mac: ONE desktop notification naming every card he asked to be reminded of
 * (every bound Super), through the owner-question banner path; the marks clear. Clicking it opens
 * the Super's stage, where the slot draws the card.
 */
export async function remindMarkedCards(hub: TelegramHub): Promise<number> {
  const names: string[] = [];
  let link: string | null = null;
  let lang: RoomLang | null = null;
  for (const ab of [...hub.active.values()]) {
    if (ab.target !== 'super' || ab.disabled || !ab.contextRoot) continue;
    const s = await readSuperState(ab.contextRoot).catch(() => null);
    if (!s?.queue.some((q) => q.remindAt && q.card)) continue;
    lang ??= langOf(ab);
    const got = { session: null as string | null };
    await updateSuperState(ab.contextRoot, (draft) => {
      got.session = draft.session ?? null;
      for (const q of draft.queue) {
        if (!q.remindAt) continue;
        if (q.card && q.state !== 'done') names.push(`${ownerCardName(q.card.spec)}`);
        delete q.remindAt;
      }
    });
    if (!link && got.session) { try { link = buildAppLink({ kind: 'session', vault: ab.projectName, claudeId: got.session }); } catch { link = null; } }
  }
  if (!names.length) return 0;
  postOwnerCardRemind(OWNER_CARD_SAYS[lang ?? 'en'].remindTitle, names.join(' · ').slice(0, 300), link);
  return names.length;
}

/** Test seam. */
export function _resetTelegramAsks(): void { sentItems.clear(); copies.clear(); kindOf.clear(); kept.clear(); }
