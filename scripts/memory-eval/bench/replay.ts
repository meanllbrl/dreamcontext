// Replay (plan hafiza-en-iyi C5): one measured build's real prompt hook on one case's turn-time clone,
// isolated from the machine, every model call through the shim, the result a `Delivered` record.
//
//   vite-node --script scripts/memory-eval/bench/replay.ts --build <tree>|installed [--build …] [--runs 1]
//       [--cases id,id] [--kinds agenda,quote] [--shape claude|codex] [--parallel 4] [--cap 5] [--confirm]
//       [--latency 40] [--name <label>]
//
// Exports (stable):
//   buildOf(tree, o?)          builds the dist itself from that tree (a detached git worktree of its HEAD under
//                              $TMPDIR/hafiza-en-iyi/builds/<commit>, node_modules linked, `npm run build:cli`),
//                              refuses when a file the memory hash matches is dirty or untracked, and stamps
//                              { commit, memoryHash } on the build; refuses while a replay runs
//   installedBuild(o?)         an installed package under a global root; its entry sha is re-read before
//                              every replay (assertInstalledUnchanged) and a change stops the run
//   pinPackage(store, tgz)     installs one npm pack tarball into the store as the exam's B (`--pin <tgz>`)
//   pinnedBuild(store)         the exam's B, `--build installed`: the pinned copy, never the global install
//   entryShaOf(root)           sha256 over the entry file `dist/index.js` and the bundle it loads `dist/cli.js`
//   replay(build, case, run, clone, o) -> ReplayRow
//   replayRuns(plan)           many cases x builds x runs, interleaved, four at a time, under the replay lock
//   latencySample(plan, n)     serial, builds interleaved, load average beside it (informational)
//   loadTurnClone()            W2 L1's turnClone through a dynamic import (typed by TurnClone)
//   topicOf(raw)               the turn's topic (an About/Reply header's line or quote, a task's slug)
//   liveCloudConsent(vault)    the owner's own consent for that vault (tier + rerank), read from the real config
//   runHook(...)               one hook process, its own process group, killed at the timeout
//
// Per replay: a fresh APFS copy of the clone (and of its stand-in repo, whose link record is pointed at the
// copy) inside the store; assertRunnable on the working folder, the brain and every peer; a scratch HOME
// holding only the spend settings, a link to the shared model clone, the measured build's own consent grant
// (only for a vault the owner consented for, D6 and r3 security) and, for a peer case, a registry of the
// peer clones; a bin folder (installBin) with the shim and the recording `npm`; every hook started with
// hookEnv() and the case's surface profile. The session is warmed with the case's prior prompts, output
// discarded and NO booking open (the shim refuses their model calls, the same for every build, D11; the
// hook still records the previous owner turn); a `long-session` case instead replays its priors with
// real delivery, booked, and keeps what each delivered. `--book-priors` books every case's priors as
// live runs them (their judges decide, so the session state the measured turn meets is live's). The measured turn books first (SpendGuard), opens
// the booking file the shim checks, and settles with what the shim recorded; a call the hook killed
// leaves its booking open at its limit.

import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, lstatSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { constants as osConstants, homedir, loadavg, tmpdir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import {
  Args, REPO, SpendGuard, isMain, mkdir0700, pool, readJsonl, realHome, rmrf, sha256, write0600, writeJsonl,
} from '../lib.js';
import { recallKeyEnv } from '../delivery.js';
import { HookEnvRefused, hookEnv, installBin, npmCalls } from './hook-env.js';
import { parseDelivery } from './parse-delivery.js';
import { MIN_FREE_BYTES, RefusedPath, assertRunnable, ensureFreeSpace, storeRoot } from './paths.js';
import {
  buildIdentity, isProblem, isTreeBuild, readCases,
  type Build, type Case, type Clone, type Delivered, type InstalledBuild, type KindName, type ShimRecord, type TreeBuild, type TurnClone,
} from './schema.js';
import { surfaceProfile } from './surface-env.js';
import { vaultIdOf } from '../../../src/lib/when-lines.js';

export const SHIM = join(REPO, 'scripts', 'memory-eval', 'bench', 'shim', 'claude.mjs');
export const SHIM_CONFIG_ENV = 'MEMORY_BENCH_SHIM_CONFIG';
/**
 * The variables the shim's forwarded call takes from the config (shim/claude.mjs CALL_ENV_KEYS: its
 * SHIM_ENV_KEYS without PATH and HOME). Mirrored, the shim being plain node; memory-bench-shim.test.ts
 * keeps them equal. USER and LOGNAME: the macOS Keychain sign-in lookup fails without them (W3).
 */
export const SHIM_CALL_ENV_KEYS: readonly string[] = Object.freeze(['TMPDIR', 'LANG', 'CLAUDE_CONFIG_DIR', 'USER', 'LOGNAME']);
/** The hook's own cutoff is 120 s; a replayed hook gets a little more before it is a `problem`. */
export const HOOK_TIMEOUT_MS = 150_000;
/** One measured turn's booking (a Haiku judge call is a few tenths of a cent; two tries at most). */
export const TURN_MAX_USD = 0.05;
export const buildsRoot = (): string => join(tmpdir(), 'hafiza-en-iyi', 'builds');

export class BuildRefused extends Error {}
export class InstalledChanged extends Error {}
export class JournalBuildChanged extends Error {}
export class ReplayLocked extends Error {}

// ─── the memory hash (plain node module, loaded at run time) ────────────────

interface HashModule { memoryHash(repoRoot: string): string; dirtyMemoryFiles(repoRoot: string): string[] }
let hashMod: Promise<HashModule> | null = null;
/** scripts/memory-gate-hash.mjs, the one place the hash is computed (C8). */
export function gateHash(): Promise<HashModule> {
  hashMod ??= import(pathToFileURL(join(REPO, 'scripts', 'memory-gate-hash.mjs')).href) as Promise<HashModule>;
  return hashMod;
}

// ─── the clone (W2 L1, dynamic import) ──────────────────────────────────────

/** turnClone from snapshot.ts, loaded at run time so this lane compiles and tests without it (C5). */
export async function loadTurnClone(): Promise<TurnClone> {
  const spec = './snapshot.js';
  const m = (await import(/* @vite-ignore */ spec)) as { turnClone?: TurnClone };
  if (typeof m.turnClone !== 'function') throw new Error('snapshot.ts exports no turnClone');
  return m.turnClone;
}

// ─── builds ─────────────────────────────────────────────────────────────────

const git = (cwd: string, args: string[]): string => {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf-8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} in ${cwd}: ${(r.stderr || '').trim()}`);
  return r.stdout.trim();
};

export const lockPath = (store: string): string => join(store, 'replay.lock');

function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
}

/** A replay holds this while it runs; buildOf refuses while it is held (never build while a replay runs). */
export function replayLockHeld(store: string): { pid: number; at: string } | null {
  try {
    const v = JSON.parse(readFileSync(lockPath(store), 'utf-8')) as { pid: number; at: string };
    return Number.isInteger(v.pid) && pidAlive(v.pid) ? v : null;
  } catch { return null; }
}

export function acquireReplayLock(store: string): () => void {
  const held = replayLockHeld(store);
  if (held && held.pid !== process.pid) throw new ReplayLocked(`another replay (pid ${held.pid}, since ${held.at}) is running; replays are never timed or run two at once`);
  const p = lockPath(store);
  write0600(p, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
  hookExitCleanup();
  liveLocks.add(p);
  return () => { liveLocks.delete(p); rmSync(p, { force: true }); };
}

// ─── temporary folders, however the run ends ────────────────────────────────
// A `finally` never runs when the process dies of a signal, a timeout's kill or a process.exit from a
// failed sibling: 51 run copies and clones piled up that way (22 Nov to 2 Dec), the disk filled and a
// gate stopped at case 20. Every temporary folder is registered while it lives; the process's exit
// (normal, uncaught error, process.exit) and SIGINT/SIGTERM/SIGHUP delete what is still registered.
// A SIGKILL or power loss leaves them: replayRuns sweeps those at its next start, under the lock.

const liveDirs = new Set<string>();
const liveLocks = new Set<string>();
let exitHooked = false;

/** Deletes every registered temporary folder and lock (synchronous: it runs inside 'exit'). */
export function cleanupLive(): void {
  for (const d of liveDirs) rmrf(d);
  liveDirs.clear();
  for (const l of liveLocks) rmSync(l, { force: true });
  liveLocks.clear();
}

function hookExitCleanup(): void {
  if (exitHooked) return;
  exitHooked = true;
  process.on('exit', cleanupLive);
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    process.on(sig, () => { cleanupLive(); process.exit(128 + (osConstants.signals[sig] ?? 15)); });
  }
}

/** Registers a temporary folder; the returned function deletes it and unregisters it. */
export function trackTemp(dir: string): () => void {
  hookExitCleanup();
  liveDirs.add(dir);
  return () => { rmrf(dir); liveDirs.delete(dir); };
}

/** Marks a keepCopy run copy, so the start sweep leaves it. */
export const KEEP_MARK = '.keep';

/**
 * Leftovers of runs that died without cleaning (SIGKILL, power loss): every run copy under
 * scratch/runs and, when the clones are the store's own (`clones`), every clone. Called only with the
 * replay lock held, so no other replay is using them. A symlink is unlinked, never followed; a
 * keepCopy copy (KEEP_MARK) is left.
 */
export function sweepLeftovers(store: string, o: { clones: boolean }): number {
  let n = 0;
  for (const root of [join(store, 'scratch', 'runs'), ...(o.clones ? [join(store, 'clones')] : [])]) {
    let names: string[] = [];
    try { if (lstatSync(root).isSymbolicLink()) continue; names = readdirSync(root); } catch { continue; }
    for (const name of names) {
      const d = join(root, name);
      if (existsSync(join(d, KEEP_MARK))) continue; // a keepCopy copy: kept on purpose
      rmrf(d); n++;
    }
  }
  return n;
}

export interface BuildOfOptions {
  /** Parent of the build folders (default $TMPDIR/hafiza-en-iyi/builds). */
  root?: string;
  /** The store whose replay lock is checked (default storeRoot()). */
  store?: string;
  /** Puts the tree's HEAD into `dir` (default: `git worktree add --detach`). */
  exportTree?: (tree: string, commit: string, dir: string) => void;
  /** Builds the dist in `dir` (default: `npm run build:cli`). */
  buildCommand?: (dir: string) => void;
  /** Free-space reader for the 1.5 GB guard (tests). */
  freeBytes?: (dir: string) => number;
  log?: (s: string) => void;
}

export type BuiltTree = TreeBuild & { root: string };

/**
 * The only maker of a TreeBuild (C5): refuses a tree whose memory-matched files are dirty or
 * untracked (the hash is of the working tree; the build is of HEAD, so the two agree only then),
 * builds HEAD in its own folder, checks the built folder hashes the same, and stamps the identity.
 */
export async function buildOf(tree: string, o: BuildOfOptions = {}): Promise<BuiltTree> {
  const abs = resolve(tree);
  const top = git(abs, ['rev-parse', '--show-toplevel']);
  const h = await gateHash();
  const dirty = h.dirtyMemoryFiles(top);
  if (dirty.length) throw new BuildRefused(`${top}: memory files are dirty or untracked (${dirty.slice(0, 5).join(', ')}${dirty.length > 5 ? ', …' : ''}); commit them first: a build is bound to its commit and memory hash.`);
  const store = o.store ?? storeRoot();
  const held = replayLockHeld(store);
  if (held) throw new ReplayLocked(`a replay (pid ${held.pid}) is running; never build while a replay runs`);
  const commit = git(top, ['rev-parse', 'HEAD']);
  const memoryHash = h.memoryHash(top);
  const dir = join(o.root ?? buildsRoot(), commit);
  const stamp = join(dir, '.bench-build.json');
  const dist = join(dir, 'dist', 'index.js');
  const log = o.log ?? ((s: string) => console.log(s));
  const id = `tree-${commit.slice(0, 9)}`;
  try {
    const s = JSON.parse(readFileSync(stamp, 'utf-8')) as { commit?: string; memoryHash?: string };
    if (s.commit === commit && s.memoryHash === memoryHash && existsSync(dist)) return { id, dist, commit, memoryHash, root: dir };
  } catch { /* not built yet */ }
  ensureFreeSpace(MIN_FREE_BYTES, o.freeBytes, dirname(dir));
  if (existsSync(dir)) {
    rmrf(dir);
    spawnSync('git', ['-C', top, 'worktree', 'prune'], { encoding: 'utf-8' });
  }
  mkdir0700(dirname(dir));
  (o.exportTree ?? ((t, c, d) => { git(t, ['worktree', 'add', '--detach', d, c]); }))(top, commit, dir);
  if (!existsSync(join(dir, 'node_modules'))) {
    const nm = existsSync(join(top, 'node_modules')) ? join(top, 'node_modules') : join(REPO, 'node_modules');
    if (existsSync(nm)) symlinkSync(nm, join(dir, 'node_modules'));
  }
  log(`build ${id}: building ${dir}`);
  (o.buildCommand ?? ((d) => {
    const r = spawnSync('npm', ['run', 'build:cli'], { cwd: d, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] });
    if (r.status !== 0) throw new BuildRefused(`npm run build:cli failed in ${d}: ${(r.stderr || r.stdout || '').trim().slice(-600)}`);
  }))(dir);
  if (!existsSync(dist)) throw new BuildRefused(`${dir}: the build wrote no dist/index.js`);
  const built = h.memoryHash(dir);
  if (built !== memoryHash) throw new BuildRefused(`${dir}: the built folder's memory hash ${built.slice(0, 12)} differs from the tree's ${memoryHash.slice(0, 12)}`);
  write0600(stamp, JSON.stringify({ commit, memoryHash, builtAt: new Date().toISOString() }, null, 2));
  return { id, dist, commit, memoryHash, root: dir };
}

/** The package folder a build's dist sits in (`<root>/dist/index.js`). */
export const rootOfBuild = (b: Build): string => dirname(dirname(b.dist));

/** sha256 over the entry `dist/index.js` and the bundle it loads, `dist/cli.js` (the entry is a 1 KB loader). */
export function entryShaOf(root: string): string {
  const entry = join(root, 'dist', 'index.js');
  const bundle = join(root, 'dist', 'cli.js');
  const parts = [sha256(readFileSync(entry))];
  if (existsSync(bundle)) parts.push(sha256(readFileSync(bundle)));
  return sha256(parts.join(':'));
}

export function packageVersion(root: string): string {
  try { return String((JSON.parse(readFileSync(join(root, 'package.json'), 'utf-8')) as { version?: unknown }).version ?? ''); } catch { return ''; }
}

export type Installed = InstalledBuild & { root: string; version: string };

export function npmRootGlobal(): string {
  const r = spawnSync('npm', ['root', '-g'], { encoding: 'utf-8' });
  const p = (r.stdout || '').trim();
  if (r.status !== 0 || !p) throw new Error(`npm root -g failed: ${(r.stderr || '').trim()}`);
  return p;
}

/** The only maker of an InstalledBuild (C5): the package the owner's hooks run today. */
export function installedBuild(o: { globalRoot?: string } = {}): Installed {
  const root = join(o.globalRoot ?? npmRootGlobal(), 'dreamcontext');
  const dist = join(root, 'dist', 'index.js');
  if (!existsSync(dist)) throw new Error(`${root} holds no dist/index.js: is dreamcontext installed globally?`);
  const version = packageVersion(root);
  return { id: `installed-${version || 'unknown'}`, dist, entrySha: entryShaOf(root), root, version };
}

// ─── the exam's own pinned copy of B ────────────────────────────────────────
//
// B is never the machine's global install: that one is reinstalled by other work (20 Nov 23:26 and
// 22 Nov 11:11, both mid-run, each voiding or stopping a B run). The exam installs ONE npm pack
// tarball into its own store (`pinned/<tarball sha>/prefix`, a `npm i -g --prefix` exactly as the
// global install is made) and `installed` means that copy; nothing outside the exam changes it.

export const pinnedRoot = (store: string): string => join(store, 'pinned');
const pinnedCurrent = (store: string): string => join(pinnedRoot(store), 'CURRENT');
const pinnedPrefix = (store: string, id: string): string => join(pinnedRoot(store), id, 'prefix');

export class NoPinnedBuild extends Error {}

export type NpmInstall = (prefix: string, tarball: string) => { status: number | null; stderr: string };
const npmInstallGlobal: NpmInstall = (prefix, tarball) => {
  const r = spawnSync('npm', ['install', '-g', '--prefix', prefix, tarball, '--no-audit', '--no-fund', '--prefer-offline'], { encoding: 'utf-8' });
  return { status: r.status, stderr: r.stderr || '' };
};

/** Installs `tarball` as the exam's B (idempotent per tarball sha) and makes it the current pin. */
export function pinPackage(store: string, tarball: string, o: { install?: NpmInstall } = {}): Installed {
  const bytes = readFileSync(tarball);
  const id = sha256(bytes).slice(0, 16);
  const dir = join(pinnedRoot(store), id);
  const prefix = pinnedPrefix(store, id);
  if (!existsSync(join(prefix, 'lib', 'node_modules', 'dreamcontext', 'dist', 'index.js'))) {
    rmrf(dir);
    mkdir0700(dir);
    const copy = join(dir, 'package.tgz');
    writeFileSync(copy, bytes, { mode: 0o600 });
    const r = (o.install ?? npmInstallGlobal)(prefix, copy);
    if (r.status !== 0) { rmrf(dir); throw new Error(`pinning ${basename(tarball)} failed: ${r.stderr.trim().slice(-400)}`); }
  }
  const b = installedBuild({ globalRoot: join(prefix, 'lib', 'node_modules') });
  write0600(join(dir, 'pin.json'), JSON.stringify({ tarball: basename(tarball), tarballSha: sha256(bytes), entrySha: b.entrySha, version: b.version, pinnedAt: new Date().toISOString() }, null, 2));
  write0600(pinnedCurrent(store), `${id}\n`);
  return b;
}

/** The exam's B: the current pinned copy; no pin refuses (never falls back to the global install). */
export function pinnedBuild(store: string): Installed {
  const id = existsSync(pinnedCurrent(store)) ? readFileSync(pinnedCurrent(store), 'utf-8').trim() : '';
  if (!/^[0-9a-f]{16}$/.test(id)) throw new NoPinnedBuild(`no pinned B in ${pinnedRoot(store)}: pin one with replay.ts --pin <dreamcontext-x.y.z.tgz> (the exam never measures the global install)`);
  return installedBuild({ globalRoot: join(pinnedPrefix(store, id), 'lib', 'node_modules') });
}

/** Re-read before every run: the installed package changed under the run (an upgrade ran) = stop. */
export function assertInstalledUnchanged(b: InstalledBuild): void {
  const now = entryShaOf(rootOfBuild(b));
  if (now !== b.entrySha) throw new InstalledChanged(`the installed package changed during the run (entry sha ${b.entrySha.slice(0, 12)} -> ${now.slice(0, 12)}): every row of this run is void; stop and find what upgraded it.`);
}

// ─── consent and the scratch HOME ───────────────────────────────────────────

export interface LiveConsent { tier: string; rerankModel: string | null }

/**
 * The owner's own consent for a vault (D6): the registry gives its project folder, the real
 * recall-cloud.json its consent (key `<real _dream_context path>#<id>`). Null = he never consented, so
 * no clone of it is granted and its content is never sent for embedding (r3 security). Read only.
 */
export function liveCloudConsent(vault: string, home: string = homedir()): LiveConsent | null {
  const read = (p: string): unknown => { try { return JSON.parse(readFileSync(p, 'utf-8')); } catch { return null; } };
  const reg = read(join(home, '.dreamcontext', 'vaults.json')) as { vaults?: Array<{ name?: unknown; path?: unknown }> } | null;
  const entry = (reg?.vaults ?? []).find((v) => typeof v.path === 'string' && (v.name === vault || basename(v.path) === vault));
  if (!entry || typeof entry.path !== 'string') return null;
  let ctx: string;
  try { ctx = realpathSync(join(entry.path, '_dream_context')); } catch { return null; }
  const cfg = read(join(home, '.dreamcontext', 'recall-cloud.json')) as { vaults?: Record<string, { tier?: unknown; rerankModel?: unknown }> } | null;
  const key = Object.keys(cfg?.vaults ?? {}).find((k) => k.startsWith(`${ctx}#`));
  const c = key ? cfg!.vaults![key]! : null;
  if (!c || typeof c.tier !== 'string') return null;
  return { tier: c.tier, rerankModel: typeof c.rerankModel === 'string' ? c.rerankModel : null };
}

/** The live `_dream_context` of a registered vault (by name or folder name), real path; null when not registered. */
export function liveContextRoot(vault: string, home: string = homedir()): string | null {
  let reg: { vaults?: Array<{ name?: unknown; path?: unknown }> } | null = null;
  try { reg = JSON.parse(readFileSync(join(home, '.dreamcontext', 'vaults.json'), 'utf-8')); } catch { return null; }
  const entry = (reg?.vaults ?? []).find((v) => typeof v.path === 'string' && (v.name === vault || basename(v.path) === vault));
  if (!entry || typeof entry.path !== 'string') return null;
  try { return realpathSync(join(entry.path, '_dream_context')); } catch { return null; }
}

/** The live store's text of a registered vault, or null (not registered, no store, a symlink). */
function liveWhenLinesText(vault: string, home: string): string | null {
  const live = liveContextRoot(vault, home);
  if (!live) return null;
  const src = join(home, '.dreamcontext', 'when-lines', `${vaultIdOf(live)}.jsonl`);
  try { if (!lstatSync(src).isSymbolicLink()) return readFileSync(src, 'utf-8'); } catch { /* no store */ }
  return null;
}

/**
 * The exam's frozen needed-when copies: `<store>/when-lines/`, one `<vault>.jsonl` per vault that had a
 * store, and `manifest.json` naming EVERY vault frozen with its state (`frozen` or `no-store`), so a
 * vault with no store is told apart from one never frozen.
 */
export const frozenWhenLinesDir = (store: string): string => join(store, 'when-lines');
const frozenWhenFile = (dir: string, vault: string): string => join(dir, `${safe(vault)}.jsonl`);
const WHEN_MANIFEST = 'manifest.json';
export type FrozenWhenState = 'frozen' | 'no-store';

export class WhenLinesUnregistered extends Error {}

function readFrozenWhenLines(dir: string, vault: string): string | null {
  const p = frozenWhenFile(dir, vault);
  try { if (!lstatSync(p).isSymbolicLink()) return readFileSync(p, 'utf-8'); } catch { /* the vault had no store when frozen */ }
  return null;
}

/** The frozen vaults and their states; null when nothing was frozen (no folder or no manifest). */
export function frozenWhenVaults(dir: string): Record<string, FrozenWhenState> | null {
  try {
    const m = JSON.parse(readFileSync(join(dir, WHEN_MANIFEST), 'utf-8')) as { vaults?: Record<string, FrozenWhenState> };
    return m && typeof m.vaults === 'object' && m.vaults ? m.vaults : null;
  } catch { return null; }
}

/**
 * Freezes the live needed-when store of each vault into the exam (`<dir>/<vault>.jsonl`, 0600) and writes
 * the manifest, replacing the earlier freeze whole (a copy of a vault no longer named is removed). A vault
 * missing from the live registry refuses the whole freeze before anything is written (its earlier copy is
 * never lost to a brief unregistration). Returns the states and the frozen set's sha (whenLinesShaOf).
 */
export function freezeWhenLines(dir: string, vaults: readonly string[], o: { home?: string } = {}): { sha: string; vaults: Record<string, FrozenWhenState> } {
  const home = o.home ?? realHome();
  const names = [...new Set(vaults)].sort();
  const unregistered = names.filter((v) => !liveContextRoot(v, home));
  if (unregistered.length) throw new WhenLinesUnregistered(`not in the live vault registry, nothing frozen: ${unregistered.join(', ')}`);
  mkdir0700(dir);
  const states: Record<string, FrozenWhenState> = {};
  for (const v of names) {
    const text = liveWhenLinesText(v, home);
    if (text) { write0600(frozenWhenFile(dir, v), text); states[v] = 'frozen'; } else { rmSync(frozenWhenFile(dir, v), { force: true }); states[v] = 'no-store'; }
  }
  const keep = new Set(names.map((v) => `${safe(v)}.jsonl`));
  for (const n of readdirSync(dir)) if (n.endsWith('.jsonl') && !keep.has(n)) rmSync(join(dir, n), { force: true });
  write0600(join(dir, WHEN_MANIFEST), JSON.stringify({ version: 1, at: new Date().toISOString(), vaults: states }, null, 2) + '\n');
  return { sha: whenLinesShaOf(dir)!, vaults: states };
}

/**
 * sha256 over the manifest's vaults, their states and the content of each frozen copy (only what the
 * judge can read); null when nothing was frozen.
 */
export function whenLinesShaOf(dir: string): string | null {
  const vaults = frozenWhenVaults(dir);
  if (!vaults) return null;
  return sha256(Object.keys(vaults).sort().map((v) => `${v}\u0000${vaults[v]}\u0000${vaults[v] === 'frozen' ? sha256(readFrozenWhenLines(dir, v) ?? '') : ''}`).join('\n'));
}

/** One read of each vault's live store per process, so every row of a run meets the same lines. */
const whenLinesMemo = new Map<string, string | null>();

/**
 * The vault's "needed when" lines (`~/.dreamcontext/when-lines/<vault-id>.jsonl`, sleep's Haiku writer),
 * carried into the scratch HOME under the CLONE's vault id. Live, the judge reads them beside every
 * candidate (and the question field searches them); a replay home without them judged blind (fidelity,
 * 27 Nov). Read once per process from the real home, never written there; the copy is 0600 in the run
 * folder. False when the vault has no store.
 */
export function carryWhenLines(vault: string, cloneBrain: string, scratchHome: string, o: { home?: string; frozen?: string } = {}): boolean {
  const home = o.home ?? realHome();
  let text: string | null | undefined;
  if (o.frozen) {
    // The gate: the exam's frozen copy (freezeWhenLines), never the live store sleep rewrites (1 Dec: a
    // rewrite between two gate runs changed the judge's input with no code change).
    text = readFrozenWhenLines(o.frozen, vault);
  } else {
    text = whenLinesMemo.get(`${home}\u0000${vault}`);
    if (text === undefined) {
      text = liveWhenLinesText(vault, home);
      whenLinesMemo.set(`${home}\u0000${vault}`, text);
    }
  }
  if (!text) return false;
  mkdir0700(join(scratchHome, '.dreamcontext', 'when-lines'));
  write0600(join(scratchHome, '.dreamcontext', 'when-lines', `${vaultIdOf(cloneBrain)}.jsonl`), text);
  return true;
}

export type GrantFn = (build: Build, brainRoot: string, home: string, consent: LiveConsent) => Promise<void>;

/**
 * The measured build's own consent grant (C5): a tree build's src/lib/recall-cloud-config.ts; the
 * installed package ships only its bundle, so its grant is this tree's (the base it was cut from).
 */
export const defaultGrant: GrantFn = async (build, brainRoot, home, consent) => {
  const tree = isTreeBuild(build) ? rootOfBuild(build) : REPO;
  const file = join(tree, 'src', 'lib', 'recall-cloud-config.ts');
  // Cloud recall left the product (b10333480, 2026-12-17): a build without the module has no consent
  // to grant. Importing it anyway failed every consent case as a harness problem (gate 2026-12-19: 49 of 52 out).
  if (!existsSync(file)) return;
  const m = (await import(pathToFileURL(file).href)) as {
    grantVaultConsent(root: string, c: { tier: string; rerankModel: string | null; surface: string }, home: string): unknown;
  };
  m.grantVaultConsent(brainRoot, { tier: consent.tier, rerankModel: consent.rerankModel, surface: 'cli' }, home);
};

export interface PeerClone { name: string; dir: string }

/** The peer clones a peer case's clone carries (W2 L1 adds `peers` to its Clone; absent = none). */
export const peersOf = (clone: Clone): PeerClone[] => ((clone as Clone & { peers?: PeerClone[] }).peers ?? []).filter((p) => p && p.name && p.dir);

/** The shared APFS clone of the real models folder (embedding models), made once per store. */
export function sharedModels(store: string): string | null {
  const src = join(realHome(), '.dreamcontext', 'models');
  const dst = join(store, 'scratch', 'models');
  if (existsSync(dst)) return dst;
  if (!existsSync(src)) return null;
  ensureFreeSpace(MIN_FREE_BYTES, undefined, store);
  mkdir0700(dirname(dst));
  copyTree(src, dst);
  return dst;
}

/**
 * A scratch HOME: the real spend settings (no key, no other vault's consent: SG4), the models link,
 * and, for a peer case, a registry of the peer clones only.
 */
/**
 * The owner's personal rules store as it stood at `at`: every event after it dropped, a rule with none left
 * gone. The live hook delivered these (`~/.dreamcontext/me/rules.json`) and a replay home without them made
 * every rule id differ from the transcript (fidelity, 20 Nov). me.json travels beside it (the hook shows them only when
 * its email matches the brain's person); both stay in the local scratch home, mode 0600.
 */
export function rulesStoreAsOf(store: unknown, at: string): unknown {
  if (!store || typeof store !== 'object' || !Array.isArray((store as { rules?: unknown }).rules)) return null;
  const t = Date.parse(at);
  if (!Number.isFinite(t)) return null;
  const rules = ((store as { rules: unknown[] }).rules)
    .map((r) => {
      const ev = Array.isArray((r as { events?: unknown }).events) ? (r as { events: Array<{ at?: unknown }> }).events : [];
      return { ...(r as object), events: ev.filter((e) => typeof e.at === 'string' && Date.parse(e.at) <= t) };
    })
    .filter((r) => r.events.length > 0);
  const { view_hash: _drop, ...rest } = store as Record<string, unknown>;
  return { ...rest, rules };
}

export function makeScratchHome(dir: string, o: { models: string | null; peers: readonly PeerClone[]; at?: string; meRules?: string | null }): string {
  rmrf(dir);
  mkdir0700(join(dir, '.dreamcontext'));
  const meFile = o.meRules === undefined ? join(realHome(), '.dreamcontext', 'me', 'rules.json') : o.meRules;
  if (meFile && o.at) {
    let asOf: unknown = null;
    try { asOf = rulesStoreAsOf(JSON.parse(readFileSync(meFile, 'utf-8')), o.at); } catch { /* no personal store */ }
    if (asOf) {
      mkdir0700(join(dir, '.dreamcontext', 'me'));
      write0600(join(dir, '.dreamcontext', 'me', 'rules.json'), JSON.stringify(asOf, null, 2));
      try { write0600(join(dir, '.dreamcontext', 'me', 'me.json'), readFileSync(join(dirname(meFile), 'me.json'), 'utf-8')); } catch { /* no identity: the hook hides them, as live */ }
    }
  }
  let spend: unknown = undefined;
  try { spend = (JSON.parse(readFileSync(join(realHome(), '.dreamcontext', 'recall-cloud.json'), 'utf-8')) as { spend?: unknown }).spend; } catch { /* none */ }
  write0600(join(dir, '.dreamcontext', 'recall-cloud.json'), JSON.stringify(spend === undefined ? { vaults: {} } : { spend, vaults: {} }, null, 2));
  if (o.models && existsSync(o.models)) symlinkSync(o.models, join(dir, '.dreamcontext', 'models'));
  if (o.peers.length) {
    const at = new Date().toISOString();
    write0600(join(dir, '.dreamcontext', 'vaults.json'), JSON.stringify({ vaults: o.peers.map((p) => ({ name: p.name, path: p.dir, lastOpenedAt: at })) }, null, 2));
  }
  return dir;
}

// ─── copies ─────────────────────────────────────────────────────────────────

/**
 * The ONE copy of a brain, clone or model folder in this lane: an APFS clone (`/bin/cp -c`, copy-on-write,
 * times kept) on darwin, never a byte copy (Node's fs copies write every byte on macOS: 13 GB once, W1).
 * A volume that cannot clone stops with a plain message instead of filling the disk. Elsewhere `cp -R -p`.
 */
export function copyTree(src: string, dst: string): void {
  mkdir0700(dirname(dst));
  const darwin = process.platform === 'darwin';
  const r = darwin
    ? spawnSync('/bin/cp', ['-c', '-R', '-p', src, dst], { encoding: 'utf-8' })
    : spawnSync('cp', ['-R', '-p', src, dst], { encoding: 'utf-8' });
  if (r.status === 0) return;
  rmrf(dst);
  throw new Error(`${darwin ? 'APFS clone' : 'copy'} of ${src} failed (${(r.stderr || '').trim().slice(0, 200)}): the store must sit on an APFS volume; nothing was byte-copied.`);
}

/**
 * Points a copied stand-in repo at the copied brain: every small text file near its top (the link
 * record, a config) that names the original clone folder names the copy instead. Project skills are
 * not touched.
 */
export function relocate(dir: string, from: string, to: string, o: { maxBytes?: number; depth?: number } = {}): number {
  const max = o.maxBytes ?? 64 * 1024;
  let n = 0;
  const walk = (d: string, depth: number): void => {
    let names: string[] = [];
    try { names = readdirSync(d); } catch { return; }
    for (const name of names) {
      const p = join(d, name);
      let st;
      try { st = lstatSync(p); } catch { continue; }
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) { if (depth > 0 && name !== 'skills' && name !== 'node_modules' && name !== '.git') walk(p, depth - 1); continue; }
      if (!st.isFile() || st.size > max) continue;
      const text = readFileSync(p, 'utf-8');
      if (!text.includes(from)) continue;
      writeFileSync(p, text.split(from).join(to));
      n++;
    }
  };
  walk(dir, o.depth ?? 2);
  return n;
}

// ─── the topic ──────────────────────────────────────────────────────────────

const words = (s: string, n: number): string => s.replace(/\s+/g, ' ').trim().split(' ').slice(0, n).join(' ');

/**
 * The turn's topic for "topic in the judge's input" (C6): the quoted line of an agenda or reply header
 * (its first six words), a task header's slug as words. A card header names only an id: no topic.
 */
export function topicOf(raw: string): string | null {
  const q = /\[(?:About agenda line [^\]\n]*|Reply to message [^\]\n]*)\]\n(?:line|quote): ("(?:[^"\\\n]|\\.)*")/.exec(raw);
  if (q) {
    try { const s = JSON.parse(q[1]!) as unknown; if (typeof s === 'string' && s.trim()) return words(s, 6); } catch { /* not JSON */ }
  }
  const t = /\[About task ([a-z0-9][a-z0-9-]{0,251})\]/.exec(raw);
  if (t) return words(t[1]!.replace(/-/g, ' '), 6);
  return null;
}

// ─── one hook ───────────────────────────────────────────────────────────────

export interface HookRun { stdout: string; stderr: string; code: number | null; ms: number; timedOut: boolean }

/** One hook process in its own process group (the whole group is killed at the timeout). */
/** The bytes `runHook` writes to a prompt hook's stdin for this text (same object as the spawn below). */
export function promptInputBytes(c: { session: string }, text: string, cwd: string): number {
  return Buffer.byteLength(JSON.stringify({ session_id: c.session, prompt: text, cwd, hook_event_name: 'UserPromptSubmit' }));
}

export function runHook(dist: string, event: string, input: Record<string, unknown>, o: { cwd: string; env: Record<string, string>; shape: 'claude' | 'codex'; timeoutMs?: number }): Promise<HookRun> {
  // The spawn site's own check (SG3): the first PATH folder holds the shim and the recording npm NOW,
  // so no caller (replay, gate, latency sample, a fidelity replay) can start a hook without them.
  const first = (o.env.PATH ?? '').split(delimiter)[0] ?? '';
  if (!first || !isExec(join(first, 'claude')) || !isExec(join(first, 'npm'))) {
    return Promise.reject(new HookEnvRefused(`runHook: the first PATH folder ${first || '(none)'} holds no installed claude shim and recording npm (installBin before the spawn)`));
  }
  const args = [dist, 'hook', event, ...(o.shape === 'codex' ? ['--format', 'codex'] : [])];
  const t0 = performance.now();
  return new Promise((res) => {
    const child = spawn(process.execPath, args, { cwd: o.cwd, env: o.env, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
    let out = ''; let err = ''; let timedOut = false;
    child.stdout.on('data', (d: Buffer) => { out += d.toString('utf-8'); });
    child.stderr.on('data', (d: Buffer) => { err += d.toString('utf-8'); });
    const timer = setTimeout(() => {
      timedOut = true;
      try { if (child.pid !== undefined) process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ }
      try { child.kill('SIGKILL'); } catch { /* gone */ }
    }, o.timeoutMs ?? HOOK_TIMEOUT_MS);
    child.on('error', (e) => { clearTimeout(timer); res({ stdout: out, stderr: `${err}\n${e.message}`, code: -1, ms: performance.now() - t0, timedOut }); });
    child.on('close', (code) => { clearTimeout(timer); res({ stdout: out, stderr: err, code, ms: performance.now() - t0, timedOut }); });
    child.stdin.on('error', () => { /* a hook that exits before reading its input */ });
    child.stdin.end(JSON.stringify(input));
  });
}

// ─── the real claude, for the shim ──────────────────────────────────────────

let realClaudeCache: string | null = null;
/** The real `claude` on the harness's PATH, the bench bin folders excluded (resolved once). */
export function resolveRealClaude(exclude: readonly string[] = []): string {
  if (realClaudeCache !== null) return realClaudeCache;
  const dirs = (process.env.PATH ?? '').split(delimiter).filter(Boolean)
    .filter((d) => !exclude.includes(d) && !/[\\/](bench-202611|hafiza-en-iyi)[\\/]/.test(d));
  dirs.push(join(homedir(), '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin');
  for (const d of dirs) {
    const p = join(d, 'claude');
    try { const st = statSync(p); if (st.isFile() && (st.mode & 0o111)) { realClaudeCache = realpathSync(p); return realClaudeCache; } } catch { /* next */ }
  }
  realClaudeCache = '';
  return realClaudeCache;
}

/** The harness's PATH for the forwarded call, the bench bin folders removed. */
function realPathFor(exclude: string): string {
  return (process.env.PATH ?? '/usr/bin:/bin').split(delimiter).filter((d) => d && d !== exclude && !/[\\/](bench-202611|hafiza-en-iyi)[\\/]/.test(d)).join(delimiter);
}

/** The system temp root (real path); the shim's call folders live under it, never under ~. */
function tmpRoot(): string {
  let t = tmpdir();
  try { t = realpathSync(t); } catch { /* keep */ }
  let h = homedir();
  try { h = realpathSync(h); } catch { /* keep */ }
  return t === h || t.startsWith(`${h}/`) ? '/private/tmp' : t;
}

// ─── one replay ─────────────────────────────────────────────────────────────

export interface ReplayRow {
  caseId: string;
  build: string;
  identity: string;
  run: number;
  shape: 'claude' | 'codex';
  at: string;
  /** Null when the row is a problem. */
  delivered: Delivered | null;
  problem: string | null;
  /** `long-session` cases: what each prior prompt delivered (null for a prior that was a problem); else null. */
  prior: Array<Delivered | null> | null;
  /** --book-priors, a case that is not `long-session`: its prior prompts that timed out or exited non-zero (absent = none). */
  priorProblems?: number;
  /**
   * Booked priors (--book-priors or `long-session`): the files (`vault:rel`) they delivered since the
   * session's last start, i.e. what the context already holds when the measured turn runs. A file a
   * prior delivered is not delivered again (the session marker), so scoring the turn alone would miss it.
   */
  priorFiles?: string[];
  /** Calls the recording `npm` saw (must stay 0, SG2). */
  npmCalls: number;
  /** Model calls the shim forwarded on the measured turn, and calls it refused during warming. */
  shimCalls: number;
  refusedCalls: number;
  /** Of shimCalls: answers served from another build's identical call (--reuse); absent = none. */
  reusedCalls?: number;
  /** sha256 (16 hex) of each forwarded model call's argv and prompt on the measured turn (the pin key's input), in call order; absent = none recorded. */
  judgeInputShas?: string[];
  /**
   * Where the row's wall time went (ms): clone = the case's turn-time clone (first row of a case only),
   * copy = the APFS copy of brain and repo, setup = scratch home, consent and shim, warm = session start
   * and every prior prompt, turn = the measured hook, judge = the shim's forwarded calls inside it.
   */
  phaseMs?: { clone?: number; copy: number; setup: number; warm: number; turn: number; judge: number };
  usd: number;
}

export interface ReplayOptions {
  guard: SpendGuard;
  store?: string;
  /** Default: the case's host. The Codex parity table replays Claude cases with 'codex'. */
  shape?: 'claude' | 'codex';
  maxUsdPerTurn?: number;
  timeoutMs?: number;
  /** The live registry's paths for assertRunnable (default: read from the real home). */
  live?: readonly string[];
  /** The owner's consent for the case's vault (default liveCloudConsent). */
  cloudConsent?: (vault: string) => LiveConsent | null;
  grant?: GrantFn;
  /** The recall key's env (default recallKeyEnv from delivery.ts); passed only for a consented vault. */
  keyEnv?: () => Record<string, string>;
  /** The shared models folder (default sharedModels(store)); null = none. */
  models?: string | null;
  /** The personal rules store to rebuild as of the case time (default the real home's; null: none). */
  meRules?: string | null;
  shim?: string;
  realClaude?: string;
  /** Keep the run folder (tests, debugging). */
  keepCopy?: boolean;
  freeBytes?: (dir: string) => number;
  /** Extra hook variables of a run (never a reserved key: hookEnv refuses). */
  extra?: Record<string, string>;
  /**
   * A folder of kept judge answers (--reuse): a call whose argv and prompt equal an answer another
   * build got in the same run index is served from it (shim step 6) and counted in `reusedCalls`.
   */
  reuse?: string;
  /**
   * A folder of pinned judge answers (the gate, shim step 7): a call whose argv and prompt equal one
   * answered before in the same run index, by any build in any earlier run, gets that answer after
   * that call's own wall time. Counted in `reusedCalls`.
   */
  pinned?: string;
  /** The exam's frozen needed-when copies (frozenWhenLinesDir); unset = the live store (read once per process). */
  whenLinesFrozen?: string;
  /**
   * Book every prior prompt's judge calls, as live runs them (--book-priors). Without it a case's
   * priors warm the session with the shim refusing their calls, so a prior turn's judge never decided
   * and what it would have delivered never shaped the measured turn (23 Nov: every case with priors
   * was off live this way). A `long-session` case books its priors either way.
   */
  bookPriors?: boolean;
  /** Carry the vault's "needed when" lines into the scratch HOME (default true; false = the judge reads none). */
  whenLines?: boolean;
  /** The home whose when-lines store is carried (default the real home; tests). */
  whenLinesHome?: string;
}

const safe = (s: string): string => s.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80);

interface ShimSetup { bin: string; cfgPath: string; records: string; pending: string; booking: string; ensure: () => void }

function readRecords(path: string): Array<ShimRecord & { booking?: string | null; build?: string }> {
  return readJsonl<ShimRecord & { booking?: string | null; build?: string }>(path);
}

function pendingRecords(dir: string): Array<ShimRecord & { booking?: string | null }> {
  const out: Array<ShimRecord & { booking?: string | null }> = [];
  let names: string[] = [];
  try { names = readdirSync(dir); } catch { return out; }
  for (const n of names) {
    if (!n.endsWith('.json')) continue;
    const p = join(dir, n);
    try {
      const v = JSON.parse(readFileSync(p, 'utf-8')) as ShimRecord & { booking?: string | null };
      out.push({ ...v, usd: 0, inputTokens: 0, outputTokens: 0, ms: Math.max(0, Date.now() - Date.parse(v.at)), outcome: 'timeout' });
    } catch { /* torn */ }
    rmSync(p, { force: true });
  }
  return out;
}

/**
 * Replays one case on one build. Isolation failures (a path outside the store or in the live registry,
 * the installed package changing, a refused env) THROW and stop the run; anything else about the
 * hook is a `problem` row, counted, never a silent zero.
 */
export async function replay(build: Build, c: Case, run: number, clone: Clone, o: ReplayOptions): Promise<ReplayRow> {
  const shape = o.shape ?? (c.host === 'codex' ? 'codex' : 'claude');
  const row: ReplayRow = {
    caseId: c.id, build: build.id, identity: buildIdentity(build), run, shape, at: new Date().toISOString(),
    delivered: null, problem: null, prior: null, npmCalls: 0, shimCalls: 0, refusedCalls: 0, usd: 0,
  };
  if (!isTreeBuild(build)) assertInstalledUnchanged(build);
  const store = o.store ?? storeRoot();
  ensureFreeSpace(MIN_FREE_BYTES, o.freeBytes, store);

  // The clone itself must already be a copy inside the store (never a live vault copied in).
  assertRunnable({ cwd: clone.repoDir ?? clone.dir, brain: join(clone.dir, '_dream_context'), peers: peersOf(clone).map((p) => p.dir) }, { store, ...(o.live ? { live: o.live } : {}) });
  const runDir = join(store, 'scratch', 'runs', `${safe(c.id)}.${safe(build.id)}.r${run}.${shape}.${randomBytes(3).toString('hex')}`);
  const untrack = o.keepCopy ? (): void => {} : trackTemp(runDir); // a kept copy is for a look: never auto-deleted
  mkdir0700(runDir);
  if (o.keepCopy) write0600(join(runDir, KEEP_MARK), 'kept for a look (keepCopy): the start sweep skips it\n');
  const ph = { copy: 0, setup: 0, warm: 0, turn: 0, judge: 0 };
  let tp = performance.now();
  const lap = (k: keyof typeof ph): void => { const now = performance.now(); ph[k] += Math.round(now - tp); tp = now; };
  try {
    const brainCopy = join(runDir, 'brain');
    copyTree(clone.dir, brainCopy);
    let repoCopy: string | null = null;
    if (clone.repoDir) {
      // The stand-in repo sits inside the clone (turnClone: <clone>/repos/<name>) so the hook walks up from
      // it to the brain, as it does from a real linked repo under the brain's folder. The brain copy already
      // holds it at the same place; copying it beside the brain broke that walk (the hook found no brain
      // and printed nothing on 57 of 87 linked-repo cases, 20 Nov).
      const rel = relative(clone.dir, clone.repoDir);
      if (rel && !rel.startsWith('..') && !isAbsolute(rel)) repoCopy = join(brainCopy, rel);
      else { repoCopy = join(runDir, 'repo'); copyTree(clone.repoDir, repoCopy); }
      relocate(repoCopy, clone.dir, brainCopy);
    }
    lap('copy');
    const cwd = repoCopy ?? brainCopy;
    const brain = join(brainCopy, '_dream_context');
    const peers = peersOf(clone);
    assertRunnable({ cwd, brain, peers: peers.map((p) => p.dir) }, { store, ...(o.live ? { live: o.live } : {}) });

    const home = makeScratchHome(join(runDir, 'home'), { models: o.models === undefined ? sharedModels(store) : o.models, peers, at: c.at, ...(o.meRules !== undefined ? { meRules: o.meRules } : {}) });
    if (o.whenLines !== false) carryWhenLines(c.vault, brain, home, { ...(o.whenLinesHome ? { home: o.whenLinesHome } : {}), ...(o.whenLinesFrozen ? { frozen: o.whenLinesFrozen } : {}) });
    const consent = (o.cloudConsent ?? liveCloudConsent)(c.vault);
    if (consent) await (o.grant ?? defaultGrant)(build, brain, home, consent);
    const keyEnv = consent ? (o.keyEnv ?? recallKeyEnv)() : {};

    const shim = setupShim(runDir, build, run, o);
    let profile: Record<string, string>;
    try { profile = surfaceProfile(c.env || c.surface); } catch (e) { row.problem = `harness: ${(e as Error).message}`; return row; }
    // The Super's own chat prints no dispatch line (hook.ts superChat): a turn there with nothing to deliver is silent.
    const silentOk = profile.DREAMCONTEXT_TEAM_ROUTE === 'super';
    const envAt = (at: string): Record<string, string> => hookEnv({
      scratchHome: home, binDir: shim.bin, profile, at,
      extra: { ...keyEnv, [SHIM_CONFIG_ENV]: shim.cfgPath, DREAMCONTEXT_SERVER_PID: String(process.pid), ...(o.extra ?? {}) },
    });
    const timeoutMs = o.timeoutMs ?? HOOK_TIMEOUT_MS;
    /** With `keepCopy`, every hook run of this replay lands in <run>/trace.jsonl (cwd, in, out, err) for a look. */
    const trace = (event: string, input: string, r: HookRun): void => {
      if (!o.keepCopy) return;
      appendFileSync(join(runDir, 'trace.jsonl'), `${JSON.stringify({ event, cwd, input, code: r.code, ms: Math.round(r.ms), stdout: r.stdout.slice(0, 200_000), stderr: r.stderr.slice(0, 20_000) })}\n`, { mode: 0o600 });
    };
    // Every hook start goes through one of these two, and each installs/checks the shim first.
    const start = async (at: string, source: string): Promise<void> => {
      shim.ensure();
      const r = await runHook(build.dist, 'session-start', { session_id: c.session, source, cwd, hook_event_name: 'SessionStart' }, { cwd, env: envAt(at), shape, timeoutMs });
      trace('session-start', source, r);
    };
    const prompt = (text: string, at: string): Promise<HookRun> => {
      shim.ensure();
      return runHook(build.dist, 'user-prompt-submit', { session_id: c.session, prompt: text, cwd, hook_event_name: 'UserPromptSubmit' }, { cwd, env: envAt(at), shape, timeoutMs })
        .then((r) => { trace('user-prompt-submit', text.slice(0, 200), r); return r; });
    };

    /** A booked turn: book, open the booking file, run, close it, settle with what the shim recorded. */
    const booked = async (text: string, at: string, tag: string): Promise<{ run: HookRun; records: ShimRecord[] }> => {
      const id = `${safe(c.id)}:${safe(build.id)}:r${run}:${shape}:${tag}:${randomBytes(3).toString('hex')}`;
      const max = o.maxUsdPerTurn ?? TURN_MAX_USD;
      o.guard.book(id, max);
      const before = readRecords(shim.records).length;
      write0600(shim.booking, JSON.stringify({ id, maxUsd: max }));
      let r: HookRun;
      try { r = await prompt(text, at); } finally { rmSync(shim.booking, { force: true }); }
      const after = readRecords(shim.records).slice(before).filter((x) => x.booking === id);
      const killed = pendingRecords(shim.pending).filter((x) => x.booking === id);
      const records = [...after, ...killed];
      const usd = after.reduce((a, x) => a + (Number.isFinite(x.usd) ? x.usd : 0), 0);
      // A call the hook killed may still have cost: its booking stays open at its limit.
      if (killed.length === 0) o.guard.settle(id, usd);
      row.usd += usd;
      return { run: r, records };
    };

    lap('setup');
    const long = c.kinds.includes('long-session' as KindName);
    const topic = topicOf(c.raw);
    if (long) row.prior = [];
    const held = new Set<string>();
    for (let i = 0; i < c.prior.length; i++) {
      const p = c.prior[i]!;
      if (i === 0 || p.start) { await start(p.at || c.at, i === 0 ? 'startup' : 'compact'); held.clear(); }
      if (long || o.bookPriors) {
        const { run: r, records } = await booked(p.text, p.at || c.at, `p${i}`);
        const d = parseDelivery(r.stdout, records, { exit: r.code, ms: r.ms, timedOut: r.timedOut, shape, vault: c.vault, stderr: r.stderr, topic: topicOf(p.text), silentOk, inputBytes: promptInputBytes(c, p.text, cwd) });
        if (!isProblem(d)) for (const f of d.files) held.add(`${f.vault || c.vault}:${f.rel}`);
        row.priorFiles = [...held];
        if (long) row.prior!.push(isProblem(d) ? null : d);
        else if (r.timedOut || r.code !== 0) row.priorProblems = (row.priorProblems ?? 0) + 1;
      } else {
        // Warming: no booking open, so the shim refuses any model call (every build alike, D11).
        await prompt(p.text, p.at || c.at);
      }
    }
    if (c.prior.length === 0) await start(c.at, 'startup');
    row.refusedCalls = readRecords(shim.records).filter((x) => x.outcome === 'refused').length;
    lap('warm');

    const { run: turn, records } = await booked(c.raw, c.at, 't');
    lap('turn');
    ph.judge = records.reduce((a, x) => a + (Number.isFinite(x.ms) ? x.ms : 0), 0);
    row.phaseMs = ph;
    row.shimCalls = records.filter((x) => x.outcome !== 'refused').length;
    // What the judge read, by sha: two rows with the same shas had the same judge input (1 Dec: this
    // answered in minutes what a gate red took a day to trace).
    row.judgeInputShas = records.filter((x) => x.outcome !== 'refused').map((x) => sha256(`${JSON.stringify(x.argv)}\u0000${x.prompt}`).slice(0, 16));
    const reused = records.filter((x) => (x as { reused?: boolean }).reused === true).length;
    if (reused) row.reusedCalls = reused;
    const d = parseDelivery(turn.stdout, records, { exit: turn.code, ms: turn.ms, timedOut: turn.timedOut, shape, vault: c.vault, stderr: turn.stderr, topic, silentOk, inputBytes: promptInputBytes(c, c.raw, cwd) });
    if (isProblem(d)) row.problem = d.problem; else row.delivered = d;
    row.npmCalls = npmCalls(shim.bin).length;
    if (!isTreeBuild(build)) assertInstalledUnchanged(build);
    keepShimRecords(store, row, shim.records);
    return row;
  } catch (e) {
    if (e instanceof RefusedPath || e instanceof InstalledChanged || e instanceof HookEnvRefused) throw e;
    if ((e as Error).message?.startsWith('spend guard')) throw e;
    row.problem = `harness: ${(e as Error).message ?? String(e)}`.slice(0, 400);
    return row;
  } finally {
    untrack();
  }
}

function setupShim(runDir: string, build: Build, run: number, o: ReplayOptions): ShimSetup {
  const bin = join(runDir, 'bin');
  installBin(bin, { claude: o.shim ?? SHIM, npmRecorder: true });
  const records = join(runDir, 'shim-records.jsonl');
  const pending = join(runDir, 'shim-pending');
  const booking = join(runDir, 'booking.json');
  const callEnv: Record<string, string> = {};
  for (const k of SHIM_CALL_ENV_KEYS) { const v = process.env[k]; if (typeof v === 'string' && v) callEnv[k] = v; }
  const cfg = {
    realClaude: o.realClaude ?? resolveRealClaude([bin]),
    realHome: homedir(),
    realPath: realPathFor(bin),
    tmpRoot: tmpRoot(),
    callEnv,
    records, pending, booking,
    build: build.id,
    run,
    ...(o.reuse ? { reuse: o.reuse } : {}),
    ...(o.pinned ? { pinned: o.pinned } : {}),
  };
  const cfgPath = join(bin, 'shim-config.json');
  const text = JSON.stringify(cfg, null, 2);
  write0600(cfgPath, text);
  const shim = o.shim ?? SHIM;
  /** Called before EVERY hook start: the shim, the recording npm and the config are in the bin folder. */
  const ensure = (): void => {
    if (!isExec(join(bin, 'claude')) || !isExec(join(bin, 'npm'))) installBin(bin, { claude: shim, npmRecorder: true });
    if (!existsSync(cfgPath)) write0600(cfgPath, text);
  };
  return { bin, cfgPath, records, pending, booking, ensure };
}

function isExec(p: string): boolean {
  try { const st = statSync(p); return st.isFile() && (st.mode & 0o111) !== 0; } catch { return false; }
}

/** The shim's per-call records (they hold the judge prompts: owner data) stay in the store only. */
function keepShimRecords(store: string, row: ReplayRow, records: string): void {
  if (!existsSync(records)) return;
  const dst = join(store, 'results', 'shim', safe(row.build), `${safe(row.caseId)}.r${row.run}.${row.shape}.jsonl`);
  write0600(dst, readFileSync(records));
}

// ─── many replays ───────────────────────────────────────────────────────────

export interface RunPlan {
  builds: Build[];
  cases: Case[];
  runs: number;
  guard: SpendGuard;
  store?: string;
  shape?: 'claude' | 'codex';
  parallel?: number;
  /** The clone of a case (default: W2 L1's turnClone through loadTurnClone). Made once per case. */
  cloneOf?: TurnClone;
  options?: Omit<ReplayOptions, 'guard' | 'store' | 'shape'>;
  log?: (s: string) => void;
  /**
   * A JSONL file each row is appended to the moment it lands (0600). Rows already in it are not
   * replayed again, so a run stopped by a full disk or a crash resumes where it stopped.
   */
  journal?: string;
  /** Delete a case's clone once all its runs are done (default: when the clone is the store's own, i.e. no `cloneOf`; a clone is rebuilt on every replay anyway). */
  dropClones?: boolean;
}

/** The key a journal row is known by: one case on one build in one run and shape. */
const rowKey = (caseId: string, build: string, run: number, shape: string): string => `${caseId}\u0000${build}\u0000${run}\u0000${shape}`;

/** The rows a journal already holds (a torn last line, from a stop mid-write, is dropped). */
export function readJournal(path: string): ReplayRow[] {
  let text = '';
  try { text = readFileSync(path, 'utf-8'); } catch { return []; }
  const rows: ReplayRow[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try { rows.push(JSON.parse(line) as ReplayRow); } catch { /* a torn line: replayed again */ }
  }
  return rows;
}

/** The folders of a clone (and its peers) that really lie inside the store's clones folder: the only ones ever deleted. */
function ownedCloneDirs(store: string, clone: Clone): string[] {
  let rootReal: string;
  try { rootReal = realpathSync(join(store, 'clones')); } catch { return []; }
  const peers = (clone as Clone & { peers?: Array<{ dir: string }> }).peers ?? [];
  const out: string[] = [];
  for (const d of [clone.dir, ...peers.map((x) => x.dir)]) {
    let real: string;
    try { real = realpathSync(d); } catch { continue; }
    if (real.startsWith(rootReal + sep) && !lstatSync(d).isSymbolicLink()) out.push(real);
  }
  return out;
}

/**
 * Every case on every build, `runs` times, at most `parallel` cases at once, under the replay lock.
 * A case runs all its runs in turn, builds interleaved (the order flips per case and per run so drift
 * in Haiku or the machine falls on both), then its clone is deleted: 503 clones held for hours filled
 * the disk once (20 Nov, at 470 of 503). Each row lands in `journal` as it is made; rows already there
 * are skipped, so a stopped run resumes.
 */
export async function replayRuns(plan: RunPlan): Promise<ReplayRow[]> {
  const store = plan.store ?? storeRoot();
  const release = acquireReplayLock(store);
  const cloneOf = plan.cloneOf ?? await loadTurnClone();
  const log = plan.log ?? ((s: string) => console.log(s));
  const shapeOf = plan.shape ?? 'claude';
  const prior = plan.journal ? readJournal(plan.journal) : [];
  // A resume continues the SAME builds: the installed package reinstalled between two starts keeps
  // its id (installed-0.41.23) but not its identity, and mixing the two halves would score as one.
  for (const r of prior) {
    const b = plan.builds.find((x) => x.id === r.build);
    if (b && r.identity && r.identity !== buildIdentity(b)) {
      release();
      throw new JournalBuildChanged(`${plan.journal}: its rows of ${b.id} are ${r.identity}, this start is ${buildIdentity(b)}; the build changed between starts, so the journal cannot be resumed: start a new run name (or rebuild the old build).`);
    }
  }
  const have = new Set(prior.map((r) => rowKey(r.caseId, r.build, r.run, r.shape)));
  if (prior.length) log(`  resuming: ${prior.length} rows already in ${plan.journal}`);
  const keep = (row: ReplayRow): void => {
    if (!plan.journal) return;
    mkdir0700(dirname(plan.journal));
    appendFileSync(plan.journal, `${JSON.stringify(row)}\n`, { mode: 0o600 });
  };
  const out: ReplayRow[] = [...prior];
  // A case's clone is deleted when its runs are done (default: when the clone is the store's own).
  const dropClones = plan.dropClones ?? !plan.cloneOf;
  let stopped = false;
  try {
    // Lock held: whatever lies in scratch/runs (and clones/, when they are the store's own) is a dead run's.
    const swept = sweepLeftovers(store, { clones: dropClones && !plan.cloneOf });
    if (swept) log(`  swept ${swept} leftover folder(s) of an earlier run that did not finish`);
    const t0 = Date.now();
    let done = 0;
    const rows = await pool(plan.cases, plan.parallel ?? 4, async (c, i) => {
      const mine: ReplayRow[] = [];
      const todo = (r: number, b: Build): boolean => !have.has(rowKey(c.id, b.id, r, shapeOf));
      let clone: Clone | null = null;
      const drops: Array<() => void> = [];
      if (stopped) return mine;
      try {
        for (let r = 0; r < plan.runs; r++) {
          const order = (i + r) % 2 === 0 ? plan.builds : [...plan.builds].reverse();
          for (const b of order) {
            if (!todo(r, b)) continue;
            if (stopped) return mine;
            const tc = performance.now();
            const fresh = clone === null;
            if (clone === null) {
              clone = await cloneOf(c);
              if (dropClones) for (const d of ownedCloneDirs(store, clone)) drops.push(trackTemp(d));
            }
            const cloneMs = fresh ? Math.round(performance.now() - tc) : 0;
            const row = await replay(b, c, r, clone, { ...(plan.options ?? {}), guard: plan.guard, store, ...(plan.shape ? { shape: plan.shape } : {}) });
            if (fresh && row.phaseMs) row.phaseMs.clone = cloneMs;
            keep(row);
            mine.push(row);
          }
        }
      } catch (e) {
        stopped = true; // one failed case stops the rest: no sibling starts a new clone or copy after the run has failed
        throw e;
      } finally {
        for (const drop of drops) drop();
      }
      done++;
      if (done % 10 === 0 || done === plan.cases.length) log(`  ${done}/${plan.cases.length} cases, all ${plan.runs} runs (${Math.round((Date.now() - t0) / 1000)} s)`);
      return mine;
    });
    out.push(...rows.flat());
  } finally { release(); }
  return out;
}

export interface LatencySample { builds: Record<string, { n: number; p50: number; p90: number }>; load: { before: number[]; after: number[] } }

const quantile = (xs: readonly number[], q: number): number => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))]!;
};

/** Hook wall time on a serial sample, builds interleaved, load average beside it (informational, C6). */
export async function latencySample(plan: RunPlan, n = 40): Promise<LatencySample> {
  const cases = [...plan.cases].sort((a, b) => a.sha.localeCompare(b.sha)).slice(0, n);
  const before = loadavg();
  const rows = await replayRuns({ ...plan, cases, runs: 1, parallel: 1 });
  const after = loadavg();
  const builds: LatencySample['builds'] = {};
  for (const b of plan.builds) {
    const ms = rows.filter((r) => r.build === b.id && r.delivered).map((r) => r.delivered!.ms);
    builds[b.id] = { n: ms.length, p50: quantile(ms, 0.5), p90: quantile(ms, 0.9) };
  }
  return { builds, load: { before, after } };
}

// ─── CLI ────────────────────────────────────────────────────────────────────

/** `installed` (the exam's pinned copy, never the global install) or a tree path -> its build. */
export async function buildFromArg(arg: string, store: string = storeRoot()): Promise<Build> {
  return arg === 'installed' ? pinnedBuild(store) : buildOf(arg);
}

async function main(): Promise<void> {
  const a = new Args();
  const store = storeRoot();
  if (a.has('pin')) {
    const b = pinPackage(store, resolve(a.str('pin')));
    console.log(`pinned B: ${b.id} entry ${b.entrySha.slice(0, 12)} at ${b.root}`);
    return;
  }
  const buildArgs = process.argv.slice(2).flatMap((x, i, all) => (x === '--build' && all[i + 1] ? [all[i + 1]!] : x.startsWith('--build=') ? [x.slice(8)] : []));
  if (!buildArgs.length) { console.error('usage: replay.ts --pin <tgz> | --build <tree>|installed [--build …] [--runs 1] [--cases id,id] [--kinds k,k] [--shape codex] [--parallel 4] [--cap 5] [--confirm] [--latency 40] [--name label] [--reuse] [--book-priors] [--priors with|without]'); process.exit(2); }
  const builds: Build[] = [];
  for (const b of buildArgs) builds.push(await buildFromArg(b, store));
  let cases = readCases(store, { half: 'train', caller: 'replay' });
  if (a.has('cases')) { const want = new Set(a.str('cases').split(',')); cases = cases.filter((c) => want.has(c.id)); }
  if (a.has('kinds')) { const want = a.str('kinds').split(','); cases = cases.filter((c) => c.kinds.some((k) => want.includes(k))); }
  // --priors with|without: only the cases that have prior prompts in their session, or only those that have none.
  if (a.has('priors')) { const w = a.str('priors'); if (w !== 'with' && w !== 'without') { console.error('--priors takes with or without'); process.exit(2); } cases = cases.filter((c) => (c.prior.length > 0) === (w === 'with')); }
  const bookPriors = a.has('book-priors');
  const runs = a.num('runs', 1);
  const shape = a.str('shape', '') === 'codex' ? 'codex' as const : undefined;
  const turns = cases.reduce((s, c) => s + 1 + (bookPriors || c.kinds.includes('long-session') ? c.prior.length : 0), 0);
  const guard = new SpendGuard({ script: 'bench-replay', capUsd: a.num('cap', 5), ledger: join(store, 'spend.jsonl'), confirm: a.has('confirm') });
  guard.announce(turns * builds.length * runs, 0.004, TURN_MAX_USD, `${cases.length} train cases x ${builds.length} builds x ${runs} runs (judge calls through the shim)`);
  if (!a.has('confirm')) return;
  const name = a.str('name', builds.map((b) => b.id).join('+'));
  const dir = join(store, 'results', safe(name));
  const reuse = a.has('reuse') ? join(dir, 'reuse') : undefined;
  if (reuse) console.log(`reuse: an identical judge call from another build in the same run index is served from ${reuse}`);
  if (bookPriors) console.log('book-priors: every prior prompt books its judge calls, as live runs them');
  const options = { ...(reuse ? { reuse } : {}), ...(bookPriors ? { bookPriors } : {}) };
  const plan: RunPlan = { builds, cases, runs, guard, store, parallel: a.num('parallel', 4), ...(shape ? { shape } : {}), ...(Object.keys(options).length ? { options } : {}) };
  if (a.has('latency')) {
    const s = await latencySample(plan, a.num('latency', 40));
    write0600(join(dir, 'latency.json'), JSON.stringify(s, null, 2));
    console.log(JSON.stringify(s, null, 2));
    return;
  }
  const rows = await replayRuns({ ...plan, journal: join(dir, 'rows.partial.jsonl') });
  writeJsonl(join(dir, 'rows.jsonl'), rows);
  write0600(join(dir, 'meta.json'), JSON.stringify({ builds: builds.map((b) => ({ id: b.id, identity: buildIdentity(b) })), runs, shape: shape ?? 'host', cases: cases.length, bookPriors, at: new Date().toISOString(), spendUsd: guard.runTotal() }, null, 2));
  const problems = rows.filter((r) => r.problem);
  const npm = rows.reduce((s, r) => s + r.npmCalls, 0);
  console.log(`replay ${name}: ${rows.length} rows, ${problems.length} problems, ${npm} npm calls, booked $${guard.runTotal().toFixed(2)} -> ${dir}`);
  for (const p of problems.slice(0, 10)) console.log(`  ${p.caseId} ${p.build} r${p.run}: ${p.problem}`);
  if (npm > 0) { console.error('The recording npm was called: a replayed hook tried to install software. These rows do not count.'); process.exitCode = 3; }
}

if (isMain(import.meta.url)) main().catch((e) => { console.error(e instanceof Error ? e.stack : e); process.exit(1); });
