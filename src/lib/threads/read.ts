import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { markThreadRead, readThread, threadReadWatermark } from '../automations/threads.js';
import { THREAD_RETENTION_DAYS } from '../automations/types.js';
import { resolvePostRef } from './ref.js';

/**
 * Threads read marks (plan threads C6, C7). Per POST, per machine, never synced:
 * `~/.dreamcontext/threads-read.json`, `{ <ref>: <the last entry id he has seen> }`.
 *
 * Entry ids are time-sortable (`newThreadEntryId`), so "unread" is one string compare against the
 * mark, the same rule the old per-agent watermark uses. Fail-safe like it: a corrupt file reads as
 * "nothing read" (an extra badge, never a swallowed answer). Monotonic: an older id never rewinds
 * a mark.
 *
 * LEGACY SEEDING (C6): a legacy run post with no mark of its own reads as read when its newest
 * counted entry is at or below that agent's old watermark (`threadReadWatermark`) or older than 14
 * days, so the upgrade does not light up every run he already read in the Team window. A new post
 * is never seeded: it stays unread until he opens it (or the 90-day prune takes it, Decision 12).
 */

export const LEGACY_SEED_DAYS = 14;
/** Marks outlive the posts they mark (90-day prune) by a margin, then go. */
const MARK_TTL_MS = (THREAD_RETENTION_DAYS + 30) * 24 * 60 * 60 * 1000;
const ENTRY_ID = /^[0-9a-z]{9}_[A-Za-z0-9_~-]+$/;

export function threadsReadPath(home: string = homedir()): string {
  return join(home, '.dreamcontext', 'threads-read.json');
}

function readMarks(home: string): Record<string, string> {
  const path = threadsReadPath(home);
  try {
    if (!existsSync(path) || !lstatSync(path).isFile()) return {};
    const raw: unknown = JSON.parse(readFileSync(path, 'utf-8'));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out: Record<string, string> = {};
    for (const [ref, id] of Object.entries(raw as Record<string, unknown>)) {
      if (ref && typeof id === 'string' && ENTRY_ID.test(id)) out[ref] = id;
    }
    return out;
  } catch {
    return {};
  }
}

function writeMarks(home: string, marks: Record<string, string>, nowMs: number): void {
  const path = threadsReadPath(home);
  mkdirSync(dirname(path), { recursive: true });
  const cutoff = nowMs - MARK_TTL_MS;
  const kept: Record<string, string> = {};
  for (const [ref, id] of Object.entries(marks)) {
    const t = Number.parseInt(id.slice(0, 9), 36);
    if (Number.isFinite(t) && t < cutoff) continue;
    kept[ref] = id;
  }
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(kept, null, 2)}\n`, { encoding: 'utf-8', mode: 0o600 });
  renameSync(tmp, path);
}

/** This machine's mark for one post (the last entry id he has seen), or null. */
export function postReadMark(ref: string, home: string = homedir()): string | null {
  return readMarks(home)[ref] ?? null;
}

/** Every mark at once: the feed reads the file once per pass. */
export function allPostReadMarks(home: string = homedir()): Record<string, string> {
  return readMarks(home);
}

/**
 * Mark one post read up to `lastEntryId` (monotonic). A legacy run post also advances that
 * agent's old watermark, up to the newest of the RUN's own entries not past `lastEntryId`
 * (monotonic: older runs of that agent read too in TeamConversation, accepted by the plan).
 * Returns whether the mark moved. Never throws on a bad ref (nothing is written).
 */
export function markPostRead(ref: string, lastEntryId: string, home: string = homedir(), nowMs: number = Date.now()): boolean {
  return markPostsRead([{ ref, lastId: lastEntryId }], home, nowMs, { legacyWatermark: true }).includes(ref);
}

/**
 * Mark many posts read at once (the feed's "seen on screen" batch): the same rule as
 * {@link markPostRead} for each, the marks file written ONCE. A bad ref or id is skipped, never
 * thrown. Returns the refs whose mark moved.
 *
 * `legacyWatermark` (opening a post only): also advance a run's agent watermark. A batch of rows
 * SEEN in the feed never does: that watermark is per agent, so moving it would read every older,
 * unseen run of the same agent too (they have no mark of their own and fall back to it).
 */
export function markPostsRead(
  items: readonly { ref: string; lastId: string }[],
  home: string = homedir(),
  nowMs: number = Date.now(),
  opts: { legacyWatermark?: boolean } = {},
): string[] {
  const marks = readMarks(home);
  const moved: string[] = [];
  for (const { ref, lastId } of items) {
    if (typeof ref !== 'string' || !ref || typeof lastId !== 'string' || !ENTRY_ID.test(lastId)) continue;
    const where = resolvePostRef(ref, home);
    if (!where) continue;
    const cur = marks[ref];
    if (cur === undefined || cur < lastId) {
      marks[ref] = lastId;
      if (!moved.includes(ref)) moved.push(ref);
    }
    if (opts.legacyWatermark && where.source === 'run') {
      try {
        const own = readThread(where.root, where.author, { runId: where.postId })
          .filter((e) => e.id <= lastId)
          .pop();
        if (own) markThreadRead(where.root, where.author, own.id, home, nowMs);
      } catch { /* the old watermark is a courtesy; the post mark above is the truth */ }
    }
  }
  if (moved.length > 0) writeMarks(home, marks, nowMs);
  return moved;
}

export interface UnreadQuestion {
  ref: string;
  /** The newest entry that counts (not his own words, not a hidden phone line); null: nothing counts. */
  newestCountedId: string | null;
  newestCountedAt: string | null;
  /** A legacy run post: where its agent's old watermark lives. */
  legacy?: { root: string; slug: string };
}

/**
 * THE unread rule (C7): the post's newest counted entry, reply or hand-off line is newer than its
 * mark, with C6's legacy seeding when there is no mark yet. `marks` lets a feed pass read the file
 * once. Never throws.
 */
export function isPostUnread(
  q: UnreadQuestion,
  opts: { home?: string; nowMs?: number; marks?: Record<string, string> } = {},
): boolean {
  if (!q.newestCountedId) return false;
  const home = opts.home ?? homedir();
  const mark = (opts.marks ?? readMarks(home))[q.ref];
  if (mark !== undefined) return q.newestCountedId > mark;
  if (!q.legacy) return true;
  let watermark: string | null = null;
  try { watermark = threadReadWatermark(q.legacy.root, q.legacy.slug, home); } catch { watermark = null; }
  if (watermark !== null && q.newestCountedId <= watermark) return false;
  const at = q.newestCountedAt ? Date.parse(q.newestCountedAt) : Number.NaN;
  const nowMs = opts.nowMs ?? Date.now();
  if (Number.isFinite(at) && at < nowMs - LEGACY_SEED_DAYS * 24 * 60 * 60 * 1000) return false;
  return true;
}
