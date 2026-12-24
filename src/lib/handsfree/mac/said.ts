/**
 * A chat message is taken ONCE, however often its page says it (the chat's side of
 * lib/threads/say-once.ts, same id rule). A socket can die with a message inside it: the page says
 * it again on the next one, and the first copy may have arrived after all.
 *
 * In memory, for every chat of this server: a page only repeats what it heard no answer to, so an
 * id matters for minutes. Marked when the chat TAKES the message, never when it arrives: one held for
 * a respawn that never comes is not taken yet.
 */
import { SAY_ID } from '../../threads/say-once.js';
import { SAID, SAY_AGAIN } from './contract.js';

const MAX_KEPT = 5000;
const taken = new Set<string>();

function idOf(m: { sayId?: unknown } | null): string | null {
  return m && typeof m.sayId === 'string' && SAY_ID.test(m.sayId) ? m.sayId : null;
}

function parse(raw: Buffer | string): { type?: unknown; sayId?: unknown } | null {
  const str = typeof raw === 'string' ? raw : raw.toString('utf-8');
  if (!str.includes('"sayId"')) return null;
  try {
    const o: unknown = JSON.parse(str);
    return o && typeof o === 'object' && !Array.isArray(o) ? o as { type?: unknown; sayId?: unknown } : null;
  } catch { return null; }
}

/** Told to every socket that joins a chat: this server answers for his messages. */
export const ANSWERS_SAID = JSON.stringify({ type: '_meta', subtype: SAID });

/** A message said again, as the ordinary `user` frame it was (`again` kept: a Stop said after it must
 *  not pass it, agent-chat.ts); any other frame, itself. */
export function plainSay(raw: Buffer | string): Buffer | string {
  const m = parse(raw);
  return m?.type === SAY_AGAIN && idOf(m) ? JSON.stringify({ ...m, type: 'user', again: true }) : raw;
}

/** The answer that ends the page's waiting. */
export function saidFrame(id: string): string {
  return JSON.stringify({ type: '_meta', subtype: SAID, id });
}

/** The answer to a message a chat already took, or null: this frame is new, or no message. */
export function repeatedSay(raw: Buffer | string): string | null {
  const m = parse(raw);
  const id = m?.type === 'user' || m?.type === SAY_AGAIN ? idOf(m) : null;
  return id && taken.has(id) ? saidFrame(id) : null;
}

/** The chat took this message but hands it on unread (held for the process that replaces it): there it
 *  is new. */
export function forgetSay(raw: Buffer | string): void {
  const id = idOf(parse(raw));
  if (id) taken.delete(id);
}

/** The chat takes this message now. Its answer, or null when it carries no id (an older page). */
export function takeSay(m: { sayId?: unknown }): string | null {
  const id = idOf(m);
  if (!id) return null;
  taken.add(id);
  if (taken.size > MAX_KEPT) taken.delete(taken.values().next().value as string);
  return saidFrame(id);
}
