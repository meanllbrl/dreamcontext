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
 */
import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readJsonUnder, writeJsonUnder, type RoomKey } from '../../lib/telegram/config.js';
import type { RoomLang } from '../../lib/telegram/room-lines.js';
import { ACCESS_SCOPE_RE, PERSON_ID_RE, accessBase } from '../../lib/access/profiles.js';
import { isDomainId, type DomainId } from '../../lib/access/domains.js';

export type CardKind = 'access' | 'draft' | 'request';
/** The access card's four choices (D11, drawing A), the draft card's two and a request card's two. */
export type AccessChoice = 'always' | 'once' | 'typed' | 'deny';
export type DraftChoice = 'send' | 'drop';
/** A room request card (slack-uye-botlari C2): Onayla / Reddet, never `send|drop`. */
export type RequestChoice = 'approve' | 'reject';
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
  /** An access card: the domains its "Always" grants and its "Never" refuses (the message's
   *  grantable domains not yet granted, at open). Absent on a card from before domains = none. */
  domains?: DomainId[];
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
  /** The one-time line of "Yalnız bu soruya" the draft was judged with. */
  once?: string;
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
  answered?: { choice: CardChoice; at: number; via: 'telegram' | 'mac' };
}

/** The Telegram binding a card's copy rides (its press and its close go through it). */
export const copyBotOf = (c: Pick<AccessCard, 'bot' | 'copyBot'>): string => c.copyBot ?? c.bot;

interface CardFile { v: 1; cards: AccessCard[] }

export function cardsFile(scope: string, home: string = homedir()): string {
  if (!ACCESS_SCOPE_RE.test(scope)) throw new Error('invalid access scope');
  return join(accessBase(home), scope, 'cards.json');
}

const isStr = (v: unknown): v is string => typeof v === 'string';
const CHOICES = new Set(['always', 'once', 'typed', 'deny', 'send', 'drop', 'approve', 'reject']);

function isCard(v: unknown): v is AccessCard {
  const c = v as Record<string, unknown> | null;
  // Only catalog domains are kept; any other shape reads as none (no Always).
  if (c && c.domains !== undefined) c.domains = Array.isArray(c.domains) ? [...new Set((c.domains as unknown[]).filter(isDomainId))] : [];
  return !!c && isStr(c.id) && CARD_ID_RE.test(c.id) && (c.card === 'access' || c.card === 'draft' || c.card === 'request')
    && isStr(c.bot) && (c.copyBot === undefined || isStr(c.copyBot)) && isStr(c.target) && (typeof c.room === 'number' || isStr(c.room)) && isStr(c.roomTitle)
    && (c.carrier === 'telegram' || c.carrier === 'slack') && isStr(c.person) && PERSON_ID_RE.test(c.person) && isStr(c.personLabel)
    && Array.isArray(c.words) && (c.words as unknown[]).every(isStr) && isStr(c.topic) && (c.kind === 'info' || c.kind === 'change')
    && typeof c.at === 'number' && (c.msgId === undefined || isStr(c.msgId)) && (c.lang === undefined || c.lang === 'tr' || c.lang === 'en')
    && (c.answered === undefined || (!!c.answered && typeof c.answered === 'object' && CHOICES.has(String((c.answered as Record<string, unknown>).choice))));
}

export function readCards(scope: string, home: string = homedir()): AccessCard[] {
  let file: string;
  try { file = cardsFile(scope, home); } catch { return []; }
  const r = readJsonUnder(accessBase(home), file);
  if (!r.ok) return [];
  const v = r.value as Partial<CardFile> | null;
  if (!v || v.v !== 1 || !Array.isArray(v.cards)) return [];
  return v.cards.filter(isCard);
}

function writeCards(scope: string, cards: AccessCard[], home: string, now: number): void {
  const keep = cards.filter((c) => (c.answered ? now - c.answered.at < ANSWERED_KEEP_MS : now - c.at < OPEN_KEEP_MS));
  writeJsonUnder(accessBase(home), cardsFile(scope, home), { v: 1, cards: keep } satisfies CardFile, home);
}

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

/**
 * The first answer wins (C4): an open card becomes answered and is returned; an answered or
 * unknown one returns null (the caller says "Bu istek artık geçerli değil."). The choice must fit
 * the card's kind.
 */
export function claimCard(scope: string, id: string, choice: CardChoice, via: 'telegram' | 'mac', home: string = homedir(), now: number = Date.now()): AccessCard | null {
  if (!CARD_ID_RE.test(id)) return null;
  const cards = readCards(scope, home);
  const c = cards.find((x) => x.id === id);
  if (!c || c.answered) return null;
  const fits = c.card === 'access' ? ['always', 'once', 'typed', 'deny'].includes(choice)
    : c.card === 'request' ? ['approve', 'reject', 'always'].includes(choice) : ['send', 'drop'].includes(choice);
  if (!fits) return null;
  // "Always" grants the card's domains: a card with none (only `other`, a failed judge, or a card
  // from before domains) has nothing to grant.
  if (choice === 'always' && !c.domains?.length) return null;
  c.answered = { choice, at: now, via };
  delete c.capture;
  writeCards(scope, cards, home, now);
  return c;
}
