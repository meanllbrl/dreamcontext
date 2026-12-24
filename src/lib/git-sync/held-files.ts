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
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { holdsSecret } from '../agents/agent-sync.js';
import { updateJsonAt } from '../local-store.js';
import { mergeFile } from './auto-merge.js';
import * as git from './git.js';
import { GitSyncError } from './git-errors.js';
import { joinVersions } from './held-join.js';
import { isPatternShim } from '../patterns.js';
import { classifyPath } from './semantic-merge.js';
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
  /** Its file mode there. */
  teamMode?: string | null;
  /** Every version the team gave it since `baseSha` (as `<path>\0<blob>`), so another branch that got
   *  an older one of them is known too. */
  teamWas?: string[];
  /** It began on another branch: my text came along. */
  carried?: boolean;
  /** This branch got a version of the file on this Mac that its branch on the remote never had (a merge,
   *  a squash, a cherry-pick). The sync then writes, merges and sends nothing of it until sleep joined the file. */
  unsure?: boolean;
  /** Then: every version of the team's this file met, as `<mode> <blob>`. `teamSha` is a text with all of
   *  them in it ({@link allOf}), so the sleep that joins the file has each one before it. */
  met?: string[];
  /** For each of them (by its blob) the versions its own line of work had since `baseSha`: what tells a
   *  step back to the base's text from a line that never had the change. */
  grew?: Record<string, string[]>;
  /** The team's commit it was last compared with. What got into the branch since then, by whatever way
   *  (a pull or a push by hand moves the remote's mark as well), is a version it has not met. */
  teamFrom?: string;
  /** Another branch where the question was settled, and what mine was then. */
  settledOn?: Record<string, string | null>;
  /** The branch this disk was last seen on with an ordinary text there, and since which switch. */
  seen?: { branch: string; visit: string };
  /** My version when the last sync looked (null: I deleted it). */
  mineSha: string | null;
  mineAt: string | null;
  teamAt: string | null;
  /** The disk equalled the team's version at the last sync: a second time in a row ends the hold. */
  equalOnce?: boolean;
  /** Every text this disk had of it while it was held and that was not what the team has: whichever comes
   *  back once the hold ended (a stash, an old buffer) is watched for ({@link textsOf}). */
  texts?: string[];
  /** Its originals under `kept/` (relative to the sync folder): their 30 days start at the settling. */
  kept: string[];
}

const ID_RE = /^[a-f0-9]{12}$/;
export const KEPT_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

/** A hold that ended, and what my version was: the same bytes back on this disk are held again. */
type Ended = Pick<HeldFile, 'path' | 'teamPath' | 'newPath' | 'branch' | 'baseSha' | 'mineSha' | 'teamMode' | 'teamWas' | 'settledOn'> & {
  at: string;
  teamSha?: string | null;
  /** What sleep made of it (null: no file). */
  result?: string | null;
  texts?: string[];
  /** THE RECEIPT: the team's versions that were on the table when the question ended. A push over any
   *  other one is not proven ({@link unproven}). */
  receipt?: string[];
};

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
 * the branch has another; should those bytes come back they are held again, for as long. `answered`:
 * the question is over on this branch (`result`: what sleep made of it), whatever another still holds.
 */
export function dropHeld(contextRoot: string, rec: HeldFile, now = new Date(), o: { watch?: boolean; answered?: boolean; result?: string | null; /** What the branch had then: all that is in it was asked about. */ had?: string | null } = {}): void {
  for (const rel of rec.kept) {
    const from = keptFile(contextRoot, rel);
    if (!from) continue;
    const to = join(keptDay(contextRoot, now), rel.split('/').pop()!);
    try { if (from !== to) renameSync(from, to); } catch { /* gone */ }
  }
  change(contextRoot, (r) => {
    delete r.held[rec.id];
    r.ended = r.ended.filter((e) => now.getTime() - Date.parse(e.at) < KEPT_DAYS * DAY_MS);
    const texts = [...new Set([...textsOf(rec), ...(o.result ? [o.result] : [])])];
    if (o.watch && texts.length) {
      const { path, teamPath, newPath, branch, baseSha, teamSha, teamMode, teamWas } = rec;
      const was = r.ended.filter((e) => e.branch === branch && e.path === path);
      const receipt = [...new Set([...was.flatMap((e) => e.receipt ?? []), ...(teamSha === null ? [] : [teamSha]), ...(rec.met ?? []).map((m) => m.split(' ')[1]!), ...(o.had ? [o.had] : [])])];
      const end = { teamSha, receipt, result: o.result };
      const again = was.find((e) => e.baseSha === baseSha);
      // An earlier round's texts can still come back: they are watched for against what stands now.
      r.ended = r.ended.filter((e) => e !== again).map((e) => (was.includes(e) ? { ...e, ...end } : e));
      r.ended.push({ path, teamPath, newPath, branch, baseSha, teamMode, teamWas, mineSha: texts[0]!, texts: [...new Set([...(again ? textsOf(again) : []), ...texts])], at: now.toISOString(), ...end });
    }
    if (o.answered) {
      const names = new Set(heldPaths([rec]));
      const mark = <T extends HeldFile | Ended>(q: T): T => (q.branch !== rec.branch && heldPaths([q]).some((p) => names.has(p)) ? { ...q, settledOn: { ...q.settledOn, [rec.branch]: q.mineSha } } : q);
      for (const h of Object.values(r.held)) r.held[h.id] = mark(h);
      r.ended = r.ended.map(mark);
    }
  });
  for (const ext of ['.decision', '.result', '.draft']) rmSync(join(heldDir(contextRoot), `${rec.id}${ext}`), { force: true });
}

/** Every text that must not come back over the team's unsaid. Whose each was is not asked: with mine in
 *  a stash the disk shows one of the team's, and nobody can tell. One too many holds a file, no more. */
export const textsOf = (h: Pick<HeldFile, 'mineSha' | 'texts'>): string[] => h.texts ?? (h.mineSha === null ? [] : [h.mineSha]);

/** The holds that count on `branch`: on any other branch a held path is an ordinary file. */
export function heldOn(held: readonly HeldFile[], branch: string | null): HeldFile[] {
  return branch === null ? [] : held.filter((h) => h.branch === branch);
}

/** Was this question, with this very text of mine, settled on `branch`? */
const answeredOn = (q: Pick<HeldFile, 'settledOn' | 'mineSha'>, branch: string): boolean => !!q.settledOn && Object.hasOwn(q.settledOn, branch) && q.settledOn[branch] === q.mineSha;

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

/** What a commit must have at the held paths: the version each hold stands against ({@link refreshHolds}
 *  has just read it from the remote), under the team's name; nothing under mine. */
function teamVersions(held: readonly HeldFile[]): Map<string, TreeEntry | null> {
  const out = new Map<string, TreeEntry | null>(heldPaths(held).map((p) => [p, null]));
  for (const h of held) if (h.teamSha !== null) out.set(h.teamPath, { mode: h.teamMode ?? '100644', sha: h.teamSha });
  return out;
}

/** The held paths where `commit` does not carry exactly what the team has. THROWS when git cannot answer. */
export function heldDiff(top: string, commit: string, held: readonly HeldFile[]): string[] {
  const paths = heldPaths(held);
  if (!paths.length) return [];
  const want = teamVersions(held);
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
  const wrong = heldDiff(top, head, held);
  if (!wrong.length) return null;
  const base = team && git.mergeBase(top, head, team);
  const [has, was] = [treeEntries(top, head, wrong), base ? treeEntries(top, base, wrong) : new Map<string, TreeEntry | null>()];
  const fix = base === team ? wrong : wrong.filter((p) => !same(has.get(p), was.get(p) ?? null));
  if (!fix.length) return null;
  const all = teamVersions(held);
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

export interface NewHold {
  path: string; teamPath: string; newPath?: string; reason: HeldReason; baseSha: string | null;
  /** What the team has there, when it is not simply what T has. */
  team?: TreeEntry | null; carried?: boolean; unsure?: boolean; met?: string[]; grew?: Record<string, string[]>;
  /** The versions the question is about, when it began on another branch. */
  teamWas?: string[];
}

/**
 * Make the holds of one merge (T: the team's commit): the record, and both originals and the base
 * under `kept/`. A path that is held already keeps its record. Returns what is new.
 */
export function makeHolds(contextRoot: string, top: string, branch: string, team: string | null, news: readonly NewHold[], now = new Date()): HeldFile[] {
  if (!news.length) return [];
  const have = heldOn(readHeld(contextRoot), branch);
  const taken = new Set(heldPaths(have));
  const out: HeldFile[] = [];
  const fresh = news.filter((n) => !taken.has(n.path) && !taken.has(n.teamPath));
  const teamHas = team ? treeEntries(top, team, fresh.map((n) => n.teamPath)) : new Map<string, TreeEntry | null>();
  const mine = diskShas(top, fresh.map((n) => n.path));
  const past = team ? versionsOf(top, team, fresh.flatMap((n) => [n.path, n.teamPath])) : [];
  for (const n of fresh) {
    const teamEntry = n.team !== undefined ? n.team : teamHas.get(n.teamPath) ?? null;
    const disk = diskEntry(join(top, n.path));
    const rec: HeldFile = {
      id: randomBytes(6).toString('hex'), path: n.path, teamPath: n.teamPath, newPath: n.newPath === n.teamPath ? n.teamPath : n.path, branch, since: now.toISOString(), reason: n.reason,
      baseSha: n.baseSha, teamFrom: team ?? git.revParse(top, 'HEAD') ?? undefined, teamSha: teamEntry?.sha ?? null, teamMode: teamEntry?.mode ?? null, teamWas: n.teamWas ?? teamSince(past, n), ...(n.carried ? { carried: true } : {}), ...(n.unsure ? { unsure: true, met: n.met ?? [], grew: n.grew ?? {} } : {}), mineSha: mine.get(n.path) ?? null, texts: [mine.get(n.path) ?? null].filter((x): x is string => x !== null),
      mineAt: mineChangedAt(top, n.path, disk), teamAt: lastChangeAt(top, n.unsure || !team ? 'HEAD' : team, n.teamPath), kept: [],
    };
    // A file with a secret in it is not copied anywhere: it stays where it is, and is kept once it is clean.
    if (disk.kind === 'file' && n.reason !== 'kept-out') {
      rec.kept.push(keepBytes(contextRoot, n.path, 'mine', readFileSync(join(top, n.path)), now));
      remember(top, n.path);
    }
    for (const [label, sha, p] of [...(n.met ?? (rec.teamSha ? [` ${rec.teamSha}`] : [])).map((m) => ['team', m.split(' ')[1]!, n.teamPath] as const), ['base', n.baseSha, n.path] as const]) {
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

// ─── one question, whatever branch it is met on ────────────────────────────────────────────────

/** A file as text for {@link carries}: line ends and the `updated:` stamp every sleep moves say nothing. */
function plainText(bytes: Buffer | null): string | null {
  const text = bytes && bytes.length <= MAX_TEXT_BYTES ? git.decodeText(bytes) : null;
  if (text === null) return null;
  const lf = text.replace(/\r\n/g, '\n');
  return lf.startsWith('---\n') ? lf.replace(/^updated(_at)?:.*\n/m, '') : lf;
}
const MAX_TEXT_BYTES = 1024 * 1024;

/** Is the change from `base` to `change` already in `text`? Joining it once more then changes nothing. */
function carries(base: string | null, text: string | null, change: string | null): boolean {
  if (base === change || text === change) return true;
  if (text === null || change === null) return false;
  const dir = mkdtempSync(join(tmpdir(), 'dc-held-'));
  try {
    for (const [n, t] of [['text', text], ['base', base ?? ''], ['change', change]] as const) writeFileSync(join(dir, n), t, { mode: 0o600 });
    return (mergeFile(dir, ['text', 'base', 'change']) ?? '') === text;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

/** Every version `rev`'s history gave each of these paths, the newest first, as `<path>\0<blob>` (all zeros: it was deleted).
 *  `full`: also those on a side of a merge that was not taken. */
function versionsOf(top: string, rev: string, paths: readonly string[], full = false): string[] {
  const out: string[] = [];
  for (let i = 0; i < paths.length; i += 200) {
    const raw = runGit(top, ['log', '-m', ...(full ? ['--full-history'] : []), '--raw', '-z', '--no-abbrev', '--no-renames', '--format=', rev, '--', ...paths.slice(i, i + 200).map((p) => git.exactSpec(p))]);
    for (const m of raw.matchAll(/:\d{6} \d{6} [0-9a-f]+ ([0-9a-f]+) [A-Z]\d*\0([^\0]+)\0/g)) out.push(`${m[2]}\0${m[1]}`);
  }
  return out;
}

/** Those of `past` the team made after the version both sides started from (not found: all of them). */
function teamSince(past: readonly string[], h: Pick<NewHold, 'path' | 'teamPath' | 'baseSha'>, known: readonly string[] = []): string[] {
  const out = new Set(known);
  for (const p of new Set([h.path, h.teamPath])) {
    const own = past.filter((v) => v.startsWith(`${p}\0`));
    const base = own.lastIndexOf(`${p}\0${h.baseSha}`);
    for (const v of base < 0 ? own : own.slice(0, base)) if (v !== `${p}\0${h.baseSha}`) out.add(v);
  }
  return [...out];
}

/** The team's versions on the table when a question ended. */
const seenThen = (q: HeldFile | Ended): Set<string> => new Set(('receipt' in q ? q.receipt : undefined) ?? (q.teamSha ? [q.teamSha] : []));

interface Question { teamPath: string; baseSha: string | null; mineSha: string | null; teamSha?: string | null; teamWas?: string[] }

/** The commit a branch the remote does not have yet grew from: the one place where it leaves what the
 *  remotes have. Null: there is none, or more than one (branches joined here, never sent). */
function forkPoint(top: string): string | null {
  const out = runGit(top, ['rev-list', '--boundary', 'HEAD', '--not', '--remotes']).split('\n').filter(Boolean);
  if (!out.length) return git.revParse(top, 'HEAD');
  const edge = out.filter((l) => l.startsWith('-'));
  return edge.length === 1 ? edge[0]!.slice(1) : null;
}

/** What a branch got here of one held path: `versions`, the ones its branch on the remote does not have
 *  (none: every commit that touched the path is mine). Null: no unsent commit touches it. */
type Stray = { versions: MadeEntry[] } | null;
/** A version, and the commit that has it. */
interface MadeEntry extends TreeEntry { id: string }

/**
 * Did this branch get a version of a held path here that its branch on the remote (`known`) does not
 * have, and that is not mine? Then two of the team's versions meet under my text, and which one the
 * branch should have is sleep's to say: nothing of it is written, merged or sent. It is never worked
 * out from the texts; every guess of that kind took somebody's line off the remote. Without one, what
 * the remote's branch has is the answer, so the gate only ever writes a version that is there already.
 *
 * A commit is mine only when this Mac's own git log of its branches (the reflog) says it was committed
 * here; not what is on the disk, nor which branches the remote still has, says that. Of the others the
 * last of each line of work counts, unless it is just what the remote's branch has now. A merge is a
 * commit like any other here: what a teammate wrote as he resolved one is in no other. One that has a
 * text of this disk's is either mine, made where the log does not say so, or his while my text is in a
 * stash. Nobody can tell, so it hides nothing and is a version too. Where my text
 * only came along (`carried`), my own commits are asked too: one may be a squash of the team's.
 */
function strays(top: string, known: string, paths: readonly string[], tips: readonly string[] = ['HEAD']): (path: string, mine: readonly (string | null | undefined)[], carried: boolean) => Stray {
  const zeros = '0'.repeat(known.length);
  const made = new Map<string, Array<{ id: string; merge: boolean; entry: TreeEntry }>>();
  for (let i = 0; i < paths.length; i += 200) {
    const raw = runGit(top, ['log', '--topo-order', '--full-history', '--sparse', '-m', '--raw', '-z', '--no-abbrev', '--no-renames', '--format=%x01%H %P%x02', ...tips, `^${known}`, '--', ...paths.slice(i, i + 200).map((p) => git.exactSpec(p))]);
    for (const c of raw.split('\x01')) {
      const [id, ...parents] = c.split('\x02')[0]!.trim().split(' ');
      for (const m of c.matchAll(/:\d{6} (\d{6}) [0-9a-f]+ ([0-9a-f]+) [A-Z]\d*\0([^\0]+)\0/g)) made.set(m[3]!, [...(made.get(m[3]!) ?? []), { id: id!, merge: parents.length > 1, entry: { mode: m[1]!, sha: m[2]! } }]);
    }
  }
  if (!made.size) return () => null;
  const here = new Set(runGit(top, ['log', '-g', '--all', '--format=%H %gs']).split('\n').filter((l) => /^\S+ (commit\b|dreamcontext:|(merge|pull)\b.*: Merge made by )/.test(l)).map((l) => l.split(' ')[0]!));
  const there = new Set(versionsOf(top, known, [...made.keys()]));
  const now = treeEntries(top, known, [...made.keys()]);
  return (path, mine, carried) => {
    const all = made.get(path);
    if (!all) return null;
    const held = mine.filter((x) => x !== undefined).map((x) => x ?? zeros);
    const others = all.filter((v) => !here.has(v.id));
    const sure = others.filter((v) => !(v.merge && held.includes(v.entry.sha)));
    const last = (vs: typeof all): Set<string> => lastOfEach(top, [...new Set(vs.map((v) => v.id))]);
    const theirs = last(others);
    if (sure.length < others.length) for (const id of last(sure)) theirs.add(id);
    const got = all.filter((v) => (theirs.has(v.id) ? v.entry.sha !== (now.get(path)?.sha ?? zeros)
      : carried && (v.merge || here.has(v.id)) && !there.has(`${path}\0${v.entry.sha}`) && !held.includes(v.entry.sha)));
    return { versions: got.map((v) => ({ ...v.entry, id: v.id })).filter((e, i, l) => l.findIndex((x) => x.sha === e.sha) === i) };
  };
}

/** Of these commits those no other one of them grew from. */
function lastOfEach(top: string, ids: readonly string[]): Set<string> {
  let last: string[] = [];
  // A hundred at a time, each time against what the ones before left over.
  for (let i = 0; i < ids.length; i += 100) {
    const some = [...last, ...ids.slice(i, i + 100)];
    last = some.length < 2 ? some : runGit(top, ['merge-base', '--independent', ...some]).split('\n').filter(Boolean);
  }
  return new Set(last);
}

/** Versions as {@link HeldFile.met} names them, the oldest first; one that deletes the file is none. */
const metOf = (entries: readonly (TreeEntry | null)[]): string[] => [...new Set(entries.filter((e): e is TreeEntry => e !== null && !/^0+$/.test(e.sha)).map((e) => `${e.mode} ${e.sha}`))];

/**
 * One text with every one of these versions in it ({@link joinVersions}, `both`): what the file is
 * compared with while it waits. The newest alone where a file has no such text (a picture, a board):
 * the others are among the originals kept. Null: the team has no such file in any of them.
 */
function allOf(top: string, path: string, baseSha: string | null, met: readonly string[], grew: HeldFile['grew']): TreeEntry | null {
  const newest = metEntries(met).pop() ?? null;
  const texts = metTexts(top, path, met);
  if (texts === null) return newest;
  const { text } = joinVersions(metText(top, baseSha) ?? '', null, texts, 'both', metPast(top, met, grew));
  return { mode: newest!.mode, sha: runGit(top, ['hash-object', '-w', '--no-filters', '--stdin'], { stdin: text, file: path }).trim() };
}

/** {@link HeldFile.grew} for these versions, each with a commit that has it. */
function grewOf(top: string, h: Pick<NewHold, 'path' | 'teamPath' | 'baseSha'>, made: readonly { sha: string; id: string }[]): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const { sha, id } of made) {
    const past = teamSince(versionsOf(top, id, [...new Set([h.path, h.teamPath])], true), h).map((v) => v.split('\0')[1]!).filter((v) => !/^0+$/.test(v));
    out[sha] = [...new Set([...(out[sha] ?? []), ...past])];
  }
  return out;
}

/** The texts of {@link HeldFile.grew} for the i-th of `met`; a null: one that cannot be compared. */
export function metPast(top: string, met: readonly string[], grew: HeldFile['grew']): (i: number) => Array<string | null> {
  return (i) => (grew?.[metEntries(met)[i]!.sha] ?? []).map((sha) => metText(top, sha));
}

const metEntries = (met: readonly string[]): TreeEntry[] => met.map((m) => ({ mode: m.split(' ')[0]!, sha: m.split(' ')[1]! }));

function metText(top: string, sha: string | null): string | null {
  const b = sha === null ? null : git.readBlob(top, sha);
  return b && b.length <= MAX_TEXT_BYTES ? git.decodeText(b) : null;
}

/** The versions a waiting hold met, as they were written. Null: one only, or a file whose versions are
 *  not joined as text (then `teamSha` is the newest of them, as the team wrote it). */
export function metTexts(top: string, path: string, met: readonly string[]): string[] | null {
  const texts = readMet(top, path, met).map((v) => v.text);
  return texts.length && texts.every((t): t is string => t !== null) ? texts : null;
}

/**
 * The versions a waiting hold met where only SOME can be compared as text (one is in an encoding of its
 * own, too large, a link). [] otherwise. None of them may drop out unsaid: a join of the others would
 * take its lines off the remote, so sleep takes one of them, or mine, as it is.
 */
export function metMixed(top: string, path: string, met: readonly string[]): MetVersion[] {
  const all = readMet(top, path, met);
  return all.some((v) => v.text !== null) && all.some((v) => v.text === null) ? all : [];
}

/** `text` null: it cannot be compared line by line. */
interface MetVersion extends TreeEntry { text: string | null }

function readMet(top: string, path: string, met: readonly string[]): MetVersion[] {
  if (met.length < 2 || ['whiteboard-md', 'agent-manifest', 'learned-rules-view', 'person-rules-view'].includes(classifyPath(path))) return [];
  return metEntries(met).map((e) => {
    const text = e.mode.startsWith('100') ? metText(top, e.sha) : null;
    return { ...e, text: text !== null && isPatternShim(text) ? null : text };
  });
}

/** The team's versions a question is about (all zeros: deleted), the newest first. */
function aboutOf(q: Pick<Question, 'teamSha' | 'teamWas'>, zeros: string): string[] {
  return q.teamSha === undefined ? [] : [...new Set([q.teamSha ?? zeros, ...(q.teamWas ?? []).map((v) => v.split('\0')[1]!)])].slice(0, 12);
}

/** Git keeps this text of a held file from now on: it is in no commit, and one that grew from it is only
 *  known by comparing the two. Never one with a secret in it, nor what is not compared as text. */
function remember(top: string, path: string): void {
  const e = diskEntry(join(top, path));
  if (e.kind !== 'file' || lstatSync(join(top, path)).size > MAX_TEXT_BYTES || holdsSecret(join(top, path), path)) return;
  runGit(top, ['hash-object', '-w', '--', path], { file: path });
}

/** The last time this checkout changed branches (its reflog's line), or null when nobody knows. */
function lastSwitch(top: string): string | null {
  try { return runGit(top, ['log', '-g', '-1', '--date=raw', '--grep-reflog=^checkout: moving', '--format=%gD %gs', 'HEAD']).trim() || null; } catch { rethrowBroken(); return null; }
}

/**
 * THE ONE PLACE that decides whether a text on this disk is one that two people's question is still
 * open about, though no hold of this branch says so: a hold of another branch (I switched, it was
 * merged, renamed or deleted), or one that ended (a stash or an old buffer brought my text back).
 * Which branch, and whether somebody committed it, says nothing: only the text does.
 *
 *  - It has the team's change in it, or is what both sides last agreed on: an ordinary edit.
 *  - Else, when it is my held text or grew out of it: held here too, against what the team has here.
 *  - Neither can be told (the very line in question was written anew): held where the branch has or
 *    had the team's change, unless it was seen with an ordinary text since I last switched to it.
 *    Held too long is put right by the next sleep; sent, it would take the team's change back.
 *
 * The other branch keeps its own hold: my text can come back there. Only when that branch is gone
 * does its hold end with it.
 */
function followQuestions(contextRoot: string, top: string, branch: string, team: string | null): void {
  const rec = readRecords(contextRoot);
  const all = Object.values(rec.held);
  const taken = new Set(heldPaths(heldOn(all, branch)));
  const open = (q: { path: string; teamPath: string }): boolean => !taken.has(q.path) && !taken.has(q.teamPath);
  const other = all.filter((h) => h.branch !== branch);
  const live = other.filter((h) => open(h) && !answeredOn(h, branch));
  const ended = (rec.ended ?? []).filter((e) => open(e) && !answeredOn(e, branch));
  const zeros = '0'.repeat(git.revParse(top, 'HEAD')?.length ?? 0);
  if (!zeros || (!live.length && !ended.length)) return endOrphans(contextRoot, top, other);

  const paths = heldPaths([...live, ...ended]);
  const disk = diskShas(top, paths);
  const known = team ?? forkPoint(top);
  const theirs = known ? treeEntries(top, known, paths) : null;
  const inHead = treeEntries(top, 'HEAD', paths);
  const base = known ? git.mergeBase(top, 'HEAD', known) : null;
  const agreed = base ? treeEntries(top, base, paths) : null;
  const stray = known ? strays(top, known, paths) : null;
  const seenIn = new Map<string, Set<string>>();
  const visit = lastSwitch(top);
  const texts = new Map<string, string | null>();
  const blob = (sha: string | null): string | null => {
    if (sha === null) return null;
    if (!texts.has(sha)) texts.set(sha, plainText(git.readBlob(top, sha)));
    return texts.get(sha)!;
  };

  /** Has this branch, or had it once, a version of the team's this question is about? By its history,
   *  or in the text it has now (a squash, beside a line of its own). */
  const got = (q: Question, now: readonly (string | null)[]): boolean => {
    if (q.teamSha === undefined) return false;
    for (const rev of ['HEAD', ...(team ? [team] : [])]) {
      if (!seenIn.has(rev)) seenIn.set(rev, new Set(versionsOf(top, rev, paths)));
      if ([`${q.teamPath}\0${q.teamSha ?? zeros}`, ...(q.teamWas ?? [])].some((v) => seenIn.get(rev)!.has(v))) return true;
    }
    return aboutOf(q, zeros).some((sha) => sha !== zeros && blob(sha) !== null && now.some((n) => n !== null && carries(blob(q.baseSha), blob(n), blob(sha))));
  };
  /** The team's version on the question's own branch, as the remote has it now: it may have moved on since. */
  const latest = (q: HeldFile | Ended): TreeEntry | null => {
    const there = q.branch === branch ? null : git.revParse(top, `refs/remotes/origin/${q.branch}`);
    return (there ? treeEntries(top, there, [q.teamPath]).get(q.teamPath) : null) ?? (q.teamSha == null ? null : { mode: q.teamMode ?? '100644', sha: q.teamSha });
  };

  const news: NewHold[] = [];
  for (const read of [...live, ...ended]) {
    if (!open(read)) continue;
    const last = latest(read);
    const hold = 'id' in read ? read : null;
    const q = last ? { ...read, teamWas: [...new Set([...(read.teamWas ?? []), `${read.teamPath}\0${last.sha}`])] } : read;
    const texts = textsOf(read);
    const theirsOnce = new Set([q.teamSha, ...(q.teamWas ?? []).map((v) => v.split('\0')[1]!), ...(hold?.met ?? []).map((v) => v.split(' ')[1]!)]);
    const own = texts.filter((t) => !theirsOnce.has(t));
    const settled = 'id' in q ? undefined : q.result;
    const seen = hold !== null && visit !== null && hold.seen?.branch === branch && hold.seen.visit === visit;
    // My text under the name the team gave the file, when git took the rename along.
    const at = (disk.get(q.path) ?? null) === null && (disk.get(q.teamPath) ?? null) !== null ? q.teamPath : q.path;
    const mine = disk.get(at) ?? null;
    // The name the file has on this branch: a rename may not have come here.
    const teamPath = [q.teamPath, at].find((p) => theirs?.get(p) || inHead.get(p)) ?? q.teamPath;
    // What the branch has is what the sleep saw: its result, or what grew from it, is on its way out.
    const answered = settled !== undefined && (inHead.get(teamPath)?.sha === settled || seenThen(read).has(inHead.get(teamPath)?.sha ?? ''));
    if (answered && mine === settled) continue;
    const came = stray?.(teamPath, [...own, ...(read.mineSha === null ? [null] : []), settled], q.branch !== branch && !seen) ?? null;
    const unsure = stray === null || !!came?.versions.length;
    const both = agreed?.get(teamPath) ?? null; // what this branch and its remote have in common: not the start, then somebody's change
    const met = unsure ? metOf([both?.sha === q.baseSha ? null : both, last, ...(came?.versions ?? []).reverse()]) : [];
    const from = q.branch === branch ? null : git.revParse(top, `refs/remotes/origin/${q.branch}`);
    const grew = unsure ? grewOf(top, { path: at, teamPath, baseSha: q.baseSha }, [...(both && base ? [{ sha: both.sha, id: base }] : []), ...(last && (from ?? known) ? [{ sha: last.sha, id: (from ?? known)! }] : []), ...(came?.versions ?? [])]) : {};
    const now = unsure ? allOf(top, teamPath, q.baseSha, met, grew) : theirs!.get(teamPath) ?? null;
    const asked = got(q, [unsure ? null : now?.sha ?? null, inHead.get(teamPath)?.sha ?? null]);
    if (!team && !asked) continue;
    // Sleep has settled it, the branch does not have the result yet: that is the version to compare with.
    const stands = settled !== undefined && (answered || (now?.sha ?? null) === (q.teamSha ?? null)) ? settled : now?.sha ?? null;
    const same = mine === stands || mine === (now?.sha ?? null) || (!unsure && agreed !== null && mine === (agreed.get(at)?.sha ?? null)) || (stands !== null && own.includes(stands) && settled === undefined);
    let unmet = false;
    let joined = mine === stands;
    if (!same) {
      const entry = diskEntry(join(top, at));
      const text = entry.kind === 'file' ? plainText(readFileSync(join(top, at))) : null;
      const [was, has] = [blob(q.baseSha), blob(stands)];
      // Text is compared as text; a picture, a link or a side that is not there only by its id.
      const inIt = (from: string | null, fromSha: string | null, to: string | null, toSha: string | null): boolean =>
        fromSha === toSha || (text !== null && to !== null && (from !== null || fromSha === null) && carries(from, text, to));
      joined = inIt(was, q.baseSha, has, stands);
      unmet = !joined && ((hold !== null && mine === hold.mineSha) || texts.some((t) => mine === t || (t !== q.baseSha && inIt(was, q.baseSha, blob(t), t)))
        || (hold !== null && asked && !seen));
    }
    if (unmet) {
      logSync(contextRoot, `held ${at}: ${hold ? `it is open on ${hold.branch} too` : 'my text of a settled file is back'}`);
      news.push({ path: at, teamPath, newPath: at === q.path && teamPath === q.teamPath ? q.newPath : at, reason: holdsSecret(join(top, at), at) ? 'kept-out' : 'both-changed', baseSha: q.baseSha, team: now, teamWas: q.teamWas ?? [], ...(q.branch !== branch ? { carried: true } : {}), ...(unsure ? { unsure, met, grew } : {}) });
      for (const p of [at, teamPath]) taken.add(p);
    } else if (hold && joined && asked && !unsure && !seen && visit !== null && mine !== hold.mineSha) {
      saveHeld(contextRoot, { ...hold, seen: { branch, visit } });
    }
  }
  makeHolds(contextRoot, top, branch, team, news);
  endOrphans(contextRoot, top, other);
}

/** A hold ends with its branch; its text is watched for, like any other that ended. */
function endOrphans(contextRoot: string, top: string, other: readonly HeldFile[]): void {
  for (const h of other) {
    if (git.revParse(top, `refs/heads/${h.branch}`) !== null) continue;
    logSync(contextRoot, `no longer held ${h.path} on ${h.branch}: that branch is gone`);
    dropHeld(contextRoot, h, new Date(), { watch: true });
  }
}

/**
 * Every hold of `branch` against this disk and the remote commit just fetched: `teamSha` is read
 * again from T, `mineSha` from the disk, a `kept-out` file whose secret is gone becomes an ordinary
 * hold, and a file that equals the team's version for the second sync in a row is no
 * longer held. Returns the holds that stay. `noFetch`: T is only the last sync's (a sleep), so a hold
 * keeps the version it has; which versions this branch got here is asked all the same.
 */
export function refreshHolds(contextRoot: string, top: string, branch: string, team: string | null, o: { noFetch?: boolean } = {}): HeldFile[] {
  followQuestions(contextRoot, top, branch, team);
  return rereadHolds(contextRoot, top, branch, team, o.noFetch === true);
}

/** Right before a decision is written: did the branch get another version since it was made? */
export function recheckHolds(contextRoot: string, top: string, branch: string): void {
  rereadHolds(contextRoot, top, branch, git.revParse(top, `refs/remotes/origin/${branch}`), true);
}

/** The holds of `branch` against this disk and T; `noFetch`, or no T: against the version each has. */
function rereadHolds(contextRoot: string, top: string, branch: string, team: string | null, noFetch: boolean): HeldFile[] {
  const all = heldOn(readHeld(contextRoot), branch);
  if (!all.length) return [];
  const asked = new Map<string, ReturnType<typeof strays>>();
  const since = (rev: string, h: HeldFile, mineNow: string | null, tips: readonly string[] = ['HEAD']): Stray => {
    const key = [rev, ...tips].join(' ');
    if (!asked.has(key)) asked.set(key, strays(top, rev, heldPaths(all), tips));
    const teams = new Set([h.teamSha, ...metEntries(h.met ?? []).map((e) => e.sha), ...(h.teamWas ?? []).map((v) => v.split('\0')[1]!)]);
    return asked.get(key)!(h.teamPath, [mineNow, h.mineSha, ...textsOf(h).filter((t) => !teams.has(t))], h.carried === true);
  };
  const teamNow = team ? treeEntries(top, team, heldPaths(all)) : null;
  const teamHas = noFetch ? null : teamNow;
  /** Since the commit it was last compared with. None is known (a hold of an earlier version, a commit
   *  that is gone): then what the remote's branch has now counts as not met, a hand may have moved it. */
  const sinceLast = (h: HeldFile, mineNow: string | null): Stray | undefined => {
    if (h.teamFrom && git.revParse(top, `${h.teamFrom}^{commit}`)) return since(h.teamFrom, h, mineNow);
    if (!team) return undefined;
    const got = since(team, h, mineNow);
    const tip = teamNow!.get(h.teamPath);
    const had = [h.teamSha, ...metEntries(h.met ?? []).map((e) => e.sha), ...(got?.versions ?? []).map((e) => e.sha)];
    return !tip || had.includes(tip.sha) ? got : { versions: [...(got?.versions ?? []), { ...tip, id: team }] };
  };
  /** Undefined: there is no commit to ask about. */
  const metSince = (h: HeldFile, mineNow: string | null): Stray | undefined => {
    if (noFetch || !team) return sinceLast(h, mineNow);
    // What T has is the answer, unless the branch met a version that nobody after it had before them:
    // also one that is in T by now, because a hand sent it there.
    const got = sinceLast(h, mineNow);
    if (!got || h.unsure) return got;
    const from = h.teamFrom && git.revParse(top, `${h.teamFrom}^{commit}`) ? h.teamFrom : null;
    const last = from ? since(from, h, mineNow, ['HEAD', team])?.versions ?? [] : got.versions;
    const has = teamNow!.get(h.teamPath)?.sha ?? '0'.repeat(team.length);
    return got.versions.some((v) => v.sha !== has && last.some((x) => x.sha === v.sha)) ? got : { versions: [] };
  };
  const moved = teamHas ? all.filter((h) => (teamHas.get(h.teamPath)?.sha ?? null) !== h.teamSha) : [];
  const past = moved.length ? versionsOf(top, team!, heldPaths(moved)) : [];
  const disk = diskShas(top, heldPaths(all));
  const out: HeldFile[] = [];
  for (const h of all) {
    const next: HeldFile = { ...h, mineSha: disk.get(h.path) ?? null };
    // Once it waits it waits for sleep: what I committed since says nothing about whose version it was.
    const came = metSince(h, next.mineSha);
    if (came === null) { if (teamHas) { delete next.unsure; delete next.met; delete next.grew; } } else if (came?.versions.length) {
      const had = h.met ?? metOf([h.teamSha === null ? null : { mode: h.teamMode ?? '100644', sha: h.teamSha }]);
      next.unsure = true;
      next.met = [...new Set([...had, ...metOf([...came.versions].reverse())])];
      if (JSON.stringify(next.met) !== JSON.stringify(h.met) || !h.grew) {
        // One whose commit nobody noted: all the branch had before, so a place too many is marked, never one too few.
        const rest = metEntries(next.met).filter((e) => !h.grew?.[e.sha] && !came.versions.some((v) => v.sha === e.sha));
        next.grew = { ...h.grew, ...grewOf(top, h, [...rest.map((e) => ({ sha: e.sha, id: (e.sha === h.teamSha && h.teamFrom) || 'HEAD' })), ...came.versions]) };
        const whole = allOf(top, h.teamPath, h.baseSha, next.met, next.grew);
        Object.assign(next, { teamSha: whole?.sha ?? null, teamMode: whole?.mode ?? null, teamAt: lastChangeAt(top, 'HEAD', h.teamPath) });
        for (const m of next.met.filter((x) => !had.includes(x) || !h.met)) {
          const bytes = m.startsWith('160000') ? null : git.readBlob(top, m.split(' ')[1]!);
          if (bytes) next.kept = [...next.kept, keepBytes(contextRoot, h.teamPath, 'team', bytes, new Date())];
        }
      }
    }
    if (teamHas && (!next.unsure || !next.teamFrom)) next.teamFrom = team!;
    if (teamHas && !next.unsure) {
      next.teamSha = teamHas.get(h.teamPath)?.sha ?? null;
      next.teamMode = teamHas.get(h.teamPath)?.mode ?? null;
      // The team only spelled its name another way: on this disk that is still my file.
      if (next.teamSha === null && h.teamSha !== null) {
        const renamed = git.treePathsMatching(top, team!, [`:(top,icase,literal)${h.teamPath}`]).find((p) => sameOnDisk(top, h.path, p));
        const entry = renamed ? treeEntries(top, team!, [renamed]).get(renamed) : null;
        if (renamed) Object.assign(next, { teamPath: renamed, newPath: renamed, teamSha: entry?.sha ?? null, teamMode: entry?.mode ?? null });
      }
      if (next.teamSha !== h.teamSha) next.teamWas = teamSince(past, next, h.teamWas);
      if (next.teamSha !== h.teamSha) next.teamAt = lastChangeAt(top, team!, next.teamPath);
    }
    if (h.reason === 'kept-out' && !holdsSecret(join(top, h.path), h.path)) next.reason = 'both-changed';
    if (next.mineSha !== h.mineSha) next.mineAt = mineChangedAt(top, h.path, diskEntry(join(top, h.path)));
    // After a rename the team's name must hold the team's text and my old name must be gone.
    const one = sameOnDisk(top, h.path, next.teamPath);
    const equal = ((one ? next.mineSha : disk.get(h.teamPath)) ?? null) === next.teamSha && (one || next.mineSha === null);
    if (teamHas !== null && equal && h.equalOnce) {
      logSync(contextRoot, `no longer held ${h.path}: this Mac has the team's version`);
      // What the disk had before: it may still be in a stash.
      dropHeld(contextRoot, h, new Date(), { watch: true, answered: true });
      continue;
    }
    if (teamHas !== null) { if (equal) next.equalOnce = true; else delete next.equalOnce; }
    if (!equal && next.mineSha !== null && !textsOf(h).includes(next.mineSha)) {
      next.texts = [...textsOf(h), next.mineSha];
      remember(top, h.path);
    }
    if (JSON.stringify(next) !== JSON.stringify(h)) saveHeld(contextRoot, next);
    out.push(next);
  }
  return out;
}

/**
 * THE ONE RULE, asked by the door of every push ({@link sendCommit}): is every version of the team's
 * that `tip` would put out of sight on the remote (`team`) PROVEN seen? Returns the paths where it is
 * not. It looks at the two commits and the receipts only, never at how a text came to be there.
 *
 *  - Only a file two people had a question about is asked (open, or ended within 30 days, on whatever
 *    branch); an open one of this branch is the held gate's, which sends the team's version.
 *  - An edit that brings no text of that question back is an edit like any other.
 *  - Else: where the remote has a version the sleep had before it (one in the receipt, the text it all
 *    began with) or its answer, the text that is sent must have that answer in it. Where it has another
 *    one, that one's change since a version of those must be in it.
 *
 * What is not proven is held again ({@link holdUnproven}); what a sleep has settled always passes.
 */
export function unproven(contextRoot: string, top: string, branch: string, team: string | null, tip: string): NewHold[] {
  if (!team || team === tip) return [];
  const rec = readRecords(contextRoot);
  const all = Object.values(rec.held);
  const taken = new Set(heldPaths(heldOn(all, branch)));
  const asked: Array<HeldFile | Ended> = [...all.filter((h) => h.branch !== branch), ...(rec.ended ?? [])].filter((q) => !answeredOn(q, branch) && !heldPaths([q]).some((p) => taken.has(p)));
  if (!asked.length) return [];
  const names = (q: HeldFile | Ended): string[] => [...new Set([q.path, q.teamPath, q.newPath])];
  const paths = [...new Set(asked.flatMap(names))];
  const [there, sent] = [treeEntries(top, team, paths), treeEntries(top, tip, paths)];
  const texts = new Map<string, string | null>();
  const text = (sha: string): string | null => {
    if (!texts.has(sha)) texts.set(sha, plainText(git.readBlob(top, sha)));
    return texts.get(sha)!;
  };
  /** Is the change from one version to another in what is sent? Text as text, anything else by its id. */
  const inIt = (from: string | null, to: string | null, now: string): boolean => {
    if (from === to || now === to) return true;
    if (to === null || text(now) === null || text(to) === null || (from !== null && text(from) === null)) return false;
    return carries(from === null ? null : text(from), text(now), text(to));
  };
  const out: NewHold[] = [];
  for (const q of asked) {
    const own = textsOf(q);
    for (const p of names(q)) {
      const c = sent.get(p) ?? null;
      if (c === null || out.some((n) => names(q).includes(n.path))) continue;
      // The file is one thing under all its names: a rename puts the version of the old name out of sight.
      const from = there.get(p) ? p : names(q).find((o) => there.get(o));
      if (from !== undefined && from !== p && sent.get(from)) continue; // the team's is still there, mine lies beside it
      const t = from === undefined ? null : there.get(from)!;
      if (t?.sha === c.sha || !own.some((m) => m === c.sha || (m !== q.baseSha && inIt(q.baseSha, m, c.sha)))) continue;
      const now = t?.sha ?? null;
      const end = !('id' in q) && q.branch === branch ? { result: q.result === undefined ? q.teamSha ?? null : q.result, seen: [...seenThen(q)] } : null;
      // The text it all began with was on the table too: nobody's change is lost with it.
      const known = end ? [...end.seen, end.result, q.baseSha, ...(q.teamSha === null ? [null] : [])] : [];
      const seen = end
        ? known.includes(now) ? inIt(q.baseSha, end.result, c.sha) : now !== null && known.some((s) => s !== null && inIt(s, now, c.sha))
        : inIt(q.baseSha, now, c.sha) || (now !== null && own.includes(now) && now !== q.teamSha);
      if (!seen) out.push({ path: p, teamPath: from ?? p, reason: 'both-changed', baseSha: q.baseSha, team: t, teamWas: q.teamWas ?? [], ...(q.branch !== branch ? { carried: true } : {}) });
    }
  }
  return out;
}

/** What the door stopped is held on this branch, against what the remote has. */
export function holdUnproven(contextRoot: string, top: string, branch: string, team: string, news: readonly NewHold[]): void {
  for (const n of news) logSync(contextRoot, `not sent ${n.path}: the team's version there is not known to have been seen`);
  makeHolds(contextRoot, top, branch, team, news.map((n) => (holdsSecret(join(top, n.path), n.path) ? { ...n, reason: 'kept-out' as const } : n)));
}

/**
 * Held paths of OTHER branches whose bytes here are still that hold's: left out of this branch's
 * sync (I switched branches and my held text came along). A real edit of the path is sent.
 */
export function foreignHeldPaths(contextRoot: string, top: string, branch: string | null): string[] {
  const other = readHeld(contextRoot).filter((h) => h.branch !== branch && !(branch !== null && answeredOn(h, branch)));
  if (!other.length) return [];
  const disk = diskShas(top, heldPaths(other));
  const here = other.filter((h) => (disk.get(h.path) ?? null) === h.mineSha).map((h) => h.path);
  // One I deleted there and that is gone here too: left out only while this branch has the file.
  const inHead = treeEntries(top, 'HEAD', here);
  return here.filter((p) => disk.get(p) || inHead.get(p));
}
