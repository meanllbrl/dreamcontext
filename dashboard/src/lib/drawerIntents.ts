/**
 * The new shell's chat drawer talks to a project's chat surface through ONE queue (D5): the
 * window queues an intent for a vault, that project's `DrawerIntentBridge` takes it and rings
 * it on the instance bus, and `AgentSurface` acts on it. Facts travel the other way: the
 * surface rings `DRAWER_SURFACE_EVENT`, the instance's `DrawerFactsBridge` adds the team rows
 * and hands the lot to the window. No instance ever portals into the drawer.
 */
import type { HomeRow } from '../components/sleepy/phoneHome';
import type { StackTab } from '../components/sleepy/phoneStack';
import type { Page } from '../components/layout/Sidebar';
import type { DeviceChats } from '../components/layout/newshell/drawerModel';

/** Window → surface, on the instance bus. Detail: {@link DrawerIntent}. */
export const DRAWER_INTENT_EVENT = 'dc-drawer-intent';
/** Intent bridge → the instance's Shell (a page to open). Detail: `{ page, id }`. */
export const DRAWER_PAGE_EVENT = 'dc-drawer-page';
/** Surface → its instance's facts bridge. Detail: {@link DrawerSurfaceState}. */
export const DRAWER_SURFACE_EVENT = 'dc-drawer-surface';

export type DrawerIntent =
  /** The Super Agent row: open the stage, handing over first (and starting a chat first when
   *  the project has none, F2). `quiet`: a sidebar header press landing on it (wb-sol-panel C6)
   *  hands over without queueing the hand-over turn, so arriving starts nothing. */
  | { kind: 'super'; quiet?: true }
  /** A new chat tab in this project's window on screen. */
  | { kind: 'new-tab' }
  /** "+" on a project row, ⌘N or New chat window's pick: a new named chat window (W3, D8). */
  | { kind: 'new-window' }
  /** A chat window row: show that window's chats (not the stage). */
  | { kind: 'open-window'; windowId?: string; chat?: string }
  /** "Open beside": this chat (its conversation) stands right of the one on screen. */
  | { kind: 'open-beside'; chat: string }
  /** A row's Rename on one chat (its conversation). */
  | { kind: 'rename-chat'; chat: string; name: string }
  /** A row's close: the chat, and its window when it held no other. */
  | { kind: 'end-chat'; chat: string; windowId: string }
  /** The project menu's New terminal: a shell in a window of its own. */
  | { kind: 'new-terminal' }
  /** A window row's Rename (inline in the drawer; a blank name reverts). */
  | { kind: 'rename-window'; windowId: string; name: string }
  /** A window row's Close window: its tabs close; nothing opens in their place, even in the last window. */
  | { kind: 'close-window'; windowId: string }
  /** A window row dragged: it lands before `before` (null = the end). Nothing else changes, not
   *  even which project is on screen. */
  | { kind: 'move-window'; windowId: string; before: string | null }
  /** A History row: reopen THAT chat in this project (the `OPEN_SESSION` path). */
  | { kind: 'open-session'; sessionId: string }
  /** A chat row: show that chat. A tab is selected, a running chat of the Mac is ADOPTED (never
   *  resumed beside it), a Super row opens the Super (`openChatPlan`). */
  | { kind: 'open-chat'; row: HomeRow }
  /** A chat row's close: the tab closes, as the tab strip's close does. Nothing else moves, not
   *  even which project is on screen. */
  | { kind: 'close-chat'; id: string }
  /** An AI Team member's stage (plan-r10 1, 1c): its Super, its ONE conversation, in this project.
   *  `task` (a task slug): the stage opens with that task's strip on top. */
  | { kind: 'member'; slug: string; title: string; task?: string; from?: 'team-list' }
  /** A page of this project (Project Relations, and every page a window move lands: the project
   *  rail, ← →, ⌘K across projects), with the item to open; `'chat'`: its chat surface, expanded
   *  as it stands (navigation B, C5). */
  | { kind: 'page'; page: Page | 'chat'; id?: string }
  /** The phone's off-page text after its wake opened the Mac (D19, C5): open the conversation the
   *  phone last sent in (a tab, an adopted live chat, the Super mirror, else a resume), wait for
   *  its socket and send `text` ONCE on it. Never `POST /api/agent/prompt`. Not found: the text
   *  waits unsent in a new chat's composer. Lands on Chat like `open-chat`. */
  | { kind: 'deliver'; pendingId: string; conversationId: string; chatKind: 'chat' | 'super'; text: string };

/** A task slug a member intent may carry (the task-slug charset, no 64 cap: slugs reach ~100). */
const TASK_SLUG = /^[a-z0-9][a-z0-9-]{0,251}$/;
/** A member slug (the agents' charset). */
const MEMBER_SLUG = /^[a-z0-9][a-z0-9-]{0,99}$/;

/** The member intent, checked: a bad slug is no intent, a bad task is dropped (the stage still opens). */
export function memberIntent(slug: unknown, title: unknown, task?: unknown, from?: unknown): Extract<DrawerIntent, { kind: 'member' }> | null {
  if (typeof slug !== 'string' || !MEMBER_SLUG.test(slug)) return null;
  const name = typeof title === 'string' && title.trim() ? title.trim() : slug;
  // The Team list's own press (plan ekip-penceresi-v2, C2): the list stays open around it.
  const tag = from === 'team-list' ? { from: 'team-list' as const } : {};
  return typeof task === 'string' && TASK_SLUG.test(task)
    ? { kind: 'member', slug, title: name, task, ...tag }
    : { kind: 'member', slug, title: name, ...tag };
}

export interface PendingDrawerIntent {
  intent: DrawerIntent;
  nonce: number;
  /** Epoch ms it was queued; stale after `DRAWER_INTENT_TTL_MS`. */
  at: number;
}

/** One chat window as the drawer's row draws it: its name and its own ring and count. */
export interface DrawerWindowFact {
  id: string;
  name: string;
  working: number;
  asking: number;
  flagged: number;
  other: number;
  /** Every tab it holds, saved ones too (`other` counts live ones only). 0: nothing to open. */
  tabs: number;
}

/**
 * Whether a drawer click covers the main area while it lands (the plain `agent-arriving` wait).
 * Only for a project the click brings forward or that is still restoring: there the cover hides a
 * page or chat the project would otherwise flash first. The project already on screen, ready, on
 * its chat area keeps what it shows until the click has run (owner 2026-11-07: "Product Owner"
 * under Team gave a blank white main area, the Super row still selected, before its stage came).
 * A History pick travels by its own path and never waits.
 */
export function arrivalCovers(intent: DrawerIntent, shownReady: boolean): boolean {
  return intent.kind !== 'open-session' && !shownReady;
}

/**
 * Is the tapped phone row the chat already on screen under the home (sohbet-anlik-acilis)? Then
 * the tap only takes the home away: no opening layer stands in for a chat that is drawn.
 * `facts` is what the project last reported (its chat area open, the Super stage or a member's
 * conversation not over it, the tab on screen).
 */
export function tappedChatOnScreen(
  intent: DrawerIntent,
  facts: { chatOpen: boolean; superSelected: boolean; member?: string; activeChatId?: string } | undefined,
): boolean {
  if (intent.kind !== 'open-chat' || intent.row.kind !== 'open' || intent.row.row.kind !== 'tab') return false;
  if (!facts || !facts.chatOpen || facts.superSelected || facts.member) return false;
  return !!facts.activeChatId && facts.activeChatId === intent.row.row.id;
}

/** A click that opens something on the chat area: the project lands on it from its first frame
 *  (`AgentSurface`'s arrival), never on the page it would otherwise start on. */
export function landsOnChat(intent: DrawerIntent): boolean {
  return intent.kind !== 'rename-window' && intent.kind !== 'close-window' && intent.kind !== 'move-window'
    && intent.kind !== 'close-chat' && intent.kind !== 'rename-chat' && intent.kind !== 'end-chat' && intent.kind !== 'page';
}

/**
 * Does this intent run on the project's KEPT facts, without waiting for the Mac's live
 * capabilities and its tab roster (sohbet-anlik-acilis)? On the phone, a chat row opens a
 * conversation that already exists (a tab, a running chat of the Mac adopted passively, the
 * Super's mirror): nothing is started, so a removed claude CLI cannot refuse it, and a tab the
 * roster restores later is deduped against the one this opened (`mergeStoredRoster`). The roster
 * read is two sequential round trips over the tunnel (sessions, then live-chats; 0.6 s median,
 * 5 s at p90 on a busy Mac), and the tap's skeleton stood for all of it. Anything that may START
 * a chat still waits for the live answer: a stopped chat's row too, whose mode, model and account
 * are in the roster (without them it would start as a plain chat, and the next save keep that).
 */
export function runsOnKeptFacts(intent: DrawerIntent, phone: boolean, list: PhoneListFact): boolean {
  return phone && intent.kind === 'open-chat' && !mayStartStoppedChat(intent, list);
}

/** The phone's list as it is now: its rows, and whether they are the Mac's word or an older copy. */
export type PhoneListFact = Pick<DeviceChats, 'rows' | 'current'>;

/** A tap on a chat row that no process may run (`stoppedChatsOf`): opening it then starts it on the
 *  Mac. A row drawn from the phone's kept list may have stopped since, so only the Mac's current
 *  list says a chat still runs. */
export function mayStartStoppedChat(intent: DrawerIntent, list: PhoneListFact): boolean {
  if (intent.kind !== 'open-chat' || intent.row.kind !== 'open' || intent.row.row.kind !== 'mac') return false;
  const { id, chat } = intent.row.row;
  if (chat.stopped || !list.current) return true;
  return !list.rows.some((r) => r.kind === 'open' && r.row.kind === 'mac' && r.row.id === id && !r.row.chat.stopped);
}

/** One chat tab a mounted project publishes for the drawer's chat rows: the phone stack's tab
 *  fields (so the tunnel's `homeRows` reads the same shape) and the window it sits in. */
export interface DrawerChatFact extends StackTab {
  windowId: string;
  /** A terminal: its row carries the terminal's mark. */
  shell?: true;
}

export interface DrawerSurfaceState {
  /** The Super Agent is handed over. Absent until the project's record is read: a project still
   *  loading (a move landing in it) never reads as off. */
  superOn?: boolean;
  superSelected: boolean;
  /** The project's chat windows, in order (W3). Absent from a surface that predates them. */
  windows?: DrawerWindowFact[];
  /** The window on screen. */
  activeWindowId?: string;
  /** The owner's chats alone, for the project's ring: the Super's never count there. */
  shown?: { live: number; asking: number; working: number; flagged: number };
  /** The AI Team member whose conversation the chat area shows. */
  member?: string;
  /** The Super Agent row's marks (`superRowMarks`). */
  superMarks?: { working: number; asking: boolean; waiting?: number };
  /** The owner's chat tabs, each in its window (never a child of the Super). Absent until the
   *  roster is restored, like `windows`. */
  chats?: DrawerChatFact[];
  /** The tab on screen in the window on screen. */
  activeChatId?: string;
  /** This Mac can run a terminal in the app (the project menu's New terminal). */
  terminal?: true;
  /** Open items per AI Team member in MAIN's record (`memberWaitCounts`: its mirrors and
   *  routines). The member's own summary says only "asking" and misses a refusal or a stalled
   *  job, so the side menu's red count is read from here. Absent: the summary is all it knows. */
  memberWaits?: Record<string, number>;
}

export function sameSurfaceState(a: DrawerSurfaceState | null, b: DrawerSurfaceState): boolean {
  return !!a && a.superOn === b.superOn && a.terminal === b.terminal && a.superSelected === b.superSelected
    && a.activeWindowId === b.activeWindowId && a.member === b.member && JSON.stringify([a.shown, a.superMarks]) === JSON.stringify([b.shown, b.superMarks])
    && JSON.stringify(a.memberWaits ?? null) === JSON.stringify(b.memberWaits ?? null)
    && JSON.stringify(a.windows ?? []) === JSON.stringify(b.windows ?? [])
    && a.activeChatId === b.activeChatId && JSON.stringify(a.chats ?? null) === JSON.stringify(b.chats ?? null);
}
