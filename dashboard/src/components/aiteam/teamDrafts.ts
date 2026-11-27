/**
 * The Team window's ONE unsaved edit, per project (C9 of plan ai-team-alt-ekranlar).
 *
 * The window never holds typed text in its own state: it lives here, so it outlives the window's
 * unmount by every path (close, Esc, a side-menu press, the project going inactive, a reload, the
 * app quit and its relaunch on a new loopback port). Source of truth: the project's
 * `state/.team-draft.json` behind `GET/PUT /api/team-draft` (gitignored, kept out of brain sync,
 * so a draft never leaves this Mac). localStorage `dc.team.draft.<vault>` is the same-launch
 * mirror (`knowledge/patterns/shared-local-config-split.md`, as `whiteboardPrefs.ts`).
 *
 * Invariant: one entry per project, replaced only after `clear` (his Save or Discard). `begin`
 * and `put` re-read the stored entry before they answer or write, and `put` refuses a target that
 * differs from the kept entry's, so even a missed path can never overwrite a draft.
 *
 * No React, no CSS: the root vitest imports this file.
 */

import { AGENT_SLUG_RE } from '../../lib/openAgents';

/** The sections an edit can be kept for. `head` is the inline name in the member head. */
export const DRAFT_SECTIONS = ['head', 'instructions', 'soul', 'model', 'permissions', 'routines', 'new'] as const;
export type DraftSection = typeof DRAFT_SECTIONS[number];

export interface DraftTarget {
  /** The member, or `'new'` for the new-member page. */
  slug: string;
  section: DraftSection;
  /** A routine's slug, or `'new'` for an empty routine (section `routines` only). */
  routine?: string;
}

/** Field values as typed: strings and switches only (a routine's slot rows travel as JSON text). */
export type DraftFields = Record<string, string | boolean>;

export interface DraftEntry {
  target: DraftTarget;
  draft: DraftFields;
  /** A copy of the fresh read the edit started from (the changed-since-you-opened-it check). */
  original: DraftFields;
  /** A routine form: When was touched, so a Save sends `slots`. */
  whenTouched?: boolean;
  /** When it was last typed into (ms). */
  at: number;
}

export type BeginAnswer = 'free' | 'same' | 'kept';

export interface DraftTransport {
  load(): Promise<unknown>;
  save(values: Record<string, unknown>): Promise<unknown>;
}

export const DRAFT_SAVE_DELAY_MS = 300;
const FILE_KEY = 'entry';

export const draftLocalKey = (vault: string): string => `dc.team.draft.${vault}`;

const ROUTINE_SLUG = AGENT_SLUG_RE;

export function sameTarget(a: DraftTarget | null | undefined, b: DraftTarget | null | undefined): boolean {
  if (!a || !b) return false;
  return a.slug === b.slug && a.section === b.section && (a.routine ?? '') === (b.routine ?? '');
}

function fieldsOf(raw: unknown): DraftFields | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out: DraftFields = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === 'string' || typeof v === 'boolean') out[k] = v;
    else return null;
  }
  return out;
}

/**
 * The stored copy is outside data (an older build, a hand edit, a damaged file): parsed with a
 * schema and dropped on any mismatch, so it can never crash the window.
 */
export function parseDraftEntry(raw: unknown): DraftEntry | null {
  let value = raw;
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { return null; }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  const t = v.target as Record<string, unknown> | undefined;
  if (!t || typeof t !== 'object') return null;
  const slug = t.slug;
  const section = t.section;
  if (typeof slug !== 'string' || (slug !== 'new' && !(slug.length <= 100 && ROUTINE_SLUG.test(slug)))) return null;
  if (typeof section !== 'string' || !(DRAFT_SECTIONS as readonly string[]).includes(section)) return null;
  const target: DraftTarget = { slug, section: section as DraftSection };
  if (t.routine !== undefined) {
    if (typeof t.routine !== 'string' || (t.routine !== 'new' && !ROUTINE_SLUG.test(t.routine))) return null;
    if (section !== 'routines') return null;
    target.routine = t.routine;
  }
  const draft = fieldsOf(v.draft);
  const original = fieldsOf(v.original);
  if (!draft || !original) return null;
  if (typeof v.at !== 'number' || !Number.isFinite(v.at)) return null;
  if (v.whenTouched !== undefined && typeof v.whenTouched !== 'boolean') return null;
  return { target, draft, original, ...(v.whenTouched ? { whenTouched: true } : {}), at: v.at };
}

interface VaultState {
  entry: DraftEntry | null;
  transport: DraftTransport | null;
  timer: ReturnType<typeof setTimeout> | null;
  /** The last write did not land (server or mirror): the form says "Not kept if the app closes". */
  failed: boolean;
}

const states = new Map<string, VaultState>();
const pending = new Map<string, Promise<void>>();
const listeners = new Set<() => void>();

function notify(): void { for (const l of [...listeners]) l(); }

function lsGet(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}
/** Mirror write: false when it did not land (quota, a private window). */
function lsSet(key: string, value: string | null): boolean {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
    return true;
  } catch { return false; }
}

function stateOf(vault: string): VaultState {
  let s = states.get(vault);
  if (!s) {
    s = { entry: parseDraftEntry(lsGet(draftLocalKey(vault))), transport: null, timer: null, failed: false };
    states.set(vault, s);
  }
  return s;
}

/** Read-through: the mirror is what another surface of this origin may have written since. */
function reread(vault: string): DraftEntry | null {
  const s = stateOf(vault);
  const raw = lsGet(draftLocalKey(vault));
  if (raw !== null) s.entry = parseDraftEntry(raw);
  return s.entry;
}

function scheduleSave(vault: string): void {
  const s = stateOf(vault);
  if (!s.transport) return;
  if (s.timer) clearTimeout(s.timer);
  s.timer = setTimeout(() => { void flushDraft(vault); }, DRAFT_SAVE_DELAY_MS);
}

/**
 * Read the project's kept draft once per app run, BEFORE the window draws a kept line or answers
 * `begin`. The server copy wins over the mirror (a relaunch starts on an empty origin). A failed
 * read leaves the mirror only, and nothing is written to the server for it this run.
 */
export function hydrateDrafts(vault: string, transport: DraftTransport): Promise<void> {
  const s = stateOf(vault);
  if (s.transport) return Promise.resolve();
  let p = pending.get(vault);
  if (!p) {
    p = transport.load().then(
      (raw) => {
        const file = raw && typeof raw === 'object' ? (raw as Record<string, unknown>)[FILE_KEY] : undefined;
        const fromFile = parseDraftEntry(file);
        const mirror = parseDraftEntry(lsGet(draftLocalKey(vault)));
        // The newer of the two wins: the mirror may hold keystrokes the debounce had not sent.
        const entry = fromFile && mirror ? (mirror.at >= fromFile.at ? mirror : fromFile) : fromFile ?? mirror;
        s.entry = entry;
        s.transport = transport;
        lsSet(draftLocalKey(vault), entry ? JSON.stringify(entry) : null);
        notify();
      },
      () => { /* older server or offline: the mirror only */ },
    ).finally(() => { pending.delete(vault); });
    pending.set(vault, p);
  }
  return p;
}

export function isDraftsHydrated(vault: string): boolean {
  return !!states.get(vault)?.transport;
}

export function getDraft(vault: string): DraftEntry | null {
  return reread(vault);
}

/** Did the last write fail (the "Not kept if the app closes" line)? */
export function draftWriteFailed(vault: string): boolean {
  return stateOf(vault).failed;
}

/**
 * The edit gate (Decision 5c): may an edit of `target` start?
 * `same` = the kept entry IS this target (bring the kept form back, no reseed);
 * `kept` = another target is kept (land on it and ask first);
 * `free` = nothing kept (start; the store takes the entry on the first keystroke).
 */
export function beginDraft(vault: string, target: DraftTarget): BeginAnswer {
  const kept = reread(vault);
  if (!kept) return 'free';
  return sameTarget(kept.target, target) ? 'same' : 'kept';
}

/**
 * Keep the typed text. Refused (false, nothing written) when another target is kept: the
 * window must land on that draft and ask. A mirror or server failure keeps the entry in memory
 * and raises `draftWriteFailed`.
 */
export function putDraft(vault: string, entry: DraftEntry): boolean {
  const kept = reread(vault);
  if (kept && !sameTarget(kept.target, entry.target)) return false;
  const s = stateOf(vault);
  s.entry = entry;
  const mirrored = lsSet(draftLocalKey(vault), JSON.stringify(entry));
  s.failed = !mirrored && !s.transport;
  scheduleSave(vault);
  notify();
  return true;
}

/** His Save or Discard: the one way a kept entry goes. */
export function clearDraft(vault: string): void {
  const s = stateOf(vault);
  if (!s.entry && lsGet(draftLocalKey(vault)) === null) return;
  s.entry = null;
  lsSet(draftLocalKey(vault), null);
  s.failed = false;
  scheduleSave(vault);
  notify();
}

/** Send a write still waiting on its delay (the window unmounts, the page goes away). */
export async function flushDraft(vault: string): Promise<void> {
  const s = states.get(vault);
  if (!s?.transport) return;
  if (s.timer) { clearTimeout(s.timer); s.timer = null; }
  try {
    await s.transport.save(s.entry ? { [FILE_KEY]: s.entry } : {});
    if (s.failed) { s.failed = false; notify(); }
  } catch {
    if (!s.failed) { s.failed = true; notify(); }
  }
}

export function flushAllDrafts(): void {
  for (const vault of states.keys()) {
    const s = states.get(vault);
    if (s?.timer) void flushDraft(vault);
  }
}

export function subscribeDrafts(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

// A stubbed window (render tests) may have no addEventListener: importing this must never throw.
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('pagehide', flushAllDrafts);
  window.addEventListener('beforeunload', flushAllDrafts);
}

/** Tests only: forget every project. */
export function resetDraftsForTest(): void {
  for (const s of states.values()) if (s.timer) clearTimeout(s.timer);
  states.clear();
  pending.clear();
  listeners.clear();
}
