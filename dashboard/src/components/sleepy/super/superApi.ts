/**
 * The owner's routes, as the window calls them (plan-r7 D4, the wire in the task's W2 brief).
 * Every call goes through the vault-scoped client (`useApi()`), so the server knows which
 * project's Super Agent it is; the server guards them all with `requireSuperOwner` (this
 * machine's desktop window, never cross-site, never the phone).
 *
 * After the first paint the window never asks for the state again: the server PUSHES it as
 * `_meta{subtype:'super_state'}` down the Super Agent's own socket after every store write.
 */
import type { BoardFocus, DesignShown } from '../../../lib/designShown';
import type { ApiClient } from '../../../api/client';
import { readSuperStateView, type PadStatus, type SuperId, type SuperPadItem, type SuperStateView } from '../../../lib/superTypes';
import type { LayoutPatch } from './superLayout';

/**
 * A route for one super: main's path unchanged (the server reads an absent superId as main), a
 * member's with `?superId=m:<slug>`. No request for main ever carries a superId.
 */
export function superRoute(path: string, superId: SuperId = 'main'): string {
  if (superId === 'main') return path;
  return `${path}${path.includes('?') ? '&' : '?'}superId=${encodeURIComponent(superId)}`;
}

/**
 * The client for one super's routes: main's is the client itself (every call byte-identical to
 * before), a member's sends each path through {@link superRoute}.
 */
export function forSuper(api: ApiClient, superId: SuperId = 'main'): ApiClient {
  if (superId === 'main') return api;
  const member = Object.create(api) as ApiClient;
  member.get = <T>(path: string): Promise<T> => api.get<T>(superRoute(path, superId));
  member.post = <T>(path: string, body: unknown): Promise<T> => api.post<T>(superRoute(path, superId), body);
  member.ownerPost = <T>(path: string, body: unknown): Promise<T> => api.ownerPost<T>(superRoute(path, superId), body);
  return member;
}

/** `GET /api/super/state` — the first paint after a reload. Null when unreadable. */
export async function fetchSuperState(api: ApiClient, superId: SuperId = 'main'): Promise<SuperStateView | null> {
  api = forSuper(api, superId);
  try {
    return readSuperStateView(await api.get<unknown>('/super/state'));
  } catch {
    return null;
  }
}

/** `POST /api/super/enable` — hand over: adopt these chats. Answers the session to resume or
 *  the one just minted, and the state after the write. */
export async function enableSuper(api: ApiClient, body: { adopt: string[]; titles: Record<string, string>; quiet?: true }, superId: SuperId = 'main'): Promise<{ session: string; state: SuperStateView | null; skipped: SkippedChat[] }> {
  api = forSuper(api, superId);
  const r = await api.post<{ session?: unknown; state?: unknown; skipped?: unknown }>('/super/enable', body);
  if (typeof r?.session !== 'string' || !r.session) throw new Error('the server named no Super Agent session');
  return { session: r.session, state: readSuperStateView(r.state), skipped: readSkipped(r.skipped) };
}

/** A chat the hand-over did not adopt (src/lib/super/handover.ts `SkippedChat`): a remote screen
 *  holds or is opening it, it closed, or it runs in another project. */
export interface SkippedChat { id: string; title: string; reason: 'phone_held' | 'gone' | 'other_vault' }

function readSkipped(raw: unknown): SkippedChat[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((x): x is SkippedChat => !!x && typeof x === 'object'
    && typeof (x as SkippedChat).id === 'string' && typeof (x as SkippedChat).title === 'string'
    && ['phone_held', 'gone', 'other_vault'].includes((x as SkippedChat).reason));
}

/** The titles the Mac names in its notice: the chats a remote screen holds. Empty: no notice. */
export function remoteSkippedTitles(skipped: readonly SkippedChat[]): string[] {
  return skipped.filter((x) => x.reason === 'phone_held').map((x) => x.title);
}

/** `POST /api/super/disable` — take it back. */
export async function disableSuper(api: ApiClient, superId: SuperId = 'main'): Promise<SuperStateView | null> {
  api = forSuper(api, superId);
  const r = await api.post<{ state?: unknown }>('/super/disable', {});
  return readSuperStateView(r?.state);
}

/** `POST /api/super/layout` — the owner's gesture as a PATCH (plan-r8 F3, §0 C3): a drop, a
 *  card stacked or brought back, a close, and the view only when the gesture changes it. */
export async function postSuperLayout(api: ApiClient, patch: LayoutPatch, superId: SuperId = 'main'): Promise<SuperStateView | null> {
  api = forSuper(api, superId);
  const r = await api.post<{ state?: unknown }>('/super/layout', patch);
  return readSuperStateView(r?.state);
}

/** `POST /api/super/activity` — the owner is typing to the Super Agent (no text is ever sent). */
export async function postSuperActivity(api: ApiClient, superId: SuperId = 'main'): Promise<void> {
  api = forSuper(api, superId);
  await api.post<unknown>('/super/activity', {});
}

/** `POST /api/super/end` — the owner ended a child from its card (his window closed the tab). */
export async function postSuperEnd(api: ApiClient, child: string, superId: SuperId = 'main'): Promise<SuperStateView | null> {
  api = forSuper(api, superId);
  const r = await api.post<{ state?: unknown }>('/super/end', { child });
  return readSuperStateView(r?.state);
}

/** `POST /api/super/pad {id, status}` — his status change from the agenda (C6): in the owner's
 *  name, so it rides his next message as a mark; without the key it still moves, unmarked. */
export async function postSuperPadStatus(api: ApiClient, id: string, status: PadStatus, superId: SuperId = 'main'): Promise<SuperStateView | null> {
  api = forSuper(api, superId);
  const r = await api.ownerPost<{ state?: unknown }>('/super/pad', { id, status });
  return readSuperStateView(r?.state);
}

/** `POST /api/super/pad/add {text}` — his own line (owner key required; `pad_full` when full). */
export async function postSuperPadAdd(api: ApiClient, text: string, superId: SuperId = 'main'): Promise<SuperStateView | null> {
  api = forSuper(api, superId);
  const r = await api.ownerPost<{ state?: unknown }>('/super/pad/add', { text });
  return readSuperStateView(r?.state);
}

/** `POST /api/super/pad/remove {id}` — his own OPEN line only. */
export async function postSuperPadRemove(api: ApiClient, id: string, superId: SuperId = 'main'): Promise<SuperStateView | null> {
  api = forSuper(api, superId);
  const r = await api.ownerPost<{ state?: unknown }>('/super/pad/remove', { id });
  return readSuperStateView(r?.state);
}

/** `POST /api/super/later {key, until} | {key, clear}` — he puts a Waiting row off until `until`
 *  (ms), or brings it back now (`null`). Main's record only (task bekleyen-sonra C4). */
export async function postSuperLater(api: ApiClient, key: string, until: number | null): Promise<SuperStateView | null> {
  const r = await api.ownerPost<{ state?: unknown }>('/super/later', until === null ? { key, clear: true } : { key, until });
  return readSuperStateView(r?.state);
}

/** What `POST /api/super/browser` answers (super-sag-panel C6). */
export interface PanelBrowserAnswer {
  ok: boolean; state?: string; reason?: string; error?: string;
  /** An Inspect pick (validated by `readWebPick` before use). */ pick?: unknown;
  /** A `copy`: the page's selected text, whether it sits in an editable field, and its mark for the cut. */
  text?: unknown; editable?: unknown; mark?: unknown;
}

/** `POST /api/super/browser` — the owner drives the Super panel's browser. Null when refused or unreachable. */
export async function postPanelBrowser(api: ApiClient, body: Record<string, unknown>): Promise<PanelBrowserAnswer | null> {
  try {
    const r = await api.ownerPost<PanelBrowserAnswer>('/super/browser', body);
    return r && typeof r === 'object' ? r : null;
  } catch (err) {
    // A refused address comes back as a 400 whose code names it (`invalid_url`, `invalid_args`).
    const code = (err as { code?: unknown } | null)?.code;
    return { ok: false, error: typeof code === 'string' ? code : 'unreachable' };
  }
}

/** One day of the agenda (`GET /api/super/agenda-day`, C4): its Done lines and its still-open ones. */
export interface AgendaDay { date: string; done: SuperPadItem[]; open: SuperPadItem[] }
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
export async function fetchAgendaDay(api: ApiClient, date: string, superId: SuperId = 'main'): Promise<AgendaDay | null> {
  if (!DAY_RE.test(date)) return null;
  api = forSuper(api, superId);
  const r = await api.get<Partial<AgendaDay>>(`/super/agenda-day?date=${date}`);
  const list = (v: unknown): SuperPadItem[] => (Array.isArray(v) ? v.filter((p): p is SuperPadItem => !!p && typeof (p as SuperPadItem).id === 'string' && typeof (p as SuperPadItem).text === 'string' && typeof (p as SuperPadItem).at === 'number') : []);
  return r && r.date === date ? { date, done: list(r.done), open: list(r.open) } : null;
}

/** The days that have a file (`GET /api/super/agenda-days`), newest first: what the search reads. */
export async function fetchAgendaDays(api: ApiClient, superId: SuperId = 'main'): Promise<string[]> {
  api = forSuper(api, superId);
  const r = await api.get<{ days?: unknown }>('/super/agenda-days');
  return Array.isArray(r?.days) ? r.days.filter((d): d is string => typeof d === 'string' && DAY_RE.test(d)) : [];
}

/** `POST /api/super/owed/drop` — his "Gerek yok" on an unanswered line (owed.ts). The record's push redraws it. */
export async function postSuperOwedDrop(api: ApiClient, id: string, superId: SuperId = 'main'): Promise<void> {
  api = forSuper(api, superId);
  await api.post('/super/owed/drop', { id });
}

/** What the owner may open himself: a kind and a ref, or a project file by its path. */
export type SuperOpenBody = { kind: 'web' | 'knowledge' | 'task' | 'insight' | 'whiteboard'; ref: string; design?: { screens: DesignShown[] }; focus?: BoardFocus } | { path: string };

/** The card a `POST /api/super/open` opened, and the group it went into. */
export interface SuperOpened { id: string; groupId: string | null; state: SuperStateView | null }

/** `POST /api/super/open` — the owner opens a card himself. Throws the server's refusal as a
 *  RequestError (`code`: stage_full, record_full, a file's reason); its `message` is the server's
 *  English and is never shown. */
export async function postSuperOpen(api: ApiClient, body: SuperOpenBody, superId: SuperId = 'main'): Promise<SuperOpened> {
  api = forSuper(api, superId);
  const r = await api.post<{ result?: { container?: { id?: unknown }; group?: { id?: unknown } }; state?: unknown }>('/super/open', body);
  const id = r?.result?.container?.id;
  if (typeof id !== 'string') throw new Error('the server named no card');
  const groupId = r?.result?.group?.id;
  return { id, groupId: typeof groupId === 'string' ? groupId : null, state: readSuperStateView(r?.state) };
}

/** `POST /api/super/recap` — the window came back after a long absence. */
export async function postSuperRecap(api: ApiClient, superId: SuperId = 'main'): Promise<boolean> {
  api = forSuper(api, superId);
  const r = await api.post<{ queued?: unknown }>('/super/recap', {});
  return r?.queued === true;
}

/** `POST /api/super/fresh` — the owner pressed "New session". Throws the server's refusal
 *  (409 `off` / `rotating`) as a RequestError; true = a fresh turn was queued. */
export async function postSuperFresh(api: ApiClient, superId: SuperId = 'main'): Promise<boolean> {
  api = forSuper(api, superId);
  const r = await api.post<{ queued?: unknown }>('/super/fresh', {});
  return r?.queued === true;
}

/** The owner-activity lease is posted at most this often (the server holds it 15 s). */
export const ACTIVITY_POST_GAP_MS = 5_000;

/** A timer the lease can be handed (tests inject a fake clock and scheduler). */
export interface LeaseTimer {
  schedule: (fn: () => void, ms: number) => unknown;
  cancel: (handle: unknown) => void;
}

const realTimer: LeaseTimer = {
  schedule: (fn, ms) => setTimeout(fn, ms),
  cancel: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

/**
 * The owner-activity lease (D7): every keystroke in the Super Agent's composer calls `typed()`.
 *
 * At most one POST per {@link ACTIVITY_POST_GAP_MS}, and only while someone types (a hidden
 * window, which nobody can type into, posts nothing). LEADING edge: the first keystroke after a
 * quiet gap posts at once. TRAILING edge: keystrokes that came after the last post schedule ONE
 * more post for when the gap elapses (last post + 5 s) — without it the server's 15 s lease was
 * measured from the START of a burst and could end up to 5 s before the owner's last keystroke,
 * letting a child's question through while they were still writing. With it the lease always
 * runs at least 15 s past the last keystroke. A single keystroke still posts once.
 *
 * `dispose()` cancels a pending trailing post (the surface unmounting, or take-back).
 */
export function createActivityLease(
  post: () => void,
  now: () => number = () => Date.now(),
  gapMs: number = ACTIVITY_POST_GAP_MS,
  timer: LeaseTimer = realTimer,
): { typed: () => void; dispose: () => void } {
  let last = -Infinity;
  let pending: unknown = null;
  let disposed = false;
  const fire = () => {
    last = now();
    try { post(); } catch { /* best-effort: the next keystroke after the gap tries again */ }
  };
  return {
    typed: () => {
      if (disposed) return;
      const t = now();
      if (t - last >= gapMs) {
        if (pending !== null) { timer.cancel(pending); pending = null; }
        fire();
        return;
      }
      if (pending !== null) return;  // one trailing post already covers this keystroke
      pending = timer.schedule(() => {
        pending = null;
        if (!disposed) fire();
      }, Math.max(0, last + gapMs - t));
    },
    dispose: () => {
      disposed = true;
      if (pending !== null) { timer.cancel(pending); pending = null; }
    },
  };
}
