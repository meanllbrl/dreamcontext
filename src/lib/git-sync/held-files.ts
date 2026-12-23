/**
 * Held files (C6): the safe state of a file that two people changed at the same place, between the
 * sync that met it and the next sleep, which settles it (`held-settle.ts`; the owner's word,
 * 2026-12-23: nobody is asked).
 *
 *  - Mine stays on this disk, where it was. The branch carries the team's version. Everything else
 *    goes on syncing.
 *  - THE HELD GATE: a commit that leaves this Mac carries, at every held path of its branch,
 *    exactly what T has there (T: the remote commit just fetched; nothing where T has nothing).
 *    {@link heldDiff} compares the commit's tree, never the staging or the disk; the branch is put
 *    right with one correcting commit ({@link gateBranch}), a push that would break it is refused.
 *  - A hold ends in two ways only: the disk equals the team's version at two syncs in a row
 *    ({@link refreshHolds}), or sleep settles it. A commit is never read as a decision. Should the
 *    very text it held come back afterwards (a stash, an editor's old buffer), it is held again.
 *  - Fail closed: a list nobody can read stops the sync; it never reads as "nothing held".
 *
 * The records are in this checkout's git folder (`syncStateDir`), one file for all: they name what is
 * written over what, so nothing that can arrive in a commit has a say in them. The originals are in
 * the brain's folder, `state/.brain-merge/kept/`, where a person finds them.
 */

import { randomBytes } from 'node:crypto';
import { chmodSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { holdsSecret } from '../agents/agent-sync.js';
import { updateJsonAt } from '../local-store.js';
import * as git from './git.js';
import { GitSyncError } from './git-errors.js';
import { ensureSyncStateDir, logSync, ownFolder, rethrowBroken, runGit, syncDir, syncStateDir } from './sync-run.js';

/** Why a file is held. `both-changed` is the ordinary one: sleep joins the two versions.
 *  `kept-out`: this Mac's copy holds a secret, so it left the checkpoint; sleep leaves it alone
 *  until the secret is gone. `busy`: somebody kept writing the file while the merge landed. */
export type HeldReason = 'both-changed' | 'kept-out' | 'busy';

export interface HeldFile {
  id: string;
  /** Repo-relative (from the repo's top). Where my version is on this disk. */
  path: string;
  /** Where the team has it: another name only when one side renamed the file. */
  teamPath: string;
  /** The name the settled file gets: the one the rename gave it (else `path`). */
  newPath: string;
  branch: string;
  since: string;
  reason: HeldReason;
  /** The version both sides started from (null: none). It stays what it was when the hold was made. */
  baseSha: string | null;
  /** The team's version in the remote commit last fetched (null: the team deleted it). */
  teamSha: string | null;
  /** My version when the last sync looked (null: I deleted it). */
  mineSha: string | null;
  mineAt: string | null;
  teamAt: string | null;
  /** The disk equalled the team's version at the last sync: a second time in a row ends the hold. */
  equalOnce?: boolean;
  /** My last version that was not the team's: what is watched for once the hold ends. */
  heldSha?: string | null;
  /** Its originals under `kept/` (relative to the sync folder): their 30 days start at the settling. */
  kept: string[];
}

const ID_RE = /^[a-f0-9]{12}$/;
export const KEPT_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

/** A hold that ended, and what my version was: the same bytes back on this disk are held again. */
type Ended = Pick<HeldFile, 'path' | 'teamPath' | 'newPath' | 'branch' | 'baseSha' | 'mineSha'> & { at: string };

interface Records { held: Record<string, HeldFile>; ended?: Ended[] }

const recordsPath = (contextRoot: string): string => join(syncStateDir(contextRoot), 'held.json');
/** What sleep prepared and decided for each hold (`held-settle.ts`). */
export function heldDir(contextRoot: string): string { return join(syncStateDir(contextRoot), 'held'); }
export function keptRoot(contextRoot: string): string { return join(syncDir(contextRoot), 'kept'); }

/** A folder of the sync's own state, made 0700 and never a link. */
export function ownDir(dir: string): string {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!lstatSync(dir).isDirectory()) throw new GitSyncError(`${dir} is not a folder of the brain sync's own.`);
  return dir;
}

export function writeJsonAtomic(file: string, value: unknown): void {
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf-8', mode: 0o600, flag: 'wx' });
  renameSync(tmp, file);
}

function isHeldFile(v: unknown): v is HeldFile {
  const h = v as Partial<HeldFile> | null;
  return !!h && typeof h === 'object' && typeof h.id === 'string' && ID_RE.test(h.id) && safeRepoPath(h.path) && safeRepoPath(h.teamPath) && (h.newPath === h.path || h.newPath === h.teamPath)
    && typeof h.branch === 'string' && h.branch !== '' && typeof h.reason === 'string' && Array.isArray(h.kept);
}

/** A plain repo-relative path: no absolute one, no `..`, nothing in a git folder. */
export function safeRepoPath(p: unknown): p is string {
  if (typeof p !== 'string' || p === '' || p.startsWith('/') || p.includes('\0')) return false;
  const parts = p.split('/');
  return !parts.some((s) => s === '' || s === '.' || s === '..') && parts[0]!.toLowerCase() !== '.git';
}

/** The list as it is on disk. THROWS when it is there and cannot be read. */
function readRecords(contextRoot: string): Records {
  const file = recordsPath(contextRoot);
  let text: string;
  try { text = readFileSync(file, 'utf-8'); } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { held: {} };
    throw new GitSyncError(`The list of held files cannot be read (${file}): ${(err as Error).message}`);
  }
  try {
    const v = JSON.parse(text) as Partial<Records>;
    if (v && typeof v.held === 'object' && v.held !== null && Object.entries(v.held).every(([id, h]) => isHeldFile(h) && h.id === id)) return { held: v.held, ended: Array.isArray(v.ended) ? v.ended : [] };
  } catch { /* below */ }
  throw new GitSyncError(`The list of held files cannot be read (${file}). Nothing is sent until it is: your version could go over the team's.`);
}

/** Every hold of this Mac. THROWS when the list cannot be read. */
export function readHeld(contextRoot: string): HeldFile[] {
  return Object.values(readRecords(contextRoot).held).sort((a, b) => a.path.localeCompare(b.path));
}

function change(contextRoot: string, fn: (r: Required<Records>) => void): void {
  ensureSyncStateDir(contextRoot);
  updateJsonAt<Records>(recordsPath(contextRoot), { held: {} }, () => {
    const now = readRecords(contextRoot);
    const next = { held: { ...now.held }, ended: [...(now.ended ?? [])] };
    fn(next);
    return Object.keys(next.held).length || next.ended.length ? next : null;
  });
}

export function saveHeld(contextRoot: string, rec: HeldFile): void {
  change(contextRoot, (r) => { r.held[rec.id] = rec; });
}

/** An original under `kept/` by the name a record has for it, or null for any other path. */
export function keptFile(contextRoot: string, rel: string): string | null {
  return /^kept\/\d{4}-\d{2}-\d{2}\/[^/\0]+$/.test(rel) && !/\/\.\.?$/.test(rel) ? join(syncDir(contextRoot), rel) : null;
}

/**
 * End a hold. Its originals start their 30 days now. `watch`: my version is gone from this disk and
 * the branch has another; should those bytes come back they are held again, for as long.
 */
export function dropHeld(contextRoot: string, rec: HeldFile, now = new Date(), o: { watch?: boolean } = {}): void {
  for (const rel of rec.kept) {
    const from = keptFile(contextRoot, rel);
    if (!from) continue;
    const to = join(keptDay(contextRoot, now), rel.split('/').pop()!);
    try { if (from !== to) renameSync(from, to); } catch { /* gone */ }
  }
  change(contextRoot, (r) => {
    delete r.held[rec.id];
    r.ended = r.ended.filter((e) => now.getTime() - Date.parse(e.at) < KEPT_DAYS * DAY_MS && !(e.branch === rec.branch && e.path === rec.path));
    if (o.watch && rec.mineSha !== null) r.ended.push({ path: rec.path, teamPath: rec.teamPath, newPath: rec.newPath, branch: rec.branch, baseSha: rec.baseSha, mineSha: rec.mineSha, at: now.toISOString() });
  });
  for (const ext of ['.decision', '.result', '.draft']) rmSync(join(heldDir(contextRoot), `${rec.id}${ext}`), { force: true });
}

/** The holds that count on `branch`: on any other branch a held path is an ordinary file. */
export function heldOn(held: readonly HeldFile[], branch: string | null): HeldFile[] {
  return branch === null ? [] : held.filter((h) => h.branch === branch);
}

/** Every path the holds keep: my name of the file and, after a rename, the team's. */
export function heldPaths(held: readonly Pick<HeldFile, 'path' | 'teamPath'>[]): string[] {
  return [...new Set(held.flatMap((h) => [h.path, h.teamPath]))];
}

// ─── originals (D12: one place, 30 days) ───────────────────────────────────────────────────────

const two = (n: number): string => String(n).padStart(2, '0');

function keptDay(contextRoot: string, now: Date): string {
  return ownFolder(contextRoot, 'state', '.brain-merge', 'kept', `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`);
}

const keptName = (repoPath: string, label: string, now: Date): string =>
  `${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}-${randomBytes(3).toString('hex')}-${label}-${repoPath.replace(/[\\/]+/g, '__').replace(/[^\w.\-]+/g, '_').slice(-120)}`;

/** Keep one original for 30 days. Returns its path relative to the sync folder. */
export function keepBytes(contextRoot: string, repoPath: string, label: string, bytes: Buffer, now = new Date()): string {
  const dir = keptDay(contextRoot, now);
  const name = keptName(repoPath, label, now);
  writeFileSync(join(dir, name), bytes, { mode: 0o600, flag: 'wx' });
  return `kept/${dir.split(sep).pop()}/${name}`;
}

/** Move whatever is at `abs` (a file, a link, a folder) to `kept/` as it is. */
export function keepAside(contextRoot: string, abs: string, repoPath: string, label: string, now = new Date()): void {
  renameSync(abs, join(keptDay(contextRoot, now), keptName(repoPath, label, now)));
}

/** Drop the originals older than 30 days, never one a hold still points at. Never throws. */
export function pruneKept(contextRoot: string, held: readonly HeldFile[], nowMs = Date.now()): void {
  const inUse = new Set(held.flatMap((h) => h.kept));
  let days: string[];
  try { ownFolder(contextRoot, 'state', '.brain-merge'); if (!lstatSync(keptRoot(contextRoot)).isDirectory()) return; days = readdirSync(keptRoot(contextRoot)); } catch { return; }
  for (const day of days) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || nowMs - Date.parse(`${day}T00:00:00`) < (KEPT_DAYS + 1) * DAY_MS) continue;
    const dir = join(keptRoot(contextRoot), day);
    try {
      if (!lstatSync(dir).isDirectory()) continue;
      let left = 0;
      for (const f of readdirSync(dir)) {
        if (inUse.has(`kept/${day}/${f}`)) { left += 1; continue; }
        rmSync(join(dir, f), { recursive: true, force: true });
      }
      if (left === 0) rmSync(dir, { recursive: true, force: true });
    } catch { /* the next sync */ }
  }
}

// ─── what is on this disk ──────────────────────────────────────────────────────────────────────

export type DiskEntry =
  | { kind: 'none' }
  | { kind: 'file'; mode: string; size: number; mtimeMs: number }
  | { kind: 'link'; target: string; mtimeMs: number }
  | { kind: 'other' };

export function diskEntry(abs: string): DiskEntry {
  let st: ReturnType<typeof lstatSync>;
  try { st = lstatSync(abs); } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return { kind: 'none' };
    throw err;
  }
  if (st.isSymbolicLink()) return { kind: 'link', target: readlinkSync(abs), mtimeMs: st.mtimeMs };
  if (st.isFile()) return { kind: 'file', mode: st.mode & 0o100 ? '100755' : '100644', size: st.size, mtimeMs: st.mtimeMs };
  return { kind: 'other' };
}

/**
 * Is `repoPath` inside the repo with no link among its folders? Every writer of a held or a
 * recovered file asks first: a teammate can commit a link, and nothing is written through one.
 */
export function contained(top: string, repoPath: string): boolean {
  if (!safeRepoPath(repoPath)) return false;
  let at = top;
  for (const part of repoPath.split('/').slice(0, -1)) {
    at = join(at, part);
    try {
      const st = lstatSync(at);
      if (st.isSymbolicLink() || !st.isDirectory()) return false;
    } catch { return true; /* made by the writer */ }
  }
  try { return at === top || realpathSync(at).startsWith(realpathSync(top) + sep); } catch { return true; }
}

export interface FileContent { bytes: Buffer; /** A symbolic link's target. */ link: string | null; mode: string }

/** What a checkout of this entry would write at `repoPath` (git's own filters applied). THROWS. */
export function entryContent(top: string, repoPath: string, e: TreeEntry): FileContent {
  if (e.mode === '120000') return { bytes: Buffer.alloc(0), link: git.readBlob(top, e.sha)?.toString('utf-8') ?? '', mode: e.mode };
  return { bytes: git.filteredBlob(top, e.sha, repoPath), link: null, mode: e.mode };
}

/** Two spellings of one name: the same letters but for their case or their accents' form. */
export const foldPath = (p: string): string => p.normalize('NFC').toLowerCase();

/** Are these two repo paths ONE file on this disk (a disk that does not tell `Readme` from `README`)? */
export function sameOnDisk(top: string, a: string, b: string): boolean {
  if (a === b) return true;
  if (foldPath(a) !== foldPath(b)) return false;
  try {
    const [x, y] = [lstatSync(join(top, a)), lstatSync(join(top, b))];
    return x.ino === y.ino && x.dev === y.dev;
  } catch { return false; }
}

/** The commit a submodule's folder has checked out, or null when the folder is no submodule here. */
export function submoduleCommit(top: string, repoPath: string): string | null {
  const dir = join(top, repoPath);
  // Without its own `.git` there, git would answer for the project around it.
  try { lstatSync(join(dir, '.git')); } catch { return null; }
  try { return runGit(dir, ['rev-parse', '--verify', 'HEAD^{commit}'], { file: repoPath }).trim() || null; } catch { rethrowBroken(); return null; }
}

/** Write one file whole or not at all: a temp file beside it, then a rename. THROWS outside the repo. */
export function putFile(top: string, repoPath: string, c: FileContent): void {
  if (!contained(top, repoPath)) throw new GitSyncError(`${repoPath} is inside a linked folder: nothing is written there.`);
  const abs = join(top, repoPath);
  mkdirSync(dirname(abs), { recursive: true });
  const tmp = join(dirname(abs), `.dc-held-${randomBytes(6).toString('hex')}`);
  try {
    if (c.link !== null) symlinkSync(c.link, tmp);
    else { writeFileSync(tmp, c.bytes, { flag: 'wx' }); chmodSync(tmp, c.mode === '100755' ? 0o755 : 0o644); }
    renameSync(tmp, abs);
  } catch (e) { rmSync(tmp, { force: true }); throw e; }
}

/** The blob ids git gives these files (its filters applied), a link by its target, a submodule by the
 *  commit it has checked out; null: not there. */
export function diskShas(top: string, paths: readonly string[]): Map<string, string | null> {
  const out = new Map<string, string | null>();
  const plain: string[] = [];
  for (const p of paths) {
    const e = diskEntry(join(top, p));
    if (e.kind === 'link') out.set(p, runGit(top, ['hash-object', '--stdin'], { stdin: e.target, file: p }).trim());
    else if (e.kind === 'other') out.set(p, submoduleCommit(top, p));
    else if (e.kind !== 'file') out.set(p, null);
    else if (p.includes('\n') || p.startsWith('"')) out.set(p, git.hashFile(top, join(top, p)));
    else plain.push(p);
  }
  if (plain.length) {
    const ids = runGit(top, ['hash-object', '--stdin-paths'], { stdin: `${plain.join('\n')}\n`, file: plain[0] }).split('\n').filter(Boolean);
    if (ids.length !== plain.length) throw new GitSyncError('git hash-object answered for fewer files than it was asked about.');
    plain.forEach((p, i) => out.set(p, ids[i]!));
  }
  return out;
}

// ─── trees and the index ───────────────────────────────────────────────────────────────────────

export interface TreeEntry { mode: string; sha: string }

/** What `rev` has at these exact paths (a folder counts as nothing there). THROWS. */
export function treeEntries(top: string, rev: string, paths: readonly string[]): Map<string, TreeEntry | null> {
  const out = new Map<string, TreeEntry | null>(paths.map((p) => [p, null]));
  for (let i = 0; i < paths.length; i += 200) {
    const raw = runGit(top, ['ls-tree', '-z', '--full-tree', rev, '--', ...paths.slice(i, i + 200)]);
    for (const rec of raw.split('\0')) {
      const m = /^(\d{6}) (\w+) ([0-9a-f]+)\t([\s\S]+)$/.exec(rec);
      if (m && m[2] !== 'tree' && out.has(m[4]!)) out.set(m[4]!, { mode: m[1]!, sha: m[3]! });
    }
  }
  return out;
}

const same = (a: TreeEntry | null | undefined, b: TreeEntry | null | undefined): boolean => (a?.sha ?? null) === (b?.sha ?? null) && (a?.mode ?? null) === (b?.mode ?? null);

/** `update-index --index-info` lines that make the index carry `entries` (null: nothing there). */
export function indexLines(entries: ReadonlyMap<string, TreeEntry | null>, zeroLen = 40): string[] {
  const gone: string[] = [];
  const there: string[] = [];
  for (const [p, e] of entries) {
    gone.push(`0 ${'0'.repeat(zeroLen)}\t${p}`);
    if (e) there.push(`${e.mode} ${e.sha} 0\t${p}`);
  }
  // Removals first: a path that is a file on one side can be a folder on the other.
  return [...gone, ...there];
}

/** Run `fn` with a private index file holding `rev`'s tree. */
export function withTempIndex<T>(top: string, rev: string, fn: (env: NodeJS.ProcessEnv) => T): T {
  const file = join(tmpdir(), `dreamcontext-index-${process.pid}-${randomBytes(6).toString('hex')}`);
  const env = { ...process.env, GIT_INDEX_FILE: file };
  try {
    runGit(top, ['read-tree', rev], { env });
    return fn(env);
  } finally {
    for (const f of [file, `${file}.lock`]) { try { unlinkSync(f); } catch { /* never made */ } }
  }
}

/** The tree of `rev` with these entries in place of its own. */
export function treeWith(top: string, rev: string, entries: ReadonlyMap<string, TreeEntry | null>): string {
  return withTempIndex(top, rev, (env) => {
    git.updateIndexInfo(top, indexLines(entries, rev.length), env);
    return runGit(top, ['write-tree'], { env }).trim();
  });
}

const authorEnv = (author?: { name: string; email: string }): NodeJS.ProcessEnv => (author
  ? { ...process.env, GIT_AUTHOR_NAME: author.name, GIT_AUTHOR_EMAIL: author.email, GIT_COMMITTER_NAME: author.name, GIT_COMMITTER_EMAIL: author.email }
  : process.env);

export function commitTree(top: string, tree: string, parents: readonly string[], message: string, author?: { name: string; email: string }): string {
  return runGit(top, ['-c', 'commit.gpgsign=false', 'commit-tree', tree, ...parents.flatMap((p) => ['-p', p]), '-m', message], { env: authorEnv(author) }).trim();
}

// ─── the held gate ─────────────────────────────────────────────────────────────────────────────

/** What the team has at the held paths: `team`'s own, or, with no branch of theirs on the remote (any
 *  more), the version each hold stands against. */
function teamVersions(top: string, team: string | null, held: readonly HeldFile[]): Map<string, TreeEntry | null> {
  if (team) return treeEntries(top, team, heldPaths(held));
  const inHead = treeEntries(top, 'HEAD', heldPaths(held));
  const out = new Map<string, TreeEntry | null>(heldPaths(held).map((p) => [p, null]));
  for (const h of held) if (h.teamSha !== null) out.set(h.teamPath, { mode: inHead.get(h.teamPath)?.mode ?? '100644', sha: h.teamSha });
  return out;
}

/** The held paths where `commit` does not carry exactly what the team has. THROWS when git cannot answer. */
export function heldDiff(top: string, commit: string, team: string | null, held: readonly HeldFile[]): string[] {
  const paths = heldPaths(held);
  if (!paths.length) return [];
  const want = teamVersions(top, team, held);
  const has = treeEntries(top, commit, paths);
  return paths.filter((p) => !same(has.get(p), want.get(p)));
}

/**
 * The held gate on the branch, after the checkpoint step and whether or not anything was dirty: a
 * held path that carries neither the team's version nor the one both sides started from (somebody
 * ran `git add -A && git commit`) is put right with ONE commit on top, made on an index of its
 * own, so staged work is left alone. Before a merge the common version may stay: the merge brings
 * the team's. Returns the new commit, or null when the branch was right.
 */
export function gateBranch(top: string, branch: string, team: string | null, held: readonly HeldFile[], author?: { name: string; email: string }): string | null {
  const head = git.revParse(top, 'HEAD');
  if (!head || !held.length) return null;
  const wrong = heldDiff(top, head, team, held);
  if (!wrong.length) return null;
  const base = team && git.mergeBase(top, head, team);
  const [has, was] = [treeEntries(top, head, wrong), base ? treeEntries(top, base, wrong) : new Map<string, TreeEntry | null>()];
  const fix = base === team ? wrong : wrong.filter((p) => !same(has.get(p), was.get(p) ?? null));
  if (!fix.length) return null;
  const all = teamVersions(top, team, held);
  const want = new Map(fix.map((p) => [p, all.get(p) ?? null] as const));
  const next = commitTree(top, treeWith(top, head, want), [head], HELD_COMMIT_MESSAGE, author);
  runGit(top, ['update-ref', '-m', 'dreamcontext: held files', `refs/heads/${branch}`, next, head]);
  git.updateIndexInfo(top, indexLines(want, head.length));
  return next;
}

export const HELD_COMMIT_MESSAGE = 'chore(brain): files two people changed keep the team version until the next sleep joins them';

/** The last commit of `rev` that touched `repoPath`, ISO, or null. */
export function lastChangeAt(top: string, rev: string, repoPath: string): string | null {
  try { return runGit(top, ['log', '-1', '--format=%cI', rev, '--', git.exactSpec(repoPath)]).trim() || null; } catch { rethrowBroken(); return null; }
}

export interface NewHold { path: string; teamPath: string; newPath?: string; reason: HeldReason; baseSha: string | null }

/**
 * Make the holds of one merge (T: the team's commit): the record, and both originals and the base
 * under `kept/`. A path that is held already keeps its record. Returns what is new.
 */
export function makeHolds(contextRoot: string, top: string, branch: string, team: string, news: readonly NewHold[], now = new Date()): HeldFile[] {
  if (!news.length) return [];
  const have = heldOn(readHeld(contextRoot), branch);
  const taken = new Set(heldPaths(have));
  const out: HeldFile[] = [];
  const fresh = news.filter((n) => !taken.has(n.path) && !taken.has(n.teamPath));
  const teamHas = treeEntries(top, team, fresh.map((n) => n.teamPath));
  const mine = diskShas(top, fresh.map((n) => n.path));
  for (const n of fresh) {
    const teamEntry = teamHas.get(n.teamPath) ?? null;
    const disk = diskEntry(join(top, n.path));
    const rec: HeldFile = {
      id: randomBytes(6).toString('hex'), path: n.path, teamPath: n.teamPath, newPath: n.newPath === n.teamPath ? n.teamPath : n.path, branch, since: now.toISOString(), reason: n.reason,
      baseSha: n.baseSha, teamSha: teamEntry?.sha ?? null, mineSha: mine.get(n.path) ?? null, heldSha: mine.get(n.path) ?? null,
      mineAt: mineChangedAt(top, n.path, disk), teamAt: lastChangeAt(top, team, n.teamPath), kept: [],
    };
    // A file with a secret in it is not copied anywhere: it stays where it is, and is kept once it is clean.
    if (disk.kind === 'file' && n.reason !== 'kept-out') rec.kept.push(keepBytes(contextRoot, n.path, 'mine', readFileSync(join(top, n.path)), now));
    for (const [label, sha, p] of [['team', rec.teamSha, n.teamPath], ['base', n.baseSha, n.path]] as const) {
      const bytes = sha && teamEntry?.mode !== '160000' ? git.readBlob(top, sha) : null;
      if (bytes) rec.kept.push(keepBytes(contextRoot, p, label, bytes, now));
    }
    saveHeld(contextRoot, rec);
    logSync(contextRoot, `held ${rec.path}${rec.teamPath === rec.path ? '' : ` (team: ${rec.teamPath})`}: ${rec.reason}`);
    out.push(rec);
  }
  return out;
}

/** When my version was last changed: the file's own time, or my last commit of it when that is older
 *  (a clone or a checkout stamps a file with today). */
export function mineChangedAt(top: string, repoPath: string, disk: DiskEntry): string | null {
  const committed = lastChangeAt(top, 'HEAD', repoPath);
  if (disk.kind === 'other') return submoduleMovedAt(top, repoPath) ?? committed;
  if (disk.kind !== 'file' && disk.kind !== 'link') return committed;
  const own = new Date(disk.mtimeMs).toISOString();
  const inHead = git.blobId(top, `HEAD:${repoPath}`);
  const unchanged = inHead !== null && diskShas(top, [repoPath]).get(repoPath) === inHead;
  return unchanged && committed && Date.parse(committed) < Date.parse(own) ? committed : own;
}

/** When a submodule's checkout was last moved here (its own reflog's time). */
function submoduleMovedAt(top: string, repoPath: string): string | null {
  if (submoduleCommit(top, repoPath) === null) return null;
  const dir = runGit(join(top, repoPath), ['rev-parse', '--absolute-git-dir'], { file: repoPath }).trim();
  for (const f of ['logs/HEAD', 'HEAD']) { try { return statSync(join(dir, f)).mtime.toISOString(); } catch { /* the next */ } }
  return null;
}

/**
 * Holds of another branch whose question is now this branch's: their branch is gone (merged and
 * deleted, or renamed), or this branch has the very team version they stand against (theirs was
 * merged into it). They come along while this disk has something else than that version: my text as
 * the hold knew it (or my delete), or with one more edit since. Sent as an ordinary change it would
 * take the team's back. One whose branch is gone and whose text is no longer here ends with it.
 */
function bringHoldsAlong(contextRoot: string, top: string, branch: string, team: string | null): void {
  const all = readHeld(contextRoot);
  const other = all.filter((h) => h.branch !== branch);
  if (!other.length) return;
  const [head, fetched] = ['HEAD', team].map((rev) => (rev ? treeEntries(top, rev, heldPaths(other)) : null));
  const disk = diskShas(top, heldPaths(other));
  const taken = new Set(heldPaths(heldOn(all, branch)));
  for (const h of other) {
    const inHead = head!.get(h.teamPath)?.sha ?? null;
    const theirs = fetched ? fetched.get(h.teamPath)?.sha ?? null : inHead;
    const gone = git.revParse(top, `refs/heads/${h.branch}`) === null;
    const sameTeam = h.teamSha !== null && (inHead === h.teamSha || theirs === h.teamSha);
    // A branch just made from the hold's own is not on the remote: the hold waits on its branch.
    if (!gone && !(sameTeam && team !== null)) continue;
    const mine = disk.get(h.path) ?? null;
    const open = (mine === h.mineSha || sameTeam) && ![inHead, theirs].includes(mine) && !(theirs === h.baseSha && inHead === h.baseSha);
    if (!open || taken.has(h.path) || taken.has(h.teamPath)) {
      if (gone) {
        logSync(contextRoot, `no longer held ${h.path}: its branch ${h.branch} is gone`);
        dropHeld(contextRoot, h);
      }
      continue;
    }
    logSync(contextRoot, `held ${h.path}: from ${h.branch} to ${branch}`);
    saveHeld(contextRoot, { ...h, branch, teamSha: theirs });
    for (const p of [h.path, h.teamPath]) taken.add(p);
  }
}

/** The text of an ended hold is back on this disk as an edit of mine, and the team has another: held again. */
function holdAgain(contextRoot: string, top: string, branch: string, team: string): void {
  const rec = readRecords(contextRoot);
  const live = new Set(heldPaths(heldOn(Object.values(rec.held), branch)));
  const ended = (rec.ended ?? []).filter((e) => e.branch === branch && !live.has(e.path) && !live.has(e.teamPath));
  if (!ended.length) return;
  const disk = diskShas(top, ended.map((e) => e.path));
  const theirs = treeEntries(top, team, ended.map((e) => e.teamPath));
  const back = ended.filter((e) => disk.get(e.path) === e.mineSha && theirs.get(e.teamPath)?.sha !== e.mineSha);
  if (!back.length) return;
  // Only a text I have beside what both sides last agreed on: the team may have taken mine since,
  // and then these bytes are the branch's own, with nothing of mine left to ask about.
  const base = git.mergeBase(top, 'HEAD', team);
  const agreed = base ? treeEntries(top, base, back.map((e) => e.path)) : new Map<string, TreeEntry | null>();
  makeHolds(contextRoot, top, branch, team, back.filter((e) => agreed.get(e.path)?.sha !== e.mineSha)
    .map((e) => ({ path: e.path, teamPath: e.teamPath, newPath: e.newPath, reason: 'both-changed', baseSha: e.baseSha })));
}

/**
 * Every hold of `branch` against this disk and the remote commit just fetched: `teamSha` is read
 * again from T, `mineSha` from the disk, a `kept-out` file whose secret is gone becomes an ordinary
 * hold, and a file that equals the team's version for the second sync in a row is no
 * longer held. Returns the holds that stay.
 */
export function refreshHolds(contextRoot: string, top: string, branch: string, team: string | null): HeldFile[] {
  bringHoldsAlong(contextRoot, top, branch, team);
  if (team) holdAgain(contextRoot, top, branch, team);
  const all = heldOn(readHeld(contextRoot), branch);
  if (!all.length) return [];
  const teamHas = team ? treeEntries(top, team, heldPaths(all)) : null;
  const disk = diskShas(top, heldPaths(all));
  const out: HeldFile[] = [];
  for (const h of all) {
    const next: HeldFile = { ...h, mineSha: disk.get(h.path) ?? null };
    if (teamHas) {
      next.teamSha = teamHas.get(h.teamPath)?.sha ?? null;
      // The team only spelled its name another way: on this disk that is still my file.
      if (next.teamSha === null && h.teamSha !== null) {
        const renamed = git.treePathsMatching(top, team!, [`:(top,icase,literal)${h.teamPath}`]).find((p) => sameOnDisk(top, h.path, p));
        if (renamed) Object.assign(next, { teamPath: renamed, newPath: renamed, teamSha: treeEntries(top, team!, [renamed]).get(renamed)?.sha ?? null });
      }
      if (next.teamSha !== h.teamSha) next.teamAt = lastChangeAt(top, team!, next.teamPath);
    }
    if (h.reason === 'kept-out' && !holdsSecret(join(top, h.path), h.path)) next.reason = 'both-changed';
    if (next.mineSha !== h.mineSha) next.mineAt = mineChangedAt(top, h.path, diskEntry(join(top, h.path)));
    // After a rename the team's name must hold the team's text and my old name must be gone.
    const one = sameOnDisk(top, h.path, next.teamPath);
    const equal = teamHas !== null && ((one ? next.mineSha : disk.get(h.teamPath)) ?? null) === next.teamSha && (one || next.mineSha === null);
    if (equal && h.equalOnce) {
      logSync(contextRoot, `no longer held ${h.path}: this Mac has the team's version`);
      // What it was before the disk became the team's: that text may still be in a stash.
      dropHeld(contextRoot, { ...h, mineSha: h.heldSha ?? null }, new Date(), { watch: true });
      continue;
    }
    if (teamHas !== null) { if (equal) next.equalOnce = true; else delete next.equalOnce; }
    if (!equal) next.heldSha = next.mineSha;
    if (JSON.stringify(next) !== JSON.stringify(h)) saveHeld(contextRoot, next);
    out.push(next);
  }
  return out;
}

/**
 * Held paths of OTHER branches whose bytes here are still that hold's: left out of this branch's
 * sync (I switched branches and my held text came along). A real edit of the path is sent.
 */
export function foreignHeldPaths(contextRoot: string, top: string, branch: string | null): string[] {
  const other = readHeld(contextRoot).filter((h) => h.branch !== branch);
  if (!other.length) return [];
  const disk = diskShas(top, heldPaths(other));
  const here = other.filter((h) => (disk.get(h.path) ?? null) === h.mineSha).map((h) => h.path);
  // One I deleted there and that is gone here too: left out only while this branch has the file.
  const inHead = treeEntries(top, 'HEAD', here);
  return here.filter((p) => disk.get(p) || inHead.get(p));
}
