// bench-202611 store layout, the disk guard and THE refusal every runner calls before it starts a hook
// or a CLI (plan hafiza-en-iyi C4, SG2).
//
// Exports (stable, W2 lanes import them by these names):
//   storeRoot(home?)                 ~/.dreamcontext/eval-frozen/bench-202611, mode 0700, created on demand
//   storePaths(home?)                the store's folders (transcripts, manifest, snapshots, cases, receipts, …)
//   assertRunnable({ cwd, brain, peers }, opts?)
//                                    throws RefusedPath unless every path is inside the store and none is
//                                    (or holds, or sits inside) a path the REAL ~/.dreamcontext/vaults.json or
//                                    linked-repos.json lists
//   ensureFreeSpace(minBytes = 1.5e9, reader?, dir?)
//                                    throws DiskFullError with a plain message under the minimum
//   isAllowedWritePlace(path, { home?, scratchHome?, live? })
//                                    the store, the scratch HOME or the system temp root (judge and shim call
//                                    folders live there by design), never a registered vault or linked repo:
//                                    registered places win over the temp-root allowance
//
// Owner data lives only under the store (D14). Nothing here is imported by `src/`.

import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { DiskFullError, freeBytes, mkdir0700, realHome } from '../lib.js';

export { DiskFullError };

export const BENCH_EPOCH = 'bench-202611';
export const MIN_FREE_BYTES = 1.5e9;

export class RefusedPath extends Error {}

/** The file at the store root (and its parent) that tells a disk cleanup this is not a cache. */
export const KEEP_NOTE = 'DO-NOT-DELETE.md';
export const KEEP_TEXT = [
  '# Do not delete: this is not a cache',
  '',
  'The memory exam of dreamcontext lives here. It holds the ONLY copies of session transcripts',
  'Claude Code has since expired (30 days), the frozen case set and every measured run. None of it',
  'can be rebuilt. A disk cleanup deleted bench-202611 on 21 Nov 2026 and lost all of it.',
  '',
  'Need disk space? Ask the owner first. Safe to delete inside it: only `scratch/` and `clones/`',
  '(rebuilt per run).',
  '',
].join('\n');

/** The store root, created 0700 on first use, with its keep note. `MEMORY_EVAL_HOME` (lib.realHome) moves it for tests. */
export function storeRoot(home: string = realHome()): string {
  const root = mkdir0700(storeDir(home));
  for (const dir of [root, dirname(root)]) {
    const note = join(dir, KEEP_NOTE);
    if (!existsSync(note)) writeFileSync(note, KEEP_TEXT, { mode: 0o644 });
  }
  return root;
}

/** The store root's path, without creating it. */
export const storeDir = (home: string = realHome()): string => join(home, '.dreamcontext', 'eval-frozen', BENCH_EPOCH);

export function storePaths(home: string = realHome()) {
  const root = storeRoot(home);
  return {
    root,
    transcripts: join(root, 'transcripts'),
    manifest: join(root, 'transcripts', 'manifest.json'),
    snapshots: join(root, 'snapshots'),
    clones: join(root, 'clones'),
    cases: join(root, 'cases.jsonl'),
    labels: join(root, 'labels.jsonl'),
    heldReads: join(root, 'held-reads.log'),
    results: join(root, 'results'),
    receipts: join(root, 'receipts'),
    scratch: join(root, 'scratch'),
    spend: join(root, 'spend.jsonl'),
  };
}

/** A path as the OS resolves it (symlinks followed); a path that does not exist yet keeps its nearest existing parent's real path. */
export function realOf(p: string): string {
  let cur = resolve(p);
  const tail: string[] = [];
  while (!existsSync(cur) && dirname(cur) !== cur) { tail.unshift(cur.slice(dirname(cur).length + 1)); cur = dirname(cur); }
  let real = cur;
  try { real = realpathSync(cur); } catch { /* keep resolved */ }
  return tail.length ? join(real, ...tail) : real;
}

export const isInside = (child: string, parent: string): boolean => child === parent || child.startsWith(parent.endsWith(sep) ? parent : `${parent}${sep}`);

/** Every path the real registries name (vault projects, their brains, linked repos), resolved. */
export function livePaths(home: string = homedir()): string[] {
  const out: string[] = [];
  const read = (p: string): unknown => { try { return JSON.parse(readFileSync(p, 'utf-8')); } catch { return null; } };
  const v = read(join(home, '.dreamcontext', 'vaults.json')) as { vaults?: Array<{ path?: unknown }> } | null;
  for (const e of v?.vaults ?? []) if (typeof e?.path === 'string' && e.path) out.push(realOf(e.path));
  const l = read(join(home, '.dreamcontext', 'linked-repos.json')) as { repos?: Record<string, unknown> } | null;
  for (const p of Object.values(l?.repos ?? {})) if (typeof p === 'string' && p) out.push(realOf(p));
  return [...new Set(out)];
}

export interface RunnablePaths { cwd: string; brain: string; peers?: readonly string[] }
export interface RunnableOptions {
  /** Store root (default storeRoot()). */
  store?: string;
  /** The live registry's paths (default: read from the REAL home, never the scratch HOME). */
  live?: readonly string[];
}

/**
 * The one refusal (C4, SG2): a working folder, a resolved brain or a registered peer is runnable only
 * when it lies inside the store, and is not, does not hold and does not sit inside any path the live
 * registry lists. Throws RefusedPath naming the first offending path.
 */
export function assertRunnable(p: RunnablePaths, o: RunnableOptions = {}): void {
  const store = realOf(o.store ?? storeRoot());
  const live = o.live ?? livePaths(homedir());
  const all: Array<[string, string]> = [['cwd', p.cwd], ['brain', p.brain], ...(p.peers ?? []).map((x, i) => [`peer ${i}`, x] as [string, string])];
  for (const [what, raw] of all) {
    if (typeof raw !== 'string' || !raw) throw new RefusedPath(`${what}: empty path`);
    const real = realOf(raw);
    if (!isInside(real, store) || real === store) throw new RefusedPath(`${what} ${real} is outside the bench store ${store}: a replay runs only on copies inside it.`);
    for (const l of live) {
      if (isInside(real, l) || isInside(l, real)) throw new RefusedPath(`${what} ${real} is a live registered path (${l}): a replay never runs on a real vault or linked repo.`);
    }
  }
}

/** Every step that writes calls this first: at least `minBytes` free, or a plain message and a stop. */
export function ensureFreeSpace(minBytes: number = MIN_FREE_BYTES, reader: (dir: string) => number = freeBytes, dir: string = realHome()): number {
  const have = reader(dir);
  if (have < minBytes) {
    throw new DiskFullError(`Only ${(have / 1024 ** 3).toFixed(2)} GB free under ${dir}; this step needs at least ${(minBytes / 1024 ** 3).toFixed(2)} GB. Free some disk and run again.`);
  }
  return have;
}

/**
 * Where a harness step may write: the store, the scratch HOME, or the system temp root (the 0700
 * call folders), and never a registered place. A path inside (or holding) a registered vault or
 * linked repo is refused even when it sits under the temp root: registered places win.
 */
export function isAllowedWritePlace(p: string, o: { home?: string; scratchHome?: string; live?: readonly string[] } = {}): boolean {
  const real = realOf(p);
  const live = o.live ?? livePaths(homedir());
  if (live.some((l) => isInside(real, l) || isInside(l, real))) return false;
  const allowed = [realOf(storeDir(o.home ?? realHome())), realOf(tmpdir()), ...(o.scratchHome ? [realOf(o.scratchHome)] : [])];
  return allowed.some((a) => isInside(real, a));
}
