import type { BrowserFrame, BrowserPointer } from '../../../lib/chatProtocol';
import { pointerMarksSecret, revealFor } from './browserActions';

/**
 * The live browser view's frames, kept OUT of the conversation model.
 *
 * Frames arrive at up to ~6 per second (server: `src/server/browser-mirror.ts`). Through the
 * reducer each one would re-render the whole ChatPane, transcript included; here only the
 * small live window inside the browser step listens. Same shape as `composerScratch.ts`.
 *
 * Keyed by the chat SESSION's id, not the conversation: the browser belongs to one process,
 * and a respawn starts a new one. Every key dies twice over (`every-store-key-needs-a-death`):
 * when the server says the browser closed, and when the session is disposed.
 */

/** A tool of a Playwright MCP server: `mcp__<server>__browser_<verb>`. */
export function isBrowserTool(name: string): boolean {
  return /^mcp__.+__browser_[a-z_]+$/.test(name);
}

export interface BrowserLiveState {
  frame: BrowserFrame;
  /** The owner tucked the view away. Cleared when the browser closes, so the next run shows. */
  collapsed: boolean;
}

const store = new Map<string, BrowserLiveState>();
const listeners = new Map<string, Set<(s: BrowserLiveState | null) => void>>();

function emit(sessionId: string): void {
  const state = store.get(sessionId) ?? null;
  listeners.get(sessionId)?.forEach((fn) => fn(state));
}

export function readBrowserLive(sessionId: string): BrowserLiveState | null {
  return store.get(sessionId) ?? null;
}

export function pushBrowserFrame(sessionId: string, frame: BrowserFrame): void {
  const cur = store.get(sessionId);
  store.set(sessionId, { frame, collapsed: cur?.collapsed ?? false });
  emit(sessionId);
}

export function setBrowserCollapsed(sessionId: string, collapsed: boolean): void {
  const cur = store.get(sessionId);
  if (!cur || cur.collapsed === collapsed) return;
  store.set(sessionId, { ...cur, collapsed });
  emit(sessionId);
}

/** The browser closed, or the session ended. Its activity (cursor, steps) goes with it. */
export function dropBrowserLive(sessionId: string): void {
  dropBrowserActivity(sessionId);
  if (!store.delete(sessionId)) return;
  emit(sessionId);
}

export function subscribeBrowserLive(sessionId: string, fn: (s: BrowserLiveState | null) => void): () => void {
  let set = listeners.get(sessionId);
  if (!set) { set = new Set(); listeners.set(sessionId, set); }
  set.add(fn);
  return () => {
    const live = listeners.get(sessionId);
    if (!live) return;
    live.delete(fn);
    if (live.size === 0) listeners.delete(sessionId);
  };
}

// ── Activity: WHO does WHAT, WHERE (plan tarayici-anlasilir B) ─────────────────────────────
//
// A second channel beside the frames, so the agent cursor and the action line move without a
// frame being redrawn, and a new frame never re-renders them (cift-uygulama-kasma).

/** One browser tool call of the agent, as it streamed (`mcp__<server>__browser_<verb>`). */
export interface BrowserAction {
  /** The tool call's id: a call streamed twice (its input completed) replaces itself. */
  id: string;
  tool: string;
  input: Record<string, unknown>;
  at: number;
  /** The page said the field it typed into is not plain text: its text is withheld for good. */
  secret?: boolean;
  /** The page said the field is plain text: its typed text may show (fail closed until then). */
  revealed?: boolean;
  /** Its result came back: no longer in flight, so no later page report is its. */
  done?: boolean;
}

export interface BrowserActivity {
  /** Where the agent last clicked or typed on the page; null until it does. */
  pointer: BrowserPointer | null;
  /** Newest first. */
  actions: BrowserAction[];
}

/**
 * Steps kept per browser: the card's "Son adımlar" lists them all when opened. A bound on
 * memory for a browser that runs all day, not a rule of what is shown.
 */
const KEEP_ACTIONS = 200;
const activity = new Map<string, BrowserActivity>();
const activityListeners = new Map<string, Set<(a: BrowserActivity | null) => void>>();

function emitActivity(sessionId: string): void {
  const a = activity.get(sessionId) ?? null;
  activityListeners.get(sessionId)?.forEach((fn) => fn(a));
}

export function readBrowserActivity(sessionId: string): BrowserActivity | null {
  return activity.get(sessionId) ?? null;
}

export function pushBrowserPointer(sessionId: string, pointer: BrowserPointer): void {
  const cur = activity.get(sessionId);
  const actions = (cur?.actions ?? []).map((a) => (!a.secret && pointerMarksSecret(pointer, a) ? { ...a, secret: true } : a));
  // A plain-field report reveals a typing step only when it can be no other step's (revealFor).
  const reveal = revealFor(pointer, actions);
  if (reveal >= 0 && !actions[reveal].revealed) actions[reveal] = { ...actions[reveal], revealed: true };
  activity.set(sessionId, { pointer, actions });
  emitActivity(sessionId);
}

export function pushBrowserAction(sessionId: string, action: BrowserAction): void {
  const cur = activity.get(sessionId);
  const rest = (cur?.actions ?? []).filter((a) => a.id !== action.id);
  const was = cur?.actions.find((a) => a.id === action.id);
  // A call streamed again (its input completed) keeps its place and its time.
  const placed = was ? { ...action, at: was.at, ...(was.secret ? { secret: true } : {}), ...(was.revealed ? { revealed: true } : {}), ...(was.done ? { done: true } : {}) } : action;
  const next = !placed.secret && pointerMarksSecret(cur?.pointer ?? null, placed) ? { ...placed, secret: true } : placed;
  const actions = was ? (cur?.actions ?? []).map((a) => (a.id === action.id ? next : a)) : [next, ...rest].slice(0, KEEP_ACTIONS);
  activity.set(sessionId, { pointer: cur?.pointer ?? null, actions });
  emitActivity(sessionId);
}

/** These tool calls got their result: their steps are no longer in flight. */
export function finishBrowserActions(sessionId: string, toolUseIds: Iterable<string>): void {
  const cur = activity.get(sessionId);
  if (!cur) return;
  const ids = new Set(toolUseIds);
  if (!cur.actions.some((a) => ids.has(a.id) && !a.done)) return;
  activity.set(sessionId, { ...cur, actions: cur.actions.map((a) => (ids.has(a.id) && !a.done ? { ...a, done: true } : a)) });
  emitActivity(sessionId);
}

export function dropBrowserActivity(sessionId: string): void {
  if (!activity.delete(sessionId)) return;
  emitActivity(sessionId);
}

export function subscribeBrowserActivity(sessionId: string, fn: (a: BrowserActivity | null) => void): () => void {
  let set = activityListeners.get(sessionId);
  if (!set) { set = new Set(); activityListeners.set(sessionId, set); }
  set.add(fn);
  return () => {
    const live = activityListeners.get(sessionId);
    if (!live) return;
    live.delete(fn);
    if (live.size === 0) activityListeners.delete(sessionId);
  };
}

/** Test seam: nothing outlives a test. */
export function __resetBrowserLiveForTests(): void {
  store.clear();
  listeners.clear();
  activity.clear();
  activityListeners.clear();
}
