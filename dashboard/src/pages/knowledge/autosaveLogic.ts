/**
 * Knowledge autosave, the pure half (knowledge-jakob C9, C3). No React, no fetch: the hook in
 * `useAutosave.ts` drives these, and `tests/unit/knowledge-autosave-logic.test.ts` proves them.
 */

/** Save this long after the last keystroke. */
export const SAVE_DEBOUNCE_MS = 800;
/** ...and at least this often while typing goes on. */
export const SAVE_MAX_WAIT_MS = 5000;

/** What the page top says about the body. */
export type SaveStatus = 'idle' | 'saving' | 'saved' | 'offline' | 'too_large' | 'conflict';

/**
 * When the next save should fire, as a delay from `now`: 800 ms after the last keystroke, but
 * never later than 5 s after the first keystroke that is not saved yet.
 */
export function saveDelay(lastKeyAt: number, firstUnsavedAt: number, now: number): number {
  const byQuiet = lastKeyAt + SAVE_DEBOUNCE_MS - now;
  const byCap = firstUnsavedAt + SAVE_MAX_WAIT_MS - now;
  return Math.max(0, Math.min(byQuiet, byCap));
}

/** A failed save retries after 2, 4, 8 … seconds, never more than 60. `attempt` starts at 1. */
export function retryDelay(attempt: number): number {
  const n = Math.max(1, Math.floor(attempt));
  return Math.min(60_000, 1000 * 2 ** Math.min(n, 6));
}

/** One clashing block of a 409 `conflict` (C3): `[start, end)` in `merged` holds Claude's text. */
export interface ConflictRange { start: number; end: number; mine: string; theirs: string }

/** The 409 `conflict` answer of `PUT /knowledge/*slug/body`. */
export interface ConflictAnswer {
  rev: string;
  theirs: string;
  merged: string;
  conflicts: ConflictRange[];
}

export function isConflictAnswer(v: unknown): v is ConflictAnswer {
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  return typeof o.rev === 'string' && typeof o.theirs === 'string' && typeof o.merged === 'string'
    && Array.isArray(o.conflicts) && o.conflicts.every((c) => {
      const r = c as Record<string, unknown>;
      return !!r && typeof r.start === 'number' && typeof r.end === 'number'
        && typeof r.mine === 'string' && typeof r.theirs === 'string'
        && (r.start as number) >= 0 && (r.start as number) <= (r.end as number)
        && (r.end as number) <= (o.merged as string).length;
    });
}

/**
 * The body each button of the S7 banner sends (C3 merge base rule). "Use Claude's" = `merged`
 * as is; "Keep mine" = `merged` with the owner's text in each clashing range. Ranges are
 * replaced from the last to the first, so earlier offsets stay true.
 */
export function resolveConflict(answer: ConflictAnswer, choice: 'mine' | 'theirs'): string {
  if (choice === 'theirs') return answer.merged;
  let out = answer.merged;
  const ranges = [...answer.conflicts].sort((a, b) => b.start - a.start);
  for (const r of ranges) out = out.slice(0, r.start) + r.mine + out.slice(r.end);
  return out;
}

/**
 * The saved-but-not-sent copy kept on this Mac (C9). `win` is the window that wrote it (kept
 * across a reload of that window), `mount` the editor session that wrote it.
 */
export interface Draft { rev: string; baseBody: string; body: string; at: number; win?: string; mount?: string }

export const draftKey = (vault: string, slug: string) => `dc.knowledge.draft.${vault}.${slug}`;

export function parseDraft(raw: string | null): Draft | null {
  if (!raw) return null;
  try {
    const d = JSON.parse(raw) as Record<string, unknown>;
    if (typeof d.rev !== 'string' || typeof d.baseBody !== 'string' || typeof d.body !== 'string') return null;
    const out: Draft = { rev: d.rev, baseBody: d.baseBody, body: d.body, at: typeof d.at === 'number' ? d.at : 0 };
    if (typeof d.win === 'string') out.win = d.win;
    if (typeof d.mount === 'string') out.mount = d.mount;
    return out;
  } catch {
    return null;
  }
}

/** A draft is worth offering only when its text is not what the file already says. */
export function draftDiffers(draft: Draft | null, fileBody: string): boolean {
  return !!draft && draft.body !== fileBody;
}

/**
 * A live editor rewrites its draft at every keystroke and every retry (at most 60 s apart), so a
 * draft another window wrote less than this long ago belongs to an editor that is still saving it.
 */
export const DRAFT_LIVE_MS = 90_000;

/**
 * Offer a draft only when it was LEFT behind: never one this editor session wrote itself (a
 * body-first page saving its first words), never one another window is still saving. A reload of
 * the same window, or a window that has gone quiet, leaves a draft worth offering.
 */
export function shouldOfferDraft(
  draft: Draft | null, fileBody: string, me: { win: string; mount: string }, now = Date.now(),
): boolean {
  if (!draft || !draftDiffers(draft, fileBody)) return false;
  if (draft.mount === me.mount) return false;
  if (draft.win && draft.win !== me.win && now - draft.at < DRAFT_LIVE_MS) return false;
  return true;
}

/** What the editor tracks about the file it edits. */
export interface SyncBase {
  /** The rev the next save names. A `local:` rev is unknown to the server on purpose (see below). */
  rev: string;
  /** The body at that rev (or, for a `local:` rev, the text the merge must treat as the ancestor). */
  body: string;
}

/**
 * The file changed (a refetch, a PATCH answer): what the editor does (C4, C9).
 * - same body as the base: only the rev moved (a frontmatter edit) → adopt the rev.
 * - different body, nothing unsaved → the file's text replaces the editor's (`replace`).
 * - different body, something unsaved → keep typing; the next save names the old rev and merges.
 */
export function onFileChanged(base: SyncBase, dirty: boolean, file: { rev: string; body: string }):
  { base: SyncBase; replace: boolean } {
  if (file.rev === base.rev) return { base, replace: false };
  if (file.body === base.body) return { base: { rev: file.rev, body: file.body }, replace: false };
  if (!dirty) return { base: { rev: file.rev, body: file.body }, replace: true };
  return { base, replace: false };
}

/**
 * A save came back 200 (C3). `sent` is what was sent, `current` what the editor holds now.
 * - The server wrote exactly `sent`: the base moves to it; nothing to show.
 * - It merged Claude's blocks in, and nothing was typed since: the editor shows the merge.
 * - It merged, and more was typed while the request flew: the merge is not on screen and the
 *   typing is not in the merge. The next save names a rev the server does not know (`local:`)
 *   with `sent` as the base, so the server merges the new typing into the file again, and that
 *   answer lands on screen. Naming the real rev instead would read the missing Claude blocks as
 *   the owner's deletions.
 */
export function afterSave(sent: string, current: string, answer: { rev: string; body: string }):
  { base: SyncBase; show: string | null; saveAgain: boolean } {
  if (answer.body === sent) return { base: { rev: answer.rev, body: answer.body }, show: null, saveAgain: current !== sent };
  if (current === sent) return { base: { rev: answer.rev, body: answer.body }, show: answer.body, saveAgain: false };
  return { base: { rev: `local:${answer.rev}`, body: sent }, show: null, saveAgain: true };
}
