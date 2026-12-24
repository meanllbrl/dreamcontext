import { createHash } from 'node:crypto';
import { lstatSync, promises as fsp, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { superWorktreeRoot } from './store.js';
import { git, listedWorktrees } from './worktrees.js';
import type { GitResult } from './worktrees.js';

/**
 * A worktree removal that STARTED always finishes (field 2026-12-24, load 105: five
 * `git worktree remove` calls were killed by the 60 s git limit half way, 0.5-2.3 GB left each,
 * and every retry refused `dirty` because the dirt was the deletion itself).
 *
 * Before git deletes anything, one record per folder is written under
 * `~/.dreamcontext/super-removals/`. It goes when the folder is gone, or when git refused before
 * touching it. A folder that still has its record is half removed: it is finished (by the verb
 * asked again, a resume, the janitor or `super clean --apply`), never read as a child's checkout.
 * Only that record says so, never the look of the folder. The branch is not touched.
 */

/** A backstop for a git that hangs, far past any real deletion; the record survives it. */
export const REMOVE_TIMEOUT_MS = 60 * 60_000;

interface RemovalRecord {
  path: string;
  repoPath: string;
  startedAt: number;
  /** The folder's inode when the removal started: another folder at the same path is not ours. */
  ino: number;
  /** What git ignored then, relative (a folder ends in `/`): never anyone's unsaved work. Read
   *  before anything is deleted, while `.git` and every `.gitignore` still say it. */
  ignored?: string[];
}

async function ignoredPaths(path: string): Promise<string[]> {
  const r = await git(path, ['ls-files', '-z', '-o', '-i', '--exclude-standard', '--directory']);
  return r.code === 0 ? r.stdout.split('\0').filter(Boolean) : [];
}

export class RemovalFailed extends Error {
  constructor(public readonly code: 'git_failed' | 'dirty', message: string) {
    super(message);
    this.name = 'RemovalFailed';
  }
}

const running = new Map<string, Promise<void>>();

const recordsDir = (home: string) => join(home, '.dreamcontext', 'super-removals');

/** One spelling per folder, also after the folder is gone. */
function key(path: string): string {
  try { return join(realpathSync(dirname(path)), basename(path)); } catch { return path; }
}

const recordFile = (path: string, home: string) => join(recordsDir(home), `${createHash('sha1').update(key(path)).digest('hex').slice(0, 24)}.json`);

/** Only a direct child of `~/.claude-worktrees` is ever deleted by hand. */
function underRoot(path: string, home: string): boolean {
  const root = superWorktreeRoot(home);
  return key(path) === key(join(root, basename(path)));
}

function parse(raw: string): RemovalRecord | null {
  try {
    const r = JSON.parse(raw) as RemovalRecord;
    return typeof r.path === 'string' && typeof r.repoPath === 'string' && typeof r.startedAt === 'number' && typeof r.ino === 'number' ? r : null;
  } catch { return null; }
}

/** The record of a removal that started and whose folder is still the same one (or is gone). */
function readRecord(path: string, home: string): RemovalRecord | null {
  let r: RemovalRecord | null;
  try { r = parse(readFileSync(recordFile(path, home), 'utf-8')); } catch { return null; }
  if (!r || !underRoot(r.path, home)) return null;
  try {
    const st = lstatSync(r.path);
    if (!st.isDirectory() || st.ino !== r.ino) return null;
  } catch { /* gone: what is left is git's own entry */ }
  return r;
}

/** Is `path` being deleted right now in this process. */
export const isRemovalRunning = (path: string): boolean => running.has(path) || running.has(key(path));

/** A removal of `path` started and has not finished. */
export function pendingRemoval(path: string, home: string = homedir()): boolean {
  return running.has(path) || running.has(key(path)) || readRecord(path, home) !== null;
}

async function writeRecord(record: RemovalRecord, home: string): Promise<void> {
  await fsp.mkdir(recordsDir(home), { recursive: true });
  const file = recordFile(record.path, home);
  await fsp.writeFile(`${file}.tmp`, JSON.stringify(record));
  await fsp.rename(`${file}.tmp`, file);
}

const forget = (path: string, home: string) => fsp.rm(recordFile(path, home), { force: true });

const exists = async (p: string) => { try { await fsp.lstat(p); return true; } catch { return false; } };

/** A file written, placed or moved into the folder after its removal was decided, that git does
 *  not ignore: someone's new work. `ctime` too: a moved or `cp -p` file keeps its old times. */
async function newerWork(root: string, since: number, ignored: readonly string[], dir = root): Promise<string | null> {
  let entries: import('node:fs').Dirent[];
  try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return null; }
  for (const e of entries) {
    if (e.name === 'node_modules' || e.name === '.git' || e.name === '.DS_Store') continue;
    const p = join(dir, e.name);
    // Deleting one name of a hard-linked build file moves the other's ctime (Rust `target/`).
    const rel = p.slice(root.length + 1);
    if (ignored.includes(e.isDirectory() ? `${rel}/` : rel)) continue;
    if (e.isDirectory()) {
      const hit = await newerWork(root, since, ignored, p);
      if (hit) return hit;
      continue;
    }
    const st = await fsp.lstat(p).catch(() => null);
    if (!st || Math.max(st.mtimeMs, st.ctimeMs, st.birthtimeMs) <= since) continue;
    // Ignored files go with any `git worktree remove`; with no git left to say, it counts as work.
    if ((await exists(join(root, '.git'))) && (await git(root, ['check-ignore', '-q', '--', rel])).code === 0) continue;
    return p;
  }
  return null;
}

/** What git still reads in the folder; null when it cannot (its `.git` is gone). */
async function status(path: string): Promise<{ clean: boolean; deletions: boolean } | null> {
  if (!(await exists(join(path, '.git')))) return null;
  const r = await git(path, ['status', '--porcelain']);
  if (r.code !== 0) return null;
  const lines = r.stdout.split('\n').filter(Boolean);
  return { clean: lines.length === 0, deletions: lines.some((l) => l[0] === 'D' || l[1] === 'D') };
}

/** Delete what a cut-off `git worktree remove` left, then git's own entry for it. */
async function finish(r: RemovalRecord, home: string): Promise<void> {
  if (await exists(r.path)) {
    const newer = await newerWork(r.path, r.startedAt, r.ignored ?? []);
    if (newer) {
      const now = await status(r.path);
      // Whole and clean again (restored, or nothing was deleted): an ordinary removal, git checks.
      if (now?.clean && (await git(r.path, ['symbolic-ref', '--quiet', 'HEAD'])).code === 0) {
        // A record of its own, so THIS removal can be cut off and finished too.
        await writeRecord({ ...r, startedAt: Date.now(), ignored: await ignoredPaths(r.path) }, home);
        const done = await git(r.repoPath, ['worktree', 'remove', r.path], { timeoutMs: REMOVE_TIMEOUT_MS });
        if (done.code === 0 || done.code === 128) await forget(r.path, home);
        if (done.code !== 0) throw new RemovalFailed('git_failed', `git worktree remove: ${done.stderr.trim().slice(0, 300) || `exit ${done.code}`}; ask again`);
        return;
      }
      // Whole with changes: nothing was deleted, so it is an ordinary checkout again.
      if (now && !now.deletions) await forget(r.path, home);
      throw new RemovalFailed('dirty', `${r.path} has work written after its removal started (${newer}): ${now && !now.deletions ? 'commit it first' : 'it is half removed, so move that file out of the folder and ask again'}`);
    }
    await fsp.rm(r.path, { recursive: true, force: true, maxRetries: 3 });
  }
  // The folder is gone: this drops this one entry (never `prune`, which drops others too).
  const done = await git(r.repoPath, ['worktree', 'remove', '--force', r.path]);
  // It fails harmlessly when git already dropped the entry; still listed, the record stays.
  if (done.code !== 0) {
    const listed = await listedWorktrees(r.repoPath);
    if (listed.has(r.path) || listed.has(key(r.path))) {
      throw new RemovalFailed('git_failed', `the folder is deleted but git still lists ${r.path}: ${done.stderr.trim().slice(0, 300) || `exit ${done.code}`}; ask again`);
    }
  }
  await forget(r.path, home);
}

function once(path: string, job: () => Promise<void>): Promise<void> {
  const k = key(path);
  const current = running.get(k);
  if (current) return current;
  const p = job().finally(() => running.delete(k));
  running.set(k, p);
  return p;
}

/**
 * Remove a worktree the caller has already found removable (clean, its commits kept), or finish
 * the removal of one that was cut off. A second call while it runs waits for the same one.
 */
export function removeWorktreeDurably(o: {
  repoPath: string; path: string; home?: string;
  /** When the caller STARTED checking that it may go: anything written since is new work. */
  checkedAt?: number;
  /** Tests stand in for git here. */
  remove?: (repoPath: string, path: string) => Promise<GitResult>;
}): Promise<void> {
  const home = o.home ?? homedir();
  const checkedAt = o.checkedAt ?? Date.now();
  return once(o.path, async () => {
    const started = readRecord(o.path, home);
    if (started) return finish(started, home);
    const st = await fsp.lstat(o.path).catch(() => null);
    if (st?.isDirectory() && underRoot(o.path, home)) {
      await writeRecord({ path: o.path, repoPath: o.repoPath, startedAt: checkedAt, ino: st.ino, ignored: await ignoredPaths(o.path) }, home);
    }
    // No --force: git itself refuses a tree with changes or untracked files.
    const r = await (o.remove ?? ((repo, path) => git(repo, ['worktree', 'remove', path], { timeoutMs: REMOVE_TIMEOUT_MS })))(o.repoPath, o.path);
    if (r.code === 0) { await forget(o.path, home); return; }
    // 128 is git's refusal BEFORE it deletes anything; every other end may have left half a folder.
    // Any other end that deleted nothing (a failed start, an early kill) leaves no record either.
    const now = r.code === 128 ? null : await status(o.path);
    if (r.code === 128 || (now && !now.deletions)) await forget(o.path, home);
    throw new RemovalFailed('git_failed', `git worktree remove: ${r.stderr.trim().slice(0, 300) || `exit ${r.code}`}`);
  });
}

/** Finish every removal that was cut off (a killed git, a restarted app). `busy` says why one must
 *  wait (a running process names it). Never throws. */
export async function finishPendingRemovals(o: { home?: string; only?: string; busy?: (path: string) => Promise<string | null> } = {}): Promise<{ removed: string[]; failed: Array<{ path: string; message: string }> }> {
  const home = o.home ?? homedir();
  const out = { removed: [] as string[], failed: [] as Array<{ path: string; message: string }> };
  let names: string[];
  try { names = await fsp.readdir(recordsDir(home)); } catch { return out; }
  for (const n of names) {
    if (!n.endsWith('.json')) continue;
    const raw = parse(await fsp.readFile(join(recordsDir(home), n), 'utf-8').catch(() => ''));
    if (!raw || running.has(key(raw.path)) || (o.only && key(raw.path) !== key(o.only))) continue;
    try {
      const r = readRecord(raw.path, home);
      // Another folder stands there now: the old record says nothing about it.
      if (!r) { await forget(raw.path, home); continue; }
      const why = o.busy ? await o.busy(r.path) : null;
      if (why) { out.failed.push({ path: r.path, message: `kept: ${why}` }); continue; }
      // Read AGAIN after that wait: finished meanwhile, a new worktree may stand at this path.
      await once(r.path, async () => {
        const now = readRecord(r.path, home);
        if (!now) return;
        await finish(now, home);
        out.removed.push(now.path);
      });
    } catch (err) {
      out.failed.push({ path: raw.path, message: (err as Error).message });
    }
  }
  return out;
}
