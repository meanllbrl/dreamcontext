/**
 * The Super Agent of each project, kept in this window's storage so a click on a project's
 * Super Agent row draws its stage and its conversation at once, and the server's answers
 * replace them behind (masaustu-super-anlik, owner rule: opening a project is near-instant).
 * Measured on a busy server (every answer 3 s): the stage waited for the record, then the
 * conversation for its transcript, two full round trips before anything showed.
 *
 * Kept in this window's memory, never in localStorage: the desktop app opens every launch on a
 * new origin (desktop/src-tauri/src/lib.rs pick_free_port), so a stored copy would only start
 * empty and stay on disk forever, and a transcript tail per project would crowd the storage
 * quota other kept answers share. The memory dies with the window; the prefetch fills it again.
 *
 * Per project, under the project's own name: one project's copy is never read for another.
 * The record is kept as the server sent it and read back through `readSuperStateView`, so a
 * copy from an older build that no longer parses is simply not there. The transcript keeps
 * only its tail (what the stage shows first), and the server's full answer replaces it.
 *
 * `prefetchSupers` fills it for the projects the window has not opened yet, once, one project
 * at a time, while the owner has not clicked them.
 */
import { ApiClient } from '../../../api/client';
import { keep, readKept } from '../../../lib/keptAnswer';
import { keepRoot, readKeptRoot } from '../../../context/ProjectContext';
import type { HistoryEntry } from '../chatSession';
import { readSuperStateView, type SuperStateView } from '../../../lib/superTypes';
import { phoneKeepStore, resetPhoneKeepForTests } from '../../../lib/phoneKeep';

const recordKey = (vault: string) => `super-record:${vault}`;
/** ONE transcript per project and Super (main, or a member's): a new conversation of the same
 *  Super replaces the old copy, so what is kept never grows past the projects and their teams. */
const transcriptKey = (vault: string, superSlot: string) => `super-transcript:${vault}:${superSlot || 'main'}`;

/** The tail kept of a transcript: about what the stage shows, never the whole conversation. */
export const KEPT_TRANSCRIPT_BYTES = 60_000;

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;
/** This window's memory (lib/phoneKeep.ts): on the phone it outlives a reload (a fixed origin,
 *  IndexedDB read back before the first render); on the desktop it dies with the window. */
const store = (): StorageLike => phoneKeepStore;
/** The project root stays in localStorage (ProjectContext): one short string per project. */
const rootStore = (): StorageLike | null => {
  try { return typeof localStorage === 'undefined' ? null : localStorage; } catch { return null; }
};

export function keepSuperRecord(vault: string, raw: unknown, s: StorageLike | null = store()): void {
  if (vault && raw && typeof raw === 'object') keep(recordKey(vault), raw, s);
}

export function readKeptSuperRecord(vault: string | null | undefined, s: StorageLike | null = store()): SuperStateView | null {
  if (!vault) return null;
  const raw = readKept<unknown>(recordKey(vault), s);
  return raw === undefined ? null : readSuperStateView(raw);
}

/** The newest entries that fit `KEPT_TRANSCRIPT_BYTES`, in their order. */
export function transcriptTail(items: readonly HistoryEntry[], bytes = KEPT_TRANSCRIPT_BYTES): HistoryEntry[] {
  const out: HistoryEntry[] = [];
  let size = 2;
  for (let i = items.length - 1; i >= 0; i--) {
    const n = JSON.stringify(items[i]).length + 1;
    if (size + n > bytes) break;
    size += n;
    out.push(items[i]);
  }
  return out.reverse();
}

/** Told when a transcript is kept, whoever read it ({@link onTranscriptKept}). */
const keptSubs = new Set<(vault: string, claudeId: string) => void>();
/** A chat still waiting on its own read draws what another read of the same conversation brought. */
export function onTranscriptKept(fn: (vault: string, claudeId: string) => void): () => void {
  keptSubs.add(fn);
  return () => { keptSubs.delete(fn); };
}
const tellKept = (vault: string, claudeId: string) => { for (const fn of [...keptSubs]) fn(vault, claudeId); };

export function keepSuperTranscript(vault: string, claudeId: string, items: readonly HistoryEntry[], s: StorageLike | null = store(), superSlot = 'main'): void {
  if (!vault || !claudeId || !items.length) return;
  keep(transcriptKey(vault, superSlot), { claudeId, items: transcriptTail(items) }, s);
  tellKept(vault, claudeId);
}

/** The kept tail of THIS conversation; a copy of another one (an older session) is not it. */
export function readKeptSuperTranscript(vault: string, claudeId: string, s: StorageLike | null = store(), superSlot = 'main'): HistoryEntry[] | null {
  if (!vault || !claudeId) return null;
  const raw = readKept<{ claudeId?: unknown; items?: unknown }>(transcriptKey(vault, superSlot), s);
  if (!raw || raw.claudeId !== claudeId || !Array.isArray(raw.items) || !raw.items.length) return null;
  return raw.items.filter((e): e is HistoryEntry => !!e && typeof e === 'object');
}

/** Any other chat (a Mac chat, a sub-agent's): its own tail, by its conversation id, so the
 *  phone opens what it saw before at once and the server's answer replaces it. */
const chatTranscriptKey = (vault: string, claudeId: string) => `chat-transcript:${vault}:${claudeId}`;

export function keepChatTranscript(vault: string, claudeId: string, items: readonly HistoryEntry[], opts: { appChat?: boolean } = {}, s: StorageLike | null = store()): void {
  if (!vault || !claudeId || !items.length) return;
  keep(chatTranscriptKey(vault, claudeId), { appChat: !!opts.appChat, items: transcriptTail(items) }, s);
  tellKept(vault, claudeId);
}

/** The kept tail and whether its chat is an app chat (untrusted model text: drawn under the
 *  app-chat rule from the first frame, never ahead of it). */
export function readKeptChatTranscript(vault: string, claudeId: string, s: StorageLike | null = store()): { items: HistoryEntry[]; appChat: boolean } | null {
  if (!vault || !claudeId) return null;
  const raw = readKept<{ appChat?: unknown; items?: unknown }>(chatTranscriptKey(vault, claudeId), s);
  if (!raw || !Array.isArray(raw.items) || !raw.items.length) return null;
  return { items: raw.items.filter((e): e is HistoryEntry => !!e && typeof e === 'object'), appChat: raw.appChat === true };
}

/**
 * A kept record is never the server's word. While one is drawn unconfirmed, its conversation
 * (`held`) is not started as the Super's chat, whichever path asks (the auto-start, the dock,
 * a row): a stale copy (a hand-over rotated the session, or the phone turned the Super off)
 * would resume an old conversation as the live Super. Another session (one a server answer
 * named) is not held.
 */
export function heldBack(held: string | null, superIsMain: boolean, session: string): boolean {
  return superIsMain && !!held && held === session;
}

/** How long a failed read of a held record waits before it is asked again. */
export const HELD_RETRY_MS = 2_000;

/**
 * Read main's record until the server ANSWERS. A failed read (`null`) while a kept copy is held
 * is not an answer: the stage stays read only and the read is tried again. With nothing held, a
 * failed read is passed on (the stage then settles on no record, as before). Returns the stop.
 */
export function readUntilAnswered<T>(read: () => Promise<T | null>, opts: {
  held: () => boolean;
  onAnswer: (st: T | null) => void;
  /** A failed read while held: the caller still settles what waits on the first read. */
  onWait?: () => void;
  retryMs?: number;
}): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const go = () => {
    void read().then((st) => {
      if (stopped) return;
      if (st === null && opts.held()) {
        opts.onWait?.();
        timer = setTimeout(go, opts.retryMs ?? HELD_RETRY_MS);
        return;
      }
      opts.onAnswer(st);
    });
  };
  go();
  return () => { stopped = true; if (timer !== undefined) clearTimeout(timer); };
}

/** Projects already read (or being read) by this window: once each. */
const prefetched = new Set<string>();

/**
 * Read what a project's first frame waits for into the kept store: its root (the "Loading
 * project…" wait, ProjectContext), its Super record, and the transcript of a handed-over one.
 * One project at a time, never what this window has kept already. A failed read keeps nothing
 * (the click then waits for the server, as before).
 */
export async function prefetchSupers(vaults: readonly string[], s: StorageLike | null = store(), makeApi: (vault: string) => Pick<ApiClient, 'get'> = (v) => new ApiClient(v), roots: StorageLike | null = rootStore()): Promise<void> {
  for (const vault of vaults) {
    if (!vault || prefetched.has(vault)) continue;
    prefetched.add(vault);
    const api = makeApi(vault);
    // The root and the Super do not wait for each other: asked together.
    await Promise.all([keepRootAhead(vault, api, roots), keepSuperAhead(vault, api, s)]);
  }
}

async function keepRootAhead(vault: string, api: Pick<ApiClient, 'get'>, s: StorageLike | null): Promise<void> {
  if (readKeptRoot(vault, s)) return;
  try {
    const health = await api.get<{ contextRoot?: unknown }>('/health');
    if (typeof health?.contextRoot === 'string' && health.contextRoot) keepRoot(vault, health.contextRoot, s);
  } catch { /* the open asks health itself */ }
}

async function keepSuperAhead(vault: string, api: Pick<ApiClient, 'get'>, s: StorageLike | null): Promise<void> {
  if (readKeptSuperRecord(vault, s)) return;
  try {
    const raw = await api.get<unknown>('/super/state');
    const view = readSuperStateView(raw);
    if (!view) return;
    keepSuperRecord(vault, raw, s);
    if (!view.enabled || !view.session || readKeptSuperTranscript(vault, view.session, s)) return;
    const r = await api.get<{ items?: unknown }>(`/agent/chat-history?claudeId=${encodeURIComponent(view.session)}`);
    if (Array.isArray(r?.items)) keepSuperTranscript(vault, view.session, r.items as HistoryEntry[], s);
  } catch { /* nothing kept: the click reads the server */ }
}

/** Member conversations already read (or being read) by this window: once each. */
const prefetchedChats = new Set<string>();

/**
 * The phone's AI Team rows (`live-chats` `members`): each member's conversation tail is read
 * into the kept store as soon as the home lists it, one at a time, so the first tap on a member
 * draws its lines at once instead of waiting on the Mac (seedHistory reads the kept copy by the
 * conversation id). A tail kept already, or a read that fails, is skipped: the tap reads the
 * server, as before.
 */
export async function prefetchMemberTails(
  entries: ReadonlyArray<{ vault: string; members: ReadonlyArray<{ session?: string | null }> }>,
  s: StorageLike | null = store(),
  makeApi: (vault: string) => Pick<ApiClient, 'get'> = (v) => new ApiClient(v),
): Promise<void> {
  for (const { vault, members } of entries) {
    if (!vault) continue;
    let api: Pick<ApiClient, 'get'> | null = null;
    for (const m of members) {
      const sid = typeof m.session === 'string' ? m.session : '';
      const key = `${vault}\n${sid}`;
      if (!sid || prefetchedChats.has(key)) continue;
      prefetchedChats.add(key);
      if (readKeptChatTranscript(vault, sid, s)) continue;
      api ??= makeApi(vault);
      let kept = false;
      try {
        const r = await api.get<{ items?: unknown; appChat?: unknown }>(`/agent/chat-history?claudeId=${encodeURIComponent(sid)}`);
        if (Array.isArray(r?.items) && r.items.length) { keepChatTranscript(vault, sid, r.items as HistoryEntry[], { appChat: r.appChat === true }, s); kept = true; }
      } catch { /* nothing kept yet: asked again below */ }
      // An empty or failed read is not the chat's last word: a chat the Mac just started or resumed
      // answers empty until its transcript is found (W4: ~13 s in the Simulator, the read landed in
      // that window and was never asked again, so the first tap waited on the Mac). Asked again a few
      // times, slower each time; the tap still reads the server whatever happens here.
      if (!kept) retryTail(vault, sid, key, s, makeApi);
    }
  }
}

/** Waits before an empty tail read is asked again (then the tap reads the server, as before). */
export const TAIL_RETRY_MS = [1500, 3000, 6000, 12000] as const;
const tailTries = new Map<string, number>();
const tailTimers = new Set<ReturnType<typeof setTimeout>>();
function retryTail(vault: string, sid: string, key: string, s: StorageLike | null, makeApi: (vault: string) => Pick<ApiClient, 'get'>): void {
  const n = tailTries.get(key) ?? 0;
  if (n >= TAIL_RETRY_MS.length) return;
  tailTries.set(key, n + 1);
  const t = setTimeout(() => {
    tailTimers.delete(t);
    prefetchedChats.delete(key);
    void prefetchMemberTails([{ vault, members: [{ session: sid }] }], s, makeApi);
  }, TAIL_RETRY_MS[n]);
  tailTimers.add(t);
}

/** Tests only: forget what was read and what this window kept. */
export function resetSuperPrefetchForTests(): void { prefetched.clear(); prefetchedChats.clear(); tailTries.clear(); for (const t of tailTimers) clearTimeout(t); tailTimers.clear(); resetPhoneKeepForTests(); }
