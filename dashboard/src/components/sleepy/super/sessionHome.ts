/**
 * Which window a session belongs to, in the new shell (owner 2026-10-31): every session has ONE
 * home. The Super Agent's sessions (the ones it started, the ones it adopted, live or ended) live in
 * the Super Agent's window and never enter a chat window; everything else is the owner's and lives
 * in its chat window. This file is the rule, read by every door: the tab strip, the drawer's rows
 * and counts, History, links and the window verbs.
 *
 * It is a VIEW. Nothing here removes a session from the roster, the panes or a transcript: a tab
 * the rule hides is still saved, so absence never deletes, and the classic shell shows it as ever.
 * The record's `formerChildren` keeps ownership past the hand-over that prunes an ended child.
 */
import { queueCounter, type SuperState } from '../../../lib/superTypes';
import type { SessionStatusKind } from '../agentStatus';
import { isSuperSession, ownerQueueCount, ownerWaitOf } from './superHandover';

export type SessionHome = 'super' | 'chat';

/**
 * How a window opens a Super Agent's own chat it does not hold yet (`ensureSuperSession`): a
 * session the hand-over just minted starts under its id (nothing runs it yet); any other open
 * TAKES the live process (`reattach=1`): there is one Super per project and the window opening it
 * is the one the owner looks at, so a screen that still holds it (a window left behind, a socket
 * still open) is told 4409 and stops, and the running turn goes on untouched. No process runs it:
 * the server resumes it. A plain resume was a RESPAWN to the server: a second Super process on
 * the same pin beside the live one, and the window's state pushed to the one nobody read (field
 * 2026-11-14). Passive would leave the live screen holding it, and the owner's window without it.
 * A remote screen (`remote`: the phone, a remote computer) never evicts the Mac's window: its open
 * stays a plain resume, which the Mac makes a mirror (agent-chat.ts `phoneSuperOpen`).
 */
export function superPaneReattach(fresh: boolean, remote = false): '' | '1' {
  return fresh || remote ? '' : '1';
}

type Owned = Pick<SuperState, 'session' | 'children'> & { enabled?: boolean; formerChildren?: readonly string[]; released?: readonly string[] };

/**
 * Every conversation the record says is the Super Agent's, with the children being opened now.
 * Turned off, the children it `released` are the owner's chats: without this a running chat has
 * no window to be seen in. The record holds the list, so parking or a phone's take-over keeps it.
 */
export function superOwnedIds(
  state: Owned | null | undefined,
  delegated: ReadonlyMap<string, number> = new Map(),
): Set<string> {
  const ids = new Set<string>(delegated.keys());
  if (!state) return ids;
  if (state.session) ids.add(state.session);
  for (const id of Object.keys(state.children)) ids.add(id);
  for (const id of state.formerChildren ?? []) ids.add(id);
  if (state.enabled === false) for (const id of state.released ?? []) if (id !== state.session) ids.delete(id);
  return ids;
}

export function sessionHome(
  meta: { mode?: string; claudeId?: string } | null | undefined,
  owned: ReadonlySet<string>,
  superSession?: string | null,
): SessionHome {
  if (!meta) return 'chat';
  if (isSuperSession(meta, superSession)) return 'super';
  return meta.claudeId && owned.has(meta.claudeId) ? 'super' : 'chat';
}

export interface HomePane { id: string; tabs: string[]; active: string }

/** A window's panes as a chat window draws them: only the tabs that live there. A pane left empty
 *  is not drawn; a pane whose focused tab left falls back to its first own tab. */
export function chatWindowPanes<P extends HomePane>(panes: readonly P[], livesHere: (tabId: string) => boolean): P[] {
  const out: P[] = [];
  for (const p of panes) {
    const tabs = p.tabs.filter(livesHere);
    if (!tabs.length) continue;
    out.push(tabs.length === p.tabs.length ? p : { ...p, tabs, active: tabs.includes(p.active) ? p.active : tabs[0] });
  }
  return out;
}

/**
 * Where a pick of a Super session lands (History, a link, a notification): its card on the stage,
 * or the stage with its transcript read-only when it has no card any more. Never a chat window.
 */
export function superLanding(
  claudeId: string,
  state: Pick<SuperState, 'session' | 'containers'> | null | undefined,
): 'centre' | 'card' | 'transcript' {
  if (state?.session === claudeId) return 'centre';
  return state?.containers.some((c) => c.kind === 'chat' && c.ref === claudeId) ? 'card' : 'transcript';
}

/** The children truly at work. The record's row alone can outlive its process (owner 2026-11-01:
 *  a child that never started kept `row: working` and the Super row its ring), so a window that
 *  holds the chats passes `liveOf`, a child's live state (null: no live chat here), and a row
 *  counts only when that chat runs. No `liveOf` (a screen with no chats of its own): the record. */
export function workingChildren(
  children: SuperState['children'],
  liveOf?: (sid: string) => SessionStatusKind | null,
): string[] {
  return Object.keys(children).filter((sid) => {
    const c = children[sid];
    if (c?.endedAt !== undefined || c.row !== 'working') return false;
    if (!liveOf) return true;
    const kind = liveOf(sid);
    // `ready` with a working row and no settle window: its turn ended, its background work did
    // not (a chat reattached after a reload has no roster of that work, the row does).
    return kind === 'working' || kind === 'starting' || (kind === 'ready' && !c.settling);
  });
}

/** Every child with something under way, for what Turn off says: at work, or alive and blocked
 *  on someone (a question, an owner step). A child resting between jobs is not one. */
export function busyChildren(
  children: SuperState['children'],
  liveOf: (sid: string) => SessionStatusKind | null,
): string[] {
  const working = new Set(workingChildren(children, liveOf));
  return Object.keys(children).filter((sid) => {
    const c = children[sid];
    if (working.has(sid)) return true;
    if (c?.endedAt !== undefined) return false;
    const kind = liveOf(sid);
    return kind === 'working' || kind === 'starting' || kind === 'asking'
      || (kind === 'ready' && (c.row === 'asking' || c.row === 'waiting'));
  });
}

/** The Super Agent row's marks. A child counts while it works ({@link workingChildren});
 *  `asking`: the Super or a child waits on the owner; `waiting`: presentations on the stage's queue
 *  not on screen (task super-sahnesinde-sunum-sirasi, AC5), only when there are any. */
export function superRowMarks(
  state: (Pick<SuperState, 'children' | 'queue' | 'presentQueue'> & { enabled?: boolean }) | null | undefined,
  liveOf?: (sid: string) => SessionStatusKind | null,
): { working: number; asking: boolean; waiting?: number } {
  if (!state) return { working: 0, asking: false };
  // Off, nothing works for the Super Agent: a child still running is an ordinary chat by now.
  const working = state.enabled === false ? 0 : workingChildren(state.children, liveOf).length;
  const waiting = queueCounter(state.presentQueue).waiting;
  // A member (or the Super) that stopped with its job open is news he has seen once its card was
  // read in the Super chat (that card's unread mark clears on view), never a question that holds
  // the row's red count until he presses Not needed (owner 2026-12-16).
  const asks = { ...state, queue: state.queue.filter((it) => ownerWaitOf(it) !== 'stalled') };
  return { working, asking: ownerQueueCount(asks) > 0, ...(waiting > 0 ? { waiting } : {}) };
}

/**
 * The corner of a page (owner 2026-10-31): in the new shell only the Super Agent's pill stands
 * there. Chats are reached from the rail and the drawer, never from a floating list.
 */
export function pageCorner(o: { newShell: boolean; superPill: boolean; superDock: boolean; chips: number }): 'super' | 'fab' | 'chips' | 'none' {
  if (o.superPill) return 'super';
  if (o.newShell || o.superDock) return 'none';
  return o.chips === 0 ? 'fab' : 'chips';
}
