/**
 * transcript-locate — shared resolver for finding a session's transcript on
 * disk under either layout Claude Code has used:
 *
 *   - FLAT (verified 2026-07-18, current): `<projectDir>/<sessionId>.jsonl`
 *   - DIR  (verified 2026-07-18, exists alongside flat TODAY but contains only
 *     `subagents/` + `tool-results/` — no main transcript inside — a future
 *     layout change could start writing the main jsonl there instead)
 *
 * Flat is always probed FIRST. The dir layout is a graceful fallback: when a
 * session dir exists but holds no recognizable main transcript, callers get
 * `{ mainPath: null, sessionDir: <dir>, layout: 'dir' }` instead of a silent
 * zero — the caller can still harvest `subagents/` even with no main file.
 * Never throws; every fs call is guarded.
 */

import { execFileSync } from 'node:child_process';
import { closeSync, existsSync, openSync, readdirSync, readSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, sep } from 'node:path';
import { resolveAgentSession } from './agent-session-map.js';
import { claudeHistory } from './agent-runtime/adapters/claude/history.js';
import { geminiHistory } from './agent-runtime/adapters/gemini/history.js';
import type { HistoryApi } from './agent-runtime/contract.js';
import { listVaults } from './vaults.js';
import { canonicalPath } from './paths.js';
import { settledMtime } from './file-identity.js';
import { realPath } from './real-path.js';

export interface TranscriptLocation {
  mainPath: string | null;
  sessionDir: string | null;
  layout: 'flat' | 'dir' | 'none';
}

/**
 * Candidate main-jsonl filenames probed INSIDE a session dir, in order.
 * `<sessionId>.jsonl` is a template substituted with the resolved session id;
 * the other two are fixed names probed as-is.
 */
export const DIR_LAYOUT_MAIN_CANDIDATES: readonly string[] = [
  '<sessionId>.jsonl',
  'transcript.jsonl',
  'main.jsonl',
];

const SESSION_ID_TEMPLATE = '<sessionId>.jsonl';

function candidateFilename(template: string, sessionId: string | null): string | null {
  if (template === SESSION_ID_TEMPLATE) {
    return sessionId ? `${sessionId}.jsonl` : null;
  }
  return template;
}

function defaultExists(p: string): boolean {
  try {
    return existsSync(p);
  } catch {
    return false;
  }
}

function defaultIsDir(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function probeSessionDir(
  dirPath: string,
  existsImpl: (p: string) => boolean,
  isDirImpl: (p: string) => boolean,
): string | null {
  return existsImpl(dirPath) && isDirImpl(dirPath) ? dirPath : null;
}

function sessionIdFromFlatBasename(p: string): string {
  const b = basename(p);
  return b.endsWith('.jsonl') ? b.slice(0, -'.jsonl'.length) : b;
}

/**
 * Resolve a session's transcript location. Probes FLAT first (recorded path,
 * then the re-derived `<projectDir>/<sessionId>.jsonl` in case the recorded
 * path is stale), then falls back to the DIR layout. Returns
 * `{ null, null, 'none' }` when nothing can be resolved. Never throws.
 */
export function resolveTranscript(
  recordedPath: string | null,
  opts: {
    sessionId?: string;
    existsImpl?: (p: string) => boolean;
    isDirImpl?: (p: string) => boolean;
  } = {},
): TranscriptLocation {
  const existsImpl = opts.existsImpl ?? defaultExists;
  const isDirImpl = opts.isDirImpl ?? defaultIsDir;

  let projectDir: string | null = null;
  let sessionId: string | null = opts.sessionId ?? null;

  if (recordedPath) {
    projectDir = dirname(recordedPath);
    if (!sessionId) sessionId = sessionIdFromFlatBasename(recordedPath);
  }

  // FLAT #1: the recorded path itself, exactly as given.
  if (recordedPath && existsImpl(recordedPath) && !isDirImpl(recordedPath)) {
    const sessionDir = projectDir && sessionId
      ? probeSessionDir(join(projectDir, sessionId), existsImpl, isDirImpl)
      : null;
    return { mainPath: recordedPath, sessionDir, layout: 'flat' };
  }

  // FLAT #2: re-derive `<projectDir>/<sessionId>.jsonl` — covers a stale
  // recordedPath (e.g. an explicit sessionId override) whose derived flat
  // file still exists even though recordedPath itself does not.
  if (projectDir && sessionId) {
    const flatPath = join(projectDir, `${sessionId}.jsonl`);
    if (flatPath !== recordedPath && existsImpl(flatPath) && !isDirImpl(flatPath)) {
      const sessionDir = probeSessionDir(join(projectDir, sessionId), existsImpl, isDirImpl);
      return { mainPath: flatPath, sessionDir, layout: 'flat' };
    }
  }

  // DIR fallback.
  if (projectDir && sessionId) {
    const dirPath = join(projectDir, sessionId);
    if (existsImpl(dirPath) && isDirImpl(dirPath)) {
      for (const template of DIR_LAYOUT_MAIN_CANDIDATES) {
        const filename = candidateFilename(template, sessionId);
        if (!filename) continue;
        const candidate = join(dirPath, filename);
        if (existsImpl(candidate) && !isDirImpl(candidate)) {
          return { mainPath: candidate, sessionDir: dirPath, layout: 'dir' };
        }
      }
      return { mainPath: null, sessionDir: dirPath, layout: 'dir' };
    }
  }

  return { mainPath: null, sessionDir: null, layout: 'none' };
}

/**
 * Find a session's transcript knowing ONLY its id — no recorded path, no cwd.
 *
 * Claude Code files transcripts under `~/.claude/projects/<cwd-slug>/`, and the
 * slug encoding is an implementation detail of a different program. Since the
 * session id is a uuid and therefore globally unique, scanning the project dirs
 * for `<id>.jsonl` gets the answer without reproducing that encoding, and keeps
 * working if the encoding changes.
 *
 * Takes the ids in PRIORITY ORDER and pays for ONE directory listing across all
 * of them — callers with a primary and a fallback id (and callers behind polled
 * endpoints) would otherwise pay per candidate. Returns the first that exists,
 * else null. Never throws.
 */
/**
 * Is this string safe to interpolate into a transcript path?
 *
 * The whitelist runs BEFORE the filesystem, the same ordering as
 * `sanitizeSubagentId` and the sanitizeUuid family. It matters most for the
 * automations callers: a run's `sessionId` is read from
 * `automations/cache/<slug>.json`, which is brain-synced and hand-editable, so
 * a teammate's edit (or a corrupted record) could otherwise put `../../..` into
 * a path we join and read. The charset is deliberately broader than a UUID —
 * claude's id format is its business, not ours — but contains no separator, no
 * dot, and no NUL, so traversal is structurally impossible rather than merely
 * unlikely.
 *
 * Exported so every consumer of a recorded session id shares ONE definition of
 * safe: a second copy of this regex somewhere else is a second thing to keep in
 * sync, and the copy that drifts is the one that lets a path through.
 */
export function isSafeSessionId(id: string | null | undefined): id is string {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id);
}
/**
 * How a lookup may answer a miss. `exact` (the default): every project folder is probed, so a
 * null is the same answer a full probe gives; every yes/no decision (resume or start fresh, a
 * record's owner, an automation's auto-open) uses it. `display`: for a screen's poll only (a
 * pane's stats and model, a member's talk history); a miss probes the hot folders every time and
 * every folder only once its backed-off gap has passed, so a transcript in a cold temp folder can
 * show up to {@link TRANSCRIPT_MISS_RESCAN_MAX_MS} late there, never in a decision.
 */
export type TranscriptLookupMode = 'exact' | 'display';

/**
 * A display miss rescans every project folder after this long, the gap doubling with each miss
 * in a row up to {@link TRANSCRIPT_MISS_RESCAN_MAX_MS}. Polled endpoints ask for ids that have no
 * transcript yet (a pane before its first turn, polled every 5 s); measured on the owner's Mac
 * (13,518 project folders, 2026-11-29) one full scan is ~77 ms of the server's only thread.
 */
export const TRANSCRIPT_MISS_RESCAN_MS = 5_000;
export const TRANSCRIPT_MISS_RESCAN_MAX_MS = 60_000;
/** Display misses of different ids share one budget: one full scan per base this often at most. */
export const TRANSCRIPT_COLD_SCAN_SPACING_MS = 1_000;
/** Up to this many project folders a full scan is cheap (~5 ms) and is never throttled. */
export const TRANSCRIPT_FREE_SCAN_DIRS = 1_000;
/** A temp project folder stays hot this long after it first appears (a run's first turns). */
export const TRANSCRIPT_NEW_DIR_HOT_MS = 10 * 60_000;
/** Temp project folders that held a found transcript stay hot, the most recent this many. */
export const TRANSCRIPT_HOT_HITS_MAX = 64;
/** At most this many temp folders count as new (hot) at once; the oldest leaves first. */
export const TRANSCRIPT_FRESH_MAX = 256;
/** Past this many remembered ids the memo starts over (a server lives for days). */
const LOCATE_MEMO_MAX = 4_096;

interface ProjectsIndex {
  /** The `projects` folder's mtime the listing was taken at (`settledMtime`): a new project folder moves it. */
  mtimeMs: number;
  dirs: string[];
  /** Real projects' folders (not a temp cwd): bounded by the projects on this Mac. */
  real: Set<string>;
  /** Temp folders that appeared after the first listing, with when: hot until they age out. */
  fresh: Map<string, number>;
  /** Temp folders a transcript was found in, oldest first, at most TRANSCRIPT_HOT_HITS_MAX. */
  hits: Map<string, true>;
  lastColdScan: number;
}
/** A project folder Claude Code named after a temp cwd (`/private/var/folders/…`, `/tmp/…`). */
export const TEMP_PROJECT_DIR = /^-(private-)?(var-folders|tmp)-/;
const projectIndexes = new Map<string, ProjectsIndex>();
/** Temp folders a transcript was found in through the host's listing, per base, oldest first. */
const hostHits = new Map<string, Map<string, true>>();
/** An exact lookup's listing of a base that moved past the host's: the folders the host has not seen. */
const exactUnseen = new Map<string, { mtimeMs: number; view: HostFolders; unseen: string[] }>();
const foundAt = new Map<string, string>();
const missScannedAt = new Map<string, { at: number; gap: number }>();

/** Counters the tests read: how often the projects folder was listed and fully probed. */
export const locateStats = { listings: 0, fullScans: 0, indexAnswers: 0 };

/**
 * The server's id → folder index of a projects base (plan yeniden-indirme-kok C1), built OFF the
 * request path (`src/server/transcript-index.ts`). Only the server sets one; the CLI, hooks and
 * workers never do and keep the full probe. While `ready(base)` is false (the first build is
 * still running) every lookup takes today's full probe, so a null is always a "no".
 */
export interface TranscriptIndexHost {
  /** Is this base the one the index covers, and is its first build complete? */
  ready(base: string): boolean;
  /** The project folder (a name under `base`) the index last saw `<id>.jsonl` in, or null. */
  lookup(base: string, id: string): string | null;
  /**
   * The folders an exact miss probes synchronously, from the index's own listing of `base` (read
   * with `fs.promises` and kept current by a watcher): the real projects' folders, the temp
   * folders that appeared since the first listing with when, and the base's mtime at the last
   * FULL listing. Null until that listing exists. With it the request path never lists
   * the base itself: on the owner's Mac (17,600 folders, 150 new a minute while tests run) that
   * listing was re-read on almost every poll and held the server's only thread 0.3-2.5 s each
   * time (CPU profile, load gate 2026-12-14).
   */
  hotFolders?(base: string): HostFolders | null;
}

/** {@link TranscriptIndexHost.hotFolders}' answer. */
export interface HostFolders {
  /** The base's mtime at that listing, as `settledMtime` gives it. */
  mtimeMs: number;
  /** Every folder name of that listing. */
  names: ReadonlySet<string>;
  real: ReadonlySet<string>;
  fresh: ReadonlyMap<string, number>;
}
let indexHost: TranscriptIndexHost | null = null;
/** Install (server start) or remove (tests, shutdown) the index host. */
export function setTranscriptIndexHost(host: TranscriptIndexHost | null): void { indexHost = host; }

/** Forget every remembered listing and answer (tests; nothing else needs to). */
export function resetTranscriptLocateMemo(): void {
  projectIndexes.clear();
  hostHits.clear();
  exactUnseen.clear();
  foundAt.clear();
  missScannedAt.clear();
  locateStats.listings = 0;
  locateStats.fullScans = 0;
  locateStats.indexAnswers = 0;
}

function projectsIndex(base: string, now: number): ProjectsIndex | null {
  const listedAt = Date.now();
  let mtimeMs: number;
  try {
    const st = statSync(base);
    if (!st.isDirectory()) return null;
    mtimeMs = st.mtimeMs;
  } catch { return null; }
  const had = projectIndexes.get(base);
  if (had && had.mtimeMs === mtimeMs) return had;
  let dirs: string[];
  try { dirs = readdirSync(base); } catch { return null; }
  locateStats.listings++;
  // Temp folders were 13,214 of 13,518 on the owner's Mac (test and eval runs): only the real
  // projects' folders are hot for good; a temp one while it is new or after a recent hit.
  const real = new Set<string>();
  for (const d of dirs) if (!TEMP_PROJECT_DIR.test(d)) real.add(d);
  const fresh = new Map<string, number>();
  const hits = new Map<string, true>();
  if (had) {
    const live = new Set(dirs);
    for (const [d, at] of had.fresh) if (live.has(d)) fresh.set(d, at);
    for (const d of had.hits.keys()) if (live.has(d)) hits.set(d, true);
    const known = new Set(had.dirs);
    for (const d of dirs) if (!known.has(d) && !real.has(d)) fresh.set(d, now);
    // Bounded: 150 new temp folders a minute must not grow the per-call probe without end.
    while (fresh.size > TRANSCRIPT_FRESH_MAX) fresh.delete(fresh.keys().next().value as string);
  }
  const idx: ProjectsIndex = { mtimeMs: settledMtime(mtimeMs, listedAt), dirs, real, fresh, hits, lastColdScan: had?.lastColdScan ?? Number.NEGATIVE_INFINITY };
  projectIndexes.set(base, idx);
  return idx;
}

/** The hot folders now: real projects, temp folders still new, recent temp hits. */
function hotDirs(idx: ProjectsIndex, now: number): Set<string> {
  for (const [d, at] of idx.fresh) if (now - at >= TRANSCRIPT_NEW_DIR_HOT_MS || now < at) idx.fresh.delete(d);
  const hot = new Set(idx.real);
  for (const d of idx.fresh.keys()) hot.add(d);
  for (const d of idx.hits.keys()) hot.add(d);
  return hot;
}

/**
 * `<base>/<some project folder>/<id>.jsonl`, or null. The listing is re-read only when `base`
 * changes and a found path is re-checked with one `existsSync`, so a found id costs two syscalls
 * instead of a listing of every folder. A miss probes the hot folders first; in `exact` mode it
 * then probes every other folder (the answer a full probe gives), in `display` mode only when its
 * backed-off gap and the base's shared budget allow. Never throws.
 */
export function findInProjectsBase(base: string, id: string, opts: { mode?: TranscriptLookupMode; now?: number } = {}): string | null {
  // The id becomes a path segment: the same rule every caller already applies, kept here too.
  if (!isSafeSessionId(id)) return null;
  const now = opts.now ?? Date.now();
  const key = `${base}\0${id}`;
  const known = foundAt.get(key);
  if (known !== undefined) {
    if (existsSync(known)) return known;
    foundAt.delete(key);
  }
  const viaHost = hostAnswer(base, id, key, now, opts.mode ?? 'exact');
  if (viaHost !== undefined) return viaHost;
  const idx = projectsIndex(base, now);
  if (!idx) return null;
  const hit = (dir: string, p: string): string => {
    if (!idx.real.has(dir)) {
      idx.hits.delete(dir);
      idx.hits.set(dir, true);
      if (idx.hits.size > TRANSCRIPT_HOT_HITS_MAX) idx.hits.delete(idx.hits.keys().next().value as string);
    }
    if (foundAt.size >= LOCATE_MEMO_MAX) foundAt.clear();
    foundAt.set(key, p);
    missScannedAt.delete(key);
    return p;
  };
  const hot = hotDirs(idx, now);
  for (const dir of hot) {
    const p = join(base, dir, `${id}.jsonl`);
    if (existsSync(p)) return hit(dir, p);
  }
  // The server's index, once complete, answers the cold folders from memory: no synchronous probe
  // of 17,000 folders on the only thread (C1). A transcript new in a cold folder is in the index
  // within one sweep (≤ 60 s), the one accepted delay; every other miss is the index's "no".
  if (indexHost && indexHost.ready(base)) {
    locateStats.indexAnswers++;
    const dir = indexHost.lookup(base, id);
    if (dir && !hot.has(dir)) {
      const p = join(base, dir, `${id}.jsonl`);
      if (existsSync(p)) return hit(dir, p);
    }
    return null;
  }
  const last = missScannedAt.get(key);
  if (opts.mode === 'display' && idx.dirs.length > TRANSCRIPT_FREE_SCAN_DIRS) {
    const waiting = last !== undefined && now >= last.at && now - last.at < last.gap;
    const budget = now >= idx.lastColdScan && now - idx.lastColdScan < TRANSCRIPT_COLD_SCAN_SPACING_MS;
    if (waiting || budget) return null;
  }
  idx.lastColdScan = now;
  locateStats.fullScans++;
  for (const dir of idx.dirs) {
    if (hot.has(dir)) continue;
    const p = join(base, dir, `${id}.jsonl`);
    if (existsSync(p)) return hit(dir, p);
  }
  if (missScannedAt.size >= LOCATE_MEMO_MAX) missScannedAt.clear();
  missScannedAt.set(key, { at: now, gap: last ? Math.min(last.gap * 2, TRANSCRIPT_MISS_RESCAN_MAX_MS) : TRANSCRIPT_MISS_RESCAN_MS });
  return null;
}

/**
 * A lookup answered from the server's index (no listing of `base` on this thread for a screen's
 * poll), or `undefined` when it cannot be: no host, or the host does not cover `base` yet. An
 * `exact` lookup while the base has moved since the host's listing lists it once and probes the
 * folders the host has not seen yet too, so a decision never misses a brand-new conversation; a
 * `display` miss accepts such a folder showing up at the host's next listing (seconds).
 */
function hostAnswer(base: string, id: string, key: string, now: number, mode: TranscriptLookupMode): string | null | undefined {
  if (!indexHost || !indexHost.ready(base)) return undefined;
  const view = indexHost.hotFolders?.(base) ?? null;
  if (!view) return undefined;
  let unseen: string[] = [];
  if (mode === 'exact') {
    const listedAt = Date.now();
    let mtimeMs: number;
    try { mtimeMs = statSync(base).mtimeMs; } catch { return null; }
    if (mtimeMs !== view.mtimeMs) {
      // One listing per base mtime, shared by every exact lookup until the base moves again.
      const had = exactUnseen.get(base);
      if (had && had.mtimeMs === mtimeMs && had.view === view) unseen = had.unseen;
      else {
        try { unseen = readdirSync(base).filter((d) => !view.names.has(d)); } catch { return null; }
        locateStats.listings++;
        exactUnseen.set(base, { mtimeMs: settledMtime(mtimeMs, listedAt), view, unseen });
      }
    }
  }
  let hits = hostHits.get(base);
  if (!hits) { hits = new Map(); hostHits.set(base, hits); }
  const found = (dir: string, p: string): string => {
    if (!view.real.has(dir)) {
      hits.delete(dir);
      hits.set(dir, true);
      if (hits.size > TRANSCRIPT_HOT_HITS_MAX) hits.delete(hits.keys().next().value as string);
    }
    if (foundAt.size >= LOCATE_MEMO_MAX) foundAt.clear();
    foundAt.set(key, p);
    missScannedAt.delete(key);
    return p;
  };
  const tried = new Set<string>();
  const probe = (dir: string): string | null => {
    if (tried.has(dir)) return null;
    tried.add(dir);
    const p = join(base, dir, `${id}.jsonl`);
    return existsSync(p) ? found(dir, p) : null;
  };
  locateStats.indexAnswers++;
  // The index first: a known id costs one existsSync, wherever its folder is.
  const known = indexHost.lookup(base, id);
  if (known) { const p = probe(known); if (p) return p; }
  // A screen's poll stops here: the host re-reads the hot folders every few seconds, so a new
  // conversation is in its index by then. Probing the ~300 hot folders here instead cost a poll
  // 200-400 ms of the only thread on a loaded Mac (CPU profile, 2026-12-15).
  if (mode === 'display') return null;
  for (let i = unseen.length - 1; i >= 0; i--) { const p = probe(unseen[i]); if (p) return p; }
  for (const dir of view.real) { const p = probe(dir); if (p) return p; }
  for (const [dir, at] of view.fresh) {
    if (now - at >= TRANSCRIPT_NEW_DIR_HOT_MS || now < at) continue;
    const p = probe(dir); if (p) return p;
  }
  for (const dir of [...hits.keys()]) { const p = probe(dir); if (p) return p; }
  return null;
}

/**
 * The adapters whose transcripts are stored in the neutral shape itself (plan gemini-esitlik D4),
 * in priority order: every reader here reads them as they are. An adapter that stores another
 * shape (Codex's rollouts, translated at read time) is reached through `dreamcontext history` and
 * core's reader instead. Their history modules are imported directly, not through the registry,
 * because this file sits on the hook path and the registry loads every launch builder.
 */
const NEUTRAL_HISTORY: readonly HistoryApi[] = [claudeHistory, geminiHistory];

/**
 * Every folder a neutral transcript may live in, existing ones only: each source itself (a flat
 * folder of `<id>.jsonl`, Gemini's) and each of its sub-folders (one per project, Claude's
 * `projects/<slug>/`). The real paths, so a reader's containment check compares like with like.
 */
export function neutralTranscriptRoots(home: string = homedir()): string[] {
  const out: string[] = [];
  for (const api of NEUTRAL_HISTORY) {
    let sources: string[] = [];
    try { sources = api.sources(home); } catch { sources = []; }
    for (const s of sources) {
      try { const r = realPath(s); if (statSync(r).isDirectory() && !out.includes(r)) out.push(r); } catch { /* not there */ }
    }
  }
  return out;
}

export function findTranscriptBySessionId(ids: string[], home: string = homedir(), mode: TranscriptLookupMode = 'exact'): string | null {
  const wanted = ids.filter((id) => isSafeSessionId(id));
  if (wanted.length === 0) return null;
  const bases: string[] = [];
  for (const api of NEUTRAL_HISTORY) {
    let sources: string[] = [];
    try { sources = api.sources(home); } catch { sources = []; }
    for (const b of sources) if (!bases.includes(b)) bases.push(b);
  }
  try {
    for (const id of wanted) {
      for (const base of bases) {
        // A flat folder of `<id>.jsonl` (Gemini's) holds the file itself; a projects folder
        // (Claude's) holds one sub-folder per project, found through the memoised listing.
        const flat = join(base, `${id}.jsonl`);
        if (existsSync(flat)) return flat;
        const p = findInProjectsBase(base, id, { mode });
        if (p) return p;
      }
    }
  } catch {
    /* an unreadable source is a "not found", never a throw */
  }
  return null;
}

/**
 * The folder a transcript ran in when it records none, from the adapter that keeps it (Gemini:
 * its thread registry, D4), or null. Called only after the transcript's own lines gave nothing.
 */
export function transcriptCwdFallback(id: string, file: string, home: string = homedir()): string | null {
  if (!isSafeSessionId(id)) return null;
  let real: string;
  try { real = realPath(file); } catch { return null; }
  for (const api of NEUTRAL_HISTORY) {
    if (!api.cwdOf) continue;
    let sources: string[] = [];
    try { sources = api.sources(home); } catch { continue; }
    const owns = sources.some((s) => { try { const r = realPath(s); return real.startsWith(r + sep); } catch { return false; } });
    if (!owns) continue;
    try { return api.cwdOf(id, file, home); } catch { return null; }
  }
  return null;
}

/**
 * Resolve a tab/pane's roster id to the transcript of its LIVE conversation: prefer
 * the tab-session map's current id (the tab `/clear`d or in-TUI-resumed to a different
 * conversation), fall back to the pinned id's transcript.
 *
 * The single home of the roster-id → live-transcript invariant — title, session-model,
 * session-stats and `tasks handoff`'s partial digest all read through here, so a
 * rotation can never leave one of them tracking a stale file. Lived in
 * `agent-terminal.ts` until the context-handoff work needed it from the CLI too; the
 * CLI cannot import a server route, so it moved here rather than being re-spelled.
 *
 * `contextRoot` may be null, which means "no map — pinned transcript only".
 */
export function liveTranscriptPath(contextRoot: string | null, id: string, home?: string, mode: TranscriptLookupMode = 'exact'): string | null {
  const liveId = contextRoot ? resolveAgentSession(contextRoot, id) : '';
  return findTranscriptBySessionId([liveId, id], home ?? homedir(), mode);
}

/** Cap on subagent transcripts harvested per session. */
export const SUBAGENT_HARVEST_CAP = 20;

const AGENT_JSONL_RE = /^agent-.*\.jsonl$/;

/**
 * List `<sessionDir>/subagents/agent-*.jsonl`, newest-mtime first, capped at
 * `SUBAGENT_HARVEST_CAP` (or `opts.max`). `[]` when `loc.sessionDir` is null
 * or the `subagents/` dir is absent/unreadable. Never throws.
 */
export function listSubagentTranscripts(
  loc: TranscriptLocation,
  opts: {
    max?: number;
    readdirImpl?: (p: string) => string[];
    statImpl?: (p: string) => { mtimeMs: number };
  } = {},
): string[] {
  if (!loc.sessionDir) return [];

  const readdirImpl = opts.readdirImpl ?? ((p: string) => {
    try {
      return readdirSync(p);
    } catch {
      return [];
    }
  });
  const statImpl = opts.statImpl ?? ((p: string) => statSync(p));
  const max = opts.max ?? SUBAGENT_HARVEST_CAP;

  const subagentsDir = join(loc.sessionDir, 'subagents');
  const entries = readdirImpl(subagentsDir).filter((f) => AGENT_JSONL_RE.test(f));

  const withMtime = entries.map((f) => {
    const full = join(subagentsDir, f);
    let mtimeMs = 0;
    try {
      mtimeMs = statImpl(full).mtimeMs;
    } catch {
      // unreadable — sorts as oldest (0), still included
    }
    return { full, mtimeMs };
  });

  withMtime.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return withMtime.slice(0, max).map((e) => e.full);
}

/** `'…/agent-a80407b614ff89f5e.jsonl'` → `'a80407b614ff89f5e'`. */
export function subagentIdFromPath(p: string): string {
  const b = basename(p);
  const m = b.match(/^agent-(.+)\.jsonl$/);
  return m ? m[1] : b;
}

// ─── Whose conversation is this? (hands-free: the projects chosen at start) ──────────────

/** How far into a transcript the launch dir is looked for. Measured over 3399 real
 *  transcripts: lines 0-1 never carry `cwd`; the first one appears by line 9 / 23 KB. */
export const OWNER_SCAN_BYTES = 64 * 1024;
export const OWNER_SCAN_LINES = 50;

/** `mine`: the transcript's launch dir belongs to one of the asked projects. `other`: it exists
 *  and belongs elsewhere — or names no launch dir within the bound, or cannot be read: FAIL
 *  CLOSED. `none`: there is no transcript (a new tab, or a live chat Claude has not flushed). */
export type TranscriptOwner = 'mine' | 'other' | 'none';

/** One place a conversation can belong: a registered project root, or one of its git
 *  worktrees (owned by that project). Realpaths. */
export interface OwnerCandidate { path: string; owner: string }

/** The first record's `cwd` (the launch dir; a later `cd` is ignored), or null. Never throws. */
export function transcriptLaunchCwd(path: string): string | null {
  let buf: Buffer;
  try {
    const fd = openSync(path, 'r');
    try {
      buf = Buffer.alloc(OWNER_SCAN_BYTES);
      buf = buf.subarray(0, readSync(fd, buf, 0, OWNER_SCAN_BYTES, 0));
    } finally { closeSync(fd); }
  } catch { return null; }
  const lines = buf.toString('utf-8').split('\n').slice(0, OWNER_SCAN_LINES);
  for (const line of lines) {
    if (!line.trim()) continue;
    let rec: unknown;
    try { rec = JSON.parse(line); } catch { continue; }
    const cwd = (rec as { cwd?: unknown } | null)?.cwd;
    if (typeof cwd === 'string' && cwd) return cwd;
  }
  return null;
}

function real(p: string): string | null {
  try { return canonicalPath(p); } catch { return null; }
}

/** Is `p` the dir `root` or inside it (realpaths; never a bare string prefix)? */
function within(p: string, root: string): boolean {
  // The platform separator: both sides are canonical native paths (`C:\…` on Windows).
  return p === root || p.startsWith(root.endsWith(sep) ? root : root + sep);
}

/**
 * Every registered project root plus its git worktrees, each owned by its project. A project's
 * worktrees count only when the project IS its repo's top level (`git rev-parse
 * --show-toplevel` equals the root): a project inside a parent repo never inherits the
 * parent's worktrees. A linked code repo's worktree is nobody's here (`other`), intended.
 */
export function buildOwnerCandidates(roots: readonly string[], git: (cwd: string, args: string[]) => string = runGit): OwnerCandidate[] {
  const out: OwnerCandidate[] = [];
  for (const root of roots) {
    const r = real(root);
    if (!r) continue;
    out.push({ path: r, owner: r });
    let top: string | null = null;
    try { top = real(git(r, ['rev-parse', '--show-toplevel']).trim()); } catch { /* not a repo */ }
    if (top !== r) continue;
    let list = '';
    try { list = git(r, ['worktree', 'list', '--porcelain']); } catch { continue; }
    for (const line of list.split('\n')) {
      if (!line.startsWith('worktree ')) continue;
      const wt = real(line.slice('worktree '.length).trim());
      if (wt && wt !== r) out.push({ path: wt, owner: r });
    }
  }
  return out;
}

function runGit(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] });
}

let candidateCache: { key: string; list: OwnerCandidate[] } | null = null;

/** {@link buildOwnerCandidates} over the registry, rebuilt only when the registry changes. */
export function registeredOwnerCandidates(home?: string): OwnerCandidate[] {
  const roots = listVaults(home).map((v) => v.path);
  const key = JSON.stringify(roots);
  if (candidateCache?.key !== key) candidateCache = { key, list: buildOwnerCandidates(roots) };
  return candidateCache.list;
}

/** Drop the cached candidate set (each Mac-mode start, and tests). */
export function resetOwnerCandidates(): void { candidateCache = null; }

/**
 * THE chokepoint every id-taking phone route calls on the exact transcript it resolved (a
 * sub-agent's by its parent's). `projectRoots`: the projects the request may see. The CLOSEST
 * candidate owning the launch dir decides (the longest match), so a chosen /p/foo does not own
 * a registered /p/foo/sub's chats, and /p/foo never owns /p/foo-bar.
 */
export function transcriptOwnerCheck(path: string | null, projectRoots: readonly string[], candidates: readonly OwnerCandidate[]): TranscriptOwner {
  if (!path) return 'none';
  if (!existsSync(path)) return 'none';
  const cwd = transcriptLaunchCwd(path);
  if (!cwd) return 'other';
  const at = real(cwd);
  if (!at) return 'other';
  let best: OwnerCandidate | null = null;
  for (const c of candidates) {
    if (within(at, c.path) && (!best || c.path.length > best.path.length)) best = c;
  }
  if (!best) return 'other';
  const mine = projectRoots.map(real).filter((r): r is string => !!r);
  return mine.includes(best.owner) ? 'mine' : 'other';
}
