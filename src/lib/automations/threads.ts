import {
  appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { createHash } from 'node:crypto';
import { dirname, join, normalize, resolve, sep } from 'node:path';
import { nanoid } from 'nanoid';
import { automationsDir, getAutomation, isSafeAutomationSlug, listAutomations } from './store.js';
import { notifyViaBundle, NOTIFY_SOUND_OK } from './notifier.js';
import { notchListsAgent } from '../notch-state.js';
import { ownerQuietReader, superRunQuiet } from './super-quiet.js';
import { appLinkForContextRoot } from '../app-link.js';
import { readMachineIdentity } from '../machine-id.js';
import { memberSidePath, safeMemberWrite } from '../agents/scope.js';
import { recordThreadEntryHere } from '../agents/agent-sync.js';
import {
  AutomationError,
  NOTIFY_BODY_MAX_CHARS,
  THREAD_DAY_MAX_ENTRIES,
  THREAD_ENTRY_MARKER,
  OWNER_TEXT_MAX_CHARS,
  THREAD_ENTRY_MAX_BYTES,
  THREAD_FILES_MAX,
  THREAD_RESULT_MAX_CHARS,
  THREAD_RETENTION_DAYS,
  THREAD_SUMMARY_KEY_MAX_CHARS,
  THREAD_SUMMARY_MAX_ROWS,
  THREAD_SUMMARY_VALUE_MAX_CHARS,
  THREAD_TEXT_MAX_CHARS,
  THREAD_TEXT_OLD_MAX,
  threadTextTooLong,
  THREAD_HANDOFF_EVENTS,
  THREAD_POST_KINDS,
  RETIRED_POST_KIND,
  postKindOf,
  THREAD_POST_TITLE_MAX_CHARS,
  type ThreadEntry,
  type ThreadHandoff,
  type ThreadHandoffEvent,
  type ThreadPostKind,
  type ThreadPostPriority,
  type ThreadEntryKind,
  type ThreadRunSummary,
  type ThreadSummaryRow,
  type ThreadSystemEvent,
  type ThreadVia,
} from './types.js';
import { realPath } from '../real-path.js';
import { readFileCachedSync } from '../live-data/file-cache.js';
import { ensurePostsIgnore } from './sharing.js';
import { endsInsideBlock, plainWithBlocks, shortWords } from '../threads/post-blocks.js';
import { OWNER_POST_AUTHOR, POST_ID_PATTERN, SUPER_POST_AUTHOR, isPostAuthor, isPostId } from '../threads/ref-shape.js';

/**
 * Automations — the thread store. An agent's channel, as append-only markdown
 * that two machines can both write to and git can merge.
 *
 * THE CONSTRAINT THAT SHAPES EVERYTHING: threads are brain-SYNCED, so two
 * machines append to one file and git resolves a both-added-at-EOF hunk as a
 * conflict. Every decision below follows from designing for that rather than
 * against it:
 *
 *  - Entries are APPEND-ONLY and ORDER-INDEPENDENT. Nothing is ever rewritten,
 *    so a merge has nothing to lose.
 *  - `id` is the sort key AND the merge key — time-prefixed and sortable (see
 *    `newThreadEntryId`), so plain string compare is time order across machines,
 *    and a duplicated entry after a merge is byte-identical and de-duplicable.
 *  - `readThread` TOLERATES CONFLICT MARKERS. A conflicted thread stays
 *    readable and correct before anyone resolves the file. This is the single
 *    most important robustness property of the format.
 *  - Writes are `appendFileSync` (`O_APPEND`), NOT the temp+rename this module's
 *    sibling `writeAutomationCache` uses. That is a deliberate divergence: a
 *    whole-file rewrite loses a concurrent append from another process while the
 *    runner is mid-run. A torn interleave is still possible in theory; every
 *    entry block opens with `THREAD_ENTRY_MARKER` and the reader re-syncs on it,
 *    so a torn block costs one skipped entry rather than a corrupt file.
 *
 * NEVER IMPORTS `runner.ts` OR `verdict.ts` — they import this.
 *
 * THE THREAD FILE IS NEVER INJECTED INTO A PROMPT VERBATIM, AND NEVER FOR A
 * SHARED AGENT. A shared thread is a teammate-writable synced file; treating it
 * as an instruction source would make "anyone who can push to the brain can
 * steer a bypassPermissions run" true. It is a record to be READ by humans and
 * rendered by the dashboard.
 *
 * The one exception is `history.ts`: a PRIVATE agent's own recent agent/owner
 * lines (its threads are gitignored, so only this machine writes them),
 * flattened to plain text, capped, and fenced under a fresh nonce as a record
 * that loses to the instructions. A shared agent, or a shared automation of a
 * private one, contributes nothing.
 */

// ─── Paths ───────────────────────────────────────────────────────────────────

export function threadsDir(contextRoot: string): string {
  return join(automationsDir(contextRoot), 'threads');
}

/** Throws on an unsafe slug — the slug is a PATH SEGMENT here, the same rule
 *  and the same reason as `automationSessionsPath`. */
export function threadSlugDir(contextRoot: string, slug: string): string {
  if (!isSafeAutomationSlug(slug)) throw new AutomationError(`Invalid automation slug "${slug}".`);
  // A global agent's thread stays on this machine, in its folder for this project (D1).
  return memberSidePath(contextRoot, slug, join('threads', slug));
}

/** `YYYY-MM-DD` in LOCAL time — schedules are machine-local wall-clock, so a
 *  UTC stamp would put an 18:00 run's entries in tomorrow's file for half the
 *  world. Mirrors the output archive's own date convention. */
export function threadDateStamp(d: Date = new Date()): string {
  const y = d.getFullYear();
  const mo = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${mo}-${day}`;
}

/**
 * The date is DERIVED, never taken as a raw caller string — it is a filename.
 *
 * One file per slug per day PER MACHINE (`<day>-<machineId>.md`, AI Team v2 B1-7): agents ride the
 * brain sync, and two machines appending to one day file would conflict on every sync. Readers take
 * every machine's file for a day (and the legacy `<day>.md`) and merge them by entry id.
 */
export function threadDayPath(contextRoot: string, slug: string, date: Date | string = new Date(), home?: string): string {
  const stamp = typeof date === 'string' ? date : threadDateStamp(date);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(stamp)) throw new AutomationError(`Invalid thread date "${stamp}".`);
  return join(threadSlugDir(contextRoot, slug), `${stamp}-${readMachineIdentity(home).id}.md`);
}

/** A thread day file name: `<day>.md` (legacy, one machine) or `<day>-<machineId>.md`. */
const THREAD_DAY_FILE = /^(\d{4}-\d{2}-\d{2})(?:-[0-9a-f]{12})?\.md$/;
/** Is `name` a thread day file (any machine's, or the legacy one)? The agent history reader
 *  lists the folder itself so it can cache each file's parse. */
export function isThreadDayFile(name: string): boolean {
  return THREAD_DAY_FILE.test(name);
}

// ─── Entry ids ───────────────────────────────────────────────────────────────

/**
 * A time-prefixed, sortable entry id.
 *
 * DELIBERATELY NOT `generateId` from `lib/id.ts`, which is `${prefix}_${nanoid(8)}`
 * — random, and therefore NOT sortable. Everything here rests on `id` string
 * compare being time order: the read path sorts by it, unread is computed as
 * `id > watermark` with no entry lookup at all, and a pruned-away watermark
 * still compares correctly against the survivors (see `threadUnread`).
 *
 * 9 base36 characters hold millisecond timestamps until roughly the year 5000,
 * so the prefix never changes width and plain `<` stays correct. The suffix is
 * a per-process sequence plus a nanoid: the sequence makes ids from THIS
 * process strictly increasing even inside one millisecond, and the nanoid
 * breaks ties between machines.
 *
 * Two machines with skewed clocks interleave by their own wall clocks. That is
 * DISPLAY order only and nothing depends on it: unread is computed per machine
 * against that machine's own watermark, and a run's entries group by `runId`,
 * never by position.
 */
/** Last millisecond this process issued an id for, and how many it issued in
 *  it. See `newThreadEntryId` for why a per-process sequence is not optional. */
let lastIdMs = -1;
let lastIdSeq = 0;
/** 2 base36 chars ⇒ 1296 entries per millisecond before rolling to the next. */
const SEQ_MAX = 36 * 36;

export function newThreadEntryId(now: number = Date.now()): string {
  const ms = Math.floor(now);
  // WITHIN ONE MILLISECOND a random suffix orders entries RANDOMLY, which
  // showed up immediately as a run's `system:started` sorting after its own
  // first post. A per-process sequence fixes that: ids issued by THIS process
  // for the SAME millisecond are strictly increasing.
  //
  // It deliberately does NOT clamp `ms` upward when the caller supplies an
  // earlier time. An explicit timestamp is a fact (a catch-up write answering
  // for an earlier fire, a test fixing the clock), and rewriting it would make
  // the id lie about when the entry happened — it would sort into the wrong
  // day and, worse, push a read watermark past entries nobody has seen.
  if (ms === lastIdMs) {
    lastIdSeq = (lastIdSeq + 1) % SEQ_MAX;
  } else {
    lastIdMs = ms;
    lastIdSeq = 0;
  }
  // Across PROCESSES a same-millisecond tie is still broken by the nanoid, and
  // that is fine: nothing depends on cross-machine order — unread is computed
  // against this machine's own watermark, and entries group by `runId`, never
  // by position.
  const seq = lastIdSeq.toString(36).padStart(2, '0');
  return `${ms.toString(36).padStart(9, '0')}_${seq}${nanoid(4)}`;
}

// ─── Read ────────────────────────────────────────────────────────────────────

/**
 * THE one door every text goes through on its way into a thread, both writers: kept whole, or refused
 * with its size. Nothing is ever cut here (owner, 26 Dec: a drawing was cut in the middle of its HTML,
 * so he saw half a word where it should have been).
 */
function wholeText(kind: ThreadEntryKind, raw: string): string {
  const text = raw.replace(/\0/g, '');
  const max = kind === 'user' ? OWNER_TEXT_MAX_CHARS : THREAD_TEXT_MAX_CHARS;
  if (text.length > max) throw new AutomationError(threadTextTooLong(text.length, max));
  return text;
}
/** A new text exactly as long as the old cut says it is whole. */
const wholeField = (kind: ThreadEntryKind, text: string): { whole?: true } => (kind === 'agent' && text.length === THREAD_TEXT_OLD_MAX ? { whole: true } : {});

/** A text that ends as one does: a full stop, a closing mark, a table's or a fence's edge. */
const ENDS_WELL = /[.!?…:;)\]}>"'”’»*_`~|=-]\s*$/u;
/**
 * Did an older version cut this entry when it saved it? Only `automations post` and the mirrored answer
 * were cut (a session post was refused instead), always at exactly the old limit, and only an end that
 * is no end counts: a wrong mark on a whole message is worse than a missed one.
 */
function wasCut(e: Pick<ThreadEntry, 'kind' | 'via' | 'text' | 'whole'>): boolean {
  return e.kind === 'agent' && !e.whole && (e.via === 'cli' || e.via === 'runner') && e.text.length === THREAD_TEXT_OLD_MAX
    && (endsInsideBlock(e.text) || !ENDS_WELL.test(e.text));
}

/** Git's conflict hunk markers. A thread mid-conflict must stay READABLE. */
const CONFLICT_MARKER = /^(<{7}|={7}|>{7}|\|{7})/;

function parseEntry(json: string): ThreadEntry | null {
  try {
    const raw: unknown = JSON.parse(json);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const r = raw as Record<string, unknown>;
    if (typeof r.id !== 'string' || !r.id) return null;
    if (typeof r.runId !== 'string' || !r.runId) return null;
    if (r.kind !== 'system' && r.kind !== 'agent' && r.kind !== 'user') return null;
    if (typeof r.at !== 'string' || !r.at) return null;
    const files = Array.isArray(r.files)
      ? r.files.filter((f): f is string => typeof f === 'string' && f.length > 0).slice(0, THREAD_FILES_MAX)
      : undefined;
    // Read back with the SAME caps the writer applies, for the same reason
    // `files` is: an entry can arrive from a teammate's synced vault or a
    // hand edit, so the caps have to hold on the way IN as well as on the way
    // out. A malformed row is dropped, never thrown on — this function is
    // total by contract.
    const summary = Array.isArray(r.summary)
      ? r.summary
        .map((row) => (row && typeof row === 'object' && !Array.isArray(row) ? row as Record<string, unknown> : null))
        .filter((row): row is Record<string, unknown> => row !== null)
        .map((row) => ({
          key: typeof row.key === 'string' ? row.key.trim().slice(0, THREAD_SUMMARY_KEY_MAX_CHARS) : '',
          value: typeof row.value === 'string' ? row.value.trim().slice(0, THREAD_SUMMARY_VALUE_MAX_CHARS) : '',
        }))
        .filter((row) => row.key.length > 0 && row.value.length > 0)
        .slice(0, THREAD_SUMMARY_MAX_ROWS)
      : undefined;
    // The same cap on the way in: a synced entry never passed through the writer here.
    const result = r.kind === 'system' && typeof r.result === 'string' ? r.result.replace(/\0/g, '').trim().slice(0, THREAD_RESULT_MAX_CHARS) : '';
    const entry: ThreadEntry = {
      id: r.id,
      runId: r.runId,
      kind: r.kind as ThreadEntryKind,
      ...(typeof r.event === 'string' ? { event: r.event as ThreadSystemEvent } : {}),
      at: r.at,
      text: typeof r.text === 'string' ? r.text : '',
      ...(r.whole === true ? { whole: true as const } : {}),
      ...(files && files.length > 0 ? { files } : {}),
      ...(summary && summary.length > 0 ? { summary } : {}),
      ...(result ? { result } : {}),
      ...(r.via === 'app' && typeof r.app === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(r.app) ? { app: r.app } : {}),
      via: (r.via === 'runner' || r.via === 'cli' || r.via === 'dashboard' || r.via === 'chat' || r.via === 'assistant' || r.via === 'super' || r.via === 'app' || r.via === 'telegram')
        ? (r.via as ThreadVia)
        : 'runner',
      ...(typeof r.stamp === 'string' && /^[0-9a-f]{64}$/.test(r.stamp) ? { stamp: r.stamp } : {}),
      ...parsePostFields(r),
    };
    if (wasCut(entry)) entry.cut = true;
    return entry;
  } catch {
    return null;
  }
}

/** A channel id, a hand-off id: a short safe token. */
const POST_TOKEN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
/** A ref, by shape only (`ref.ts` decides what it names): `<vault>:<author>:<ISO>`, one line. */
const POST_REF_SHAPE = /^[^\n\r\0:]{1,200}:[a-z0-9_][a-z0-9-]{0,63}:\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const HANDOFF_TARGET = /^(super:[^\n\r\0]{1,200}|member:[^\n\r\0]{1,200}\/[a-z0-9][a-z0-9-]{0,63}|global:[a-z0-9][a-z0-9-]{0,63})$/;
const HANDOFFS_MAX = 32;

/** One line of plain text: control characters become spaces, runs of space collapse. */
export function plainTitle(raw: string): string {
  return raw.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/** A message's own id, as its window made it. */
const SAY_ID_SHAPE = /^[A-Za-z0-9-]{16,64}$/;
const sayIdField = (role: string, id: string | undefined): { sayId?: string } => (role === 'user' && id && SAY_ID_SHAPE.test(id) ? { sayId: id } : {});

/** Threads (C1): the post fields, read back with the writer's caps. A teammate's or a hand-edited
 *  entry never passed the writer here, so every field is checked again and a bad one is dropped. */
function parsePostFields(r: Record<string, unknown>): Partial<ThreadEntry> {
  const out: Partial<ThreadEntry> = {};
  if (typeof r.title === 'string') {
    const t = plainTitle(r.title).slice(0, THREAD_POST_TITLE_MAX_CHARS);
    if (t) out.title = t;
  }
  if (r.priority === 'priority' || r.priority === 'normal') out.priority = r.priority as ThreadPostPriority;
  if (r.postKind === RETIRED_POST_KIND || postKindOf(r.postKind)) out.postKind = r.postKind as ThreadEntry['postKind'];
  if (typeof r.channel === 'string' && POST_TOKEN.test(r.channel)) out.channel = r.channel;
  if (typeof r.replyTo === 'string' && POST_REF_SHAPE.test(r.replyTo)) out.replyTo = r.replyTo;
  if (typeof r.handoff === 'string' && POST_TOKEN.test(r.handoff)) out.handoff = r.handoff;
  if (r.kind === 'user' && Array.isArray(r.handoffs)) {
    const list: ThreadHandoff[] = [];
    for (const h of r.handoffs.slice(0, HANDOFFS_MAX)) {
      if (!h || typeof h !== 'object' || Array.isArray(h)) continue;
      const x = h as Record<string, unknown>;
      if (typeof x.id !== 'string' || !POST_TOKEN.test(x.id)) continue;
      if (typeof x.target !== 'string' || !HANDOFF_TARGET.test(x.target)) continue;
      if (x.intent !== 'job' && x.intent !== 'fyi') continue;
      const project = typeof x.project === 'string' && x.project.length > 0 && x.project.length <= 200 && !/[\u0000-\u001f\u007f]/.test(x.project) ? x.project : null;
      list.push({ id: x.id, target: x.target, intent: x.intent, ...(project ? { project } : {}) });
    }
    if (list.length > 0) out.handoffs = list;
  }
  if (r.kind === 'system' && typeof r.behind === 'string') out.behind = plainTitle(r.behind).slice(0, THREAD_POST_TITLE_MAX_CHARS);
  if (r.kind === 'user' && typeof r.sayId === 'string' && POST_TOKEN.test(r.sayId)) out.sayId = r.sayId;
  return out;
}

/**
 * Pull every entry out of one day file's raw text.
 *
 * TOTAL. Skips conflict markers, re-syncs on `THREAD_ENTRY_MARKER`, and drops a
 * block that will not parse rather than throwing — a single bad entry (a torn
 * interleave, a hand edit, half a merge) must never cost the reader the rest of
 * the thread.
 */
export function parseDayFile(raw: string): ThreadEntry[] {
  const out: ThreadEntry[] = [];
  const lines = raw.split('\n');
  let i = 0;
  while (i < lines.length) {
    if (lines[i].trimEnd() !== THREAD_ENTRY_MARKER) { i++; continue; }
    // Walk to the opening fence, skipping blank lines and conflict markers.
    let j = i + 1;
    while (j < lines.length && (lines[j].trim() === '' || CONFLICT_MARKER.test(lines[j]))) j++;
    if (j >= lines.length || !lines[j].trimStart().startsWith('```')) { i++; continue; }
    const body: string[] = [];
    let k = j + 1;
    let closed = false;
    while (k < lines.length) {
      const line = lines[k];
      // Another marker before the fence closed ⇒ this block was torn. Abandon
      // it and RESYNC there rather than swallowing the next entry with it.
      if (line.trimEnd() === THREAD_ENTRY_MARKER) break;
      if (line.trimStart().startsWith('```')) { closed = true; break; }
      if (!CONFLICT_MARKER.test(line)) body.push(line);
      k++;
    }
    if (closed) {
      const entry = parseEntry(body.join('\n'));
      if (entry) out.push(entry);
      i = k + 1;
    } else {
      i = k;
    }
  }
  return out;
}

export interface ReadThreadOptions {
  /** The caller never changes the entries (the feed): each day file is parsed again only when it
   *  changed, and its entries are shared between callers (plan canli-veri-katmani C8). */
  shared?: boolean;
  /** Keep only the newest N, AFTER sorting. */
  limit?: number;
  /** Keep only entries strictly newer than this id. */
  sinceId?: string;
  /** Keep only this run's entries. */
  runId?: string;
  /**
   * Read only the newest N DAY FILES — the I/O bound, not a display filter.
   *
   * `limit` trims what is RETURNED and does nothing for cost: without this a
   * polled caller re-reads and re-parses the slug's whole retained history
   * (up to `THREAD_RETENTION_DAYS` files × `THREAD_DAY_MAX_ENTRIES` entries)
   * on every tick, synchronously, for every automation in the vault. That is
   * the badge-cost risk the design plan names, and this is its cap.
   *
   * Omitted ⇒ everything, which is what a one-shot CLI read or an explicit
   * per-run read should do.
   */
  days?: number;
  /** Read only day files dated on or after this YYYY-MM-DD (an I/O bound for a run whose
   *  entries cannot be older than its fire day). */
  fromDay?: string;
  /** Read only day files dated BEFORE this YYYY-MM-DD: the older part a caller has not read yet. */
  beforeDay?: string;
}

/**
 * Every entry for a slug, de-duplicated by `id` and sorted by `id`.
 *
 * NEVER THROWS. A missing directory, an unreadable file, a conflicted file, a
 * hand-mangled entry — all degrade to "fewer entries", never to an exception.
 * This function is called from render paths and from the runner's best-effort
 * writes; a throw here would take down a screen or change a run's disposition.
 */
export function readThread(contextRoot: string, slug: string, opts: ReadThreadOptions = {}): ThreadEntry[] {
  let dir: string;
  try { dir = threadSlugDir(contextRoot, slug); } catch { return []; }
  let files: string[];
  try {
    files = readdirSync(dir).filter((f) => THREAD_DAY_FILE.test(f)).sort();
  } catch { return []; }
  // Names start with ISO dates, so lexical order IS chronological order and the
  // newest N DAYS are simply the last N distinct days. Sliced BEFORE any file is
  // opened — the whole point is to not read them. Several machines' files of one
  // day count as that one day.
  if (opts.days !== undefined && opts.days >= 0) {
    const days = [...new Set(files.map((f) => f.slice(0, 10)))];
    if (days.length > opts.days) {
      const keep = new Set(days.slice(days.length - opts.days));
      files = files.filter((f) => keep.has(f.slice(0, 10)));
    }
  }
  if (opts.fromDay && /^\d{4}-\d{2}-\d{2}$/.test(opts.fromDay)) files = files.filter((f) => f.slice(0, 10) >= opts.fromDay!);
  if (opts.beforeDay && /^\d{4}-\d{2}-\d{2}$/.test(opts.beforeDay)) files = files.filter((f) => f.slice(0, 10) < opts.beforeDay!);

  const byId = new Map<string, ThreadEntry>();
  for (const name of files) {
    let parsed: readonly ThreadEntry[];
    try {
      parsed = opts.shared
        ? readFileCachedSync(join(dir, name), 'thread-day', parseDayFile)
        : parseDayFile(readFileSync(join(dir, name), 'utf-8'));
    } catch { continue; }
    for (const entry of parsed) {
      // First writer wins on a duplicate id: a merged duplicate is byte
      // identical, so which copy survives cannot matter.
      if (!byId.has(entry.id)) byId.set(entry.id, entry);
    }
  }

  let entries = [...byId.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  if (opts.runId) entries = entries.filter((e) => e.runId === opts.runId);
  if (opts.sinceId) entries = entries.filter((e) => e.id > opts.sinceId!);
  if (opts.limit !== undefined && opts.limit >= 0 && entries.length > opts.limit) {
    entries = entries.slice(entries.length - opts.limit);
  }
  return entries;
}

/** One run's thread. */
export function readThreadRun(contextRoot: string, slug: string, runId: string): ThreadEntry[] {
  return readThread(contextRoot, slug, { runId });
}

/** Terminal system events, in the order a run can reach them. `skipped` is one
 *  of them: a fire that never became a run is finished, not still working. */
const TERMINAL_EVENTS: ReadonlySet<string> = new Set(['ok', 'unclear', 'failed', 'timeout', 'skipped']);

/** Root + counts + last entry per run, NEWEST FIRST — what a channel list
 *  renders without reading every entry twice. */
export function listThreadRuns(contextRoot: string, slug: string, limit?: number): ThreadRunSummary[] {
  const entries = readThread(contextRoot, slug);
  const byRun = new Map<string, ThreadEntry[]>();
  for (const e of entries) {
    const list = byRun.get(e.runId);
    if (list) list.push(e);
    else byRun.set(e.runId, [e]);
  }
  const runs: ThreadRunSummary[] = [...byRun.entries()].map(([runId, list]) => ({
    runId,
    startedAt: list.find((e) => e.kind === 'system' && e.event === 'started')?.at ?? null,
    status: (list.filter((e) => e.kind === 'system' && e.event && TERMINAL_EVENTS.has(e.event)).pop()?.event ?? null) as ThreadSystemEvent | null,
    entryCount: list.length,
    lastEntry: list[list.length - 1] ?? null,
  }));
  // By runId — it is `firedAt`, an ISO string, so lexical IS chronological.
  runs.sort((a, b) => (a.runId < b.runId ? 1 : a.runId > b.runId ? -1 : 0));
  return limit !== undefined ? runs.slice(0, limit) : runs;
}

// ─── Write ───────────────────────────────────────────────────────────────────

export interface AppendThreadEntryInput {
  runId: string;
  kind: ThreadEntryKind;
  event?: ThreadSystemEvent;
  text: string;
  files?: string[];
  /** A bounded key/value block. Capped and trimmed here, refused (never
   *  silently truncated) when the caller sends too many rows. */
  summary?: ThreadSummaryRow[];
  /** A system entry only: the published document's opening line. Refused over the cap. */
  result?: string;
  via: ThreadVia;
  /** A user entry from a Threads box: the message's own id. */
  sayId?: string;
  /** `via: 'app'`: the app's slug. */
  app?: string;
  /** Injected for tests and for a catch-up write that answers for an earlier
   *  fire — never read from the clock inside this module. */
  now?: Date;
  /**
   * RECONCILIATION ONLY — the derived `<userEntryId>~r` id, so two processes
   * closing the SAME orphaned reply write byte-identical ids and `readThread`'s
   * dedupe collapses them to one entry with no lock and no cross-process
   * coordination. CLI `post` and the runner never pass this.
   *
   * Validated against {@link RECONCILE_ID_PATTERN} rather than trusted: an
   * arbitrary caller-chosen id would break the one property everything here
   * rests on — that `id` is time-ordered — and could push a read watermark past
   * entries nobody has seen.
   */
  id?: string;
  /**
   * Called once the entry is on disk, with the id actually written and its content hash
   * (`threadEntryContentHash`). The runner's run-post stamp hangs here (plan AA3): this function
   * mints the id itself, so a caller cannot know it beforehand.
   */
  stamp?: (id: string, contentHash: string) => void;
  /** Computes the entry's `stamp` field from the id it will carry and its content hash, BEFORE
   *  it is written (the run-post stamp, `automations post` with the run's key). */
  runStamp?: (id: string, contentHash: string) => string;
  /** Threads (C1, C3): `automations post --title --kind --channel` on a run's FIRST agent entry,
   *  which the feed reads as the post. An agent entry only. */
  title?: string;
  priority?: ThreadPostPriority;
  postKind?: ThreadPostKind;
  /** An ACTIVE channel id, already resolved by the caller (`resolvePostChannel`). */
  channel?: string;
}

/**
 * The content hash of an entry as written and read back: sha256 over the canonical JSON of
 * `{text, files, summary}` (missing lists as empty). The thread ledger keeps it beside the id
 * (`agent-sync.ts` `threadHashesHere`), so a synced copy with the same id and different content
 * is told apart (plan Y3).
 *
 * Threads (C1): a run post's `title`, `postKind` and `channel` are content too, so a run's stamp
 * covers them. Each is appended to the canonical object ONLY when present, so an entry without
 * them hashes exactly as before and every old stamp still verifies.
 */
export function threadEntryContentHash(entry: {
  text: string;
  files?: readonly string[];
  summary?: readonly ThreadSummaryRow[];
  title?: string;
  postKind?: string;
  channel?: string;
  priority?: string;
}): string {
  const canonical = JSON.stringify({
    text: entry.text,
    files: [...(entry.files ?? [])],
    summary: (entry.summary ?? []).map((r) => ({ key: r.key, value: r.value })),
    ...(entry.title !== undefined ? { title: entry.title } : {}),
    ...(entry.postKind !== undefined ? { postKind: entry.postKind } : {}),
    ...(entry.channel !== undefined ? { channel: entry.channel } : {}),
    ...(entry.priority !== undefined ? { priority: entry.priority } : {}),
  });
  return createHash('sha256').update(canonical).digest('hex');
}

/**
 * The ONLY id shape a caller may supply: a real entry id plus the `~r` suffix.
 *
 * `~` (0x7E) sorts above every base36 and nanoid character, so `<id>~r` lands
 * immediately after the entry it closes and before any id with a later
 * timestamp prefix.
 *
 * The suffix quantifier is deliberately LOOSE (`+`, not `{6}`). Today
 * `newThreadEntryId` emits `seq(2) + nanoid(4)` — exactly 6 — so a strict form
 * would also match; this is robustness against a future `SEQ_MAX` widening,
 * not a repair of something broken.
 */
const RECONCILE_ID_PATTERN = /^[0-9a-z]{9,}_[A-Za-z0-9_-]+~r$/;

/**
 * Containment for a `files[]` path. Brain-relative, inside the brain, never the
 * brain root itself — the same rule `resolveOutputDir` enforces for output.
 * PURE: no I/O, so a path is refused for its SHAPE, whether or not the file
 * happens to exist yet (a run posts the document it is still writing).
 */
export function isContainedBrainRel(contextRoot: string, raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('/') || /^[a-zA-Z]:/.test(trimmed)) return false;
  const absRoot = resolve(contextRoot);
  const abs = resolve(absRoot, normalize(trimmed));
  return abs.startsWith(absRoot + sep);
}

/**
 * The same containment question asked of the FILESYSTEM, for a path that
 * already exists.
 *
 * `isContainedBrainRel` above is lexical and pure on purpose — a run posts the
 * document it is still writing, so a path that does not exist yet has to pass.
 * That leaves one hole it cannot close: a symlink INSIDE the brain pointing
 * out of it is lexically contained and really is not. Modelled on
 * `isReadablePatternFile` (src/lib/patterns.ts), including why both checks are
 * needed — `lstatSync` rejects the link itself, and the `realpathSync`
 * comparison additionally catches a link ABOVE the file (a symlinked
 * subdirectory) that an `lstat` on the leaf would miss.
 *
 * DEFENCE IN DEPTH, NOT THE CONTROL. `readThread` re-reads `files[]` off disk
 * with only a typeof/count filter, so a path written into a shared slug's
 * thread by a teammate never passes through here at all — the serving side is
 * what has to refuse that. This refuses a local run's bad path loudly, at the
 * source, where the error can still name who wrote it.
 *
 * Returns true for a path that does not exist: nothing to resolve yet, and the
 * lexical check has already had its say.
 */
export function resolvesInsideBrain(contextRoot: string, abs: string): boolean {
  try {
    if (!existsSync(abs)) return true;
    if (lstatSync(abs).isSymbolicLink()) return false;
    const realRoot = realPath(resolve(contextRoot));
    const real = realPath(abs);
    return real.startsWith(realRoot + sep);
  } catch {
    // Vanished or unreadable between the checks — refuse rather than guess.
    return false;
  }
}

/**
 * THE ONLY WRITER. Validates, assigns `id` and `at`, and appends.
 *
 * Refuses loudly rather than dropping: an over-cap day, an unsafe slug, an
 * escaping file path and an empty run id all throw `AutomationError`. A post
 * the agent believes it made is worse than one it knows it could not make —
 * which is why the CLI verb reports a non-zero exit on every one of these.
 */
export function appendThreadEntry(contextRoot: string, slug: string, input: AppendThreadEntryInput): ThreadEntry {
  const dir = threadSlugDir(contextRoot, slug); // throws on an unsafe slug
  if (!input.runId || !input.runId.trim()) {
    throw new AutomationError('A thread entry needs a run to belong to.');
  }
  if (input.kind !== 'system' && input.kind !== 'agent' && input.kind !== 'user') {
    throw new AutomationError(`Invalid thread entry kind "${input.kind}".`);
  }
  if (input.kind !== 'system' && input.event !== undefined) {
    throw new AutomationError('Only a system entry carries an event.');
  }

  const files = (input.files ?? []).map((f) => f.trim()).filter(Boolean);
  if (files.length > THREAD_FILES_MAX) {
    throw new AutomationError(`A post carries at most ${THREAD_FILES_MAX} files.`);
  }
  for (const f of files) {
    if (!isContainedBrainRel(contextRoot, f)) {
      throw new AutomationError(`Refusing a file outside the brain: "${f}"`);
    }
    if (!resolvesInsideBrain(contextRoot, resolve(resolve(contextRoot), normalize(f)))) {
      throw new AutomationError(`Refusing a file that resolves outside the brain: "${f}"`);
    }
  }

  // Refused over the cap rather than truncated: an agent that believes it
  // posted eight figures and shows six has been silently edited, which is the
  // failure mode every other cap in this file exists to avoid.
  const summary = (input.summary ?? []).map((row) => ({
    key: (row?.key ?? '').trim(),
    value: (row?.value ?? '').trim(),
  }));
  if (summary.length > THREAD_SUMMARY_MAX_ROWS) {
    throw new AutomationError(`A summary carries at most ${THREAD_SUMMARY_MAX_ROWS} rows.`);
  }
  for (const row of summary) {
    if (!row.key || !row.value) {
      throw new AutomationError('A summary row needs both a key and a value.');
    }
    if (row.key.length > THREAD_SUMMARY_KEY_MAX_CHARS) {
      throw new AutomationError(`A summary key is at most ${THREAD_SUMMARY_KEY_MAX_CHARS} characters: "${row.key}"`);
    }
    if (row.value.length > THREAD_SUMMARY_VALUE_MAX_CHARS) {
      throw new AutomationError(`A summary value is at most ${THREAD_SUMMARY_VALUE_MAX_CHARS} characters: "${row.key}"`);
    }
  }

  const result = (input.result ?? '').replace(/\0/g, '').trim();
  if (result && input.kind !== 'system') {
    throw new AutomationError('Only a system entry carries a result.');
  }
  if (result.length > THREAD_RESULT_MAX_CHARS) {
    throw new AutomationError(`A result is at most ${THREAD_RESULT_MAX_CHARS} characters.`);
  }

  if (input.id !== undefined && !RECONCILE_ID_PATTERN.test(input.id)) {
    throw new AutomationError(`Refusing a caller-supplied entry id: "${input.id}"`);
  }
  const runPost = checkRunPostFields(input);
  const text = wholeText(input.kind, input.text);

  const now = input.now ?? new Date();
  const dayPath = threadDayPath(contextRoot, slug, now);

  // Counted from THIS day file only — the cap bounds one file, which is what
  // bounds a git conflict.
  if (existsSync(dayPath)) {
    let existing = 0;
    try { existing = parseDayFile(readFileSync(dayPath, 'utf-8')).length; } catch { existing = 0; }
    if (existing >= THREAD_DAY_MAX_ENTRIES) {
      throw new AutomationError(
        `${slug}'s thread already holds ${THREAD_DAY_MAX_ENTRIES} entries for ${threadDateStamp(now)} — refusing to append.`,
      );
    }
  }

  const entry: ThreadEntry = {
    id: input.id ?? newThreadEntryId(now.getTime()),
    runId: input.runId.trim(),
    kind: input.kind,
    ...(input.event ? { event: input.event } : {}),
    at: now.toISOString(),
    text,
    ...wholeField(input.kind, text),
    ...(files.length > 0 ? { files } : {}),
    ...(summary.length > 0 ? { summary } : {}),
    ...(result ? { result } : {}),
    ...(input.app ? { app: input.app } : {}),
    via: input.via,
    ...sayIdField(input.kind, input.sayId),
    ...runPost,
  };
  if (input.runStamp) {
    const sig = input.runStamp(entry.id, threadEntryContentHash(entry));
    if (/^[0-9a-f]{64}$/.test(sig)) entry.stamp = sig;
  }

  const block = `${THREAD_ENTRY_MARKER}\n\`\`\`json\n${JSON.stringify(entry)}\n\`\`\`\n\n`;
  if (Buffer.byteLength(block, 'utf-8') > THREAD_ENTRY_MAX_BYTES) {
    throw new AutomationError('That entry is too large to append.');
  }

  // A synced folder can hold a teammate's symlink: never write through one (B1, M2).
  if (!safeMemberWrite(contextRoot, dayPath)) {
    throw new AutomationError(`Refusing to write ${slug}'s thread through a symlink.`);
  }
  mkdirSync(dir, { recursive: true });
  if (!existsSync(dayPath)) {
    // Frontmatter first, so a human reading the synced brain sees what this
    // file is. Written with `writeFileSync` only when absent — every other
    // write in this module is an append.
    const header = `---\nslug: ${slug}\ndate: ${threadDateStamp(now)}\nversion: 1\n---\n\n`;
    try { writeFileSync(dayPath, header, { encoding: 'utf-8', flag: 'wx' }); } catch { /* raced: another process created it first */ }
  }
  appendFileSync(dayPath, block, 'utf-8');
  // The thread-entry ledger (M0): history injects only what THIS machine wrote (B1-6).
  const contentHash = threadEntryContentHash(entry);
  recordThreadEntryHere(contextRoot, slug, entry.id, entry.at, undefined, contentHash);
  input.stamp?.(entry.id, contentHash);
  return entry;
}

/** The run-post fields of an `appendThreadEntry` input, checked: refused loudly, never cut. */
function checkRunPostFields(input: AppendThreadEntryInput): Partial<ThreadEntry> {
  const out: Partial<ThreadEntry> = {};
  const wants = input.title !== undefined || input.postKind !== undefined || input.channel !== undefined || input.priority !== undefined;
  if (!wants) return out;
  if (input.kind !== 'agent') throw new AutomationError('Only an agent entry carries a post title, kind or channel.');
  if (input.title !== undefined) out.title = checkTitle(input.title);
  if (input.postKind !== undefined) out.postKind = checkPostKind(input.postKind);
  if (input.channel !== undefined && input.channel !== '') out.channel = checkToken(input.channel, 'channel');
  if (input.priority === 'priority') out.priority = input.priority;
  return out;
}

function checkTitle(raw: string): string {
  const t = plainTitle(String(raw ?? ''));
  if (!t) throw new AutomationError('A post needs a title.');
  if (t.length > THREAD_POST_TITLE_MAX_CHARS) {
    throw new AutomationError(`A post title is at most ${THREAD_POST_TITLE_MAX_CHARS} characters.`);
  }
  return t;
}

function checkPostKind(raw: string): ThreadPostKind {
  if (!(THREAD_POST_KINDS as readonly string[]).includes(raw)) {
    throw new AutomationError(`Unknown post kind "${raw}": one of ${THREAD_POST_KINDS.join(', ')}.`);
  }
  return raw as ThreadPostKind;
}

function checkToken(raw: string, what: string): string {
  if (typeof raw !== 'string' || !POST_TOKEN.test(raw)) throw new AutomationError(`Invalid ${what} "${String(raw)}".`);
  return raw;
}

/** Files of an entry: brain-relative, inside the brain, never through a link out of it. */
function checkFiles(contextRoot: string, raw: readonly string[] | undefined): string[] {
  const files = (raw ?? []).map((f) => f.trim()).filter(Boolean);
  if (files.length > THREAD_FILES_MAX) {
    throw new AutomationError(`A post carries at most ${THREAD_FILES_MAX} files.`);
  }
  for (const f of files) {
    if (!isContainedBrainRel(contextRoot, f)) {
      throw new AutomationError(`Refusing a file outside the brain: "${f}"`);
    }
    if (!resolvesInsideBrain(contextRoot, resolve(resolve(contextRoot), normalize(f)))) {
      throw new AutomationError(`Refusing a file that resolves outside the brain: "${f}"`);
    }
  }
  return files;
}

// ─── Posts (plan threads C1) ─────────────────────────────────────────────────
//
// A POST is a record in the same append-only format, in a second base folder:
// `automations/posts/<author>/<day>-<machineId>.md`, its entries grouped by `runId` = the post id
// (the ISO stamp of its first entry). `author` is `_super` (the project's main Super: an
// underscore is never a valid member slug, so it cannot collide) or a member slug; a global
// agent's posts sit under its folder for this vault (`memberSidePath`), like its run threads.
// Runs stay in `threads/`: `listThreadRuns` reads only there and never sees a post.
//
// Posts NEVER sync in phase 1: the first post writes `automations/posts/*/*` into both governing
// ignore files (`ensurePostsIgnore`), automations block or not. A post is DATA, never an
// instruction to any agent.

// The authors, the post id and the ref's shape live in the store-free leaf `threads/ref-shape.ts`
// (the Super store checks refs and must not load this file); re-exported here for its callers.
export { SUPER_POST_AUTHOR, OWNER_POST_AUTHOR, isPostAuthor, POST_ID_PATTERN, isPostId };

/** `<contextRoot>/automations/posts`. */
export function postsDir(root: string): string {
  return join(automationsDir(root), 'posts');
}

/** One author's posts folder. Throws on an author that is not path-safe. */
export function postAuthorDir(root: string, author: string, home?: string): string {
  if (author === SUPER_POST_AUTHOR) return join(postsDir(root), SUPER_POST_AUTHOR);
  if (author === OWNER_POST_AUTHOR) return join(postsDir(root), OWNER_POST_AUTHOR);
  if (!isSafeAutomationSlug(author)) throw new AutomationError(`Invalid post author "${author}".`);
  return memberSidePath(root, author, join('posts', author), home);
}

export interface PostEntryInput {
  /** Absent: a NEW post (or reply post). Present: append to that existing post's record. */
  postId?: string;
  /** `agent`: the author's words (a new post, a reply post). `user`: the owner's text under a
   *  post. `system`: a hand-off's state line. Default `agent`. */
  role?: 'agent' | 'user' | 'system';
  text?: string;
  files?: string[];
  /** A new post's title (plain text, ≤ 140). Required for a new post unless it is a reply. */
  title?: string;
  priority?: ThreadPostPriority;
  postKind?: ThreadPostKind;
  /** An ACTIVE channel id, already resolved by the caller (`resolvePostChannel`). */
  channel?: string | null;
  /** A reply post: the ref of the post it answers. */
  replyTo?: string;
  handoff?: string;
  /** `role: 'user'` only. */
  handoffs?: ThreadHandoff[];
  /** `role: 'user'` only: the message's own id (`ThreadEntry.sayId`). */
  sayId?: string;
  /** `role: 'system'` only. */
  event?: ThreadHandoffEvent;
  /** A `queued` line only (`ThreadEntry.behind`). */
  behind?: string;
  /** Default: `super` for an agent entry, `dashboard` for the owner's and the server's. */
  via?: ThreadVia;
  now?: Date;
  home?: string;
}

/** Every entry of one author's posts folder, sorted by id. Never throws. */
function readPostsFolder(dir: string): ThreadEntry[] {
  let files: string[];
  try { files = readdirSync(dir).filter((f) => THREAD_DAY_FILE.test(f)).sort(); } catch { return []; }
  const byId = new Map<string, ThreadEntry>();
  for (const name of files) {
    let parsed: readonly ThreadEntry[];
    try { parsed = readFileCachedSync(join(dir, name), 'thread-day', parseDayFile); } catch { continue; }
    for (const e of parsed) if (!byId.has(e.id)) byId.set(e.id, e);
  }
  return [...byId.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** One post's record (its entries, oldest first), or [] when there is none. Never throws. */
export function readPostRecord(root: string, author: string, postId: string, home?: string): ThreadEntry[] {
  if (!isPostId(postId)) return [];
  let dir: string;
  try { dir = postAuthorDir(root, author, home); } catch { return []; }
  return readPostsFolder(dir).filter((e) => e.runId === postId);
}

/** The owner's message with this id of its own (`ThreadEntry.sayId`) in one author's folder, or undefined. */
export function findSaid(root: string, author: string, sayId: string, home?: string): ThreadEntry | undefined {
  try { return readPostsFolder(postAuthorDir(root, author, home)).find((e) => e.kind === 'user' && e.sayId === sayId); } catch { return undefined; }
}

/**
 * Is this record a POST (or a reply post)? Its first entry is the author's own words. An overlay
 * record (the owner's text and hand-off lines under a legacy RUN post, first entry `user`) is not:
 * it never makes a post exist, for the writer or for a ref.
 */
export function isPostRecord(entries: readonly ThreadEntry[]): boolean {
  // An agent's post, or the owner's own channel message (a titled user entry: only `_owner` may open one).
  return entries.length > 0 && (entries[0].kind === 'agent' || (entries[0].kind === 'user' && !!entries[0].title));
}

/**
 * THE posts writer (C1). A new post (no `postId`): an `agent` entry with a title (or a `replyTo`),
 * its id the ISO stamp of now. A later entry (`postId`): the owner's `user` text or a `system`
 * hand-off line appended to that existing record. Refuses loudly: a text over the storage ceiling
 * (`wholeText`), an unsafe author, a file outside the author's root, a
 * missing post. Writes the never-sync ignore entry before the first file.
 */
export function appendPostEntry(root: string, author: string, input: PostEntryInput): ThreadEntry {
  const home = input.home;
  const dir = postAuthorDir(root, author, home); // throws on an unsafe author
  const role = input.role ?? 'agent';
  if (role !== 'agent' && role !== 'user' && role !== 'system') throw new AutomationError(`Invalid post entry role "${String(role)}".`);
  const text = wholeText(role, String(input.text ?? '').replace(/\0/g, '').trim());
  const files = checkFiles(root, input.files);
  const now = input.now ?? new Date();

  const fields: Partial<ThreadEntry> = {};
  let postId: string;
  if (input.postId !== undefined) {
    if (!isPostId(input.postId)) throw new AutomationError(`Invalid post id "${input.postId}".`);
    // A legacy RUN post takes the owner's text and its hand-off lines too: they go in an overlay
    // record of the same id in the author's posts folder (the run's own thread is the agent's).
    const overlayOnRun = author !== SUPER_POST_AUTHOR && author !== OWNER_POST_AUTHOR && role !== 'agent'
      && readThread(root, author, { runId: input.postId }).length > 0;
    if (!overlayOnRun && !isPostRecord(readPostRecord(root, author, input.postId, home))) {
      throw new AutomationError(`No post ${author}:${input.postId} here.`);
    }
    postId = input.postId;
    if (input.title !== undefined || input.priority !== undefined || input.postKind !== undefined || (input.channel ?? null) !== null || input.replyTo !== undefined) {
      throw new AutomationError('Title, priority, kind, channel and replyTo ride a post\'s first entry only.');
    }
  } else {
    // The owner's channel message is HIS words: a `user` entry, and the only new post that is one.
    if (author === OWNER_POST_AUTHOR ? role !== 'user' : role !== 'agent') {
      throw new AutomationError('A new post is the author\'s own words (an agent entry; the owner\'s, a user entry).');
    }
    if (author === OWNER_POST_AUTHOR && input.replyTo !== undefined) throw new AutomationError('The owner answers under a post, never as a reply post.');
    if (input.replyTo !== undefined) {
      if (!POST_REF_SHAPE.test(input.replyTo)) throw new AutomationError(`Invalid post ref "${input.replyTo}".`);
      fields.replyTo = input.replyTo;
      if (!text && files.length === 0) throw new AutomationError('A reply needs some words.');
    } else if (input.title === undefined) {
      throw new AutomationError('A post needs a title.');
    }
    if (input.title !== undefined) fields.title = checkTitle(input.title);
    if (input.priority !== undefined) {
      if (input.priority !== 'normal' && input.priority !== 'priority') throw new AutomationError(`Invalid priority "${String(input.priority)}".`);
      fields.priority = input.priority;
    }
    if (input.postKind !== undefined) fields.postKind = checkPostKind(input.postKind);
    if (input.channel) fields.channel = checkToken(input.channel, 'channel');
    // The id is the stamp; one author posting twice in one millisecond moves the second along.
    let ms = now.getTime();
    postId = new Date(ms).toISOString();
    while (readPostRecord(root, author, postId, home).length > 0) postId = new Date(++ms).toISOString();
  }
  if (input.handoff !== undefined) fields.handoff = checkToken(input.handoff, 'hand-off id');
  if (input.handoffs !== undefined) {
    if (role !== 'user') throw new AutomationError('Only the owner\'s entry carries hand-offs.');
    if (input.handoffs.length > HANDOFFS_MAX) throw new AutomationError(`At most ${HANDOFFS_MAX} hand-offs in one message.`);
    const list: ThreadHandoff[] = [];
    for (const h of input.handoffs) {
      const id = checkToken(h?.id, 'hand-off id');
      if (typeof h?.target !== 'string' || !HANDOFF_TARGET.test(h.target)) throw new AutomationError(`Invalid hand-off target "${String(h?.target)}".`);
      if (h.intent !== 'job' && h.intent !== 'fyi') throw new AutomationError(`Invalid hand-off intent "${String(h?.intent)}".`);
      list.push({ id, target: h.target, intent: h.intent, ...(h.project ? { project: h.project } : {}) });
    }
    if (list.length > 0) fields.handoffs = list;
  }
  if (role === 'system') {
    if (!input.event || !(THREAD_HANDOFF_EVENTS as readonly string[]).includes(input.event)) {
      throw new AutomationError(`A post's system entry is a hand-off event (${THREAD_HANDOFF_EVENTS.join(', ')}).`);
    }
    if (input.behind !== undefined) fields.behind = plainTitle(input.behind).slice(0, THREAD_POST_TITLE_MAX_CHARS);
  } else if (input.event !== undefined) {
    throw new AutomationError('Only a system entry carries an event.');
  }
  if (role === 'user' && input.sayId !== undefined) fields.sayId = checkToken(input.sayId, 'message id');

  const dayPath = join(dir, `${threadDateStamp(now)}-${readMachineIdentity(home).id}.md`);
  if (existsSync(dayPath)) {
    let existing = 0;
    try { existing = parseDayFile(readFileSync(dayPath, 'utf-8')).length; } catch { existing = 0; }
    if (existing >= THREAD_DAY_MAX_ENTRIES) {
      throw new AutomationError(`${author}'s posts already hold ${THREAD_DAY_MAX_ENTRIES} entries for ${threadDateStamp(now)} — refusing to append.`);
    }
  }
  const entry: ThreadEntry = {
    id: newThreadEntryId(now.getTime()),
    runId: postId,
    kind: role,
    ...(role === 'system' ? { event: input.event } : {}),
    at: now.toISOString(),
    text,
    ...wholeField(role, text),
    ...(files.length > 0 ? { files } : {}),
    via: input.via ?? (role === 'agent' ? 'super' : 'dashboard'),
    ...fields,
  };
  const block = `${THREAD_ENTRY_MARKER}\n\`\`\`json\n${JSON.stringify(entry)}\n\`\`\`\n\n`;
  if (Buffer.byteLength(block, 'utf-8') > THREAD_ENTRY_MAX_BYTES) throw new AutomationError('That entry is too large to append.');
  if (!safeMemberWrite(root, dayPath, home)) throw new AutomationError(`Refusing to write ${author}'s posts through a symlink.`);
  // Never sync (settled r3-critic-1): the ignore entry lands BEFORE the first post file exists.
  ensurePostsIgnore(root);
  mkdirSync(dir, { recursive: true });
  if (!existsSync(dayPath)) {
    const header = `---\nauthor: ${author}\ndate: ${threadDateStamp(now)}\nversion: 1\n---\n\n`;
    try { writeFileSync(dayPath, header, { encoding: 'utf-8', flag: 'wx' }); } catch { /* raced */ }
  }
  appendFileSync(dayPath, block, 'utf-8');
  return entry;
}

/** Delete day files older than `keepDays` in one folder. */
function pruneDayFolder(dir: string, keepDays: number): number {
  let names: string[];
  try { names = readdirSync(dir); } catch { return 0; }
  const cutoff = Date.now() - keepDays * 24 * 60 * 60 * 1000;
  let removed = 0;
  for (const name of names) {
    const m = name.match(/^(\d{4})-(\d{2})-(\d{2})(?:-[0-9a-f]{12})?\.md$/);
    if (!m) continue;
    const when = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime();
    if (!Number.isFinite(when) || when >= cutoff) continue;
    try { rmSync(join(dir, name)); removed++; } catch { /* locked or already gone */ }
  }
  return removed;
}

/**
 * The 90-day rule on posts (build note: whatever their read state). Every author folder under
 * `posts/` (no link followed), plus `author`'s own folder when given (a global agent's lives in
 * its project folder). Returns how many day files went.
 */
export function prunePosts(root: string, keepDays: number = THREAD_RETENTION_DAYS, author?: string, home?: string): number {
  let removed = 0;
  const base = postsDir(root);
  let authors: string[] = [];
  try { authors = readdirSync(base); } catch { authors = []; }
  const seen = new Set<string>();
  for (const a of authors) {
    if (!isPostAuthor(a)) continue;
    const dir = join(base, a);
    try { if (!lstatSync(dir).isDirectory()) continue; } catch { continue; }
    seen.add(dir);
    removed += pruneDayFolder(dir, keepDays);
  }
  if (author && isPostAuthor(author)) {
    try {
      const dir = postAuthorDir(root, author, home);
      if (!seen.has(dir) && existsSync(dir) && lstatSync(dir).isDirectory()) removed += pruneDayFolder(dir, keepDays);
    } catch { /* unsafe or gone */ }
  }
  return removed;
}

/** Delete day files older than `keepDays`. Returns how many went. Announced by
 *  the caller, never silent — mirrors `pruneAnsweredQuestions`. Posts ride the same rule: the
 *  project's posts folders (and `slug`'s own) are pruned in the same pass. */
export function pruneThreads(contextRoot: string, slug: string, keepDays: number = THREAD_RETENTION_DAYS): number {
  let posts = 0;
  try { posts = prunePosts(contextRoot, keepDays, slug); } catch { posts = 0; }
  return posts + pruneThreadFolder(contextRoot, slug, keepDays);
}

function pruneThreadFolder(contextRoot: string, slug: string, keepDays: number): number {
  let dir: string;
  try { dir = threadSlugDir(contextRoot, slug); } catch { return 0; }
  let names: string[];
  try { names = readdirSync(dir); } catch { return 0; }
  const cutoff = Date.now() - keepDays * 24 * 60 * 60 * 1000;
  let removed = 0;
  for (const name of names) {
    const m = name.match(/^(\d{4})-(\d{2})-(\d{2})(?:-[0-9a-f]{12})?\.md$/);
    if (!m) continue;
    const when = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime();
    if (!Number.isFinite(when) || when >= cutoff) continue;
    try { rmSync(join(dir, name)); removed++; } catch { /* locked or already gone */ }
  }
  return removed;
}

// ─── Unread (per machine, never synced) ──────────────────────────────────────
//
// Modelled on `attention.ts`'s watermark file, including its fail-safe rule: a
// corrupt file degrades to "nothing has been read". Per-machine and never
// synced, for the reason that module's doc states — a synced watermark makes
// another machine's badges wrong.

interface ThreadWatermarkFile {
  /** `{ <projectRoot>: { <slug>: <entry id> } }` — the last READ entry id. */
  [projectRoot: string]: Record<string, string>;
}

const WATERMARK_TTL_MS = THREAD_RETENTION_DAYS * 24 * 60 * 60 * 1000;

export function threadWatermarkPath(home: string = homedir()): string {
  return join(home, '.dreamcontext', 'automations-threads-read.json');
}

/** Never throws: an unreadable file degrades to "nothing has been read", which
 *  costs a badge you have already seen. The opposite — reading a corrupt file
 *  as "everything has been read" — swallows the message this exists to surface. */
function readAll(home: string): ThreadWatermarkFile {
  const path = threadWatermarkPath(home);
  if (!existsSync(path)) return {};
  try {
    const raw: unknown = JSON.parse(readFileSync(path, 'utf-8'));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out: ThreadWatermarkFile = {};
    for (const [projectRoot, slugs] of Object.entries(raw as Record<string, unknown>)) {
      if (!projectRoot || !slugs || typeof slugs !== 'object' || Array.isArray(slugs)) continue;
      const kept: Record<string, string> = {};
      for (const [slug, id] of Object.entries(slugs as Record<string, unknown>)) {
        if (typeof id === 'string' && id) kept[slug] = id;
      }
      out[projectRoot] = kept;
    }
    return out;
  } catch {
    return {};
  }
}

/** Atomic write at mode 0600, TTL-pruning rows whose id is older than the
 *  retention window — the id's own time prefix is what dates it. */
function writeAll(home: string, all: ThreadWatermarkFile, nowMs: number): void {
  const path = threadWatermarkPath(home);
  mkdirSync(dirname(path), { recursive: true });
  const cutoff = nowMs - WATERMARK_TTL_MS;
  const kept: ThreadWatermarkFile = {};
  for (const [projectRoot, slugs] of Object.entries(all)) {
    const keptSlugs: Record<string, string> = {};
    for (const [slug, id] of Object.entries(slugs)) {
      const t = Number.parseInt(id.slice(0, 9), 36);
      if (Number.isFinite(t) && t < cutoff) continue;
      keptSlugs[slug] = id;
    }
    if (Object.keys(keptSlugs).length > 0) kept[projectRoot] = keptSlugs;
  }
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(kept, null, 2)}\n`, { encoding: 'utf-8', mode: 0o600 });
  renameSync(tmp, path);
}

export interface ThreadUnread {
  count: number;
  /** Newest entry id in the thread, read or not — what `markThreadRead` takes. */
  lastId: string | null;
  lastAt: string | null;
}

/**
 * How much of this thread this machine has not seen.
 *
 * `id > watermark`, with NO ENTRY LOOKUP — which is only sound because
 * `newThreadEntryId` makes ids comparable. That matters for the three cases
 * where the watermark id is no longer on disk at all (R3):
 *
 *  - watermark BELOW every surviving id ⇒ everything surviving is unread. The
 *    laptop that was away for four months: the pruned past was read, the
 *    survivors are newer. Over-notifies, which is `attention.ts`'s fail-safe
 *    direction.
 *  - watermark ABOVE every surviving id ⇒ nothing unread. The thread was pruned
 *    entirely after being read; a rebuilt future entry sorts after and badges
 *    normally.
 *  - corrupt or absent file ⇒ treated as absent ⇒ everything unread.
 *
 * `kind: 'user'` is EXCLUDED: you do not badge yourself for your own reply.
 */
export function threadUnread(
  contextRoot: string,
  slug: string,
  home: string = homedir(),
  /** Bound the read for polled callers — see `ReadThreadOptions.days`. */
  days?: number,
): ThreadUnread {
  const entries = readThread(contextRoot, slug, days === undefined ? {} : { days });
  const last = entries[entries.length - 1] ?? null;
  const watermark = readAll(home)[dirname(contextRoot)]?.[slug] ?? null;
  // One rule with the feed: what counts for nobody (super-quiet.ts).
  const quietOf = ownerQuietReader(contextRoot);
  const byRun = new Map<string, ThreadEntry[]>();
  for (const e of entries) byRun.set(e.runId, [...(byRun.get(e.runId) ?? []), e]);
  const quiet = new Set<string>();
  for (const run of byRun.values()) for (const id of quietOf(slug, run)) quiet.add(id);
  const unread = entries.filter((e) => e.kind !== 'user' && !quiet.has(e.id) && (watermark === null || e.id > watermark));
  return { count: unread.length, lastId: last?.id ?? null, lastAt: last?.at ?? null };
}

/** This machine's last-read entry id for one slug, or null when it has read
 *  nothing. Exported so the FEED can mark one message unread using exactly the
 *  id `threadUnread` counts against — a second derivation of "where the line
 *  is" would eventually disagree with the badge, and a chip that says 3 over a
 *  list with 2 accent bars is worse than either number alone. */
export function threadReadWatermark(contextRoot: string, slug: string, home: string = homedir()): string | null {
  return readAll(home)[dirname(contextRoot)]?.[slug] ?? null;
}

/**
 * Advance this machine's watermark. MONOTONIC — an older id than the one on
 * disk is ignored rather than written, so a slow response arriving after a
 * newer one cannot rewind the mark and re-badge messages already dealt with.
 * Exactly `ackAttention`'s refusal to rewind.
 */
export function markThreadRead(
  contextRoot: string,
  slug: string,
  upToId: string,
  home: string = homedir(),
  nowMs: number = Date.now(),
): void {
  if (!upToId) return;
  const projectRoot = dirname(contextRoot);
  const all = readAll(home);
  const existing = all[projectRoot]?.[slug];
  if (existing !== undefined && existing >= upToId) return;
  writeAll(home, { ...all, [projectRoot]: { ...(all[projectRoot] ?? {}), [slug]: upToId } }, nowMs);
}

/** Project-wide unread, per slug — one pass for the sidebar badge. Slugs with
 *  zero unread are omitted, so a caller can sum values without filtering. */
export function allThreadUnread(
  contextRoot: string,
  home: string = homedir(),
  days?: number,
): Record<string, number> {
  const out: Record<string, number> = {};
  let slugs: string[] = [];
  try { slugs = listAutomations(contextRoot).map((m) => m.slug); } catch { return out; }
  for (const slug of slugs) {
    const { count } = threadUnread(contextRoot, slug, home, days);
    if (count > 0) out[slug] = count;
  }
  return out;
}

/**
 * A post as ONE plain line, for a notification banner.
 *
 * Posts are markdown written to be skimmed (bold anchors, one list item per line), which is
 * right in the channel and wrong in a banner: macOS draws `**` and `- ` literally and keeps
 * only the first line. So every line is kept, its list/quote/heading marker dropped, the
 * emphasis unwrapped, and the lines joined; a numbered item keeps its number, because
 * "1. bütçe 2. PIX" still reads as the list it was. A chat block (a drawing, a card) is told in its
 * words (`threads/post-blocks.ts`), so a post that is only a drawing is never an empty line; other
 * code is dropped whole, and so are the `==highlight==` marks.
 */
export function plainPostText(markdown: string): string {
  return plainWithBlocks(markdown, plainMarkdown);
}

function plainMarkdown(markdown: string): string {
  return markdown
    .replace(/^[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^[ \t]*\1[ \t]*$|(?![\s\S]))/gm, '')
    .split('\n')
    .map((line) => line.trim().replace(/^#{1,6}\s+/, '').replace(/^>\s*/, '').replace(/^[-*+]\s+/, ''))
    .filter(Boolean)
    .join(' ')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/__(.+?)__/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/==[!+]?([^=]+)==/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * One banner for what a RESUMED turn said — an answered question, a thread reply.
 *
 * A scheduled run announces itself when it finishes (the runner's completion banner).
 * A resume has no such moment of its own, and the turn it runs is often the one the
 * owner is waiting for: "plan approved, the new cover is ready, look at it before I
 * export". Without this the post lands in the channel in silence, and the owner — who
 * answered and walked away — never learns it arrived.
 *
 * WHAT IT ANNOUNCES is the newest thing the agent said after `sinceId` (the human's own
 * entry, or the moment the resume started): an `agent` post, or an `asked` entry when
 * the turn ended by asking again — that one has to read as a question, not a report.
 * `fallback` (the turn's final message) is used only when the thread holds nothing new.
 *
 * READ IS JUDGED ON THE ANSWER, NOT THE QUESTION. Comparing the watermark to the human's
 * own entry silenced nearly every reply: they type it with the thread open, so the app
 * has marked it read before the agent has said a word. What must be unread is the
 * agent's post — if the owner watched it arrive, the banner is noise.
 *
 * `manifest.notify === false` silences it, the same gate a run obeys. Best-effort:
 * returns whether a banner was posted, never throws.
 */
export function announceTurn(
  contextRoot: string,
  slug: string,
  sinceId: string,
  fallback: string | null,
  home: string = homedir(),
): boolean {
  try {
    const manifest = getAutomation(contextRoot, slug);
    if (!manifest?.notify) return false;
    const said = readThread(contextRoot, slug, { sinceId, days: 2 })
      .filter((e) => e.kind === 'agent' || (e.kind === 'system' && e.event === 'asked'));
    const last = said[said.length - 1] ?? null;
    const watermark = threadReadWatermark(contextRoot, slug, home);
    if (last && watermark !== null && watermark >= last.id) return false;
    // A Super Agent's job reports to the Super; a question it asks is still the owner's.
    const runId = last?.runId ?? readThread(contextRoot, slug, { days: 2 }).find((e) => e.id === sinceId)?.runId;
    if (last?.kind !== 'system' && runId && superRunQuiet(contextRoot, slug, runId)) return false;
    const body = plainPostText(last?.text ?? fallback ?? '');
    if (!body) return false;
    const title = last?.kind === 'system' ? `${manifest.title} — needs your answer` : manifest.title;
    return notifyViaBundle(
      title,
      shortWords(body, NOTIFY_BODY_MAX_CHARS),
      home,
      // Lands on this agent's thread, where the reply it announces lives. No fallback
      // file: a resumed turn wrote no document of its own.
      // `notchShows`: the notch lists this unread post (or question), so an open notch takes it.
      { sound: NOTIFY_SOUND_OK, link: appLinkForContextRoot(contextRoot, { kind: 'automation', slug }, home), notchShows: notchListsAgent(contextRoot, slug, home) },
    );
  } catch {
    return false;
  }
}
