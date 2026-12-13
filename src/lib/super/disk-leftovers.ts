import { execFile } from 'node:child_process';
import { promises as fsp } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, sep } from 'node:path';
import { LEGACY_TEST_TMP_PREFIXES } from './test-tmp-prefixes.js';
import { productCouldOwn } from './product-tmp-prefixes.js';

/**
 * What finished super work leaves on disk (field 2026-10-21: the disk fell to 3.7 GB under
 * worktrees, Rust `target/` dirs, Chrome profile copies and test leftovers).
 *
 * MEASURED: the super worktrees under `~/.claude-worktrees/`, the Rust `target/` inside them,
 * Chrome's temp copies, this repo's own test temp folders, and `tmp/develop` run logs. REMOVED
 * (only by `super clean`, never by measuring): an ENDED child's worktree that is merged and clean
 * (git removes it, the branch stays), and our own test temp folders older than a day. Chrome and
 * every file of the system or of another program are only ever measured.
 */

export type LeftoverKind = 'worktree' | 'rust-target' | 'chrome-copy' | 'test-tmp' | 'develop-logs';

export interface Leftover {
  kind: LeftoverKind;
  /** One path, or the folder that holds them (test-tmp, chrome-copy). */
  path: string;
  bytes: number;
  /** How many folders, when one row stands for many. */
  count?: number;
  /** `super clean` may remove it (an ended, merged, clean child's worktree; old test temp). */
  removable: boolean;
}

/** Test temp older than this is a leftover (a running suite's folders are younger). */
export const TEST_TMP_MIN_AGE_MS = 24 * 60 * 60_000;

/**
 * The suite's own temp root: tests/setup/run-tmp.ts makes ONE `<tmp>/dc-testrun-XXXXXX`
 * per run, writes {@link TEST_RUN_MARKER} in it and points TMPDIR there, so every folder a test (or
 * the code it drives) makes lands inside it. The product never writes the marker: a folder with the
 * name AND the marker is a test's, whatever prefixes live inside it.
 */
export const TEST_RUN_PREFIX = 'dc-testrun-';
export const TEST_RUN_MARKER = '.dreamcontext-test-run';

/** mkdtemp appends exactly 6 characters. */
const MKDTEMP_TAIL = /^[A-Za-z0-9]{6}$/;

/**
 * A folder name left by a test before the marked root existed: `'test'` when only a test could
 * have made it, `'unsure'` when its prefix is a test's but the product makes the same name too
 * (product-tmp-prefixes.ts: `dc-media-`, `dc-agy-probe-`, ...), null when it is no test's.
 */
export function legacyTestTmp(name: string): 'test' | 'unsure' | null {
  if (name.length < 7 || !MKDTEMP_TAIL.test(name.slice(-6))) return null;
  const stem = name.slice(0, -6);
  // A one-word prefix (`push-`) is too generic to claim.
  if (!LEGACY_TEST_TMP_PREFIXES.includes(stem) || stem.split('-').filter(Boolean).length < 2) return null;
  return productCouldOwn(stem) ? 'unsure' : 'test';
}

/** A legacy name only a test could have made (the marked run root is checked on disk: {@link testTmpKind}). */
export function isOurTestTmp(name: string): boolean {
  return legacyTestTmp(name) === 'test';
}

/**
 * Names only this repo makes, for folders the generated list cannot name: its own `dc-` space
 * (prefixes a helper was handed, and tests since renamed), the runtime verify scripts' scratch
 * folders, and a listed prefix followed by the `<epoch ms>-<random>` of the older helpers.
 */
export function isOurTestLeftover(name: string): boolean {
  if (isOurTestTmp(name)) return true;
  // The random tail has a capital or a digit: `dc-design-calendar-design` is a named scratch folder.
  // A run root is claimed only with its marker (testTmpKind), never by this shape.
  if (/^dc-[A-Za-z0-9_]+(?:-[A-Za-z0-9_]+)*-(?=[a-z]*[A-Z0-9])[A-Za-z0-9]{6}$/.test(name)
    && !name.startsWith(TEST_RUN_PREFIX) && !productCouldOwn(name.slice(0, -6))) return true;
  if (/^(?:dc|dreamcontext)-verify-[A-Za-z0-9-]+$/.test(name)) return true;
  if (/^(?:dreamcontext-ios-sim|dc-child-eco-ring)-\d+$/.test(name)) return true;
  const stamped = /^(.+-)\d{13}(?:-[a-z0-9]{4,13})?$/.exec(name);
  // Two words here too: `shots-<epoch ms>` could be anyone's folder.
  return !!stamped && LEGACY_TEST_TMP_PREFIXES.includes(stamped[1]) && !productCouldOwn(stamped[1])
    && stamped[1].split('-').filter(Boolean).length >= 2;
}

/** One-word prefixes old test runs left behind. Too generic to claim by name: see the next one. */
const ONE_WORD_LEFTOVERS = /^(?:ff|halo|olr|pantry|pp|probe)-[A-Za-z0-9]{6}$/;

/** The names {@link isOursByContent} looks inside: never one the product could have made. */
function couldBeByContent(name: string): boolean {
  if (ONE_WORD_LEFTOVERS.test(name)) return true;
  return /^[a-z0-9-]+-home-[A-Za-z0-9]{6}$/.test(name) && !productCouldOwn(name.slice(0, -6));
}

/**
 * A name that is only LIKELY ours (a one-word prefix, any `…-home-XXXXXX`): claimed when what
 * is inside proves it, an empty folder or one holding dreamcontext's own data folder.
 */
async function isOursByContent(dir: string, name: string): Promise<boolean> {
  if (!couldBeByContent(name)) return false;
  try {
    const inside = await fsp.readdir(dir);
    if (!inside.length) return true;
    return inside.includes('.dreamcontext') || inside.includes('_dream_context');
  } catch {
    return false;
  }
}

/** What a direct child of the temp folder is, read from disk now. A symlink is never ours. */
export async function testTmpKind(dir: string): Promise<'run' | 'test' | 'unsure' | null> {
  const name = basename(dir);
  try { if (!(await fsp.lstat(dir)).isDirectory()) return null; } catch { return null; }
  if (name.startsWith(TEST_RUN_PREFIX)) {
    if (!MKDTEMP_TAIL.test(name.slice(TEST_RUN_PREFIX.length))) return null;
    try { return (await fsp.lstat(join(dir, TEST_RUN_MARKER))).isFile() ? 'run' : null; } catch { return null; }
  }
  if (legacyTestTmp(name) === 'unsure') return 'unsure';
  return isOurTestLeftover(name) || await isOursByContent(dir, name) ? 'test' : null;
}

/**
 * `paths` split into rounds where no path sits inside another of its round. GNU du counts a
 * directory once per call: asked about a worktree and its `target/` together, it prints only the
 * worktree, so the inner path measured 0 (BSD du prints both). Disjoint paths mean the same on both.
 */
export function disjointRounds(paths: readonly string[]): string[][] {
  const unique = [...new Set(paths)];
  // A path's depth is how many of the other paths are its ancestors, found by walking up its own
  // parents: linear in the paths. Comparing every pair froze the server for minutes once $TMPDIR
  // held tens of thousands of old test folders (each pair built a string and flattened it).
  const trim = (p: string) => (p.length > 1 && p.endsWith(sep) ? p.slice(0, -1) : p);
  const known = new Set(unique.map(trim));
  const rounds: string[][] = [];
  for (const p of unique) {
    let depth = 0;
    for (let d = dirname(trim(p)); ; d = dirname(d)) {
      if (known.has(d)) depth++;
      if (dirname(d) === d) break;
    }
    (rounds[depth] ??= []).push(p);
  }
  return rounds.filter(Boolean);
}

/** `du -sk` over paths, in chunks; a path du cannot read counts 0. Bytes per path. */
export function diskUsage(paths: readonly string[], timeoutMs = 60_000): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const chunks: string[][] = [];
  for (const round of disjointRounds(paths)) for (let i = 0; i < round.length; i += 200) chunks.push(round.slice(i, i + 200));
  return chunks.reduce<Promise<void>>((p, chunk) => p.then(() => new Promise<void>((done) => {
    execFile('du', ['-sk', ...chunk], { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 }, (_err, stdout) => {
      // du exits 1 when one path is unreadable but still prints the others.
      for (const line of String(stdout ?? '').split('\n')) {
        const m = /^(\d+)\t(.+)$/.exec(line);
        if (m) out.set(m[2], Number(m[1]) * 1024);
      }
      done();
    });
  })), Promise.resolve()).then(() => out);
}

async function dirs(dir: string): Promise<string[]> {
  try {
    return (await fsp.readdir(dir, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => join(dir, d.name));
  } catch {
    return [];
  }
}

/** Rust build dirs a few levels down a worktree (a `target/` beside a Cargo.toml). */
export async function rustTargets(root: string, depth = 3): Promise<string[]> {
  const found: string[] = [];
  const walk = async (d: string, left: number): Promise<void> => {
    let entries: import('node:fs').Dirent[];
    try { entries = await fsp.readdir(d, { withFileTypes: true }); } catch { return; }
    if (entries.some((e) => e.isFile() && e.name === 'Cargo.toml') && entries.some((e) => e.isDirectory() && e.name === 'target')) {
      found.push(join(d, 'target'));
    }
    if (left <= 0) return;
    for (const e of entries) {
      if (!e.isDirectory() || e.isSymbolicLink() || e.name === 'node_modules' || e.name === 'target' || e.name.startsWith('.')) continue;
      await walk(join(d, e.name), left - 1);
    }
  };
  await walk(root, depth);
  return found;
}

/** `dist/` build dirs a few levels down a worktree (never inside `node_modules` or `target`). The
 *  sweep strips one only when git ignores it (a tracked `dist` is source). */
export async function distDirs(root: string, depth = 3): Promise<string[]> {
  const found: string[] = [];
  const walk = async (d: string, left: number): Promise<void> => {
    let entries: import('node:fs').Dirent[];
    try { entries = await fsp.readdir(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (!e.isDirectory() || e.isSymbolicLink()) continue;
      if (e.name === 'dist') { found.push(join(d, e.name)); continue; }
      if (left <= 0 || e.name === 'node_modules' || e.name === 'target' || e.name.startsWith('.')) continue;
      await walk(join(d, e.name), left - 1);
    }
  };
  await walk(root, depth);
  return found;
}

export interface LeftoverPlaces {
  /** `~/.claude-worktrees`. */
  worktrees: string;
  /** os.tmpdir(). */
  tmp: string;
  /** Project roots whose `tmp/develop` holds run logs. */
  projects: readonly string[];
  /** Worktrees `super clean` may remove (ended, merged, clean children). */
  removableWorktrees?: ReadonlySet<string>;
  now?: number;
}

export function defaultPlaces(projects: readonly string[], removableWorktrees?: ReadonlySet<string>): LeftoverPlaces {
  return { worktrees: join(homedir(), '.claude-worktrees'), tmp: tmpdir(), projects, removableWorktrees };
}

/**
 * The test temp folders in `tmp` older than {@link TEST_TMP_MIN_AGE_MS}: `remove` holds the marked
 * run roots and the legacy folders only a test could have made; `unsure` the legacy-named ones
 * the product could have made too (counted, never removed).
 */
export async function scanTestTmp(tmp: string, now = Date.now()): Promise<{ remove: string[]; unsure: string[] }> {
  const remove: string[] = [];
  const unsure: string[] = [];
  for (const d of await dirs(tmp)) {
    const name = basename(d);
    // Cheap checks first: tens of thousands of folders on a real machine.
    if (!name.startsWith(TEST_RUN_PREFIX) && !legacyTestTmp(name) && !isOurTestLeftover(name) && !couldBeByContent(name)) continue;
    try { if (now - (await fsp.lstat(d)).mtimeMs < TEST_TMP_MIN_AGE_MS) continue; } catch { continue; /* raced */ }
    const kind = await testTmpKind(d);
    if (kind) (kind === 'unsure' ? unsure : remove).push(d);
  }
  return { remove, unsure };
}

/** Our removable test temp folders in `tmp`, older than {@link TEST_TMP_MIN_AGE_MS}. */
export async function oldTestTmp(tmp: string, now = Date.now()): Promise<string[]> {
  return (await scanTestTmp(tmp, now)).remove;
}

/**
 * A path's size is trusted this long while its {@link shapeOf} stays the same; past it the path is
 * measured again whatever its shape (growth deep inside a folder moves no top-level mtime). An
 * hour, against the ten-minute `du` of every path this replaces.
 */
export const SIZE_TRUST_MS = 3_600_000;
/** Bounded by the paths asked: an entry whose path is no longer asked leaves at the same call. */
const sizeMemo = new Map<string, { shape: string; bytes: number; at: number }>();

/**
 * A cheap fingerprint of a folder: its own mtime and each direct entry's name and mtime. A
 * `node_modules`, `dist` or `target` that appears, goes or is rebuilt moves it; `du` of the whole
 * tree is what it saves (75 worktrees, measured 2026-11-29: `du` was the Mac's second busiest
 * process every ten minutes). Null when the path cannot be read.
 */
export async function shapeOf(path: string): Promise<string | null> {
  try {
    const st = await fsp.lstat(path);
    if (!st.isDirectory()) return `f${st.mtimeMs}:${st.size}`;
    const names = (await fsp.readdir(path)).sort();
    const parts = await Promise.all(names.map(async (n) => {
      try { return `${n}:${(await fsp.lstat(join(path, n))).mtimeMs}`; } catch { return `${n}:-`; }
    }));
    return `d${st.mtimeMs}|${parts.join('|')}`;
  } catch {
    return null;
  }
}

/**
 * {@link diskUsage} that measures only the paths whose shape moved or whose size is older than
 * {@link SIZE_TRUST_MS}, plus every asked path that holds one of those (a worktree whose new
 * `desktop/src-tauri/target` is measured fresh is measured fresh too: its own shape does not see
 * a folder that deep). The rest answer from the last measurement.
 */
export async function memoDiskUsage(paths: readonly string[], now: number = Date.now()): Promise<Map<string, number>> {
  const unique = [...new Set(paths)];
  const shapes = await Promise.all(unique.map((p) => shapeOf(p)));
  const shapeAt = new Map(unique.map((p, i) => [p, shapes[i]]));
  const trim = (p: string) => (p.length > 1 && p.endsWith(sep) ? p.slice(0, -1) : p);
  const stale = new Set<string>();
  for (const p of unique) {
    const m = sizeMemo.get(p);
    const shape = shapeAt.get(p);
    if (!(m && shape && m.shape === shape && now >= m.at && now - m.at < SIZE_TRUST_MS)) stale.add(p);
  }
  // A stale path makes every asked path above it stale.
  const askedTrimmed = new Map(unique.map((p) => [trim(p), p]));
  for (const p of [...stale]) {
    for (let d = dirname(trim(p)); ; d = dirname(d)) {
      const up = askedTrimmed.get(d);
      if (up !== undefined) stale.add(up);
      if (dirname(d) === d) break;
    }
  }
  const out = new Map<string, number>();
  for (const p of unique) if (!stale.has(p)) out.set(p, (sizeMemo.get(p) as { bytes: number }).bytes);
  if (stale.size) {
    const fresh = await diskUsage([...stale]);
    for (const p of stale) {
      const bytes = fresh.get(p);
      if (bytes === undefined) { sizeMemo.delete(p); continue; }
      out.set(p, bytes);
      const shape = shapeAt.get(p);
      if (shape) sizeMemo.set(p, { shape, bytes, at: now });
      else sizeMemo.delete(p);
    }
  }
  // A folder that is gone, or no longer asked about, leaves the memo with it.
  const asked = new Set(unique);
  for (const p of [...sizeMemo.keys()]) if (!asked.has(p)) sizeMemo.delete(p);
  return out;
}

/** Every leftover, largest first. */
export async function measureLeftovers(p: LeftoverPlaces): Promise<Leftover[]> {
  const now = p.now ?? Date.now();
  const worktrees = await dirs(p.worktrees);
  const targets = (await Promise.all(worktrees.map((w) => rustTargets(w)))).flat();
  const tmpDirs = await dirs(p.tmp);
  const chrome = tmpDirs.filter((d) => /\/com\.google\.Chrome\.[^/]*$/.test(d));
  const tests = await oldTestTmp(p.tmp, now);
  const develop = p.projects.map((r) => join(r, 'tmp', 'develop'));
  const sizes = await memoDiskUsage([...worktrees, ...targets, ...chrome, ...tests, ...develop], now);
  const size = (x: string) => sizes.get(x) ?? 0;
  const rows: Leftover[] = [
    ...worktrees.map((w) => ({ kind: 'worktree' as const, path: w, bytes: size(w), removable: !!p.removableWorktrees?.has(w) })),
    ...targets.map((t) => ({ kind: 'rust-target' as const, path: t, bytes: size(t), removable: false })),
    ...develop.filter((d) => sizes.has(d)).map((d) => ({ kind: 'develop-logs' as const, path: d, bytes: size(d), removable: false })),
  ];
  if (chrome.length) rows.push({ kind: 'chrome-copy', path: p.tmp, bytes: chrome.reduce((n, d) => n + size(d), 0), count: chrome.length, removable: false });
  if (tests.length) rows.push({ kind: 'test-tmp', path: p.tmp, bytes: tests.reduce((n, d) => n + size(d), 0), count: tests.length, removable: true });
  return rows.filter((r) => r.bytes > 0).sort((a, b) => b.bytes - a.bytes);
}

/** `super state` never waits on `du`: it shows the last measurement and starts the next one. */
export const LEFTOVERS_TTL_MS = 10 * 60_000;
let cache: { at: number; top: Leftover[] } | null = null;
let measuring: Promise<void> | null = null;

export function cachedLeftovers(places: () => LeftoverPlaces, now = Date.now()): { measuredAt: number | null; top: Leftover[] } {
  if ((!cache || now - cache.at > LEFTOVERS_TTL_MS) && !measuring) {
    measuring = measureLeftovers(places())
      .then((rows) => { cache = { at: Date.now(), top: rows.slice(0, 5) }; })
      .catch(() => undefined)
      .finally(() => { measuring = null; });
  }
  return { measuredAt: cache?.at ?? null, top: cache?.top ?? [] };
}

/** Forget the last measurement (after a clean, and in tests). */
export function forgetLeftovers(): void {
  cache = null;
  sizeMemo.clear();
}
