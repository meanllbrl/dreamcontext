import { closeSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, unlinkSync, writeSync } from 'node:fs';
import { join, sep } from 'node:path';
import { realPath } from './real-path.js';

/**
 * Which memory engine serves a brain (plan hafiza-v2-ayar, D1/D2/C1): the ONE reader of the one
 * switch file, `_dream_context/core/memory.json`. Every memory entry point dispatches on it; nothing
 * else infers the version (a `records.jsonl` presence check cannot: V2 commands create that file on
 * any brain, and this brain holds one V2 record while it is still V1).
 *
 * - absent                         -> V1 (today's memory, byte for byte)
 * - a symlink, or a path that leaves the vault -> V1 with `problem: 'symlink'` (never read through)
 * - not a regular file (a folder)  -> V1 with `problem: 'not-a-file'`
 * - a regular file that parses with `version: 2` -> V2
 * - a regular file that does not parse (or has no version 2) -> V2 with `problem: 'malformed'`
 *   (one way: a broken mark never silently turns a moved brain back to V1; doctor names it)
 *
 * The mark is written once, by {@link writeMemoryV2Mark}, create-only and atomic. Nothing writes
 * a version below 2 (D11).
 */

/** The dreamcontext version a V2 brain needs (D13). A test pins it to the package version at the cut. */
export const MEMORY_V2_MIN_VERSION = '0.50.6';

export const MEMORY_MARK_REL = join('core', 'memory.json');

export type MemoryVersionProblem = 'malformed' | 'symlink' | 'not-a-file';

export interface MemoryVersionInfo {
  version: 1 | 2;
  /** ISO time the move happened. */
  since?: string;
  /** Who pressed (a person id). */
  by?: string;
  /** The lowest dreamcontext version that reads this brain correctly. */
  requires?: string;
  problem?: MemoryVersionProblem;
}

export interface MemoryMarkFile {
  version: 2;
  since: string;
  by: string;
  requires: string;
}

/**
 * What a press did (`state/.memory-v2-report.json`, D6.5), read by `memory v2 status`, the settle
 * session and the Settings card. Pinned in W1 (C9); the dashboard mirrors it in useMemoryVersion.ts.
 */
export interface MemoryV2Report {
  /** The press id (one backup folder per press). */
  press: string;
  /** ISO time the press started. */
  at: string;
  /** Who pressed (a person id). */
  by: string;
  /** Rules and bullets the tagging pass tagged (0 when a trace made it skip). */
  tagged: number;
  /** Records left for the first V2 sleep. */
  leftForSleep: number;
  /** The tagging run id, when the pass wrote. */
  run?: string;
  /** The press's backup folder (absolute) and its size in bytes. */
  backupDir: string;
  backupBytes: number;
  /** Live records already in `core/records.jsonl` before the press (written while the brain was V1). */
  recordsBefore: number;
  /** Notes of `core/2.memory.md` the move carried into records (absent on a report written before this step existed). */
  recordsMoved?: number;
  /** Notes written as bold-lead paragraphs the press turned into bullets before carrying them (no word changed). */
  notesBulleted?: number;
  /** Carried notes the move took out of `core/2.memory.md` (their words stay in the store and the backup). */
  notesRemoved?: number;
  /** The old cloud index files the press moved into a backup folder (`dir`, absolute), and their size in bytes. */
  archived?: { files: string[]; bytes: number; dir: string };
  /** A step after the mark that did not finish (healed by the next press or SessionStart). */
  warnings?: string[];
}

export const MEMORY_V2_REPORT_REL = join('state', '.memory-v2-report.json');

/** The response of `GET /api/memory/version` (C5). The dashboard mirrors it. */
export interface MemoryVersionPayload extends MemoryVersionInfo {
  phase: 'v1' | 'moving' | 'done' | 'failed';
  /** The press in flight or last finished on this server. */
  press?: string;
  error?: { code: string; message: string };
  report?: MemoryV2Report;
  /** What the move really did, counted now (V2 only): the verdict and its one line. */
  outcome?: { verdict: 'carried' | 'partial' | 'nothing'; line: string; recordsMoved: number; notesLeft: number; recordsNow: number };
  /** Who finishes the move: a Super child, a chat tab the card opens, or nobody (yet). */
  session?: 'super' | 'app' | 'none';
  /** The server-built settle prompt, only with `session: 'app'` and only until claimed. */
  prompt?: string;
  /** This server's own dreamcontext version. */
  ownVersion: string;
  /** The mark requires a version above `ownVersion`. */
  requiresNewer: boolean;
  /** The move to V2 is offered here: a V2 project, or a V1 one on a Beta-channel Mac. */
  pressOpen?: boolean;
}

/** The mark's path for a `_dream_context/` root. */
export function memoryMarkPath(root: string): string {
  return join(root, MEMORY_MARK_REL);
}

/** The activation lock (`state/.locks/memory-v2.lock`): held by a press; `sleep start` refuses while it is live. */
export function memoryV2LockPath(root: string): string {
  return join(root, 'state', '.locks', 'memory-v2.lock');
}

const cache = new Map<string, { key: string; info: MemoryVersionInfo }>();

/** `p` resolves inside `root` (both real paths); a missing path is "not inside". */
function insideVault(root: string, p: string): boolean {
  try {
    const r = realPath(root);
    const q = realPath(p);
    return q === r || q.startsWith(r + sep);
  } catch {
    return false;
  }
}

function parseMark(text: string): MemoryVersionInfo {
  try {
    const j = JSON.parse(text) as Record<string, unknown>;
    if (!j || typeof j !== 'object' || Array.isArray(j) || j.version !== 2) return { version: 2, problem: 'malformed' };
    const info: MemoryVersionInfo = { version: 2 };
    if (typeof j.since === 'string') info.since = j.since;
    if (typeof j.by === 'string') info.by = j.by;
    if (typeof j.requires === 'string') info.requires = j.requires;
    return info;
  } catch {
    return { version: 2, problem: 'malformed' };
  }
}

/**
 * The memory version of the brain at `root` (the `_dream_context/` directory). Never throws.
 * Cached per process by (path, mtime, size), so a hot path pays one `lstat`.
 */
export function memoryVersion(root: string): MemoryVersionInfo {
  const file = memoryMarkPath(root);
  let st;
  try {
    st = lstatSync(file);
  } catch {
    cache.delete(file);
    return { version: 1 };
  }
  if (st.isSymbolicLink()) return { version: 1, problem: 'symlink' };
  if (!st.isFile()) return { version: 1, problem: 'not-a-file' };
  if (!insideVault(root, file)) return { version: 1, problem: 'symlink' };
  const key = `${st.mtimeMs}:${st.size}:${st.ino}`;
  const hit = cache.get(file);
  if (hit && hit.key === key) return { ...hit.info };
  let info: MemoryVersionInfo;
  try {
    info = parseMark(readFileSync(file, 'utf-8'));
  } catch {
    info = { version: 2, problem: 'malformed' };
  }
  cache.set(file, { key, info });
  return { ...info };
}

/** True when the brain at `root` runs the new memory (V2). */
export function isMemoryV2(root: string): boolean {
  return memoryVersion(root).version === 2;
}

/** Test seam: forget every cached read. */
export function clearMemoryVersionCache(): void {
  cache.clear();
}

/**
 * Write the V2 mark: create-only and atomic (a temp file, fsynced, then `link()` onto the mark, so a
 * crash never leaves an empty or half-written mark and an existing entry is never replaced).
 * Throws when the mark (or anything) already exists there, when `core/` is a link or leaves the
 * vault, or on any write error. Returns what it wrote.
 */
export function writeMemoryV2Mark(root: string, opts: { by: string; now?: Date; requires?: string }): MemoryMarkFile {
  const core = join(root, 'core');
  const cst = lstatSync(core);
  if (cst.isSymbolicLink() || !cst.isDirectory()) throw new Error('core/ is a link or not a folder: the mark is refused');
  if (!insideVault(root, core)) throw new Error('core/ leaves the brain: the mark is refused');
  const file = memoryMarkPath(root);
  const mark: MemoryMarkFile = {
    version: 2,
    since: (opts.now ?? new Date()).toISOString(),
    by: opts.by,
    requires: opts.requires ?? MEMORY_V2_MIN_VERSION,
  };
  mkdirSync(core, { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  const fd = openSync(tmp, 'wx', 0o644);
  try {
    writeSync(fd, `${JSON.stringify(mark, null, 2)}\n`);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  try {
    linkSync(tmp, file); // EEXIST when any entry is already there: never replaced
  } finally {
    try { unlinkSync(tmp); } catch { /* the temp name is unique; a leftover is harmless */ }
  }
  cache.delete(file);
  return mark;
}
