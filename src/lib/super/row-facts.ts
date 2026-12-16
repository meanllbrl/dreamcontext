import { activityOf, getChat } from '../assistant/chat-registry.js';
import { backgroundBusy } from './inbox.js';
import { laterKeys } from './later.js';
import { needsOwnerItem } from './owner-needs.js';
import { queueCounter, type SuperState } from './types.js';

/**
 * A Super Agent's row facts, the ONE rule every chat list reads (2026-12-11): the Mac's side menu
 * (`rosterSummary`, `/agent/sessions?summary=1`) and the phone's chat list (`/agent/live-chats`).
 * Two lists computing it apart once disagreed: the Mac showed the Super working while the phone's
 * row was blank.
 *
 * - `working`: its children at work now (a row can outlive its process, so the registry is asked).
 * - `asking`: a queue item waits on the owner (owner-needs.ts, the agenda's own rule), a stall aside.
 * - `waiting`: presentations waiting on the stage's queue.
 */
export interface SuperRowFacts { working: number; asking: boolean; waiting: number }

type FactsState = Pick<SuperState, 'enabled'> & Partial<Pick<SuperState, 'children' | 'queue' | 'presentQueue' | 'later' | 'member'>>;

/** Does a process run this child now? */
export function childRunsNow(sid: string): boolean {
  const e = getChat(sid);
  if (!e) return false;
  const act = activityOf(e);
  return act !== 'gone' && (act !== 'idle' || backgroundBusy(e));
}

export function superRowFacts(state: FactsState, runsNow: (sid: string) => boolean = childRunsNow): SuperRowFacts {
  // A row he put in Later waits on him only when it comes back (later.ts, the server clock).
  const later = laterKeys(state);
  // A stall (a member, or the Super, stopped with its job open) is news read in the Super chat,
  // never a red row (owner 2026-12-16); the window's `superRowMarks` says the same.
  const asking = (state.queue ?? []).some((q) => q.wait?.kind !== 'stalled' && needsOwnerItem(q, later));
  // Off, nothing works for the Super Agent (the window's `superRowMarks` says the same).
  const working = !state.enabled ? 0 : Object.entries(state.children ?? {}).filter(([sid, c]) => c.endedAt === undefined && c.row === 'working' && runsNow(sid)).length;
  const waiting = queueCounter(state.presentQueue).waiting;
  return { working, asking, waiting };
}

/**
 * A chat row's last line when nothing live or stored has one (2026-12-11: Doc's row was blank, its
 * replies predate the stored line): its transcript's newest reply, read ONCE per session for the
 * server's life (hit or miss), never on every list read.
 */
const seeded = new Map<string, string | null>();
export function seededLastLine(contextRoot: string, sessionId: string | null | undefined, read: (contextRoot: string, sessionId: string) => string | null): string | null {
  if (!sessionId) return null;
  const key = `${contextRoot}\u0000${sessionId}`;
  if (seeded.has(key)) return seeded.get(key) ?? null;
  let line: string | null = null;
  try { line = read(contextRoot, sessionId); } catch { line = null; }
  if (seeded.size > 500) seeded.clear();
  seeded.set(key, line);
  return line;
}
