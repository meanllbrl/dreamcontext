import { useCallback, useLayoutEffect, useSyncExternalStore } from 'react';
import { threadBucketDraft, threadBucketHost } from '../agents/agentsChannelHost';
import { readScratch } from '../sleepy/chat/composerScratch';
import { readPendingVoice } from '../../lib/voice/pendingVoice';
import { registerUnsentSource } from '../../lib/unsentText';
import type { HandoffIntent } from './threadsModel';

/**
 * Every message he sends from a Threads box (a channel's, a thread's, an agent's) is ONE record
 * here: its id, its box, the post or channel it belongs to, its words (his files are named in
 * them), and where it stands. It is written before the send and removed only when the server says
 * it has the message, so there is always exactly one answer to "did it go":
 *
 *  - `waiting`: on its way.
 *  - `failed`: it did not go. It waits above its box with Try again and Remove, whoever left the
 *    box meanwhile, and the window says so until he has looked (`useUnsent`).
 *  - no record: the server has it (or he removed it). Nothing can bring it back into a box.
 *
 * The record is kept on this device, one key each (two windows never overwrite each other's), so a
 * reload loses nothing: one that was on its way when the page went is shown as not sent. Try again
 * sends the same id, and the server takes an id once (`say-once.ts`), so a message whose answer was
 * lost starts no second job.
 *
 * The field is not part of this: a message that left it never returns to it, so what he writes
 * meanwhile, and the post he began it under, stay as they are.
 */

/** Where a send goes: under a post (`ref`), or a new message of his in a channel (null = All). */
export type SendPlace = { ref: string } | { channel: string | null };

/** A whole message as he sent it: its words, its own place, and who gets it how. */
export interface SentMessage {
  readonly text: string;
  readonly place: SendPlace;
  /** Whose box it is, for the window's line ("#pulse", "Atlas"). */
  readonly where: string;
  /** The post it answers, when its box can move to another one. */
  readonly about?: string;
  readonly intent: HandoffIntent;
  readonly mentions: readonly { target: string; intent: HandoffIntent }[];
}

export interface OutMessage extends SentMessage {
  readonly id: string;
  /** The box's draft bucket. */
  readonly box: string;
  readonly at: number;
  readonly state: 'waiting' | 'failed';
  /** Why it did not go (an i18n key). */
  readonly why: string;
  /** He closed the window's line about it: it still waits above its box. */
  readonly closed?: boolean;
}

/** A box holding something of his that did not go and that he has not been shown yet. */
export interface Unsent {
  readonly id: string; readonly where: string; readonly place: SendPlace;
  /** Its words, for a line whose box cannot be opened any more. */
  readonly text?: string;
}

/** One message drawn where it will stand, before the server's copy of it (owner 2026-12-26: what he
 *  sent came on screen only after the answer and a refetch). */
export interface GoingMessage {
  readonly id: string; readonly place: SendPlace; readonly text: string; readonly at: number;
  /** The server has it; its copy is not drawn yet. */
  readonly landed: boolean;
}
/** How long a landed message waits for its copy (a view that filters it out never draws one). */
const LANDED_KEEP_MS = 30_000;

const KEY = 'dreamcontext:threads-out:';
const NOT_SENT = 'threads.say.failed';
const records = new Map<string, OutMessage>();
/** Records the device could not store (quota, private mode): only this page has them. */
const memoryOnly = new Set<string>();
const shown = new Set<string>();
/** Boxes that closed over a voice note still being written out: it waits on the box's host. */
const left = new Map<string, Unsent>();
/** Every box that ever did: whether it still holds the note is read from its host. */
const ownVoiceBoxes = new Set<string>();
const subs = new Set<() => void>();
const NONE: readonly OutMessage[] = Object.freeze([]);
let failedOf = new Map<string, readonly OutMessage[]>();
let unsent: readonly Unsent[] = [];
/** What is on its way or just landed, drawn in its place until the server's own copy is there. */
let going: readonly GoingMessage[] = [];
/** Messages the server has, kept for the eye only (never stored) until their copy is drawn. */
const landed = new Map<string, OutMessage>();
let seq = 0;

function store(): Storage | null {
  try { return typeof localStorage === 'undefined' ? null : localStorage; } catch { return null; }
}

function write(m: OutMessage): void {
  try {
    const s = store();
    if (!s) throw new Error('no store');
    s.setItem(KEY + m.id, JSON.stringify(m));
    memoryOnly.delete(m.id);
  } catch { memoryOnly.add(m.id); }
}

function erase(id: string): void {
  records.delete(id);
  memoryOnly.delete(id);
  shown.delete(id);
  try { store()?.removeItem(KEY + id); } catch { /* nothing was stored */ }
}

/** Read a stored record (written by another version, or damaged): whole, or null. */
function coerce(raw: string | null): OutMessage | null {
  try {
    const o = JSON.parse(raw ?? '') as Partial<OutMessage> & { place?: { ref?: unknown; channel?: unknown } };
    if (typeof o.id !== 'string' || typeof o.box !== 'string' || typeof o.text !== 'string' || typeof o.where !== 'string') return null;
    const p = o.place;
    if (!p || !(typeof p.ref === 'string' || p.channel === null || typeof p.channel === 'string')) return null;
    return {
      ...(o as OutMessage), state: 'failed', at: typeof o.at === 'number' ? o.at : 0,
      why: typeof o.why === 'string' && o.why ? o.why : NOT_SENT,
      intent: o.intent === 'fyi' ? 'fyi' : 'job', mentions: Array.isArray(o.mentions) ? o.mentions : [],
    };
  } catch { return null; }
}

/** The answers the views read: rebuilt once per change, so a render never sees half of one. */
function changed(): void {
  const all = [...records.values()].sort((a, b) => a.at - b.at);
  failedOf = new Map();
  const says = new Map<string, Unsent>(left);
  for (const m of all) {
    if (m.state !== 'failed') continue;
    failedOf.set(m.box, [...(failedOf.get(m.box) ?? []), m]);
    if (!shown.has(m.id) && !m.closed) says.set(m.box, { id: m.box, where: m.where, place: m.place, text: m.text });
  }
  unsent = [...says.values()];
  going = [...all.filter((m) => m.state === 'waiting'), ...landed.values()].sort((a, b) => a.at - b.at)
    .map((m) => ({ id: m.id, place: m.place, text: m.text, at: m.at, landed: landed.has(m.id) }));
  for (const fn of [...subs]) fn();
}

function put(m: OutMessage): void {
  records.set(m.id, m);
  write(m);
  changed();
}

/** A page that starts takes over what the last one left: a send it did not see end did not go. */
function takeOver(): void {
  const s = store();
  if (!s) return;
  try {
    for (let i = 0; i < s.length; i++) {
      const k = s.key(i);
      const m = k?.startsWith(KEY) ? coerce(s.getItem(k)) : null;
      if (m && KEY + m.id === k) records.set(m.id, m);
    }
  } catch { /* unreadable: this page starts with none */ }
  changed();
}
takeOver();

// Another window of his sent it, or removed it: it is gone here too.
if (typeof window !== 'undefined') {
  window.addEventListener?.('storage', (e) => {
    if (!e.key?.startsWith(KEY) || e.newValue !== null) return;
    if (records.delete(e.key.slice(KEY.length))) changed();
  });
}

// A reload the window starts itself waits for what only this page knows: a send on its way, a
// message the device could not store, a voice note its box closed over.
registerUnsentSource(() => [...records.values()].some((m) => m.state === 'waiting' || memoryOnly.has(m.id))
  || [...ownVoiceBoxes].some((box) => { const h = threadBucketHost(box); return !!h && readPendingVoice(h).length > 0; }));

function newId(): string {
  // `randomUUID` needs a secure page; `getRandomValues` does not.
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** He sent it: its record is there before the request is. Returns the id the server takes once. */
export function sendStarted(box: string, m: SentMessage): string {
  const id = newId();
  seq = Math.max(seq + 1, Date.now());
  put({ ...m, id, box, at: seq, state: 'waiting', why: NOT_SENT });
  return id;
}

/** The server has it. */
export function sendLanded(id: string): void {
  const m = records.get(id);
  erase(id);
  if (m) {
    landed.set(id, m);
    setTimeout(() => { if (landed.delete(id)) changed(); }, LANDED_KEEP_MS);
  }
  changed();
}

const placeKey = (p: SendPlace): string => ('ref' in p ? `r:${p.ref}` : `c:${p.channel ?? ''}`);
export function goingFor(all: readonly GoingMessage[], place: SendPlace): readonly GoingMessage[] {
  const key = placeKey(place);
  return all.filter((g) => placeKey(g.place) === key);
}

/** The ones to draw (pure): a message whose own copy the view's data holds (`kept`: the ids of his
 *  messages there) is drawn by that copy, never twice. Known by its id, never by its words: the server
 *  may keep those another way, and he may say the same word twice. */
export function stillGoing(mine: readonly GoingMessage[], kept: ReadonlySet<string>): readonly GoingMessage[] {
  return mine.length === 0 ? mine : mine.filter((g) => !kept.has(g.id));
}

export function readGoing(): readonly GoingMessage[] {
  return going;
}

export function useGoing(): readonly GoingMessage[] {
  return useSyncExternalStore(subscribeOutbox, readGoing, readGoing);
}

/** It did not go: `why` is an i18n key. */
export function sendFailed(id: string, why: string): void {
  const m = records.get(id);
  if (!m) return;
  shown.delete(id);
  put({ ...m, state: 'failed', why, closed: false });
}

/** The server's own data holds these messages of his (`kept`: their ids), so one marked as not sent
 *  did go: only its answer was lost. Its record goes, and with it the false line and Try again. One
 *  still on its way is left to its own answer. */
export function serverHolds(kept: ReadonlySet<string>): void {
  const gone = [...records.values()].filter((m) => m.state === 'failed' && kept.has(m.id));
  if (gone.length === 0) return;
  for (const m of gone) erase(m.id);
  changed();
}

/** Every view that reads his messages from the server says which it holds. Asked again when a send
 *  ends too (`now`): the copy can be there before the lost answer is known to be lost. */
export function useServerHolds(kept: ReadonlySet<string>, now: readonly GoingMessage[]): void {
  useLayoutEffect(() => { serverHolds(kept); }, [kept, now]);
}

/** Try again: the same message, on its way once more. Null = it is on its way already, or gone. */
export function sendAgain(id: string): OutMessage | null {
  const m = records.get(id);
  if (!m || m.state !== 'failed') return null;
  const next: OutMessage = { ...m, state: 'waiting' };
  put(next);
  return next;
}

/** He removed it. */
export function dropMessage(id: string): void {
  erase(id);
  changed();
}

/** What did not go from this box, in the order he sent it. */
export function readFailed(box: string): readonly OutMessage[] {
  return failedOf.get(box) ?? NONE;
}

export function readUnsent(): readonly Unsent[] {
  return unsent;
}

/** The box closed while a voice note of his was still being written out: it waits there, not sent. */
export function voiceLeftBehind(box: string, where: string, place: SendPlace): void {
  left.set(box, { id: box, where, place });
  ownVoiceBoxes.add(box);
  changed();
}

/** He is looking at the box that holds it: the window need not say it any more. */
export function unsentShown(box: string): void {
  if (!unsent.some((u) => u.id === box)) return;
  left.delete(box);
  for (const m of readFailed(box)) shown.add(m.id);
  changed();
}

/** He closed the window's line. Kept with the record, so a reload does not say it again. */
export function unsentClosed(box: string): void {
  left.delete(box);
  for (const m of readFailed(box)) if (!m.closed) { const next = { ...m, closed: true }; records.set(m.id, next); write(next); }
  changed();
}

/**
 * Nothing of his is in the box: no words, no chip, no voice note or message waiting for its words,
 * no send on its way, no take in the microphone, no finger on the box. Read from the stores
 * themselves, never from a render: what he holds goes from one of them to the next within one tick
 * (words to a send, a chip to a waiting message), and a render in between saw none. The box's post
 * may change only on this answer. A message that did not go does not hold it: it carries its post.
 */
export function boxAtRest(box: string, host: object, hand: { take: boolean; press: boolean }): boolean {
  return !hand.take && !hand.press && ![...records.values()].some((m) => m.box === box && m.state === 'waiting')
    && threadBucketDraft(box) === '' && readScratch(box).attachments.length === 0 && readPendingVoice(host).length === 0;
}

export function subscribeOutbox(fn: () => void): () => void {
  subs.add(fn);
  return () => { subs.delete(fn); };
}

export function useFailed(box: string): readonly OutMessage[] {
  const read = useCallback(() => readFailed(box), [box]);
  return useSyncExternalStore(subscribeOutbox, read, read);
}

export function useUnsent(): readonly Unsent[] {
  return useSyncExternalStore(subscribeOutbox, readUnsent, readUnsent);
}
