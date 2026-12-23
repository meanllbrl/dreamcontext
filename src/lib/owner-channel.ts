import { resolve } from 'node:path';

/**
 * Per agent: the channel the owner LAST wrote to it from (owner, 8 Dec 2026: "eğer kişi ilgili
 * agent'ta telegramdan yazdıysa telegramdan bildirim ve cevap alır, ama başka bir agent'ta mobil
 * uygulamadan yazdıysa ... o uygulamadan bildirim ve yanıt alır").
 *
 * An agent is one Super: a project's main Super or an AI Team member's own Super. Every outward
 * path reads THIS record and nothing else to pick where a reply, a question, a progress line or a
 * push goes:
 *
 *   telegram → that agent's bot (the hub's answers, cards, status); no phone push for it
 *   phone    → the phone app (its push; the reply is in the app's chat); never that agent's bot
 *   mac      → today's Mac behaviour (the Mac card; a push while Mac mode is on)
 *
 * Each agent keeps its own record: writing to one never moves another. The one exception is
 * today's "back at the Mac" rule (owner 2026-11-09): his own words typed on the Mac in ANY chat
 * mark every agent that has a record `mac` ({@link markAllMac}, called by `noteOwnerAtMac`).
 *
 * A result follows the channel of the message it answers: each owner message's ref is kept with
 * its channel ({@link refChannelOf}), so a section answering a phone message never goes to
 * Telegram even after he moved that agent to Telegram (the hub pushes it to the phone instead).
 *
 * Set only by server code from facts the server proved: the Telegram hub's own injection, the
 * owner-words classifier in the chat route (the composer's mark, the phone's marked frame), the
 * Mac owner-input gate. No route body, CLI verb or agent text sets it. Memory only: a restarted
 * server starts with no record (fails toward fewer sends).
 */

export type OwnerChannel = 'telegram' | 'phone' | 'mac';
export interface ChannelMark { via: OwnerChannel; at: number }

const marks = new Map<string, ChannelMark>();
const refs = new Map<string, OwnerChannel>();
const REFS_KEEP = 2000;

/** One agent's key: the resolved context root, plus a NUL and the id for a member's Super
 *  (the same shape as `superKey` in `super/store.ts`). */
export function agentKey(root: string, superId: string = 'main'): string {
  const r = resolve(root);
  return superId === 'main' ? r : `${r}\u0000${superId}`;
}

/** The owner just wrote to this agent from `via`. */
export function noteOwnerChannel(root: string, superId: string, via: OwnerChannel, at: number = Date.now()): void {
  noteOwnerChannelKey(agentKey(root, superId), via, at);
}

/** Where the owner last wrote to this agent from, or null when he has not since the server began. */
export function ownerChannelOf(root: string, superId: string = 'main'): ChannelMark | null {
  return ownerChannelOfKey(agentKey(root, superId));
}

/** The same by an agent's key ({@link agentKey}, or the hub's own key for a bot with no project). */
export function noteOwnerChannelKey(key: string, via: OwnerChannel, at: number = Date.now()): void {
  marks.set(key, { via, at });
}

export function ownerChannelOfKey(key: string): ChannelMark | null {
  return marks.get(key) ?? null;
}

/** The agent has no channel record any more (its bot stopped: `hub.ts` `offTelegram`). */
export function forgetOwnerChannelKey(key: string): void {
  marks.delete(key);
}

/** Is this agent's channel `via`, marked under `withinMs` ago? */
export function channelIs(root: string, superId: string, via: OwnerChannel, withinMs: number, now: number = Date.now()): boolean {
  const m = ownerChannelOf(root, superId);
  return !!m && m.via === via && now - m.at < withinMs;
}

/** Is any agent of this project (main or a member) on `via`, marked under `withinMs` ago? */
export function anyAgentOn(root: string, via: OwnerChannel, withinMs: number, now: number = Date.now()): boolean {
  const main = agentKey(root);
  for (const [k, m] of marks) {
    if ((k === main || k.startsWith(`${main}\u0000`)) && m.via === via && now - m.at < withinMs) return true;
  }
  return false;
}

/** He typed on the Mac (any chat, any project): every agent with a record is at the Mac now. */
export function markAllMac(at: number = Date.now(), keep: OwnerChannel | null = null, only: ((key: string) => boolean) | null = null): void {
  for (const [k, m] of marks) {
    if (m.via === 'mac' || m.via === keep) continue;
    try { if (only && !only(k)) continue; } catch { continue; }
    marks.set(k, { via: 'mac', at });
  }
}

/** One owner message's ref (and its parts' refs) came from `via`. */
export function noteRefChannel(ref: string, via: OwnerChannel): void {
  if (!ref) return;
  refs.delete(ref);
  refs.set(ref, via);
  while (refs.size > REFS_KEEP) refs.delete(refs.keys().next().value as string);
}

/** The channel the message with this ref came from, or null when unknown. */
export function refChannelOf(ref: string): OwnerChannel | null {
  return refs.get(ref) ?? null;
}

const chatVia = new Map<string, OwnerChannel>();
/** His newest words in this chat came from `via` (any chat, a Super's or not). */
export function noteChatChannel(sessionId: string, via: OwnerChannel): void {
  chatVia.delete(sessionId);
  chatVia.set(sessionId, via);
  while (chatVia.size > REFS_KEEP) chatVia.delete(chatVia.keys().next().value as string);
}

/** Does what this chat says now answer a message he wrote from the phone? `turnRefs` = the messages
 *  a Super's running turn answers (null: not a Super, or none known); else his newest words decide. */
export function chatAnswersPhone(sessionId: string, turnRefs: readonly string[] | null): boolean {
  const known = (turnRefs ?? []).map((r) => refs.get(r)).filter((v) => v !== undefined);
  if (known.length) return known.includes('phone');
  return turnRefs === null && chatVia.get(sessionId) === 'phone';
}

/** Does this section answer only phone messages (every ref it carries is a known phone ref)? */
export function answersPhoneOnly(sectionRefs: readonly string[]): boolean {
  return sectionRefs.length > 0 && sectionRefs.every((r) => refs.get(r) === 'phone');
}

/** A result owed to a phone message that the agent's Telegram did not carry: the phone push sink
 *  (`routes/handsfree-mac.ts` wires it). Returns how many devices it targeted. */
export type PhoneResultSink = (r: { sessionId: string; ref: string }) => number;
let phoneResultSink: PhoneResultSink | null = null;

export function setPhoneResultSink(fn: PhoneResultSink | null): void { phoneResultSink = fn; }

export function pushPhoneResult(sessionId: string, ref: string): number {
  if (!phoneResultSink) return 0;
  try { return phoneResultSink({ sessionId, ref }); } catch { return 0; }
}

/** Tests only. */
export function resetOwnerChannels(): void {
  marks.clear();
  refs.clear();
  chatVia.clear();
  phoneResultSink = null;
}
