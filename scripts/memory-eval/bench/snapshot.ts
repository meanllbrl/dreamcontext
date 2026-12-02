// C4 Snapshot and clone (plan hafiza-en-iyi), extending the landed turn-time clone (turn-clone.ts).
//
//   vite-node --script scripts/memory-eval/bench/snapshot.ts --s2 [--dry]       make S2 once (refuses if it exists)
//
// S2: a text-only APFS clone of every registered vault's `_dream_context/` without tmp and binary
// media, plus the vault's project skills (`<project>/.claude/skills`) and each linked repo's project
// skills; made once, hashed (FINGERPRINT.json: sha256 over every rel and its content sha). Every path
// is `lstat`ed and `realpath`-contained before it is read; a symlink is skipped and counted (SG5).
// Mtimes are kept (the turn-time rollback reads them) and births are recorded like the landed S1.
//
// The brain as at the turn (D5, rule of plan hafiza-sirali C1): the earliest snapshot made after the
// turn (the 13 Nov S0, the 15 Nov S1 where an alias maps the vault onto them, else S2), rolled back by
// the landed turnClone. Labels per file:
//   exact            the snapshot's copy predates the turn
//   edited-after     a task card rolled back by its own dated entries
//   commit-version   a tracked file from the vault's last git commit before the turn
//   later-state      any other file touched after the turn with no history to roll it back
//                    (reported only: a case with a later-state must file is never headline)
//
// Exports (stable):
//   turnClone: TurnClone              the case's clone inside the store: { dir, repoDir, label, peers }
//   peerVaultsOf(case, s2)            the connected projects a peer case gets cloned (PeerClone { name, dir })
//   makeS2(o)                         the S2 snapshot (counts, skipped symlinks, fingerprint)
//   s2Root(store), S2Manifest, readS2(store)
//   sourcesFor(vault, o)              the landed CloneSources for a vault (S0/S1 by alias, S2)
//   fileState(rel, labels)            the D5 label of one file at the turn, or null (absent then)
//   turnStates(vault, at, rels, o)    D5 labels of some files at a turn without writing anything (freeze)
//   worstState(states)                the worst label of a case's must files
//   PlacesFile, placesPath(store)     per case: did the session run in the vault or a linked repo
//   setLegacyAliases(map)             vault name -> legacy dc-202611 vault name (S0/S1)

import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { Args, T0, isMain, mkdir0700, realHome, s0Dir, s1Dir, sha256, sha256File, stableJson, write0600 } from '../lib.js';
import { BINARY_EXT, isCardRel, snapshotFor, turnClone as landedTurnClone, type CloneResult, type CloneSources, type FileLabel, type SnapshotSource } from '../turn-clone.js';
import { assertRunnable, ensureFreeSpace, isInside, storePaths } from './paths.js';
import { cloneFile } from './preserve.js';
import type { Case, Clone, FileState, TurnClone } from './schema.js';

// ─── S2 ─────────────────────────────────────────────────────────────────────

/** Folders of a brain S2 leaves out (tmp is scratch; the rest are machine-local). */
export const S2_DROP_DIRS: readonly string[] = ['tmp', '.git', '.recall-cache', 'node_modules'];
/** Files S2 never copies (secrets, machine-local state, session records). */
export const S2_DROP_FILES: readonly RegExp[] = [/(^|\/)\.secrets\.json$/, /(^|\/)\.brain-local\.json$/, /(^|\/)\.agent-sessions/, /(^|\/)\.env(\.|$)/, /\.DS_Store$/];

export interface S2Vault {
  vault: string;
  /** Snapshot folder (holds `_dream_context/`, births.json, T.txt, skills/, repos/). */
  dir: string;
  at: string;
  /** The live project folder it was taken from (store only: owner data). */
  project: string;
  /** Git repo for commit-version, or null when the project folder is not one. */
  repo: string | null;
  files: number;
  bytes: number;
  skippedLinks: number;
  skippedOutside: number;
  skippedBinary: number;
  skills: string[];
  /** Linked repo folder name -> its skill names. */
  repos: Record<string, string[]>;
  fingerprint: string;
}

export interface S2Manifest { version: 1; at: string; vaults: Record<string, S2Vault> }

export const s2Root = (store: string): string => join(store, 'snapshots', 'S2');
export const s2ManifestPath = (store: string): string => join(s2Root(store), 'manifest.json');
export const vaultDirName = (v: string): string => v.replace(/[^\w.-]+/g, '_');

export function readS2(store: string): S2Manifest | null {
  try { return JSON.parse(readFileSync(s2ManifestPath(store), 'utf-8')) as S2Manifest; } catch { return null; }
}

const safeReal = (p: string): string | null => { try { return realpathSync(p); } catch { return null; } };
const readJson = (p: string): unknown => { try { return JSON.parse(readFileSync(p, 'utf-8')); } catch { return null; } };

export interface CopyCounts { files: number; bytes: number; skippedLinks: number; skippedOutside: number; skippedBinary: number; hashes: Array<[string, string]> }

/**
 * Copy a tree file by file, each file an APFS clone (preserve.cloneFile, never Node's copy), never following a link: every entry is
 * lstat'ed, a symlink is skipped and counted, and every file's realpath must sit inside the source's
 * realpath (SG5). Mtimes are kept.
 */
export function copyTree(src: string, dst: string, o: { dropDirs?: readonly string[]; dropFiles?: readonly RegExp[]; textOnly?: boolean } = {}): CopyCounts {
  const c: CopyCounts = { files: 0, bytes: 0, skippedLinks: 0, skippedOutside: 0, skippedBinary: 0, hashes: [] };
  const top = safeReal(src);
  if (top === null) return c;
  const walk = (dir: string): void => {
    let names: string[] = [];
    try { names = readdirSync(dir).sort(); } catch { return; }
    for (const n of names) {
      const abs = join(dir, n);
      const rel = relative(src, abs).split(sep).join('/');
      let st;
      try { st = lstatSync(abs); } catch { continue; }
      if (st.isSymbolicLink()) { c.skippedLinks++; continue; }
      const real = safeReal(abs);
      if (real === null || !isInside(real, top)) { c.skippedOutside++; continue; }
      if (st.isDirectory()) {
        if ((o.dropDirs ?? []).includes(n) && dir === src) continue;
        if (n === '.git' || n === 'node_modules') continue;
        walk(abs);
        continue;
      }
      if (!st.isFile()) continue;
      if ((o.dropFiles ?? []).some((re) => re.test(rel))) continue;
      if (o.textOnly && BINARY_EXT.test(n)) { c.skippedBinary++; continue; }
      const out = join(dst, rel);
      mkdir0700(dirname(out));
      // An APFS clone (`/bin/cp -c`): Node's own copy writes every byte on macOS (13 GB once).
      cloneFile(abs, out);
      chmodSync(out, 0o600);
      utimesSync(out, st.atime, st.mtime);
      c.files++;
      c.bytes += st.size;
      c.hashes.push([rel, sha256File(out)]);
    }
  };
  walk(src);
  return c;
}

/** Births by the landed S1 rule: a frontmatter created date first, else the source file's birth time. */
export function birthsOf(copyRoot: string, srcRoot: string, rels: readonly string[]): Record<string, string> {
  const births: Record<string, string> = {};
  for (const rel of rels) {
    if (rel.endsWith('.md')) {
      let head = '';
      try { head = readFileSync(join(copyRoot, rel), 'utf-8').slice(0, 4000); } catch { /* gone */ }
      const m = /^created(?:_at)?:\s*['"]?(\d{4}-\d{2}-\d{2})/m.exec(head);
      if (m) { births[rel] = new Date(Date.parse(`${m[1]}T00:00:00+03:00`)).toISOString(); continue; }
    }
    try { births[rel] = new Date(statSync(join(srcRoot, rel)).birthtimeMs).toISOString(); } catch { /* gone */ }
  }
  return births;
}

const skillNames = (dir: string): string[] => {
  try { return readdirSync(dir).filter((n) => { try { const s = lstatSync(join(dir, n)); return s.isDirectory() && !s.isSymbolicLink() && existsSync(join(dir, n, 'SKILL.md')); } catch { return false; } }).sort(); } catch { return []; }
};

export interface RegisteredVault { vault: string; project: string; linked: string[] }

/** The real registry: each vault's project folder and the local folders of the repos it links. */
export function registeredVaults(home: string = homedir()): RegisteredVault[] {
  const v = readJson(join(home, '.dreamcontext', 'vaults.json')) as { vaults?: Array<{ name?: unknown; path?: unknown }> } | null;
  const reg = (readJson(join(home, '.dreamcontext', 'linked-repos.json')) as { repos?: Record<string, unknown> } | null)?.repos ?? {};
  const out: RegisteredVault[] = [];
  for (const e of v?.vaults ?? []) {
    if (typeof e?.name !== 'string' || typeof e?.path !== 'string' || !e.path) continue;
    const cfg = readJson(join(e.path, '_dream_context', 'state', '.config.json')) as { linkedRepos?: Array<{ gitRemoteUrl?: unknown }> } | null;
    const linked: string[] = [];
    for (const r of cfg?.linkedRepos ?? []) {
      const p = typeof r?.gitRemoteUrl === 'string' ? reg[r.gitRemoteUrl] : undefined;
      if (typeof p === 'string' && p) linked.push(p);
    }
    out.push({ vault: e.name, project: e.path, linked: [...new Set(linked)] });
  }
  return out;
}

const gitRepoOf = (dir: string): string | null => {
  const r = spawnSync('git', ['-C', dir, 'rev-parse', '--show-toplevel'], { encoding: 'utf-8' });
  const top = (r.stdout || '').trim();
  return r.status === 0 && top && safeReal(top) === safeReal(dir) ? top : null;
};

export interface MakeS2Options { store: string; vaults?: readonly RegisteredVault[]; dry?: boolean; freeSpace?: (dir: string) => number; now?: () => string }

export function makeS2(o: MakeS2Options): S2Manifest {
  const root = s2Root(o.store);
  if (existsSync(s2ManifestPath(o.store))) throw new Error(`S2 already exists at ${root}: it is made once.`);
  ensureFreeSpace(undefined, o.freeSpace, o.store);
  const at = (o.now ?? (() => new Date().toISOString()))();
  const manifest: S2Manifest = { version: 1, at, vaults: {} };
  for (const rv of o.vaults ?? registeredVaults()) {
    const dir = join(root, vaultDirName(rv.vault));
    const brainSrc = join(rv.project, '_dream_context');
    const entry: S2Vault = { vault: rv.vault, dir, at, project: rv.project, repo: gitRepoOf(rv.project), files: 0, bytes: 0, skippedLinks: 0, skippedOutside: 0, skippedBinary: 0, skills: [], repos: {}, fingerprint: '' };
    if (o.dry) { manifest.vaults[rv.vault] = entry; continue; }
    const brain = copyTree(brainSrc, join(dir, '_dream_context'), { dropDirs: S2_DROP_DIRS, dropFiles: S2_DROP_FILES, textOnly: true });
    const skills = copyTree(join(rv.project, '.claude', 'skills'), join(dir, 'skills'), { dropFiles: S2_DROP_FILES, textOnly: true });
    entry.skills = skillNames(join(dir, 'skills'));
    const repoHashes: Array<[string, string]> = [];
    for (const lr of rv.linked) {
      const name = vaultDirName(lr.split(sep).filter(Boolean).pop() ?? 'repo');
      const rc = copyTree(join(lr, '.claude', 'skills'), join(dir, 'repos', name, 'skills'), { dropFiles: S2_DROP_FILES, textOnly: true });
      entry.repos[name] = skillNames(join(dir, 'repos', name, 'skills'));
      entry.skippedLinks += rc.skippedLinks; entry.skippedOutside += rc.skippedOutside;
      repoHashes.push(...rc.hashes.map(([r, h]) => [`repos/${name}/${r}`, h] as [string, string]));
    }
    entry.files = brain.files + skills.files;
    entry.bytes = brain.bytes + skills.bytes;
    entry.skippedLinks += brain.skippedLinks + skills.skippedLinks;
    entry.skippedOutside += brain.skippedOutside + skills.skippedOutside;
    entry.skippedBinary = brain.skippedBinary + skills.skippedBinary;
    write0600(join(dir, 'births.json'), JSON.stringify(birthsOf(join(dir, '_dream_context'), brainSrc, brain.hashes.map(([r]) => r))));
    write0600(join(dir, 'T.txt'), `${at}\n`);
    const all = [...brain.hashes.map(([r, h]) => [`_dream_context/${r}`, h]), ...skills.hashes.map(([r, h]) => [`skills/${r}`, h]), ...repoHashes].sort((a, b) => (a[0]! < b[0]! ? -1 : 1));
    entry.fingerprint = sha256(stableJson(all));
    write0600(join(dir, 'FINGERPRINT.json'), JSON.stringify({ vault: rv.vault, at, fingerprint: entry.fingerprint, files: all.length }, null, 2));
    manifest.vaults[rv.vault] = entry;
  }
  if (!o.dry) write0600(s2ManifestPath(o.store), JSON.stringify(manifest, null, 2));
  return manifest;
}

// ─── sources per vault ──────────────────────────────────────────────────────

let legacyAliases: Record<string, string> | null = null;
/** Registered vault name -> its name in the 13 Nov epoch (dc-202611), whose S0/S1 snapshots it may use. */
export function setLegacyAliases(map: Record<string, string>): void { legacyAliases = { ...map }; }
/** Where the miner records the alias map (`--legacy-vault`), so every later step uses the same one. */
export const legacyAliasesPath = (store: string): string => join(store, 'legacy-aliases.json');
export function legacyNameOf(vault: string, store?: string): string | null {
  if (legacyAliases === null && store) legacyAliases = (readJson(legacyAliasesPath(store)) as Record<string, string> | null) ?? {};
  return legacyAliases?.[vault] ?? null;
}

export interface SourcesOptions { store?: string; home?: string; s2?: S2Manifest | null }

export function sourcesFor(vault: string, o: SourcesOptions = {}): CloneSources {
  const store = o.s2 === undefined || o.store ? (o.store ?? storePaths(o.home).root) : undefined;
  const s2 = o.s2 === undefined ? readS2(store!) : o.s2;
  const snaps: SnapshotSource[] = [];
  const legacy = legacyNameOf(vault, store);
  if (legacy) {
    const home = o.home ?? realHome();
    if (existsSync(join(s0Dir(legacy, home), '_dream_context'))) snaps.push({ dir: s0Dir(legacy, home), at: T0 });
    const t1 = (() => { try { return readFileSync(join(s1Dir(legacy, home), '..', 'T1.txt'), 'utf-8').trim(); } catch { return null; } })();
    if (t1 && existsSync(join(s1Dir(legacy, home), '_dream_context'))) snaps.push({ dir: s1Dir(legacy, home), at: new Date(t1).toISOString() });
  }
  const e = s2?.vaults[vault];
  if (e) snaps.push({ dir: e.dir, at: e.at });
  return { snapshots: snaps, repo: e?.repo ?? null };
}

// ─── D5 labels ──────────────────────────────────────────────────────────────

/** The D5 label of one file at the turn; null when the file did not exist then. */
export function fileState(rel: string, labels: ReadonlyMap<string, FileLabel>): FileState | null {
  const l = labels.get(rel);
  if (l === undefined) return null;
  if (l === 'edited-after' && !isCardRel(rel)) return 'later-state';
  return l;
}

const ORDER: readonly FileState[] = ['later-state', 'edited-after', 'commit-version', 'exact'];
export function worstState(states: ReadonlyArray<FileState | null>): FileState | null {
  const s = states.filter((x): x is FileState => x !== null);
  return s.length ? ORDER.find((l) => s.includes(l))! : null;
}

const dryCache = new Map<string, CloneResult>();
/** Whether a vault has a snapshot taken after the turn (no snapshot: none of its files is reachable). */
export function hasSnapshotAfter(vault: string, at: string, o: SourcesOptions & { sources?: CloneSources } = {}): boolean {
  const src = o.sources ?? sourcesFor(vault, o);
  return snapshotFor(at, src.snapshots) !== null;
}

/**
 * D5 labels of `rels` at a turn, without writing anything (the freeze step). Cached per vault and turn.
 * A vault with no snapshot after the turn (a legacy peer with no alias, a vault S2 does not hold) gives
 * null for every file: unreachable, so freeze drops it and says so; it never throws.
 */
export function turnStates(vault: string, at: string, rels: readonly string[], o: SourcesOptions & { sources?: CloneSources } = {}): Map<string, FileState | null> {
  const key = `${o.store ?? ""}|${vault}@${at}`;
  let r = dryCache.get(key);
  if (!r) {
    const sources = o.sources ?? sourcesFor(vault, o);
    if (snapshotFor(at, sources.snapshots) === null) return new Map(rels.map((rel) => [rel, null]));
    r = landedTurnClone({ id: `dry-${sha256(key).slice(0, 12)}`, vault, at, mustKeys: [] }, { sources, dryRun: true });
    if (dryCache.size > 64) dryCache.clear();
    dryCache.set(key, r);
  }
  return new Map(rels.map((rel) => [rel, fileState(rel, r!.labels)]));
}

// ─── where each case's session ran ──────────────────────────────────────────

/** Per case id: the session ran in the vault itself, or in one of its linked repos (folder name). */
export type PlacesFile = Record<string, { via: 'vault' | 'linked-repo' | 'worktree' | 'worktree-name'; repo: string | null }>;
export const placesPath = (store: string): string => join(store, 'places.json');

// ─── the clone ──────────────────────────────────────────────────────────────

/** The brain's own recall mode at the snapshot (D6: each build runs the way it would live); null = unset. */
function snapshotRecallMode(snapDir: string): string | null {
  const v = readJson(join(snapDir, '_dream_context', 'state', '.sleep.json')) as { recall_mode?: unknown } | null;
  return typeof v?.recall_mode === 'string' ? v.recall_mode : null;
}

export interface TurnCloneOptions { store?: string; home?: string; freeSpace?: (dir: string) => number; live?: readonly string[] }

/** A connected project's brain as at the turn, for a `peer` case (the replay registers it in the scratch HOME). */
export interface PeerClone { name: string; dir: string }
/** The clone of C4 plus, for a `peer` case, its connected projects' clones (replay.ts reads `peers`). */
export type CloneWithPeers = Clone & { peers: PeerClone[] };

/**
 * The connected projects a peer case needs: every other vault an expected file lives in, and every
 * other S2 vault the owner's words name. Never the case's own vault.
 */
export function peerVaultsOf(c: Case, s2: S2Manifest | null): string[] {
  const out = new Set<string>();
  for (const f of c.expect.files) if (f.vault !== c.vault) out.add(f.vault);
  if (c.kinds.includes('peer')) {
    const text = c.raw.toLowerCase();
    for (const v of Object.keys(s2?.vaults ?? {})) if (v !== c.vault && v.length >= 3 && text.includes(v.toLowerCase())) out.add(v);
  }
  return [...out].filter((v) => !!s2?.vaults[v]).sort();
}

/** The case's clone inside the store (C4). Implements TurnClone; options are for tests. */
/**
 * The vault's local embedding cache, carried into a clone. The landed clone drops it as born after the
 * turn (S2 first saw it on 19 Nov), so every replay searched by keyword alone while the live hook used
 * local search (fidelity, 20 Nov: 'Haiku · local search' live, 'keyword search' replayed). It is safe to
 * carry: the hook's refresh builds the index from the clone's own files only, vectors are keyed by chunk
 * content, so a file the clone lacks never enters and a rolled-back file is re-embedded from its own
 * text. Doc paths are pointed at the clone so unchanged files are reused, not re-chunked.
 */
export function carryEmbeddingCache(snapRoot: string, cloneRoot: string): boolean {
  const src = join(snapRoot, '.embeddings', 'cache.json');
  if (!existsSync(src) || lstatSync(src).isSymbolicLink()) return false;
  let cache: { docs?: Record<string, { path?: string }> } & Record<string, unknown>;
  try { cache = JSON.parse(readFileSync(src, 'utf-8')); } catch { return false; }
  if (!cache || typeof cache !== 'object' || !cache.docs || typeof cache.docs !== 'object') return false;
  for (const d of Object.values(cache.docs)) {
    if (typeof d?.path !== 'string') continue;
    const at = d.path.lastIndexOf(`${sep}_dream_context${sep}`);
    if (at >= 0) d.path = join(cloneRoot, d.path.slice(at + `${sep}_dream_context${sep}`.length));
  }
  mkdir0700(join(cloneRoot, '.embeddings'));
  write0600(join(cloneRoot, '.embeddings', 'cache.json'), JSON.stringify(cache));
  return true;
}

/**
 * Session digests written at or after the turn leave the clone. A digest is rewritten as its session goes
 * on and keeps no history, so one written later says what the turn could not know; the case's own
 * session's digest was the replay's top pick on a fidelity case (20 Nov; births dates it by day only).
 */
export function dropLaterDigests(cloneRoot: string, at: string): string[] {
  const dir = join(cloneRoot, 'state', '.session-digests');
  const t = Date.parse(at);
  const gone: string[] = [];
  let names: string[] = [];
  try { names = readdirSync(dir); } catch { return gone; }
  for (const n of names) {
    const p = join(dir, n);
    let st;
    try { st = lstatSync(p); } catch { continue; }
    if (!st.isFile() || st.mtimeMs < t) continue;
    rmSync(p, { force: true });
    gone.push(`state/.session-digests/${n}`);
  }
  return gone;
}

/** Pointed briefs live in `tmp/`, which no snapshot keeps; a brief edited more than this after the turn is not carried. */
export const BRIEF_LATE_MS = 5 * 60_000;
const MD_PATH_RE = /[^\s`'"()[\]<>«»]+\.md(?![\w-])/g;

/**
 * The brief a case's turn hands over (`Read and follow _dream_context/tmp/super-prompts/<job>/brief.md`),
 * copied from the live vault into the clone at the same rel, the way the product finds it
 * (team-roster `pointedBrief`). Only a regular file reached without a symlink, inside the vault, last
 * changed no later than {@link BRIEF_LATE_MS} after the turn (a later edit could carry the answer).
 */
export function carryPointedBrief(raw: string, at: string, project: string, cloneRoot: string): 'carried' | 'late' | 'missing' | 'none' {
  const srcRoot = join(project, '_dream_context');
  const realSrc = safeReal(srcRoot);
  for (const m of raw.matchAll(MD_PATH_RE)) {
    const path = m[0];
    const base = path.slice(path.lastIndexOf('/') + 1);
    if (!/brief/i.test(base) && !/(?:^|\/)tmp\/super-prompts\//.test(path)) continue;
    const i = path.lastIndexOf('_dream_context/');
    const rel = i >= 0 ? path.slice(i + '_dream_context/'.length) : (/^[/~]/.test(path) ? null : path.replace(/^\.\//, ''));
    if (!rel || rel.split('/').includes('..') || !realSrc) continue;
    const src = join(srcRoot, rel);
    let st;
    try { st = lstatSync(src); } catch { return 'missing'; }
    const real = safeReal(src);
    if (!st.isFile() || !real || !isInside(real, realSrc) || relative(realSrc, real) !== rel.split('/').join(sep)) return 'missing';
    if (st.mtimeMs > Date.parse(at) + BRIEF_LATE_MS) return 'late';
    const dst = join(cloneRoot, rel);
    mkdirSync(dirname(dst), { recursive: true, mode: 0o700 });
    writeFileSync(dst, readFileSync(src), { mode: 0o600 });
    utimesSync(dst, st.atime, st.mtime);
    return 'carried';
  }
  return 'none';
}

export async function turnCloneWith(c: Case, o: TurnCloneOptions = {}): Promise<CloneWithPeers> {
  const store = o.store ?? storePaths(o.home).root;
  const s2 = readS2(store);
  const sources = sourcesFor(c.vault, { store, home: o.home, s2 });
  const outRoot = join(store, 'clones');
  ensureFreeSpace(undefined, o.freeSpace, store);
  mkdir0700(outRoot);
  const r = landedTurnClone({ id: c.id, vault: c.vault, at: c.at, mustKeys: [] }, { sources, outRoot, freeDisk: o.freeSpace });
  {
    const snapE = [...sources.snapshots].sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).find((x) => Date.parse(x.at) > Date.parse(c.at));
    if (snapE) carryEmbeddingCache(join(snapE.dir, '_dream_context'), r.root);
  }
  dropLaterDigests(r.root, c.at);
  {
    const live = s2?.vaults[c.vault]?.project;
    if (live) carryPointedBrief(c.raw, c.at, live, r.root);
  }

  // The landed clone neutralises sleep and forces `hybrid`; put the vault's own recall mode back.
  const snap = [...sources.snapshots].sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).find((s) => Date.parse(s.at) > Date.parse(c.at));
  const sleepPath = join(r.root, 'state', '.sleep.json');
  if (snap && existsSync(sleepPath)) {
    const v = readJson(sleepPath) as Record<string, unknown> | null;
    if (v) {
      const mode = snapshotRecallMode(snap.dir);
      if (mode === null) delete v.recall_mode; else v.recall_mode = mode;
      writeFileSync(sleepPath, JSON.stringify(v, null, 2));
    }
  }

  // Project skills of the vault (S2 holds them; the older snapshots never did).
  const e = s2?.vaults[c.vault];
  if (e && existsSync(join(e.dir, 'skills'))) copyTree(join(e.dir, 'skills'), join(r.dir, '.claude', 'skills'), { textOnly: true });

  // A session in a linked repo: a stand-in repo folder under the clone, holding that repo's project
  // skills. The hook walks up from it to the clone's `_dream_context/` (the link record names it too).
  let repoDir: string | null = null;
  const places = (readJson(placesPath(store)) as PlacesFile | null) ?? {};
  const pl = places[c.id];
  if (pl && pl.via !== 'vault' && pl.repo) {
    repoDir = join(r.dir, 'repos', vaultDirName(pl.repo));
    mkdirSync(repoDir, { recursive: true, mode: 0o700 });
    const skillsSrc = e ? join(e.dir, 'repos', vaultDirName(pl.repo), 'skills') : null;
    if (skillsSrc && existsSync(skillsSrc)) copyTree(skillsSrc, join(repoDir, '.claude', 'skills'), { textOnly: true });
    write0600(join(repoDir, '.dreamcontext-link.json'), JSON.stringify({ brain: r.root, case: c.id }, null, 2));
  }

  const mustStates = c.expect.files.filter((f) => f.grade === 2 && f.vault === c.vault).map((f) => fileState(f.rel, r.labels));
  // A peer case: each connected project's brain as at the same turn, cloned beside the case (S2 rule).
  const peers: PeerClone[] = [];
  for (const pv of peerVaultsOf(c, s2)) {
    const pr = landedTurnClone({ id: `${c.id}.peer-${vaultDirName(pv)}`, vault: pv, at: c.at, mustKeys: [] }, { sources: sourcesFor(pv, { store, home: o.home, s2 }), outRoot, freeDisk: o.freeSpace });
    const psrc = sourcesFor(pv, { store, home: o.home, s2 });
    const psnap = [...psrc.snapshots].sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).find((x) => Date.parse(x.at) > Date.parse(c.at));
    if (psnap) carryEmbeddingCache(join(psnap.dir, '_dream_context'), pr.root);
    dropLaterDigests(pr.root, c.at);
    peers.push({ name: pv, dir: pr.dir });
  }
  assertRunnable({ cwd: repoDir ?? r.dir, brain: r.root, peers: peers.map((p) => p.dir) }, { store, live: o.live });
  return { dir: r.dir, repoDir, label: worstState(mustStates), peers };
}

/** TurnClone (schema.ts); the resolved value also carries `peers` (empty unless the case is `peer`). */
export const turnClone: TurnClone = (c) => turnCloneWith(c);

// ─── CLI ────────────────────────────────────────────────────────────────────

if (isMain(import.meta.url)) {
  try {
    const a = new Args();
    if (!a.has('s2')) { console.log('usage: vite-node --script scripts/memory-eval/bench/snapshot.ts --s2 [--dry]'); process.exit(2); }
    const sp = storePaths();
    const m = makeS2({ store: sp.root, dry: a.has('dry') });
    console.log(`S2 ${a.has('dry') ? '(dry run: nothing written) ' : ''}at ${m.at}:`);
    for (const v of Object.values(m.vaults)) {
      console.log(`  ${v.vault}: ${v.files} files, ${(v.bytes / 1024 ** 2).toFixed(1)} MB, ${v.skills.length} project skills, ${Object.keys(v.repos).length} linked repos, git history ${v.repo ? 'yes' : 'none (later-state where edited)'}; skipped ${v.skippedLinks} links, ${v.skippedOutside} outside, ${v.skippedBinary} binary`);
    }
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  }
}
