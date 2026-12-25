import { readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { formerPaneConversations, resolveAgentSession, UUID_RE } from './agent-session-map.js';
import { handoffBackMap } from './handoff-chain.js';
import { superIndex } from './super/store.js';

/**
 * Which CHAT a conversation id belongs to. A chat keeps one id for life (its pin: the tab's id, a
 * Super's recorded session), while Claude gives it a new conversation id at every `/clear` and
 * handoff. Anything that turns an id into a chat to open asks here first: an id the chat merely
 * runs now, or ran before, otherwise reads as a chat nobody has open and is resumed as a second,
 * dead copy beside the live one (owner 2026-12-23, "Chat 3" beside the Super).
 */
export interface PaneOf {
  /** The chat's lasting id; the asked id itself when no chat claims it. */
  session: string;
  /** The asked id is the chat's pin or the conversation it runs now (not an earlier one). */
  current: boolean;
  /** The live chat draws the asked conversation: it runs it now, or took it over by a handoff. An
   *  earlier one left by a plain `/clear` is not drawn there, so History still opens it itself. */
  shown: boolean;
  /** Set when that chat is a handed-over Super: `main`, or a member's `m:<slug>`. */
  super?: string;
}

const low = (id: string): string => id.toLowerCase();

/** The conversations pane `pin` took over by handoffs, lower case: the ones its history draws. */
function chainOf(contextRoot: string, pin: string): Set<string> {
  const out = new Set<string>();
  const back = handoffBackMap(contextRoot);
  const seen = new Set<string>();
  for (let cur = back.get(resolveAgentSession(contextRoot, pin) || pin); cur && !seen.has(cur); cur = back.get(cur)) {
    seen.add(cur);
    out.add(low(cur));
  }
  return out;
}

/** `id` as an earlier conversation of pane `pin`, or null. */
function earlierIn(contextRoot: string, pin: string, id: string): Pick<PaneOf, 'session' | 'current' | 'shown'> | null {
  const shown = chainOf(contextRoot, pin).has(id);
  return shown || formerPaneConversations(contextRoot, pin).some((x) => low(x) === id) ? { session: pin, current: false, shown } : null;
}

/** A chat with a life of its own: it was opened under `id` and runs another conversation by now.
 *  It is that chat, whoever else runs or ran the conversation `id` too (the in-TUI resume picker). */
const livesOn = (contextRoot: string, id: string): boolean => resolveAgentSession(contextRoot, id) !== '';

function enabledSupers(contextRoot: string): Array<{ id: string; pin: string }> {
  return [...superIndex(contextRoot)].flatMap(([id, e]) => (e.enabled && e.session ? [{ id, pin: e.session }] : []));
}

/** The handed-over Super (main or a member) whose chat `id` is, runs now, or ran; null = none. */
export function superPaneOf(contextRoot: string, id: string): PaneOf | null {
  if (!UUID_RE.test(id)) return null;
  const want = low(id);
  const supers = enabledSupers(contextRoot);
  // The pins first: a Super's own id is never read as another one's past.
  for (const s of supers) if (low(s.pin) === want) return { session: s.pin, current: true, shown: true, super: s.id };
  if (livesOn(contextRoot, id)) return null;
  for (const s of supers) {
    if (low(resolveAgentSession(contextRoot, s.pin)) === want) return { session: s.pin, current: true, shown: true, super: s.id };
    const was = earlierIn(contextRoot, s.pin, want);
    if (was) return { ...was, super: s.id };
  }
  return null;
}

/** {@link PaneOf} for any conversation of the project. */
export function paneOf(contextRoot: string, id: string): PaneOf {
  const own: PaneOf = { session: id, current: true, shown: true };
  if (!UUID_RE.test(id)) return own;
  const sup = superPaneOf(contextRoot, id);
  if (sup) return sup;
  if (livesOn(contextRoot, id)) return own;
  const want = low(id);
  let pins: string[] = [];
  try {
    pins = readdirSync(join(contextRoot, 'state', '.agent-session-map'))
      .filter((f) => f.endsWith('.json')).map((f) => basename(f, '.json')).filter((p) => UUID_RE.test(p));
  } catch { return own; }
  for (const pin of pins) {
    if (low(pin) !== want && low(resolveAgentSession(contextRoot, pin)) === want) return { session: pin, current: true, shown: true };
  }
  // A chat of its own (it has its own entry) is never folded into one that only passed through it.
  if (pins.some((p) => low(p) === want)) return own;
  for (const pin of pins) {
    const was = earlierIn(contextRoot, pin, want);
    if (was) return was;
  }
  return own;
}

/**
 * {@link paneOf} for a link, which also knows what is OPEN: a conversation reopened from History is
 * a tab of its own, and its notification means that tab, though another chat ran it before a
 * `/clear`. `tabs` are the saved ones without their copies ({@link withoutCopies}). A `live` chat
 * counts too, unless the claiming chat draws that conversation (then the live one is the copy).
 */
export function openChatOf(contextRoot: string, id: string, tabs: ReadonlyArray<{ sessionId?: string }>, live: (id: string) => boolean): PaneOf {
  const claimed = paneOf(contextRoot, id);
  if (low(claimed.session) === low(id)) return claimed;
  const open = tabs.some((t) => !!t.sessionId && low(t.sessionId) === low(id)) || (!claimed.shown && live(id));
  return open ? { session: id, current: true, shown: true } : claimed;
}

/**
 * The saved tabs without the copies an unresolved id once made: a tab whose id is a conversation a
 * handed-over Super's chat draws (never the Super's own id), or the conversation ANOTHER saved tab
 * runs now. A tab that went on to a conversation of its own always stays. Only the tab goes; the transcript is never touched.
 */
export function withoutCopies<T extends { sessionId?: string }>(contextRoot: string, tabs: readonly T[]): T[] {
  if (!tabs.some((t) => t.sessionId)) return [...tabs];
  const claimed = new Set<string>();
  const pins = new Set<string>();
  for (const s of enabledSupers(contextRoot)) {
    pins.add(low(s.pin));
    const now = resolveAgentSession(contextRoot, s.pin);
    if (now) claimed.add(low(now));
    for (const id of chainOf(contextRoot, s.pin)) claimed.add(id);
  }
  // `resolveAgentSession` answers only a conversation that is not the tab's own id.
  for (const t of tabs) {
    const now = t.sessionId ? resolveAgentSession(contextRoot, t.sessionId) : '';
    if (now) claimed.add(low(now));
  }
  return tabs.filter((t) => {
    const id = t.sessionId ? low(t.sessionId) : '';
    return !id || pins.has(id) || !claimed.has(id) || livesOn(contextRoot, t.sessionId!);
  });
}
