/**
 * A Super record belongs to ONE Mac and ONE project folder (2026-11-03).
 *
 * The owner shared a repo whose brain lived inside it; the record (`state/.super-agent.json`) had
 * been committed by an install whose `.gitignore` lacked the line, and his friend's app opened
 * the owner's last spoken question and its card. Ignoring the file stops the next commit; this
 * stops a record that arrives anyway (an old commit, a copied folder, a zip) from being read as
 * this Mac's Super:
 *
 *   - every write stamps `bound: { machine, root }`: this Mac's id (`~/.dreamcontext/machine.json`,
 *     random, never synced) and the vault's real path;
 *   - a read whose stamp names another machine or another folder gets an empty record, and the
 *     next write sets the foreign file aside (`<file>.foreign-<time>`, ignored) before replacing it;
 *   - a stamp is not a secret (the machine id names synced thread files), so a record whose bytes
 *     are exactly what HEAD holds for it came from a commit (a pull overwrites an ignored file)
 *     and is foreign, stamp or not. HEAD, not the index: the owner's own `git add -A` stages his
 *     live record a moment before the sync's stage pass drops it again. This process's own last
 *     write is recognised without asking git;
 *   - an UNSTAMPED record (written before this change) is this Mac's unless git tracks it: a
 *     record in the index or in HEAD came from a commit, and is this Mac's only when its Super
 *     session's transcript is on this Mac, under any Claude account or Codex (a session id is
 *     never shared across machines).
 *
 * The decision reads the stamp, the session id and the bytes' git object id; nothing else.
 */

import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync, realpathSync, renameSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, sep } from 'node:path';
import { readMachineIdentity } from '../machine-id.js';
import * as git from '../git-sync/git.js';
import { findInProjectsBase, findTranscriptBySessionId, isSafeSessionId } from '../transcript-locate.js';
import { listClaudeAccounts } from '../claude-accounts.js';
import { findCodexRollout } from '../t3-bridge/codex-threads.js';

export interface SuperBinding {
  machine: string;
  root: string;
}

const MACHINE_RE = /^[0-9a-f]{12}$/;

/** This Mac and this vault's real path: what a write stamps and a read compares. */
export function currentBinding(contextRoot: string): SuperBinding {
  let root = contextRoot;
  try { root = realpathSync.native(contextRoot); } catch { /* a vault that cannot be resolved compares as given */ }
  return { machine: readMachineIdentity().id, root };
}

/** The stamp in a parsed record, or null when it has none (or a malformed one). */
export function readBinding(raw: unknown): SuperBinding | null {
  if (!raw || typeof raw !== 'object') return null;
  const b = (raw as { bound?: unknown }).bound;
  if (!b || typeof b !== 'object') return null;
  const { machine, root } = b as { machine?: unknown; root?: unknown };
  if (typeof machine !== 'string' || !MACHINE_RE.test(machine)) return null;
  if (typeof root !== 'string' || root.length === 0 || root.length > 4096) return null;
  return { machine, root };
}

/** Whether a malformed `bound` is present (a present-but-unreadable stamp is never adopted). */
function hasBoundKey(raw: unknown): boolean {
  return !!raw && typeof raw === 'object' && 'bound' in (raw as object);
}

/** Repo-relative path of `absPath` in the git work tree around it, or null outside one. */
function repoPath(absPath: string): { top: string; rel: string } | null {
  let dir: string;
  try { dir = realpathSync.native(dirname(absPath)); } catch { return null; }
  const realTop = cachedTopLevel(dir);
  if (!realTop) return null;
  let rel = relative(realTop, join(dir, basename(absPath)));
  if (rel.startsWith('..')) return null;
  if (process.platform === 'darwin') rel = rel.normalize('NFC');
  return { top: realTop, rel: rel.split(sep).join('/') };
}

/** Git holds `absPath` in its index or in HEAD. False outside a repo or when git cannot answer. */
export function trackedInGit(absPath: string): boolean {
  return gitBlobs(absPath).length > 0;
}

/** The object ids git holds for `absPath` (index, HEAD); empty outside a repo or untracked. */
function gitBlobs(absPath: string, which: 'index-and-head' | 'head' = 'index-and-head'): string[] {
  const at = repoPath(absPath);
  if (!at) return [];
  const stores: Array<'index' | 'head'> = which === 'head' ? ['head'] : ['index', 'head'];
  return stores.map((store) => blobIn(at.top, at.rel, store)).filter((b): b is string => b !== null);
}

/**
 * Git answers kept for a moment, so one pass over every record (a hook reads them all) costs one
 * git call per folder instead of two per record: with dozens of members that was a hundred git
 * processes on every session start. Short-lived, so a long-running server still sees a commit.
 */
const GIT_ANSWER_TTL_MS = 2_000;
const topCache = new Map<string, { at: number; top: string | null }>();
const dirCache = new Map<string, { at: number; ids: Map<string, string> | null }>();

/** The real repo top around `dir` (already a real path), or null outside a repo. */
function cachedTopLevel(dir: string): string | null {
  const hit = topCache.get(dir);
  if (hit && Date.now() - hit.at < GIT_ANSWER_TTL_MS) return hit.top;
  let top: string | null = git.topLevel(dir);
  if (top) {
    try { top = realpathSync.native(top); } catch { top = null; }
  }
  topCache.set(dir, { at: Date.now(), top });
  return top;
}

const indexPathCache = new Map<string, string | null>();

/** The git index's size, mtime and inode for the repo at `top`, or null when it cannot be read. */
function indexStamp(top: string): string | null {
  let path = indexPathCache.get(top);
  if (path === undefined) {
    path = git.gitPathFor(top, 'index');
    indexPathCache.set(top, path);
  }
  if (!path) return null;
  try {
    const st = statSync(path, { bigint: true });
    return `${st.size}:${st.mtimeNs}:${st.ino}`;
  } catch {
    return null;
  }
}

/** The object id of `rel` in the index or HEAD of `top`, from one listing of its folder. */
function blobIn(top: string, rel: string, store: 'index' | 'head'): string | null {
  // A non-ASCII name may be stored in another Unicode form than `rel`: ask git for that one file.
  if (!/^[\x20-\x7e]+$/.test(rel)) return git.blobId(top, store === 'head' ? `HEAD:${rel}` : `:${rel}`);
  const slash = rel.lastIndexOf('/');
  const relDir = slash < 0 ? '' : rel.slice(0, slash);
  // Every commit, add, checkout and pull rewrites the index: its stamp in the key means a listing
  // never outlives a change of what git holds (a pulled record must read as git's at once).
  const stamp = indexStamp(top);
  if (stamp === null) return git.blobId(top, store === 'head' ? `HEAD:${rel}` : `:${rel}`);
  const key = `${top}\0${relDir}\0${store}\0${stamp}`;
  let hit = dirCache.get(key);
  if (!hit || Date.now() - hit.at >= GIT_ANSWER_TTL_MS) {
    hit = { at: Date.now(), ids: git.dirBlobIds(top, relDir, store) };
    dirCache.set(key, hit);
  }
  if (!hit.ids) return git.blobId(top, store === 'head' ? `HEAD:${rel}` : `:${rel}`);
  return hit.ids.get(rel) ?? null;
}

/** The git (SHA-1) object id of `text` as a blob. */
export function blobIdOf(text: string): string {
  const body = Buffer.from(text, 'utf-8');
  return createHash('sha1').update(`blob ${body.length}\0`).update(body).digest('hex');
}

/** A Super session's transcript is on this Mac: HOME's Claude projects, every registered Claude
 *  account's sandbox, Antigravity, or a Codex rollout. */
export function sessionIsHere(session: unknown, home: string = homedir()): boolean {
  if (typeof session !== 'string' || !isSafeSessionId(session)) return false;
  if (findTranscriptBySessionId([session], home) !== null) return true;
  let accounts: ReturnType<typeof listClaudeAccounts> = [];
  try { accounts = listClaudeAccounts(home); } catch { /* no register */ }
  for (const a of accounts) {
    if (!a.configDir) continue;
    if (findInProjectsBase(join(a.configDir, 'projects'), session) !== null) return true;
  }
  try { return findCodexRollout(session, join(home, '.codex')) !== null; } catch { return false; }
}

/** The blob id of this process's last write of each record: its own bytes need no git. */
const ownWrites = new Map<string, string>();

/** The record store calls this after every write of `recordPath`. */
export function noteOwnWrite(recordPath: string, text: string): void {
  ownWrites.set(recordPath, blobIdOf(text));
}

/** Answers that cost git or a transcript search, per path and content, once per process. */
const verdictCache = new Map<string, boolean>();

export type BindingVerdict = 'mine' | 'legacy' | 'foreign';

/**
 * Whose is this record (`raw` parsed from `text`, read from `recordPath`)? `mine`: stamped for
 * this Mac and this folder, and not a copy of what git holds. `legacy`: no stamp, not from git (or
 * its session is here), adopted; the next write stamps it. `foreign`: anything else.
 */
export function bindingVerdict(raw: unknown, text: string, contextRoot: string, recordPath: string): BindingVerdict {
  const stamp = readBinding(raw);
  if (stamp) {
    const here = currentBinding(contextRoot);
    if (stamp.machine !== here.machine || stamp.root !== here.root) return 'foreign';
    const blob = blobIdOf(text);
    if (ownWrites.get(recordPath) === blob) return 'mine';
    const key = `${recordPath}\0${blob}`;
    let fromGit = verdictCache.get(key);
    if (fromGit === undefined) {
      fromGit = gitBlobs(recordPath, 'head').includes(blob);
      verdictCache.set(key, fromGit);
    }
    return fromGit ? 'foreign' : 'mine';
  }
  if (hasBoundKey(raw)) return 'foreign';
  const key = `${recordPath}\0legacy`;
  let mine = verdictCache.get(key);
  if (mine === undefined) {
    mine = !trackedInGit(recordPath) || sessionIsHere((raw as { session?: unknown } | null)?.session);
    verdictCache.set(key, mine);
  }
  return mine ? 'legacy' : 'foreign';
}

/** The record store's size ceiling (`store.ts` MAX_FILE_BYTES; not imported: store imports this). */
const MAX_RECORD_BYTES = 2 * 1024 * 1024;

/** Main's record and every member's, as files on disk (read marks and handoffs are not records). */
function recordFiles(contextRoot: string): string[] {
  const out = [join(contextRoot, 'state', '.super-agent.json')];
  const members = join(contextRoot, 'state', '.super', 'members');
  try {
    if (lstatSync(join(contextRoot, 'state', '.super')).isDirectory() && lstatSync(members).isDirectory()) {
      for (const name of readdirSync(members)) {
        if (name.endsWith('.json') && !name.endsWith('.read-marks.json')) out.push(join(members, name));
      }
    }
  } catch { /* no members folder */ }
  return out;
}

/**
 * Set aside (`<file>.foreign-<time>`, ignored) every record on disk that is not this Mac's.
 * Run BEFORE a Super file leaves the index: a pulled record is foreign by its HEAD blob, and the
 * commit that drops it from git also drops that evidence. A link or an oversize file is skipped
 * (the store refuses both anyway). Returns the files moved.
 */
export function setAsideForeignRecords(contextRoot: string): string[] {
  const moved: string[] = [];
  for (const file of recordFiles(contextRoot)) {
    try {
      const st = lstatSync(file);
      if (!st.isFile() || st.size > MAX_RECORD_BYTES) continue;
      const text = readFileSync(file, 'utf-8');
      let parsed: unknown = null;
      try { parsed = JSON.parse(text); } catch { continue; }
      if (bindingVerdict(parsed, text, contextRoot, file) !== 'foreign') continue;
      const to = `${file}.foreign-${Date.now()}`;
      renameSync(file, to);
      moved.push(to);
    } catch { /* gone or unreadable: nothing to set aside */ }
  }
  return moved;
}

/** Tests only: forget the cached answers. */
export function resetBindingCache(): void {
  verdictCache.clear();
  ownWrites.clear();
  topCache.clear();
  dirCache.clear();
  indexPathCache.clear();
}
