/**
 * The owner's access and draft cards (slack-izin-profili C4, D11): ONE record per card, shared by
 * its Telegram copy and its Mac copy. The first answer wins and closes both; a later one hears
 * "Bu istek artık geçerli değil."
 *
 * Stored beside the person profiles, OUTSIDE the brain: `~/.dreamcontext/access/<scope>/cards.json`
 * (0600 in 0700 folders, one writer: this module). A card holds a non-owner's words and a draft
 * that has not been sent, so it never sits where a room agent, a sync or a commit could read it.
 *
 * Who answers a card: only the Telegram press (past the hub's presser check) and the Mac card with
 * the owner key (`routes/access.ts`). It is NOT a Super queue item: the queue's pump delivers items
 * to a Super as event turns, and a non-owner's words must never reach a Super unpressed (G0). So
 * `super queue allow`, the card actions, the phone page and the bar dismiss cannot answer it by
 * construction.
 *
 * Every card keeps the CHECK behind it and the two lists its lasting choices write (izin-genis C3).
 * The file carries its own hash, trusted as `people.json` is: within a process only what it last
 * wrote, after a start a file whose hash is its own. A file changed from outside keeps its cards
 * open for his press, but their checks read as failed, so no grant ever releases one.
 */
import { createHash, randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readJsonUnder, writeJsonUnder, type RoomKey } from '../../lib/telegram/config.js';
import type { RoomLang } from '../../lib/telegram/room-lines.js';
import { ACCESS_SCOPE_RE, PERSON_ID_RE, accessBase } from '../../lib/access/profiles.js';
import { failedCheck, isDomainId, isGrantId, isMessageDomain, readCheck, type Check, type DomainId, type GrantId, type MessageDomain } from '../../lib/access/domains.js';

export type CardKind = 'access' | 'draft' | 'request';
/** The access card's four choices (D11, drawing A); the draft card's two and its two lasting ones
 *  (`always`: send and always share; `deny`: never share); a request card's two and its `always`. */
export type AccessChoice = 'always' | 'once' | 'typed' | 'deny';
export type DraftChoice = 'send' | 'drop' | 'always' | 'deny';
/** A room request card (slack-uye-botlari C2): Onayla / Reddet, never `send|drop`. */
export type RequestChoice = 'approve' | 'reject' | 'always';
export type CardChoice = AccessChoice | DraftChoice | RequestChoice;

export const CARD_ID_RE = /^[a-f0-9]{16}$/;
/** How long "Kendim yazayım" waits for his next private text (D11). */
export const CAPTURE_TTL_MS = 10 * 60_000;
/** An answered card is forgotten after this. */
const ANSWERED_KEEP_MS = 7 * 24 * 3600_000;
/** An open card nobody answered is dropped after this (its person writes again). */
const OPEN_KEEP_MS = 14 * 24 * 3600_000;
/** At most this many open access cards per room (D15); past it, new people are dropped. */
export const ROOM_OPEN_CARDS_MAX = 5;

export interface AccessCard {
  id: string;
  card: CardKind;
  /** The card's agent (`AgentLink.key`): a Telegram binding's key, or `slack:<scope>:<target>`. Its
   *  room is found through the registry by this key (slack-uye-botlari C2 "card addresses"). */
  bot: string;
  /** The Telegram binding that carries the card's copy when it is not `bot` itself (a Slack agent's
   *  copy rides its own bot, else the Super's). Absent: the copy, if any, rides `bot`. */
  copyBot?: string;
  target: string;
  room: RoomKey;
  roomTitle: string;
  carrier: 'telegram' | 'slack';
  person: string;
  personLabel: string;
  /** The person was new (`asked`) when the card was made. */
  isNew: boolean;
  /** The first card of this room: it says a room answer is seen by everyone there. */
  firstInRoom: boolean;
  /** The person's waiting messages, in order (an access card); the question (a draft card). */
  words: string[];
  /** A transient label of the question (never saved as a permission: plan izin-domain D5). */
  topic: string;
  /** What the check behind this card found (izin-genis C1). From before, or from a file this app did
   *  not write: failed. */
  check: Check;
  /** What its "Always" saves for good, and what its "Never" refuses for good (`lastingGrant` when it
   *  opened, or when the person's words last joined it). Empty: the card has no such button. */
  grants: GrantId[];
  refuses: DomainId[];
  kind: 'info' | 'change';
  /** A Slack thread the answer lands in. */
  thread?: string;
  /** An access card: the person's newest message, where the working reaction goes. */
  msgId?: string;
  /** The language of the person's words: what the room's fixed lines about the card are written in. */
  lang?: RoomLang;
  /** A draft card: exactly what would be sent, and why the judge stopped it. */
  draft?: string;
  why?: string;
  /** A draft card from `room say`: its request, the files it named and its spoken summary. */
  requestId?: string;
  files?: string[];
  voice?: { title: string; text: string };
  /** A draft card: the one-time line of "Yalnız bu soruya" it was judged with, and the domains his
   *  press on that question or request opened for this one answer. */
  once?: string;
  onceDomains?: MessageDomain[];
  /** A yes on this card also opens its job, and the card says so (izin-varsayilan C9): a request card
   *  or a first-time card about a job, or a draft inside a running one. What a press opens is what
   *  the pressed COPY said, so the flag travels with the copy too. */
  job?: true;
  /** The request whose job the words of an access card continue. */
  of?: string;
  /** An access card: the thread and message of each of `words`, in the same order. */
  places?: { thread?: string; msgId?: string }[];
  at: number;
  /** The Telegram copy's message. */
  tg?: { messageId: number };
  /** A request card: the hash of the request's words and summary the card showed (Onayla presses
   *  only while the request still matches it). */
  wordsHash?: string;
  /** A request card: the request's summary, shown whole. */
  summary?: string;
  /** "Kendim yazayım" pressed on Telegram: his next private text fills it until this time. */
  capture?: number;
  /** `grant`: nobody pressed it; a grant he gave meanwhile covers what waited on it. */
  answered?: { choice: CardChoice; at: number; via: AnsweredVia };
}

/** The Telegram binding a card's copy rides (its press and its close go through it). */
export const copyBotOf = (c: Pick<AccessCard, 'bot' | 'copyBot'>): string => c.copyBot ?? c.bot;

export type AnsweredVia = 'telegram' | 'mac' | 'grant';

interface CardFile { v: 1; cards: AccessCard[]; hash?: string }

export function cardsFile(scope: string, home: string = homedir()): string {
  if (!ACCESS_SCOPE_RE.test(scope)) throw new Error('invalid access scope');
  return join(accessBase(home), scope, 'cards.json');
}

const isStr = (v: unknown): v is string => typeof v === 'string';
const CHOICES = new Set(['always', 'once', 'typed', 'deny', 'send', 'drop', 'approve', 'reject']);

function isCard(v: unknown): v is AccessCard {
  const c = v as Record<string, unknown> | null;
  return !!c && isStr(c.id) && CARD_ID_RE.test(c.id) && (c.card === 'access' || c.card === 'draft' || c.card === 'request')
    && isStr(c.bot) && (c.copyBot === undefined || isStr(c.copyBot)) && isStr(c.target) && (typeof c.room === 'number' || isStr(c.room)) && isStr(c.roomTitle)
    && (c.carrier === 'telegram' || c.carrier === 'slack') && isStr(c.person) && PERSON_ID_RE.test(c.person) && isStr(c.personLabel)
    && Array.isArray(c.words) && (c.words as unknown[]).every(isStr) && isStr(c.topic) && (c.kind === 'info' || c.kind === 'change')
    && typeof c.at === 'number' && (c.msgId === undefined || isStr(c.msgId)) && (c.lang === undefined || c.lang === 'tr' || c.lang === 'en')
    && (c.answered === undefined || (!!c.answered && typeof c.answered === 'object' && CHOICES.has(String((c.answered as Record<string, unknown>).choice))));
}

/** A card's lists and check as read. A card from before izin-genis has one list (`domains`), which its
 *  buttons grant and refuse alike, so they still do what they show; its check reads as failed. */
function cleanCard(c: AccessCard, trusted: boolean): AccessCard {
  const { domains, ...rest } = c as AccessCard & { domains?: unknown };
  const list = <T>(v: unknown, is: (x: unknown) => x is T): T[] => (Array.isArray(v) ? [...new Set((v as unknown[]).filter(is))] : []);
  const once = list(c.onceDomains, isMessageDomain);
  delete rest.onceDomains;
  if (!trusted || rest.job !== true) delete rest.job;
  if (!trusted || !isStr(rest.of)) delete rest.of;
  if (!Array.isArray(rest.places) || rest.places.length !== c.words.length || !rest.places.every((p) => !!p && typeof p === 'object')) delete rest.places;
  return {
    ...rest,
    check: trusted ? readCheck(c.check) : failedCheck(),
    grants: list(c.grants ?? domains, isGrantId),
    refuses: list(c.refuses ?? domains, isDomainId),
    ...(once.length && trusted ? { onceDomains: once } : {}),
  };
}

const hashOf = (cards: readonly AccessCard[]): string => createHash('sha256').update(JSON.stringify(['dreamcontext-access-cards-v1', cards])).digest('hex');

/** The hash this process last wrote, per file: a file whose hash differs was written by someone else. */
const written = new Map<string, string>();

export function readCards(scope: string, home: string = homedir()): AccessCard[] {
  let file: string;
  try { file = cardsFile(scope, home); } catch { return []; }
  const r = readJsonUnder(accessBase(home), file);
  if (!r.ok) return [];
  const v = r.value as Partial<CardFile> | null;
  if (!v || v.v !== 1 || !Array.isArray(v.cards)) return [];
  const known = written.get(file);
  const trusted = typeof v.hash === 'string' && v.hash === hashOf(v.cards) && (known === undefined || known === v.hash);
  if (trusted && known === undefined) written.set(file, v.hash as string);
  return v.cards.filter(isCard).map((c) => cleanCard(c, trusted));
}

function writeCards(scope: string, cards: AccessCard[], home: string, now: number): void {
  const file = cardsFile(scope, home);
  // As JSON keeps it (no `undefined`): the hash is read back over the same text.
  const keep = JSON.parse(JSON.stringify(cards.filter((c) => (c.answered ? now - c.answered.at < ANSWERED_KEEP_MS : now - c.at < OPEN_KEEP_MS)))) as AccessCard[];
  const hash = hashOf(keep);
  writeJsonUnder(accessBase(home), file, { v: 1, cards: keep, hash } satisfies CardFile, home);
  written.set(file, hash);
}

/** Tests only: forget what this process wrote (a restart). */
export function _resetCardMemory(): void { written.clear(); }

export function newCardId(): string { return randomBytes(8).toString('hex'); }

/** One card added. */
export function putCard(scope: string, card: AccessCard, home: string = homedir(), now: number = Date.now()): void {
  writeCards(scope, [...readCards(scope, home).filter((c) => c.id !== card.id), card], home, now);
}

/** One card changed in place (its Telegram copy, a waiting word, a capture time). Null when gone. */
export function updateCard(scope: string, id: string, patch: (c: AccessCard) => void, home: string = homedir(), now: number = Date.now()): AccessCard | null {
  const cards = readCards(scope, home);
  const c = cards.find((x) => x.id === id);
  if (!c) return null;
  patch(c);
  writeCards(scope, cards, home, now);
  return c;
}

export function getCard(scope: string, id: string, home: string = homedir()): AccessCard | null {
  if (!CARD_ID_RE.test(id)) return null;
  return readCards(scope, home).find((c) => c.id === id) ?? null;
}

/** The open (unanswered) cards: all, or a room's, or one person's in a room. */
export function openCards(scope: string, home: string = homedir(), where?: { bot?: string; room?: RoomKey; person?: string; card?: CardKind; requestId?: string }): AccessCard[] {
  return readCards(scope, home).filter((c) => !c.answered
    && (where?.bot === undefined || c.bot === where.bot)
    && (where?.requestId === undefined || c.requestId === where.requestId)
    && (where?.room === undefined || c.room === where.room)
    && (where?.person === undefined || c.person === where.person)
    && (where?.card === undefined || c.card === where.card));
}

/** Does this card offer this choice? A lasting one only when it has something to save. */
export function cardOffers(c: Pick<AccessCard, 'card' | 'grants' | 'refuses'>, choice: CardChoice): boolean {
  if (choice === 'always') return c.grants.length > 0;
  if (c.card === 'access') return choice === 'once' || choice === 'typed' || choice === 'deny';
  if (c.card === 'request') return choice === 'approve' || choice === 'reject';
  return choice === 'send' || choice === 'drop' || (choice === 'deny' && c.refuses.length > 0);
}

/**
 * The first answer wins (C4): an open card becomes answered and is returned; an answered or
 * unknown one returns null (the caller says "Bu istek artık geçerli değil."). The choice must be
 * one the card offers (`shown`: the lists the pressed copy carried, when it is older than the
 * card); a grant that covers the card answers it with no press, so there is nothing to offer.
 */
export function claimCard(scope: string, id: string, choice: CardChoice, via: AnsweredVia, home: string = homedir(), now: number = Date.now(), shown?: Pick<AccessCard, 'grants' | 'refuses'>): AccessCard | null {
  if (!CARD_ID_RE.test(id)) return null;
  const cards = readCards(scope, home);
  const c = cards.find((x) => x.id === id);
  if (!c || c.answered) return null;
  if (via !== 'grant' && !cardOffers({ card: c.card, grants: shown?.grants ?? c.grants, refuses: shown?.refuses ?? c.refuses }, choice)) return null;
  c.answered = { choice, at: now, via };
  delete c.capture;
  writeCards(scope, cards, home, now);
  return c;
}
