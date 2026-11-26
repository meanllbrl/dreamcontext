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
  return leftBehind(draft, me, now);
}

/**
 * A copy kept on this Mac was LEFT behind (nobody is still saving it): not this editor session's
 * own, and not one another window rewrote less than {@link DRAFT_LIVE_MS} ago.
 */
export function leftBehind(
  copy: { at: number; win?: string; mount?: string }, me: { win: string; mount: string }, now = Date.now(),
): boolean {
  if (copy.mount === me.mount) return false;
  if (copy.win && copy.win !== me.win && now - copy.at < DRAFT_LIVE_MS) return false;
  return true;
}

/**
 * A write worth trying again by itself: no answer (offline), a server error, a busy file, a
 * timeout or a rate limit. Anything else (a refusal, a bad name) will answer the same again.
 */
export function isRetryableWrite(err: unknown): boolean {
  const e = err as { status?: unknown; code?: unknown } | null;
  if (!e || typeof e.status !== 'number') return true; // fetch threw: no answer at all
  const s = e.status;
  return s === 0 || s >= 500 || s === 408 || s === 429 || (s === 409 && e.code === 'busy');
}

/**
 * A new page's words while it has no file (C9 for new pages): kept on this Mac at every change
 * and every create attempt, dropped once the file exists. `mount` is the draft session.
 */
export interface NewPageCopy {
  folder: string; title: string; body: string; at: number; win?: string; mount?: string; id?: string;
  /** Every body and name a create try sent (settleNewPage). */
  sentBodies?: string[]; sentNames?: string[];
}

/**
 * A create answered (made now, or `existed` from an earlier try whose answer was lost): what is
 * still owed so the page holds what this Mac holds. The copy on this Mac never writes over the
 * page on disk (owner, end review r4): `sent` lists every body and name a try sent.
 * - body: the page's body is one a try sent (nothing else wrote it) → this Mac's body is saved over
 *   it; the page changed since (someone else wrote) → the page's text is kept byte for byte and the
 *   held blocks it lacks are appended below it. No word is ever removed.
 * - name: a title is held, the page still carries a name a try gave it, and the two differ → a
 *   rename. A name given since (by someone else) is kept.
 */
export function settleNewPage(
  page: { rev?: string; body?: string; name: string },
  held: { title: string; body: string },
  sent: { bodies: readonly string[]; names: readonly string[] },
): { body: { rev: string; baseBody: string; body: string } | null; name: string | null } {
  let body: { rev: string; baseBody: string; body: string } | null = null;
  if (page.rev !== undefined && page.body !== undefined && held.body !== page.body) {
    const next = sent.bodies.includes(page.body) ? held.body : appendMissing(page.body, held.body);
    if (next !== page.body) body = { rev: page.rev, baseBody: page.body, body: next };
  }
  const title = held.title.trim();
  const ours = sent.names.some((n) => (n.trim() || 'Untitled') === page.name);
  return { body, name: title && ours && title !== page.name ? title : null };
}

/** `base` kept as it is; each blank-line block of `extra` it does not hold is added below it. */
export function appendMissing(base: string, extra: string): string {
  const have = new Set(base.split(/\n\s*\n/).map((b) => b.trim()).filter(Boolean));
  const add = extra.split(/\n\s*\n/).map((b) => b.trim()).filter((b) => b && !have.has(b));
  if (!add.length) return base;
  const head = base.replace(/\s+$/, '');
  return (head ? head + '\n\n' : '') + add.join('\n\n') + '\n';
}

/** Adds a body or name a try is about to send (each once). */
export function noteSent(sent: { bodies: string[]; names: string[] }, body: string, name: string): void {
  if (!sent.bodies.includes(body)) sent.bodies.push(body);
  if (!sent.names.includes(name)) sent.names.push(name);
}

export const newPageKeyPrefix = (vault: string) => `dc.knowledge.newpage.${vault}.`;

export function parseNewPageCopy(raw: string | null): NewPageCopy | null {
  if (!raw) return null;
  try {
    const d = JSON.parse(raw) as Record<string, unknown>;
    if (typeof d.folder !== 'string' || typeof d.title !== 'string' || typeof d.body !== 'string') return null;
    const out: NewPageCopy = { folder: d.folder, title: d.title, body: d.body, at: typeof d.at === 'number' ? d.at : 0 };
    if (typeof d.win === 'string') out.win = d.win;
    if (typeof d.mount === 'string') out.mount = d.mount;
    if (typeof d.id === 'string' && /^know_[A-Za-z0-9_-]{8,32}$/.test(d.id)) out.id = d.id;
    const list = (v: unknown) => (Array.isArray(v) && v.every((x) => typeof x === 'string') ? v as string[] : undefined);
    const sb = list(d.sentBodies); if (sb) out.sentBodies = sb;
    const sn = list(d.sentNames); if (sn) out.sentNames = sn;
    return out;
  } catch {
    return null;
  }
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
