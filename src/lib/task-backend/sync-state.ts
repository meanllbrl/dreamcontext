import { createHash } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { CONFLICTS_DIR_REL, PRE_PULL_DIR_PREFIX, TASKS_LOCK_REL, TASKS_MAP_REL, TASKS_QUEUE_REL, TASKS_SYNC_REL } from './paths.js';
import { TaskBackendError } from './types.js';
import { splitConflictMarkers } from './conflict-markers.js';
import { ensureGitignoreEntries } from '../gitignore.js';
import { foldAscii } from '../fold-ascii.js';
import { registerMemo, touchMemo } from '../memo-clock.js';

/**
 * Ledger split — issue #11 (backend-neutral names):
 *   COMMITTED  state/.tasks-map.json   { slug, dcId, backend, remoteId }
 *   GITIGNORED state/.tasks-sync.json  watermarks, base snapshots, local hashes
 *   GITIGNORED state/.tasks-queue.json offline write-ahead queue (op-id keyed)
 */

export interface TaskMapEntry {
  slug: string;
  dcId: string;
  backend: string;
  remoteId: string;
}

export interface BaseSnapshot {
  hash: string;
  body: string;
}

export interface TaskSyncEntry {
  /** REMOTE server time (epoch ms) of the last successful sync — the watermark. */
  last_synced_at: number;
  /** Body captured at the last successful sync — the base for 3-way merges. */
  base_snapshot?: BaseSnapshot;
  /** Hash of the local mirror file at last sync (hand-edit detection). */
  localHash?: string;
  /** Local wall-clock ms of the last LOCAL mutation (LWW comparisons use server time; this orders local edits only). */
  lastLocalChangeAt?: number;
  /** True while local changes await a push. */
  pendingPush?: boolean;
  /**
   * The remote id of this task's PARENT as last seen or written (the remote's
   * native subtask link); null = seen top-level; absent = never observed.
   * See subtask-link.ts.
   */
  remote_parent?: string | null;
  /**
   * A parent link the remote REFUSED (the parent's remote id): the push does not
   * re-select the task for it again until the local parent changes, so a refusal
   * never turns into a request loop. Cleared (null) once a link lands.
   */
  remote_parent_refused?: string | null;
  /**
   * A remote parent the PULL declined to mirror (too deep, unmapped): the local
   * "no parent" is then not an unlink, and the push never removes that link.
   * Cleared (null) once local and remote agree.
   */
  remote_parent_unmirrored?: string | null;
  /**
   * True while `remote_parent` rides only in the parent's fallback task list (the
   * sub-issues API was unavailable): the remote's own "no parent" then says
   * nothing about this link, and a pull must not read it as an unlink.
   */
  remote_parent_via_list?: boolean;
  /**
   * True while the issue holds a CAPPED copy of this task (its body was over GitHub's limit):
   * the local file is then the only truth for the prose, and a pull never reads the remote prose
   * back over it, wherever the capped-body marker ends up in the remote text.
   */
  capped_push?: boolean;
}

export interface SyncStateFile {
  /** Global PULL watermark: max remote date_updated seen (server time, epoch ms). */
  watermark: number | null;
  tasks: Record<string, TaskSyncEntry>;
  /**
   * Opaque identity of the remote container every derived cache below describes,
   * minted by the backend that owns it. Without it the caches are unattributed and
   * silently survive a target switch (#184); `adoptContainer()` makes them honest.
   */
  container?: string;
  /**
   * Remote container members, keyed by ascii-folded slug — refreshed
   * best-effort on each sync. Derived data (gitignored with the rest),
   * so assignee mapping needs no manual config.
   */
  members?: Record<string, CachedMember>;
  /** The remote container's status set — status pushes map against it. */
  listStatuses?: string[];
  /** The remote container's custom field definitions (the field bridge). */
  customFields?: Array<Record<string, unknown>>;
  /** Local-clock throttles (request-budget only — never used for merge logic). */
  lastMetaRefreshAt?: number;
  lastReconcileAt?: number;
  lastLabelProvisionAt?: number;
  /** Fingerprint of the status set the labels were last provisioned for (GitHub). */
  labelProvisionStatusSet?: number;
  /**
   * When the remote's native sub-task API last answered "not available here".
   * While recent, the backend falls back to a task list in the parent's body;
   * it is retried once a day.
   */
  subIssuesUnavailableAt?: number;
  /**
   * Local-image → hosted-asset bridge (GitHub task images). Push uploads a local
   * image once and rewrites the wire reference to the hosted URL; pull maps that
   * URL back to the canonical local path so the reference never churns the merge.
   */
  assets?: AssetBridgeEntry[];
  /** True once the dedicated assets branch is known to exist (avoids re-checking). */
  assetsBranchReady?: boolean;
  /**
   * Set the moment the sync target changes (`adoptContainer` detects a switch) and
   * cleared only after the FIRST authoritative deletion-reconciliation pass against
   * the new container. While it is set, the deletion sweep treats a map entry that
   * is absent from the remote as a STALE MAPPING from the old container — it keeps
   * the local mirror and drops only the mapping (re-created in the new container by
   * push) — never as a remote deletion. Persisted (not just an in-memory flag) so a
   * switch sync whose pull fails half-way can't leave a later sync mistaking the
   * still-stale map for a mass remote deletion and nuking every mirror.
   */
  pendingContainerRemap?: boolean;
}

export interface AssetBridgeEntry {
  /** The exact LOCAL destination as authored in the task body (round-trip key). */
  localUrl: string;
  /** sha1 hex of the file bytes — the content address + upload-dedup key. */
  contentSha: string;
  /** Repo-relative path the bytes were committed to on the assets branch. */
  remotePath: string;
  /** The hosted URL that renders in a GitHub issue. */
  remoteUrl: string;
}

export interface CachedMember {
  id: string;
  name: string;
  email?: string;
}

export type QueueOpKind = 'create' | 'push' | 'delete';

export interface QueueOp {
  /** Stable op id — replay is idempotent per id. */
  id: string;
  kind: QueueOpKind;
  slug: string;
  /** Local wall-clock ms when enqueued (ordering only). */
  ts: number;
  /** Delete ops carry the remote id (the map entry is dropped at delete time). */
  remoteId?: string;
}

// ── Ledger I/O (perf sweep K4, contract C5) ──────────────────────────────────
//
// The sync state carries every task's merge base (15 MB on a 948-task brain). It used to be rewritten IN
// PLACE (`writeFileSync`), so a process reading during that write saw torn JSON, the old lenient read took it
// for an empty ledger, and the next write erased every base. The same lenient read backed the queue, where a
// torn read dropped a pending delete or push. Now:
//   - every write goes to a temp file under state/.conflicts/ (outside both git lists) and is renamed over;
//   - the sync state and the queue have ONE read, strict by default: only a missing file is "empty". A file
//     that exists and does not parse (0 bytes included: no code path leaves an empty ledger, `reset()` and the
//     hard refresh delete it) is either being written right now (changed in the last 60 s: wait up to 3 s for
//     the writer, then throw `corrupt_ledger` and write nothing) or dead (older: moved aside under the sync
//     lock, then genuinely empty). A value derived from an unreadable file never reaches a write;
//   - the two status surfaces that never write (`peekSyncStatus`, `peekQueueLength`) stay lenient.

/** A ledger file changed this recently and not parsing is a write in progress. */
export const LEDGER_TORN_WINDOW_MS = 60_000;
/** How long a strict read waits for that writer. */
export const LEDGER_TORN_WAIT_MS = 3_000;
const LEDGER_TORN_STEP_MS = 100;
/** Moved-aside corrupt copies kept per ledger file. */
export const LEDGER_CORRUPT_KEEP = 3;
/** Temp-file leftovers of a crashed writer older than this are swept on the next write. */
const LEDGER_TMP_SWEEP_MS = 10 * 60_000;
const LEDGER_TMP_RE = /^\.\.tasks-[a-z]+\.json\.\d+\.[a-z0-9]+\.tmp$/;

let ledgerWait: (ms: number) => void = (ms) => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

/** Tests: replace the strict read's sleep (null restores the real one). */
export function setLedgerWaitForTests(fn: ((ms: number) => void) | null): void {
  ledgerWait = fn ?? ((ms) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); });
}

interface LedgerRead<T> {
  value: T;
  /** The exact text parsed (null: the file is absent). */
  text: string | null;
  /** lstat stamp of what was read (null: absent). */
  stamp: string | null;
}

function ledgerStamp(path: string): { stamp: string; mtimeMs: number; size: number } | null {
  try {
    const st = statSync(path);
    // The whole stamp (inode, size, mtime, ctime): a coarse-clock volume can keep mtime and size
    // across a rewrite, never the ctime and inode too.
    return { stamp: `${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}`, mtimeMs: st.mtimeMs, size: st.size };
  } catch {
    return null;
  }
}

/** One attempt: parsed, absent, or unparseable (0 bytes and blank text count as unparseable). */
function readOnce<T>(path: string): { kind: 'ok'; value: T; text: string; stamp: string } | { kind: 'absent' } | { kind: 'bad'; mtimeMs: number; size: number } {
  const before = ledgerStamp(path);
  if (before === null) return { kind: 'absent' };
  let text: string;
  try {
    text = readFileSync(path, 'utf-8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { kind: 'absent' };
    throw err;
  }
  try {
    if (text.trim() === '') throw new Error('empty');
    const value = JSON.parse(text) as T;
    const after = ledgerStamp(path);
    // Renamed over between the stat and the read: our text is one whole file, stamp it as unknown.
    return { kind: 'ok', value, text, stamp: after && after.stamp === before.stamp ? before.stamp : `?${Date.now()}` };
  } catch {
    return { kind: 'bad', mtimeMs: before.mtimeMs, size: before.size };
  }
}

export interface LedgerReadContext {
  /** Hold-or-take the sync lock without waiting; returns a release (no-op when it was already held) or null when busy. */
  takeLock: () => (() => void) | null;
  conflictsDir: string;
}

/**
 * The one read of the sync state and the queue. `lenient`: today's fallback on anything unreadable (status
 * surfaces only). `strict`: see the section comment above.
 */
function readLedgerJson<T>(path: string, mode: 'strict' | 'lenient', fallback: () => T, ctx: LedgerReadContext): LedgerRead<T> {
  let r = readOnce<T>(path);
  if (r.kind === 'ok') return { value: r.value, text: r.text, stamp: r.stamp };
  if (r.kind === 'absent') return { value: fallback(), text: null, stamp: null };
  if (mode === 'lenient') return { value: fallback(), text: null, stamp: null };
  const rel = `state/${basename(path)}`;
  if (Date.now() - r.mtimeMs < LEDGER_TORN_WINDOW_MS) {
    for (let waited = 0; waited < LEDGER_TORN_WAIT_MS; waited += LEDGER_TORN_STEP_MS) {
      ledgerWait(LEDGER_TORN_STEP_MS);
      r = readOnce<T>(path);
      if (r.kind === 'ok') return { value: r.value, text: r.text, stamp: r.stamp };
      if (r.kind === 'absent') return { value: fallback(), text: null, stamp: null };
    }
    throw new TaskBackendError('corrupt_ledger', `${rel} is being written by another dreamcontext; try again shortly.`);
  }
  // Older than the window: nobody is writing it. Move it aside under the sync lock, then start empty.
  const release = ctx.takeLock();
  if (release === null) {
    throw new TaskBackendError('corrupt_ledger', `${rel} is unreadable and another sync holds the lock; try again shortly.`);
  }
  try {
    const again = readOnce<T>(path);
    if (again.kind === 'ok') return { value: again.value, text: again.text, stamp: again.stamp };
    if (again.kind === 'absent') return { value: fallback(), text: null, stamp: null };
    if (Date.now() - again.mtimeMs < LEDGER_TORN_WINDOW_MS) {
      throw new TaskBackendError('corrupt_ledger', `${rel} is being written by another dreamcontext; try again shortly.`);
    }
    // A 0-byte file has no bytes to keep: it reads as empty and is not moved (the next write replaces it).
    if (again.size > 0) moveCorrupt(path, ctx.conflictsDir);
    return { value: fallback(), text: null, stamp: null };
  } finally {
    release();
  }
}

/** Rename an unreadable ledger file to state/.conflicts/.<name>.corrupt-<time> (bytes kept as they are), newest 3 kept. */
function moveCorrupt(path: string, conflictsDir: string): void {
  const name = basename(path);
  ensurePlainDir(conflictsDir);
  const target = join(conflictsDir, `.${name}.corrupt-${Date.now()}`);
  renameSync(path, target);
  try { chmodSync(target, 0o600); } catch { /* best effort */ }
  const prefix = `.${name}.corrupt-`;
  const kept = readdirSync(conflictsDir).filter((f) => f.startsWith(prefix)).sort((a, b) => Number(b.slice(prefix.length)) - Number(a.slice(prefix.length)));
  for (const old of kept.slice(LEDGER_CORRUPT_KEEP)) {
    try { rmSync(join(conflictsDir, old), { force: true }); } catch { /* best effort */ }
  }
}

/** Ledger files moved aside as unreadable (names under state/.conflicts/), newest first: the status line. */
export function movedCorruptLedgers(contextRoot: string): string[] {
  const dir = join(contextRoot, CONFLICTS_DIR_REL);
  try {
    return readdirSync(dir).filter((f) => /^\.\.tasks-[a-z]+\.json\.corrupt-\d+$/.test(f)).sort().reverse();
  } catch {
    return [];
  }
}

function ensurePlainDir(dir: string): void {
  mkdirSync(dir, { recursive: true });
  const st = lstatSync(dir);
  if (!st.isDirectory() || st.isSymbolicLink()) {
    throw new TaskBackendError('corrupt_ledger', `${CONFLICTS_DIR_REL} is not a plain directory; refusing to write the ledger through it.`);
  }
}

/**
 * Strict read for the COMMITTED id-map only (the sync state and the queue have
 * their own strict read above). The committed map is different: a two-machine
 * git conflict on it can leave literal `<<<<<<<` markers in the checked-out
 * bytes, and `JSON.parse` on marker text either throws or — worse — parses far
 * enough to look like a small, "valid" array. Either way, silently returning an
 * empty/partial map here is the exact failure that let a conflict-markered map
 * get clobbered with only-new entries (#204). So this throws instead of falling
 * back — see the `readMap()` doc below for the full contract.
 */
function readMapStrict(path: string): TaskMapEntry[] {
  if (!existsSync(path)) return [];
  const raw = readFileSync(path, 'utf-8');
  if (raw.trim() === '') return [];
  if (splitConflictMarkers(raw) !== null) {
    throw new TaskBackendError(
      'corrupt_ledger',
      `${TASKS_MAP_REL} has unresolved merge conflict markers — run \`dreamcontext tasks dedup\` to heal, or resolve the markers manually.`,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new TaskBackendError('corrupt_ledger', `${TASKS_MAP_REL} is not valid JSON: ${(err as Error).message}`);
  }
  return Array.isArray(parsed) ? (parsed as TaskMapEntry[]) : [];
}

/** Serialized exactly as every ledger file is written. */
function ledgerText(data: unknown): string {
  return JSON.stringify(data, null, 2) + '\n';
}

/**
 * Atomic write of a ledger file (sync state, queue, map): a temp file under state/.conflicts/ opened
 * exclusive and 0600, then renamed over the target, so a reader sees the old file or the new one, never half.
 * Never falls back to an in-place write: a symlinked `.conflicts` or a cross-device rename throws.
 */
function writeJsonText(path: string, text: string, conflictsDir: string): void {
  mkdirSync(dirname(path), { recursive: true });
  ensurePlainDir(conflictsDir);
  const name = basename(path);
  const tmp = join(conflictsDir, `.${name}.${process.pid}.${Math.random().toString(36).slice(2, 10)}.tmp`);
  try {
    writeFileSync(tmp, text, { encoding: 'utf-8', mode: 0o600, flag: 'wx' });
    renameSync(tmp, path);
  } catch (err) {
    try { rmSync(tmp, { force: true }); } catch { /* never written */ }
    throw err;
  }
  sweepLedgerTmp(conflictsDir);
}

/** Crash leftovers: our temp-name pattern, plain files, older than 10 minutes. */
function sweepLedgerTmp(conflictsDir: string): void {
  try {
    const now = Date.now();
    for (const f of readdirSync(conflictsDir)) {
      if (!LEDGER_TMP_RE.test(f)) continue;
      const st = lstatSync(join(conflictsDir, f));
      if (st.isFile() && now - st.mtimeMs >= LEDGER_TMP_SWEEP_MS) rmSync(join(conflictsDir, f), { force: true });
    }
  } catch { /* best effort */ }
}

export function hashContent(content: string): string {
  return createHash('sha256').update(content, 'utf-8').digest('hex');
}

/** Total order used to pick a canonical entry deterministically, independent of side order. */
function entryOrderKey(e: TaskMapEntry): string {
  return `${e.slug}|${JSON.stringify(e)}`;
}

/**
 * Order-independent, LOSSLESS union of two (or more) committed-map sides — the
 * merge primitive behind `mergeTasksMapJson` (git-sync/semantic-merge.ts) and
 * `healConflictedMap` below. Byte-stable regardless of which side is passed
 * first: same input set, same output, always.
 *
 * Three passes:
 *  1. Collapse to ONE entry per `remoteId` (a rename/relabel of the same real
 *     remote task never gets two rows) — the canonical survivor is picked by
 *     `entryOrderKey`, not "whichever side came first".
 *  2. Resolve `slug` collisions across entries that now carry DISTINCT
 *     `remoteId`s — two genuinely different real remote tasks that transiently
 *     share a name-derived slug. Neither is dropped: the walk is ordered by
 *     `dcId` ascending (tiebreak `remoteId`) — the SAME total order
 *     `mergeTaskMd` uses to pick its keeper for the matching `state/<slug>.md`
 *     add/add (git-sync/semantic-merge.ts) — so the map's bare-slug winner and
 *     the file's keeper agree by construction, with no cross-file lookup
 *     needed. The loser(s) are re-slugged to `<slug>-2`, `<slug>-3`, … (first
 *     free), which the next pull's vanished-mirror branch materializes as a
 *     real file rather than a lost mapping. An entry missing `dcId` (only
 *     possible via external corruption — `recordMapping` always writes one)
 *     sorts by `remoteId` alone so the walk stays deterministic.
 *  3. Sort the result by `slug` for a stable committed file.
 */
export function unionTaskMap(sides: TaskMapEntry[][]): TaskMapEntry[] {
  const byRemoteId = new Map<string, TaskMapEntry>();
  for (const side of sides) {
    for (const entry of side) {
      const existing = byRemoteId.get(entry.remoteId);
      if (!existing || entryOrderKey(entry) < entryOrderKey(existing)) {
        byRemoteId.set(entry.remoteId, entry);
      }
    }
  }

  const ordered = [...byRemoteId.values()].sort((a, b) => {
    const ak = a.dcId || '';
    const bk = b.dcId || '';
    if (ak !== bk) return ak.localeCompare(bk);
    return a.remoteId.localeCompare(b.remoteId);
  });

  const used = new Set<string>();
  const resolved: TaskMapEntry[] = [];
  for (const entry of ordered) {
    let slug = entry.slug;
    let n = 1;
    while (used.has(slug)) {
      n += 1;
      slug = `${entry.slug}-${n}`;
    }
    used.add(slug);
    resolved.push(slug === entry.slug ? entry : { ...entry, slug });
  }

  return resolved.sort((a, b) => a.slug.localeCompare(b.slug));
}

/** How old a cached member roster may be before a members read refreshes it (behind its answer). */
export const MEMBERS_LIVE_MS = 5 * 60 * 1000;

/** A member roster refreshed at `last` (null: never) is due for a refresh at `now`. */
export function membersStale(last: number | null, now: number): boolean {
  return last === null || now - last >= MEMBERS_LIVE_MS;
}

/**
 * {@link SyncLedger.peekSyncState}'s parse, by file, while its lstat stamp holds: the one parse of the sync
 * state per stamp in a process. `digest` is the sha1 of what that stamp holds, so a write of the same text is
 * skipped without keeping the text itself (a big vault's ledger is tens of MB). Filled only by a successful
 * parse or our own write, never by a fallback. The dashboard server releases it after its quiet window
 * (memo-clock.ts); a fill stamps the clock, a hit does not, so polling an unchanged ledger never holds it open.
 */
const syncStateMemo = new Map<string, { stamp: string; state: SyncStateFile; digest: string }>();
registerMemo('sync-state', () => { syncStateMemo.clear(); });

const textDigest = (text: string): string => createHash('sha1').update(text).digest('hex');

function rememberSyncState(path: string, stamp: string, state: SyncStateFile, text: string): void {
  syncStateMemo.set(path, { stamp, state, digest: textDigest(text) });
  touchMemo();
}

/** The status view of the sync state: lenient, for surfaces that never write (its own type, never a writer's input). */
export interface SyncStatusView {
  readonly watermark: number | null;
  readonly tasks: Readonly<Record<string, Readonly<TaskSyncEntry>>>;
  readonly listStatuses?: readonly string[];
}

/** Tests: forget the parsed sync states (a fresh process). */
export function resetSyncStateMemo(): void {
  syncStateMemo.clear();
}

export class SyncLedger {
  constructor(private readonly contextRoot: string) {}

  private get mapPath(): string { return join(this.contextRoot, TASKS_MAP_REL); }
  private get syncPath(): string { return join(this.contextRoot, TASKS_SYNC_REL); }
  private get queuePath(): string { return join(this.contextRoot, TASKS_QUEUE_REL); }

  conflictsDir(): string { return join(this.contextRoot, CONFLICTS_DIR_REL); }

  private ledgerCtx(): LedgerReadContext {
    return { conflictsDir: this.conflictsDir(), takeLock: () => this.takeSyncLockNow() };
  }

  /** The sync lock without waiting: ours already → a no-op release; free → taken, released after; another holder → null. */
  private takeSyncLockNow(): (() => void) | null {
    if (this.holdsSyncLock()) return () => {};
    if (!this.acquireSyncLock(Date.now(), 3 * 60 * 1000)) return null;
    return () => this.releaseSyncLock();
  }

  /** The lock file names this instance (its token). */
  private holdsSyncLock(): boolean {
    try {
      const owner = JSON.parse(readFileSync(this.lockPath, 'utf-8')) as { token?: string };
      return owner?.token === this.lockToken;
    } catch {
      return false;
    }
  }

  private writeLedger(path: string, data: unknown): void {
    writeJsonText(path, ledgerText(data), this.conflictsDir());
  }

  /** The strict read of the sync state, through the one-parse-per-stamp memo (shared: never mutate). */
  private syncStateShared(): Readonly<SyncStateFile> {
    const path = this.syncPath;
    const st = ledgerStamp(path);
    if (st === null) {
      syncStateMemo.delete(path);
      return { watermark: null, tasks: {} };
    }
    const hit = syncStateMemo.get(path);
    if (hit && hit.stamp === st.stamp) return hit.state;
    const r = readLedgerJson<SyncStateFile>(path, 'strict', () => ({ watermark: null, tasks: {} }), this.ledgerCtx());
    if (r.text !== null && r.stamp !== null && !r.stamp.startsWith('?')) {
      rememberSyncState(path, r.stamp, r.value, r.text);
    } else {
      syncStateMemo.delete(path);
    }
    return r.value;
  }

  // ── id-map (committed) ──
  /**
   * Read the committed id-map. STRICT: a parse failure or unresolved conflict
   * markers throws `TaskBackendError('corrupt_ledger', …)` rather than
   * silently returning an empty map. A silent `[]` here is exactly what let
   * `recordMapping` (below) rewrite a conflict-markered map as valid JSON
   * containing only new entries, permanently orphaning every canonical
   * mapping (#204). A missing file is NOT corruption — a project mid-first-
   * sync has no map yet — so that case still returns `[]`.
   *
   * PRECONDITION every `.find()`-based lookup below (`remoteIdFor`,
   * `slugForRemoteId`, `entryForDcId`) assumes: no two entries share a `slug`.
   * `readMap` does not enforce this itself — the map can only violate it after
   * external corruption (hand-edit, a double-push race) — `tasks dedup` is the
   * repair path that restores it, via `rewriteMap` (one whole-map write, never
   * a sequence of per-entry writes that could leave the violation half-fixed).
   */
  readMap(): TaskMapEntry[] {
    return readMapStrict(this.mapPath);
  }

  remoteIdFor(slug: string): string | null {
    return this.readMap().find((e) => e.slug === slug)?.remoteId ?? null;
  }

  slugForRemoteId(remoteId: string): string | null {
    return this.readMap().find((e) => e.remoteId === remoteId)?.slug ?? null;
  }

  /**
   * Look up a mapping by the STABLE dcId (the task's `id:` frontmatter), not the
   * name-derived slug. This is the rename-safe join key: a task's slug changes
   * when it is renamed, but its dcId never does — so reconciliation must key on
   * dcId to avoid re-creating a renamed task as a duplicate remote task (#77).
   */
  entryForDcId(dcId: string): TaskMapEntry | null {
    if (!dcId) return null;
    return this.readMap().find((e) => e.dcId === dcId) ?? null;
  }

  recordMapping(entry: TaskMapEntry): void {
    const map = this.readMap().filter((e) => e.slug !== entry.slug);
    map.push(entry);
    map.sort((a, b) => a.slug.localeCompare(b.slug));
    this.writeLedger(this.mapPath, map);
  }

  removeMapping(slug: string): void {
    this.writeLedger(this.mapPath, this.readMap().filter((e) => e.slug !== slug));
  }

  /**
   * Re-key every ledger record for a RENAMED task from `oldSlug` to `newSlug`,
   * preserving its stable identity (dcId / backend / remoteId), its sync state
   * (base snapshot, watermark, localHash — so the rename pushes as an UPDATE and
   * the 3-way merge keeps its base), and any queued write-ahead ops. This is the
   * surgery that lets a rename update the SAME remote task instead of duplicating
   * it (#77). No-op when the slug is unchanged or nothing is mapped under it.
   */
  migrateSlug(oldSlug: string, newSlug: string): void {
    if (!oldSlug || !newSlug || oldSlug === newSlug) return;

    // Committed id-map: move the entry (keep dcId/backend/remoteId), drop any
    // stale record sitting on the target slug so we never leave a duplicate.
    const map = this.readMap();
    const entry = map.find((e) => e.slug === oldSlug);
    if (entry) {
      const next = map.filter((e) => e.slug !== oldSlug && e.slug !== newSlug);
      next.push({ ...entry, slug: newSlug });
      next.sort((a, b) => a.slug.localeCompare(b.slug));
      this.writeLedger(this.mapPath, next);
    }

    // Sync state: the renamed task's history (base snapshot/watermark/hash) is
    // authoritative — carry it onto the new slug and drop the old key.
    const state = this.readSyncState();
    if (state.tasks[oldSlug]) {
      state.tasks[newSlug] = state.tasks[oldSlug];
      delete state.tasks[oldSlug];
      this.writeSyncState(state);
    }

    // Write-ahead queue: re-key any pending ops so they replay under the new slug.
    const queue = this.readQueue();
    if (queue.some((q) => q.slug === oldSlug)) {
      this.writeLedger(this.queuePath, queue.map((q) => (q.slug === oldSlug ? { ...q, slug: newSlug } : q)));
    }
  }

  /**
   * If the committed map carries git conflict markers, parse both
   * reconstructed sides (tolerantly — a side that fails to parse contributes
   * nothing rather than aborting the heal) and rewrite marker-free JSON: the
   * lossless union of both sides, never a clobber. Returns `true` iff it
   * healed; `false` when the file is absent or already marker-free (no-op).
   * LOCAL ONLY — never touches the remote.
   */
  healConflictedMap(): boolean {
    if (!existsSync(this.mapPath)) return false;
    const raw = readFileSync(this.mapPath, 'utf-8');
    const split = splitConflictMarkers(raw);
    if (split === null) return false;
    const parseSide = (s: string): TaskMapEntry[] => {
      try {
        const parsed = JSON.parse(s || '[]');
        return Array.isArray(parsed) ? (parsed as TaskMapEntry[]) : [];
      } catch {
        return [];
      }
    };
    this.rewriteMap(unionTaskMap([parseSide(split.ours), parseSide(split.theirs)]));
    return true;
  }

  /**
   * Replace the ENTIRE committed map in ONE write, sorted by slug. The
   * loss-safe primitive for multi-entry repairs (e.g. `tasks dedup`'s
   * dcId↔remoteId cross-wiring fix): callers compute the fully-repaired array
   * in memory and hand it over in one call, so no intermediate write can
   * clobber a sibling entry the way incremental `recordMapping`/`migrateSlug`
   * calls could (each filters by ONE slug and would dangle or delete another
   * entry mid-sequence for a multi-entry repair). "Atomic" here means one
   * whole-array write — not crash-atomic (no fsync/rename); same durability
   * semantics as the existing `writeJson`.
   */
  rewriteMap(entries: TaskMapEntry[]): void {
    this.writeLedger(this.mapPath, [...entries].sort((a, b) => a.slug.localeCompare(b.slug)));
  }

  removeTaskSync(slug: string): void {
    const cur = this.syncStateShared();
    if (!(slug in cur.tasks)) return; // nothing to remove: no write
    const tasks = { ...cur.tasks };
    delete tasks[slug];
    this.writeSyncStateShared({ ...cur, tasks });
  }

  /** Remote ids with a delete op awaiting replay (pull must not resurrect them). Strict: an unreadable queue throws, never "none". */
  pendingDeleteRemoteIds(): Set<string> {
    return new Set(
      this.readQueue()
        .filter((q) => q.kind === 'delete' && q.remoteId)
        .map((q) => q.remoteId!),
    );
  }

  // ── sync state (gitignored) ──
  /** A private deep copy of the sync state, to edit and hand to {@link writeSyncState}. Strict read. */
  readSyncState(): SyncStateFile {
    return structuredClone(this.syncStateShared()) as SyncStateFile;
  }

  /**
   * The sync state for a READ that never writes it back, parsed once per file stamp. The file
   * carries every task's merge base (15 MB on a 948-task brain), and the questions asked on
   * every app open (the member cache, a throttle) parsed it whole each time.
   * The object is shared: callers must not mutate it ({@link readSyncState} is the copy to edit).
   * Strict, like every read a write may follow: an unreadable file throws `corrupt_ledger`.
   */
  peekSyncState(): Readonly<SyncStateFile> {
    return this.syncStateShared();
  }

  /**
   * The LENIENT status view: an unreadable file reads as today's empty ledger, nothing is moved, no lock is
   * taken. Only for surfaces that never write (`getTaskSyncStatus`, doctor); its type is not a writer's input.
   */
  peekSyncStatus(): SyncStatusView {
    const path = this.syncPath;
    const st = ledgerStamp(path);
    const hit = st ? syncStateMemo.get(path) : undefined;
    if (st && hit && hit.stamp === st.stamp) return hit.state;
    const r = readLedgerJson<SyncStateFile>(path, 'lenient', () => ({ watermark: null, tasks: {} }), this.ledgerCtx());
    if (r.text !== null && r.stamp !== null && !r.stamp.startsWith('?')) rememberSyncState(path, r.stamp, r.value, r.text);
    return r.value;
  }

  /** Lenient queue for the status surfaces (an unreadable queue reads as empty, as before; never written back). */
  peekQueue(): readonly Readonly<QueueOp>[] {
    const r = readLedgerJson<QueueOp[]>(this.queuePath, 'lenient', () => [], this.ledgerCtx());
    return Array.isArray(r.value) ? r.value : [];
  }

  /** {@link peekQueue}'s length. */
  peekQueueLength(): number {
    return this.peekQueue().length;
  }

  writeSyncState(state: SyncStateFile): void {
    this.writeSyncStateShared(structuredClone(state));
  }

  /**
   * Write `state` unless it serializes to exactly what this process last read or wrote at the current stamp
   * (no change, no write). `state` is kept as the memo: the caller must not touch it afterwards.
   */
  private writeSyncStateShared(state: SyncStateFile): void {
    const path = this.syncPath;
    const text = ledgerText(state);
    const st = ledgerStamp(path);
    const hit = syncStateMemo.get(path);
    if (st && hit && hit.stamp === st.stamp && hit.digest === textDigest(text)) return;
    syncStateMemo.delete(path);
    writeJsonText(path, text, this.conflictsDir());
    const after = ledgerStamp(path);
    if (after) rememberSyncState(path, after.stamp, state, text);
  }

  /** One task's entry, a private copy. Every call in a pull loop shares the one parse of the file. */
  taskSync(slug: string): TaskSyncEntry | null {
    const e = this.syncStateShared().tasks[slug];
    return e === undefined ? null : structuredClone(e) as TaskSyncEntry;
  }

  updateTaskSync(slug: string, patch: Partial<TaskSyncEntry>): void {
    const cur = this.syncStateShared();
    const existing: TaskSyncEntry = cur.tasks[slug] ?? { last_synced_at: 0 };
    // A shallow copy: entries not touched stay shared with the memo, which nobody mutates.
    const next: SyncStateFile = { ...cur, tasks: { ...cur.tasks, [slug]: structuredClone({ ...existing, ...patch }) } };
    this.writeSyncStateShared(next);
  }

  readMembers(): Record<string, CachedMember> {
    return { ...(this.peekSyncState().members ?? {}) };
  }

  /**
   * Bind the derived caches to the remote container they describe, dropping them
   * when the target has moved. `listStatuses`/`members`/`customFields` are only
   * meaningful for ONE container, but nothing recorded which — so repointing the
   * target left a cache describing the OLD container, and every status push mapped
   * against a status set the new one does not have, silently falling back to its
   * first open status (#184).
   *
   * The backend passes an opaque key identifying its current target; only it knows
   * what addresses a container. Checking provenance here, at READ time, covers
   * every way the target can move — the migrate/keep CLI paths, the dashboard's
   * config PATCH, or a hand-edited config — rather than trusting each writer to
   * remember to invalidate. One of those writers already did (by dropping the
   * whole ledger via `reset()`), which is exactly why the bug hid for so long:
   * the path everyone tested was the one path that happened to be safe.
   *
   * The pull watermark goes too. It timestamps the OLD container's update axis,
   * so carrying it over silently skips anything in the new container untouched
   * since — invisible scope-loss rather than a visible error. Dropping it costs
   * one full pull, which is what a fresh ledger already does.
   *
   * Returns the previous container when this is a genuine switch, so the caller
   * can surface it. A first-ever stamp is not a switch (`from: null`).
   */
  adoptContainer(container: string): { switched: boolean; from: string | null } {
    const state = this.readSyncState();
    const from = state.container ?? null;
    if (from === container) return { switched: false, from };

    // A first-ever stamp is an ADOPTION, not a switch: an unstamped ledger is
    // simply one written before this field existed, and its caches almost
    // certainly describe the container we are about to record. Invalidating here
    // would make every existing project pay a full re-pull on upgrade to fix a
    // problem it does not have — and the hourly meta refresh re-validates the
    // caches on its own anyway. Only a CHANGE of container proves staleness.
    if (from !== null) {
      delete state.listStatuses;
      delete state.customFields;
      delete state.members;
      delete state.lastMetaRefreshAt;
      delete state.lastLabelProvisionAt;
      delete state.labelProvisionStatusSet;
      state.watermark = null;
      // The committed id-map still binds every local slug to the OLD container's
      // remote ids, none of which exist in the new one — so the deletion sweep
      // would read the switch as a mass remote deletion. Mark the remap intent so
      // the sweep keeps those mirrors (and re-creates them in the new container)
      // instead. Persisted, so a switch sync that dies before reconciling can't
      // leave a later sync deleting the still-stale map.
      state.pendingContainerRemap = true;
    }
    state.container = container;
    this.writeSyncState(state);
    return { switched: from !== null, from };
  }

  /** True while a target switch still needs its stale mappings reconciled. */
  pendingContainerRemap(): boolean {
    return this.syncStateShared().pendingContainerRemap === true;
  }

  /** Clear the remap intent after an authoritative reconciliation pass. */
  clearPendingContainerRemap(): void {
    const state = this.readSyncState();
    if (state.pendingContainerRemap === undefined) return;
    delete state.pendingContainerRemap;
    this.writeSyncState(state);
  }

  /**
   * Drop the pull watermark so the next sync re-reads the container in full.
   * Returns true only when it actually changed something.
   *
   * This is the #185 SELF-HEAL. A ledger written before that fix can carry a
   * watermark that our own PUSH advanced — past a collaborator's older, unpulled
   * change. That change is then excluded from every future delta pull, forever
   * and silently. Fixing the push stops NEW poisoning but cannot un-hide what is
   * already hidden: the watermark on disk still says "I have everything up to T"
   * when we never did. Only a full re-read can recover it, so upgrading has to
   * clear it once.
   *
   * Cheap and safe: the echo gate makes the re-read a no-op for everything
   * already current, and a null watermark is exactly the state a fresh ledger
   * starts in.
   */
  resetPullWatermark(): boolean {
    const state = this.readSyncState();
    if (state.watermark === null || state.watermark === undefined) return false;
    state.watermark = null;
    this.writeSyncState(state);
    return true;
  }

  readListStatuses(): string[] {
    return [...(this.syncStateShared().listStatuses ?? [])];
  }

  readCustomFields<T = Record<string, unknown>>(): T[] {
    return structuredClone(this.syncStateShared().customFields ?? []) as T[];
  }

  writeCustomFields(fields: Array<Record<string, unknown>>): void {
    const state = this.readSyncState();
    state.customFields = fields;
    this.writeSyncState(state);
  }

  writeListStatuses(statuses: string[]): void {
    const state = this.readSyncState();
    state.listStatuses = statuses;
    this.writeSyncState(state);
  }

  writeMembers(members: Record<string, CachedMember>): void {
    const state = this.readSyncState();
    state.members = members;
    this.writeSyncState(state);
  }

  readThrottle(key: 'lastMetaRefreshAt' | 'lastReconcileAt' | 'lastLabelProvisionAt' | 'labelProvisionStatusSet' | 'subIssuesUnavailableAt'): number | null {
    return this.peekSyncState()[key] ?? null;
  }

  writeThrottle(key: 'lastMetaRefreshAt' | 'lastReconcileAt' | 'lastLabelProvisionAt' | 'labelProvisionStatusSet' | 'subIssuesUnavailableAt', at: number): void {
    const state = this.readSyncState();
    state[key] = at;
    this.writeSyncState(state);
  }

  // ── Image-asset bridge (GitHub task images) ──
  readAssets(): AssetBridgeEntry[] {
    return structuredClone(this.syncStateShared().assets ?? []);
  }

  /** Bridge entry for a local image destination as authored in a body. */
  assetForLocalUrl(localUrl: string): AssetBridgeEntry | null {
    return this.readAssets().find((a) => a.localUrl === localUrl) ?? null;
  }

  /** Bridge entry for already-uploaded bytes (content hash) — the upload-dedup key. */
  assetForContentSha(contentSha: string): AssetBridgeEntry | null {
    return this.readAssets().find((a) => a.contentSha === contentSha) ?? null;
  }

  /** Canonical local destination for a hosted asset URL — pull's reverse map. */
  localUrlForRemoteUrl(remoteUrl: string): string | null {
    return this.readAssets().find((a) => a.remoteUrl === remoteUrl)?.localUrl ?? null;
  }

  /** Upsert a bridge entry, keyed by the authored local destination. */
  recordAsset(entry: AssetBridgeEntry): void {
    const state = this.readSyncState();
    const assets = (state.assets ?? []).filter((a) => a.localUrl !== entry.localUrl);
    assets.push(entry);
    assets.sort((a, b) => a.localUrl.localeCompare(b.localUrl));
    state.assets = assets;
    this.writeSyncState(state);
  }

  assetsBranchReady(): boolean {
    return this.syncStateShared().assetsBranchReady === true;
  }

  markAssetsBranchReady(): void {
    const state = this.readSyncState();
    state.assetsBranchReady = true;
    this.writeSyncState(state);
  }

  // ── pull-batch guards (in-memory, one sync run) ──────────────────────────
  /**
   * Oldest remote timestamp this pull run did NOT ingest (a task that threw, or
   * one left unprocessed by an aborted run). The watermark may never reach it —
   * see {@link noteUnapplied}.
   */
  private unappliedFloor: number | null = null;
  /** Backup dir for mirrors this pull run is about to overwrite (lazy). */
  private prePullDir: string | null = null;
  /** Wall-clock stamp for {@link prePullDir}, set at batch start. */
  private prePullStamp: number | null = null;

  /**
   * Start a pull batch: clear the per-run guards. Called once per pull, before
   * any remote item is applied.
   */
  beginPullBatch(nowMs: number): void {
    this.unappliedFloor = null;
    this.prePullDir = null;
    this.prePullStamp = nowMs;
  }

  /**
   * POISON-PILL GUARD — record that the remote item at `serverTimeMs` was NOT
   * ingested this run, so the watermark must stay strictly below it.
   *
   * The pull applies items in whatever order the remote listed them, and the
   * watermark advances per APPLIED item. Without this, one task that throws
   * (an over-limit body, a transient 5xx on its comments, a corrupt mirror) is
   * dropped from the pull FOREVER as soon as any LATER item in the same
   * unsorted batch succeeds with a newer timestamp: the watermark jumps past
   * the failed task's `updated_at`, so the next delta pull never asks for it
   * again. Same silent-exclusion family as the #185 watermark bugs, and just as
   * invisible — the pull reports success, the task simply stops arriving.
   *
   * The floor is in-memory and per-run: a failure is transient by assumption,
   * so the next sync starts clean and re-fetches from the capped watermark.
   */
  noteUnapplied(serverTimeMs: number | null): void {
    if (serverTimeMs === null) return;
    if (this.unappliedFloor === null || serverTimeMs < this.unappliedFloor) {
      this.unappliedFloor = serverTimeMs;
    }
  }

  /**
   * Lower an already-persisted watermark back below the oldest unapplied item.
   * Needed because the failure can be discovered AFTER a later item already
   * advanced the watermark past it (the batch is not sorted by time). Called
   * once at the end of the pull; a no-op when everything applied.
   */
  enforceUnappliedFloor(): void {
    if (this.unappliedFloor === null) return;
    const state = this.readSyncState();
    if (state.watermark === null) return;
    const cap = this.unappliedFloor - 1;
    if (state.watermark <= cap) return;
    state.watermark = cap;
    this.writeSyncState(state);
  }

  /** Advance the global pull watermark (server time, monotonic, floor-capped). */
  advanceWatermark(serverTimeMs: number | null): void {
    if (serverTimeMs === null) return;
    // Never step onto or past an item this run failed to apply (see noteUnapplied).
    const capped = this.unappliedFloor === null
      ? serverTimeMs
      : Math.min(serverTimeMs, this.unappliedFloor - 1);
    const state = this.readSyncState();
    if (state.watermark === null || capped > state.watermark) {
      state.watermark = capped;
      this.writeSyncState(state);
    }
  }

  /**
   * PRE-PULL BACKUP — keep the bytes a pull is about to overwrite or delete.
   *
   * `state/*.md` is gitignored, so a mirror the pull rewrites has no history to
   * restore from: whatever the merge dropped is gone. `hard-refresh` already
   * backs its mirrors up before rebuilding them; an ordinary pull did not, even
   * though it rewrites the same files. This closes that asymmetry — one dir per
   * pull run (`state/.pre-pull-<stamp>/`), written only for mirrors the pull
   * actually changes, pruned to the newest {@link SyncLedger.PRE_PULL_KEEP} runs.
   *
   * Best-effort by contract: a backup failure must never fail a sync.
   */
  backupMirror(slug: string, raw: string): string | null {
    try {
      if (this.prePullDir === null) {
        const stamp = new Date(this.prePullStamp ?? Date.now())
          .toISOString().slice(0, 19).replace(/[:T]/g, '-');
        let dir = join(this.contextRoot, 'state', `${PRE_PULL_DIR_PREFIX}${stamp}`);
        for (let n = 2; existsSync(dir); n++) {
          dir = join(this.contextRoot, 'state', `${PRE_PULL_DIR_PREFIX}${stamp}-${n}`);
        }
        mkdirSync(dir, { recursive: true });
        this.prePullDir = dir;
        this.prunePrePullBackups();
        try {
          ensureGitignoreEntries(dirname(this.contextRoot), ['_dream_context/state/.pre-pull-*/'], {
            comment: 'dreamcontext pre-pull task mirror backups',
          });
        } catch { /* not a git project — nothing to ignore */ }
      }
      const path = join(this.prePullDir, `${slug}.md`);
      if (existsSync(path)) return path; // first write of this run wins (the pre-pull state)
      writeFileSync(path, raw, 'utf-8');
      return path;
    } catch {
      return null; // a backup must never break a sync
    }
  }

  /** Where this run's overwritten mirrors were kept (null when nothing was). */
  prePullBackupDir(): string | null {
    return this.prePullDir;
  }

  /** How many pull backup dirs are kept before the oldest are pruned. */
  static readonly PRE_PULL_KEEP = 5;

  /** Drop all but the newest PRE_PULL_KEEP backup dirs (name-sorted = time-sorted). */
  private prunePrePullBackups(): void {
    const stateDir = join(this.contextRoot, 'state');
    if (!existsSync(stateDir)) return;
    const dirs = readdirSync(stateDir)
      .filter((n) => n.startsWith(PRE_PULL_DIR_PREFIX))
      .sort();
    for (const name of dirs.slice(0, Math.max(0, dirs.length - SyncLedger.PRE_PULL_KEEP))) {
      try {
        rmSync(join(stateDir, name), { recursive: true, force: true });
      } catch { /* best effort */ }
    }
  }

  // ── write-ahead queue (gitignored) ──
  /** The write-ahead queue. Strict: an unreadable queue throws `corrupt_ledger` (a torn read must never drop a pending delete or push). */
  readQueue(): QueueOp[] {
    const r = readLedgerJson<QueueOp[]>(this.queuePath, 'strict', () => [], this.ledgerCtx());
    if (!Array.isArray(r.value)) throw new TaskBackendError('corrupt_ledger', `${TASKS_QUEUE_REL} is not a list.`);
    return r.value;
  }

  enqueue(op: QueueOp): void {
    const queue = this.readQueue();
    // Idempotent by id; and one pending op per (kind, slug) is enough — the
    // push engine syncs whole tasks, not individual edits.
    if (queue.some((q) => q.id === op.id)) return;
    if (queue.some((q) => q.kind === op.kind && q.slug === op.slug)) return;
    queue.push(op);
    this.writeLedger(this.queuePath, queue);
  }

  /** Remove every op for `slug` enqueued at or before `upToTs`. */
  dequeueFor(slug: string, upToTs: number): void {
    const all = this.readQueue();
    const queue = all.filter((q) => !(q.slug === slug && q.ts <= upToTs));
    if (queue.length === all.length && existsSync(this.queuePath)) return; // nothing to drop: no write
    this.writeLedger(this.queuePath, queue);
  }

  /**
   * Drop a slug's create/push ops whose task file is gone: they can never replay, and kept
   * they hold the queue's "waiting since" date forever. Delete ops stay: they carry the
   * remoteId and close the remote item on their own.
   */
  dropWritesForMissing(slug: string): void {
    const all = this.readQueue();
    const queue = all.filter((q) => !(q.slug === slug && q.kind !== 'delete'));
    if (queue.length === all.length) return;
    this.writeLedger(this.queuePath, queue);
  }

  /**
   * Reset the ledger for a LIST MIGRATION: back up the committed id-map,
   * then drop map + sync state + queue so the next sync recreates every
   * local task in the new container. Mirror files are untouched.
   */
  reset(): { backupPath: string | null } {
    let backupPath: string | null = null;
    if (existsSync(this.mapPath)) {
      backupPath = this.mapPath.replace(/\.json$/, `.backup-${Date.now()}.json`);
      writeFileSync(backupPath, readFileSync(this.mapPath));
      rmSync(this.mapPath);
    }
    if (existsSync(this.syncPath)) rmSync(this.syncPath);
    if (existsSync(this.queuePath)) rmSync(this.queuePath);
    return { backupPath };
  }

  private get lockPath(): string { return join(this.contextRoot, TASKS_LOCK_REL); }

  /**
   * This engine's lock identity. A pid is not enough: in tests two "engines"
   * share one pid, and after a stale-break + pid reuse a pid check could lie.
   * The token makes ownership checks (touch/release) exact.
   */
  private readonly lockToken: string = `${process.pid.toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

  /**
   * SYNC LOCK — at most one sync engine per project at a time. Sync fires
   * from several places (manual CLI, git hooks, post-sleep, the dashboard
   * button); the ledger files are read-modify-write JSON, so two concurrent
   * engines could lose updates, double-replay queue ops, or duplicate
   * remote creates. The lock file is created atomically (`wx`); a crashed
   * process can't wedge things — locks older than `staleMs` are broken
   * (JSON timestamp first, file mtime as the fallback for garbage content).
   */
  acquireSyncLock(nowMs: number, staleMs: number): boolean {
    mkdirSync(dirname(this.lockPath), { recursive: true });
    const tryCreate = (): boolean => {
      try {
        writeFileSync(this.lockPath, JSON.stringify({ pid: process.pid, at: nowMs, token: this.lockToken }) + '\n', { flag: 'wx' });
        return true;
      } catch {
        return false;
      }
    };
    if (tryCreate()) return true;

    // Lock exists — held, or left behind by a dead process?
    let heldSince: number | null = null;
    try {
      const info = JSON.parse(readFileSync(this.lockPath, 'utf-8'));
      if (typeof info.at === 'number') heldSince = info.at;
    } catch { /* unreadable → fall back to mtime below */ }
    if (heldSince === null) {
      try {
        heldSince = statSync(this.lockPath).mtimeMs;
      } catch {
        return tryCreate(); // vanished between checks — race resolved by wx
      }
    }
    if (nowMs - heldSince <= staleMs) return false; // genuinely held

    // Stale: break it, then re-race atomically.
    try { rmSync(this.lockPath, { force: true }); } catch { /* best-effort */ }
    return tryCreate();
  }

  /**
   * Refresh the held lock's timestamp — the long-sync heartbeat. A bulk first
   * sync of hundreds of tasks runs far past the staleness window; without a
   * heartbeat, any concurrent trigger (git hook, dashboard button) would judge
   * the lock stale mid-run, break it, and a second engine would re-create every
   * still-unmapped task as a remote duplicate.
   *
   * Returns false when OWNERSHIP WAS LOST: if this engine stalled past
   * LOCK_STALE_MS (laptop sleep, GC pause), a rival legitimately broke the
   * stale lock and now holds it — stomping the rival's lock here would put two
   * engines on one ledger, the exact corruption the lock exists to prevent.
   * The caller must abort its loop on false.
   */
  touchSyncLock(nowMs: number): boolean {
    try {
      let owner: { token?: string } | null = null;
      try {
        owner = JSON.parse(readFileSync(this.lockPath, 'utf-8')) as { token?: string };
      } catch { owner = null; /* missing/corrupt — nobody provably holds it */ }
      if (owner?.token !== undefined && owner.token !== this.lockToken) return false;
      writeFileSync(this.lockPath, JSON.stringify({ pid: process.pid, at: nowMs, token: this.lockToken }) + '\n');
      return true;
    } catch {
      return true; // fs hiccup — keep going; worst case is the pre-heartbeat behavior
    }
  }

  releaseSyncLock(): void {
    // Only delete OUR lock: after a stale-break, deleting the rival's fresh
    // lock would invite a third engine in.
    try {
      const owner = JSON.parse(readFileSync(this.lockPath, 'utf-8')) as { token?: string };
      if (owner?.token !== undefined && owner.token !== this.lockToken) return;
    } catch { /* missing/corrupt — fall through and clear it */ }
    try { rmSync(this.lockPath, { force: true }); } catch { /* already gone */ }
  }

  queuedSlugs(): string[] {
    return [...new Set(this.readQueue().map((q) => q.slug))];
  }
}

/**
 * Heal RENAMED tasks in the ledger before a sync runs (#77). Provider-agnostic:
 * it speaks only ledger + the `{slug, dcId}` of the live task files, so it works
 * identically for every remote backend and never touches wire shapes.
 *
 * A rename changes a task's name-derived slug but never its stable dcId. Without
 * this pass, the map still points the remote task at the OLD slug, so push would
 * re-create it as a duplicate and pull's "vanished mirror" branch could resurrect
 * the old file. Here we detect a map entry whose slug no longer has a file but
 * whose dcId matches a live file under a new slug, and migrate the entry in place.
 *
 * Non-destructive and idempotent: a stale slug whose dcId has no live file is left
 * alone (that is a deletion, reconciled elsewhere), and a rename whose target slug
 * is ALREADY mapped is skipped (never clobber an existing mapping — that residue is
 * an old duplicate for manual/`--reconcile` cleanup, not something to auto-merge).
 *
 * @returns the `{ from, to }` slug migrations applied (for logging / reporting).
 */
export function reconcileRenamedTasks(
  ledger: SyncLedger,
  liveTasks: Array<{ slug: string; dcId: string }>,
): Array<{ from: string; to: string }> {
  const map = ledger.readMap();
  if (map.length === 0) return [];

  const liveSlugs = new Set(liveTasks.map((t) => t.slug));
  const liveByDcId = new Map<string, string>();
  for (const t of liveTasks) {
    if (t.dcId && !liveByDcId.has(t.dcId)) liveByDcId.set(t.dcId, t.slug);
  }
  const mapSlugs = new Set(map.map((e) => e.slug));

  const migrations: Array<{ from: string; to: string }> = [];
  for (const entry of map) {
    if (liveSlugs.has(entry.slug)) continue; // slug still has a file — valid
    const newSlug = liveByDcId.get(entry.dcId);
    if (!newSlug || newSlug === entry.slug) continue; // no rename (deletion, etc.)
    if (mapSlugs.has(newSlug)) continue; // target already mapped — don't clobber
    ledger.migrateSlug(entry.slug, newSlug);
    mapSlugs.delete(entry.slug);
    mapSlugs.add(newSlug);
    migrations.push({ from: entry.slug, to: newSlug });
  }
  return migrations;
}

/** The `{ slug, dcId, name }` a pull-side match needs from a live local task file. */
export interface LocalTaskDescriptor {
  slug: string;
  dcId: string;
  name: string;
}

/** The `{ remoteId, name }` a pull-side match needs from the incoming remote task. */
export interface RemoteMatchInput {
  remoteId: string;
  name: string;
}

/**
 * Re-link an incoming remote task to an existing local mirror when the
 * committed map lost the entry (e.g. after a team-merge conflict on
 * `.tasks-map.json`) — the pull-side fallback that stops a missing mapping
 * from minting a fresh `-N` duplicate mirror (#204). Matches by fold-ascii
 * exact name equality against tasks NOT already claimed by a DIFFERENT
 * `remoteId` in the map — a local task whose name genuinely collides with a
 * different remote task must still fall through to the caller's normal `-N`
 * creation, never be silently re-linked to the wrong remote id. Deterministic
 * on ties: the lexicographically-smallest candidate slug.
 */
export function matchLocalTaskForRemote(
  ledger: SyncLedger,
  liveTasks: LocalTaskDescriptor[],
  remote: RemoteMatchInput,
): LocalTaskDescriptor | null {
  const claimed = new Set(
    ledger.readMap()
      .filter((e) => e.remoteId !== remote.remoteId)
      .map((e) => e.slug),
  );
  const target = foldAscii(remote.name);
  const candidates = liveTasks
    .filter((t) => foldAscii(t.name) === target && !claimed.has(t.slug))
    .sort((a, b) => a.slug.localeCompare(b.slug));
  return candidates[0] ?? null;
}
