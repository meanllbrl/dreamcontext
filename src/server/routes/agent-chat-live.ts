/**
 * agent-chat-live — the registry of chat children that outlive their socket.
 *
 * Until this module, an agent chat's `claude` child lived and died with ONE WebSocket: a
 * dropped socket (a phone screen lock, a Wi-Fi ↔ cellular handover, a forwarder hiccup) gave
 * the child stdin EOF, and a turn longer than the linger window was SIGTERMed mid-work. On a
 * phone a dropped socket is the normal case, not an error, so "give an order and pocket the
 * phone" never worked.
 *
 * Now a dropped socket DETACHES the child (agent-chat.ts `onSocketGone`): stdin stays open,
 * the child keeps running, and the entry here, keyed by the tab's conversation id, lets a
 * reconnecting client (`resume=<id>&reattach=1`) ADOPT the very same process instead of
 * spawning a new one. What the client missed while away it replays from chat-history.
 *
 * Reaping still happens — no child lives forever:
 *  • a detached child that is IDLE is ended after {@link DETACH_IDLE_MS} through the old
 *    EOF → linger → kill path;
 *  • a detached child that is BUSY is never reaped for lack of a socket, up to
 *    {@link DETACH_BUSY_CAP_MS} after it lost its socket.
 *
 * THE ACTIVITY CONTRACT: the snapshot below
 * reports, per live child, whether a turn is running, when the current turn started and when
 * the last one ended. Those three move ONLY on turn edges. A reconnect, a reattach, a WS ping
 * and a chat-history replay fetch never touch them, so a phone that keeps reconnecting, or a
 * tab left open, can never look like the owner doing something.
 */

import { treeKillRealChild } from '../../lib/proc.js';

/** How long an IDLE child may stay detached before it is ended (stdin EOF → linger → kill). */
export const DETACH_IDLE_MS = 15 * 60_000;
/** How long an idle child a PHONE left stays ready while memory is plentiful: a phone goes in and
 *  out of a pocket all day, and a chat that ended meanwhile has to start again on his return.
 *  Checked again every {@link DETACH_IDLE_MS}; the first check that finds memory short ends it. */
export const PHONE_KEEP_MS = 2 * 60 * 60_000;
/** How long a BUSY child may stay detached before it is ended anyway — the backstop for a turn
 *  that never ends. Measured from the moment it lost its socket. */
export const DETACH_BUSY_CAP_MS = 4 * 60 * 60_000;
/** How often an attached chat socket is pinged. A socket whose previous ping got no pong is
 *  terminated, which turns a half-open connection (the phone vanished without a FIN) into a
 *  detach instead of a socket the server keeps writing into for minutes. */
export const WS_PING_MS = 25_000;

/** A positive-integer env override, read per call — ONLY a scratch verify run sets these, so
 *  it can prove the 15 min / 4 h behaviour in seconds. Anything else falls back to `fallback`. */
function envMs(name: string, fallback: number): number {
  const v = Number(process.env[name]);
  return Number.isInteger(v) && v > 0 ? v : fallback;
}
export function detachIdleMs(): number { return envMs('DREAMCONTEXT_CHAT_DETACH_IDLE_MS', DETACH_IDLE_MS); }
export function detachBusyCapMs(): number { return envMs('DREAMCONTEXT_CHAT_DETACH_BUSY_CAP_MS', DETACH_BUSY_CAP_MS); }
export function wsPingMs(): number { return envMs('DREAMCONTEXT_CHAT_WS_PING_MS', WS_PING_MS); }

/** One live child as the idle clock may see it. Read-only by construction: a fresh frozen
 *  copy per {@link liveChatsSnapshot} call, never the registry's own object. */
export interface LiveChatSnapshotEntry {
  readonly conversationId: string;
  /** The project the child runs in (the laptop's go/return cut picks its in-scope turns by it). */
  readonly projectRoot: string;
  /** A turn is running inside the CLI right now. */
  readonly busy: boolean;
  /** A tool other than Claude (Track T). */
  readonly tool?: string;
  /** When the running turn started (epoch ms), null when idle. */
  readonly turnStartedAt: number | null;
  /** When the last turn ended (epoch ms), null until one has. */
  readonly lastTurnEndedAt: number | null;
  /** Present (true) only while the child drains after its socket said goodbye (D22): it is
   *  still running, so it is listed busy and cuttable, but no longer adoptable. */
  readonly draining?: true;
}

/** What a chat session registers. Owned and mutated by agent-chat.ts; the registry only
 *  stores it and answers lookups. */
export interface LiveChatEntry {
  conversationId: string;
  /** The project the child runs in. A reattach for another project never adopts it. */
  projectRoot: string;
  /** A tool other than Claude (Track T): a screen that adopts this chat must speak to it. */
  tool?: string;
  busy: boolean;
  turnStartedAt: number | null;
  lastTurnEndedAt: number | null;
  /** Bind a new socket to this child. False when the child can no longer be adopted (it is
   *  exiting or draining) — the caller then spawns as if nothing were live. `how`: a
   *  still-open previous socket is terminated as half-open (default), or — `takeover`, an
   *  explicit tap — kept open as a peer beside the new holder (lib/handsfree/mac/peers.ts). */
  adopt: (ws: import('ws').WebSocket, how?: 'halfopen' | 'takeover') => boolean;
  /** Join `ws` BESIDE the live holder as a peer: it reads the chat live and can write; its first
   *  message or answer makes it the holder (owner 2026-12-20: one chat, every screen writes).
   *  False when the child cannot take one (ending, draining, full). */
  peer?: (ws: import('ws').WebSocket) => boolean;
  /** The socket bound to the child right now while it looks open, else null (detached). A
   *  passive reattach probes it before adopting (agent-chat.ts passiveAdopt). */
  holder?: () => import('ws').WebSocket | null;
  /** A NON-reattach connection wants this conversation (a respawn: account, mode or Resume).
   *  Returns the settlement the caller runs once that connection is decided (`true` accepted,
   *  `false` refused). The child gives the conversation up only for an accepted open: a
   *  detached idle child is drained at once, a detached BUSY one lends its hold and is drained
   *  on acceptance, an attached one drains at its socket's close. A refused open (a second tab
   *  while this one still holds the conversation) leaves the child running and detachable. */
  supersede: () => (accepted: boolean) => void;
  /** Kill the child's whole process group (SIGTERM, SIGKILL after {@link CUT_KILL_GRACE_MS}),
   *  resolving once it exited. The conversation stays resumable (its transcript is on disk). */
  cut?: () => Promise<void>;
  /** The child's pid (it leads its own process group): labels what a process scan finds. */
  pid?: number;
  /** A handed-over Super Agent only: join a phone socket BESIDE the holder as a read-and-chat
   *  mirror (lib/super/phone-mirror.ts). False when the child can no longer take one. */
  mirror?: (ws: import('ws').WebSocket, device: { store: 'mac'; idHash: string }) => boolean;
  /** Is there room for this device's mirror (its own earlier one is replaced)? */
  mirrorRoom?: (device: { store: 'mac'; idHash: string }) => boolean;
  /** Close every phone mirror (the take-back: the phone talks to the Super Agent no more). */
  closeMirrors?: () => void;
  /** One `_meta` frame (already serialised) to every phone mirror, never the holder: the stage
   *  pictures the phone cannot otherwise see (`stageMediaFrame`, lib/super/phone-mirror.ts). */
  mirrorFrame?: (serialised: string) => void;
  /** How many phone mirrors are joined now (0 = no agenda digest is worth computing). */
  mirrorCount?: () => number;
  /** A continue-at-reset is armed for this pane (D12: Telegram's limit line says it goes on). */
  resumeArmed?: () => boolean;
  /** Once the pane has decided on the refusal it just read: true when it moves to another
   *  account and runs the refused turn there (a switch owed, performed by the window or, with
   *  none, by the server). Telegram then says nothing of the limit (owner 2026-11-25). */
  limitMoving?: () => Promise<boolean>;
  /** A Super child (any chat but the Super and the Assistant): join a remote socket BESIDE the
   *  holder as a WATCH-ONLY mirror (hands-free sekmeler D6). Its set is made on the first watch
   *  and dies with the child. False when the child can no longer take one, or is no child. */
  watch?: (ws: import('ws').WebSocket, device: { store: 'mac'; idHash: string }) => boolean;
  /** Is there room for this device's watch (its own earlier one is replaced)? */
  watchRoom?: (device: { store: 'mac'; idHash: string }) => boolean;
}

/** How long a cut child gets between SIGTERM and SIGKILL. */
export const CUT_KILL_GRACE_MS = 5000;

const liveChats = new Map<string, LiveChatEntry>();
/** Children draining towards exit (D22): no longer adoptable, still running and cuttable. A
 *  respawn of the same conversation may already hold its id in {@link liveChats}. */
const drainingChats = new Set<LiveChatEntry>();
const drainingSince = new WeakMap<LiveChatEntry, number>();

/** Entries a newer registration of the same id displaced while they still ran (not draining):
 *  when the newer one leaves, the newest of these is the live chat again. Without it a second
 *  process for one pin that came and went left the first, still answering the owner, unlisted
 *  and unadoptable (field 2026-11-07, the Super's own pane). */
const displacedChats = new Map<string, LiveChatEntry[]>();

function dropDisplaced(entry: LiveChatEntry): void {
  const rest = (displacedChats.get(entry.conversationId) ?? []).filter((e) => e !== entry);
  if (rest.length) displacedChats.set(entry.conversationId, rest); else displacedChats.delete(entry.conversationId);
}

export function registerLiveChat(entry: LiveChatEntry): void {
  if (!entry.conversationId) return;
  const before = liveChats.get(entry.conversationId);
  if (before && before !== entry) {
    dropDisplaced(before);
    displacedChats.set(entry.conversationId, [...(displacedChats.get(entry.conversationId) ?? []), before]);
  }
  liveChats.set(entry.conversationId, entry);
}

/** Take `entry` out of the live map, and put back the newest entry it displaced, if any. */
function leaveLive(entry: LiveChatEntry): void {
  dropDisplaced(entry);
  if (liveChats.get(entry.conversationId) !== entry) return;
  const rest = displacedChats.get(entry.conversationId) ?? [];
  const back = rest[rest.length - 1];
  if (back) {
    liveChats.set(entry.conversationId, back);
    dropDisplaced(back);
  } else liveChats.delete(entry.conversationId);
}

/** Remove `entry` — only if it is still the one registered under its id, so a late cleanup of
 *  an old child can never unregister its successor. */
export function unregisterLiveChat(entry: LiveChatEntry): void {
  leaveLive(entry);
  drainingChats.delete(entry);
}

/** The child stops being adoptable but stays listed (busy) until it exits: then the caller
 *  unregisters it (D22). */
export function markLiveChatDraining(entry: LiveChatEntry, now = Date.now()): void {
  leaveLive(entry);
  drainingChats.add(entry);
  if (!drainingSince.has(entry)) drainingSince.set(entry, now);
}

/**
 * Conversations a Super end (`super end`, a retire, a succeeded child's end) is closing right
 * now: from before its park until its record says ended. Meanwhile `/agent/live-chats` lists it
 * as finishing, never running, so the window's adopt sweep never reopens it. Field 2026-12-02: the window
 * closed the tab of a forced end, and in the half second before `endedAt` was written its
 * "adopt a running child with no tab" sweep saw the child live and unended, reopened it with a
 * passive reattach whose fallback resumed it: the ended child ran again as the owner's chat and
 * held its job. Counted, so two ends of one child release it only when both are done.
 */
const endingHolds = new Map<string, number>();
export function holdChatEnding(conversationId: string): () => void {
  endingHolds.set(conversationId, (endingHolds.get(conversationId) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const n = (endingHolds.get(conversationId) ?? 1) - 1;
    if (n > 0) endingHolds.set(conversationId, n); else endingHolds.delete(conversationId);
  };
}
export function chatEndingHeld(conversationId: string | null | undefined): boolean {
  return !!conversationId && endingHolds.has(conversationId);
}

export function findLiveChat(conversationId: string): LiveChatEntry | null {
  return conversationId ? liveChats.get(conversationId) ?? null : null;
}

/** How long {@link stopLiveChat} waits for a cut: past the SIGKILL, so a child that survives it
 *  is reported, never waited on for ever (a stray that keeps its pipes open delays 'close'). */
export const STOP_CHAT_MS = CUT_KILL_GRACE_MS + 5000;

/**
 * Stop every process running this conversation, the draining ones too, and answer whether they
 * are gone: an entry leaves this registry only in the child's teardown, on its real exit.
 * `graceMs` lets one that was just told to leave (stdin EOF) go by itself before the cut.
 */
export async function stopLiveChat(conversationId: string, opts: { graceMs?: number; timeoutMs?: number } = {}): Promise<boolean> {
  // A process a newer one displaced still runs this conversation: it is stopped too, or it
  // would be the live chat again the moment the newer one leaves.
  const running = (): LiveChatEntry[] => [...liveChats.values(), ...drainingChats, ...(displacedChats.get(conversationId) ?? [])]
    .filter((e) => e.conversationId === conversationId);
  const mine = running();
  const gone = (): boolean => !running().some((e) => mine.includes(e));
  if (mine.length === 0) return true;
  const until = Date.now() + (opts.graceMs ?? 0);
  while (!gone() && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
  if (gone()) return true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    Promise.allSettled(mine.map((e) => e.cut?.())),
    new Promise((r) => { timer = setTimeout(r, opts.timeoutMs ?? STOP_CHAT_MS); }),
  ]);
  clearTimeout(timer);
  return gone();
}

/** Mark a turn edge. The ONLY writers of the three activity fields. */
export function markTurnStarted(entry: LiveChatEntry, now = Date.now()): void {
  if (entry.busy) return;
  entry.busy = true;
  entry.turnStartedAt = now;
}
export function markTurnEnded(entry: LiveChatEntry, now = Date.now()): void {
  if (!entry.busy) return;
  entry.busy = false;
  entry.turnStartedAt = null;
  entry.lastTurnEndedAt = now;
}

/** A read-only view of the live chats (the phone's landing and its live-chat list read it). */
export function liveChatsSnapshot(): readonly LiveChatSnapshotEntry[] {
  const live = [...liveChats.values()].map((e) => Object.freeze({
    conversationId: e.conversationId,
    projectRoot: e.projectRoot,
    busy: e.busy,
    turnStartedAt: e.turnStartedAt,
    lastTurnEndedAt: e.lastTurnEndedAt,
    ...(e.tool ? { tool: e.tool } : {}),
  }));
  const draining = [...drainingChats].map((e) => Object.freeze({
    conversationId: e.conversationId,
    projectRoot: e.projectRoot,
    busy: true,
    turnStartedAt: e.turnStartedAt ?? drainingSince.get(e) ?? null,
    lastTurnEndedAt: e.lastTurnEndedAt,
    draining: true as const,
  }));
  return Object.freeze([...live, ...draining]);
}

/** Signal a child's process group (it is spawned as a group leader); falls back to the child. */
export function signalGroup(child: { pid?: number; kill: (s?: NodeJS.Signals) => boolean }, signal: NodeJS.Signals): void {
  // win32 has no process groups: tree-kill a real child, else fall through to the old path.
  if (treeKillRealChild(child, signal)) return;
  try {
    if (child.pid) { process.kill(-child.pid, signal); return; }
  } catch { /* not a group leader (or gone): signal the child itself */ }
  try { child.kill(signal); } catch { /* gone */ }
}
