/**
 * The merge, made elsewhere (C3), landed in one step (C4), and finished by whoever comes next when
 * that step is cut (C5).
 *
 * Why (2026-12-23): between `git merge` and its commit the folder people work in held half a merge,
 * and whatever stopped there (a hang, a kill, a file nobody may merge) left it open for good. Here
 * the merge is made in a side worktree of this project's local folder. Until the landing starts the
 * working folder, its index and HEAD are untouched, so any stop before it costs nothing.
 *
 *  - {@link openSide} / {@link closeSide}: the side worktree, sparse (only what the resolvers and
 *    the generators read from disk is checked out).
 *  - {@link settleUnmerged}: what is still unmerged there is HELD: the index takes the team's entry.
 *  - {@link landMerge}: `read-tree -m -u` from H (with the kept paths already the merge's) to M,
 *    then the branch moves. A file somebody edited meanwhile is never overwritten.
 *  - {@link recoverSync}: the first act of every lock holder. It replaces only bytes git itself
 *    wrote (D2); text a person or an agent wrote is never replaced.
 */

import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmdirSync, statSync, unlinkSync, writeFileSync, type Dirent } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { brainPrefix } from '../agents/agent-sync.js';
import { splitAppPath, underApps } from '../apps/data-stage.js';
import { adoptPullCopy } from '../apps/data-exchange.js';
import { localDir } from '../local-store.js';
import { superPathspecs } from '../super/pull-guard.js';
import * as git from './git.js';
import { GitSyncError } from './git-errors.js';
import {
  commitTree, contained, diskEntry, diskShas, dropHeld, foldPath, heldOn, heldPaths, indexLines, keepAside, keepBytes, makeHolds, ownDir, readHeld, sameOnDisk,
  treeEntries, treeWith, writeJsonAtomic, type DiskEntry, type NewHold, type TreeEntry,
} from './held-files.js';
import {
  SECOND_LOOK_MS, currentRunId, ensureSyncStateDir, gitHasSparse, landingJournalPath, leftoverPath, logStep, logSync, removeQuietly, rethrowBroken, runBroken, runGit,
  setSideDir, setStage, type RecoverOutcome,
} from './sync-run.js';

const EMPTY = /^0+$/;

// ─── the side worktree ─────────────────────────────────────────────────────────────────────────

export interface Side {
  /** The side worktree's top folder, a real path. */
  dir: string;
  /** The brain folder in it. */
  contextRoot: string;
  /** The project folder in it. */
  projectRoot: string;
  mainTop: string;
}

const sideParent = (projectRoot: string): string => join(localDir(projectRoot, homedir()), 'side-merge');

/** A path as a sparse-checkout pattern: its own characters, never a glob. */
const pattern = (p: string): string => `/${p.replace(/[\\*?[\]]/g, '\\$&')}`;

export function openSide(gitCwd: string, contextRoot: string, head: string): Side {
  const mainTop = git.topLevel(gitCwd);
  if (!mainTop) throw new GitSyncError('No git repository found for this project.');
  const prefix = brainPrefix(gitCwd, contextRoot) ?? '';
  const parent = realpathSync(ownDir(sideParent(dirname(contextRoot))));
  const dir = join(parent, currentRunId() ?? randomBytes(8).toString('hex'));
  removeQuietly(dir);
  setSideDir(dir);
  try {
    runGit(mainTop, ['-c', 'core.hooksPath=/dev/null', 'worktree', 'add', '-q', '--force', '--no-checkout', '--detach', dir, head]);
    const projectPrefix = prefix.replace(/[^/]+\/$/, '');
    if (gitHasSparse()) {
      const info = join(runGit(dir, ['rev-parse', '--absolute-git-dir']).trim(), 'info');
      mkdirSync(info, { recursive: true });
      const want = [...['knowledge/patterns/', 'core/', 'people/', 'overrides/'].map((p) => `${prefix}${p}`), `${projectPrefix}.claude/commands/`];
      // Every folder's `.gitattributes` too: git reads a merge rule from the disk only, and without
      // `whiteboards/.gitattributes` it would splice two edits of one board line by line.
      writeFileSync(join(info, 'sparse-checkout'), `.gitattributes\n${want.map(pattern).join('\n')}\n`);
    }
    runGit(dir, ['read-tree', '-m', '-u', 'HEAD']);
    const inside = (p: string): string => join(dir, ...p.split('/').filter(Boolean));
    return { dir, projectRoot: inside(projectPrefix), contextRoot: inside(prefix), mainTop };
  } catch (err) {
    closeSide({ dir, mainTop });
    throw err;
  }
}

/** Never throws; in a broken run it does nothing (the recovery removes the folder). */
export function closeSide(side: Pick<Side, 'dir' | 'mainTop'>): void {
  if (runBroken()) return;
  setSideDir(null);
  removeSide(side.mainTop, side.dir);
}

function removeSide(mainTop: string, dir: string): void {
  try { runGit(mainTop, ['worktree', 'remove', '--force', '--force', dir]); } catch {
    if (runBroken()) return;
    removeQuietly(dir);
    try { runGit(mainTop, ['worktree', 'prune']); } catch { /* the next sync */ }
  }
  removeQuietly(dir);
}

// ─── what is still unmerged: held ──────────────────────────────────────────────────────────────

export type Unmerged = { again: true } | { again: false; holds: NewHold[] };

/**
 * Every path still unmerged in the side folder becomes a hold: the index takes the team's entry,
 * and the hold knows both names of the file. git reports a renamed file under its new name only, so
 * the real paths come from the merge's own record: `path` is where H has the blob of stage 2,
 * `teamPath` where T has the blob of stage 3. When either is not found exactly once, `again`: the
 * merge is made once more without rename detection (`noRenames`), where every path stands for itself.
 *
 * A file on one side where the other has a folder: git keeps the file beside the folder under a
 * name of its own (`x~HEAD`). It stays there, in the merge, so both sides are whole; a hold cannot
 * keep a file on this disk where the team's folder has to go.
 */
export function settleUnmerged(side: Pick<Side, 'dir'>, head: string, team: string, opts: { noRenames: boolean; appsPrefix: string | null; /** Before the index takes the team's entries. */ first?: (holds: NewHold[]) => void }): Unmerged {
  const top = side.dir;
  const stages = new Map<string, Map<number, TreeEntry>>();
  for (const rec of runGit(top, ['ls-files', '-u', '-z']).split('\0')) {
    const m = /^(\d{6}) ([0-9a-f]+) (\d)\t([\s\S]+)$/.exec(rec);
    if (m) stages.set(m[4]!, (stages.get(m[4]!) ?? new Map<number, TreeEntry>()).set(Number(m[3]), { mode: m[1]!, sha: m[2]! }));
  }
  const paths = [...stages.keys()];
  if (!paths.length) return { again: false, holds: [] };
  const inHead = treeEntries(top, head, paths);
  const inTeam = treeEntries(top, team, paths);
  const byBlob = (rev: string): Map<string, string[]> => {
    const out = new Map<string, string[]>();
    for (const rec of runGit(top, ['ls-tree', '-r', '-z', '--full-tree', rev]).split('\0')) {
      const m = /^\d{6} \w+ ([0-9a-f]+)\t([\s\S]+)$/.exec(rec);
      if (m) out.set(m[1]!, [...(out.get(m[1]!) ?? []), m[2]!]);
    }
    return out;
  };
  let headBlobs: Map<string, string[]> | null = null;
  let teamBlobs: Map<string, string[]> | null = null;
  const lines = new Map<string, TreeEntry | null>();
  const holds: NewHold[] = [];
  for (const [p, st] of stages) {
    const ours = st.get(2) ?? null;
    const theirs = st.get(3) ?? null;
    if (opts.appsPrefix !== null && p.toLowerCase().startsWith(opts.appsPrefix.toLowerCase())) {
      lines.set(p, theirs ?? ours); // app data is never held: the team's copy, the pull record does the rest
      continue;
    }
    if (!inHead.get(p) && !inTeam.get(p)) {
      // A name neither side has: a clash of a file and a folder, or both sides renamed it.
      if (!opts.noRenames) return { again: true };
      lines.set(p, ours ?? theirs);
      continue;
    }
    let path = (inHead.get(p)?.sha ?? null) === (ours?.sha ?? null) ? p : undefined;
    let teamPath = (inTeam.get(p)?.sha ?? null) === (theirs?.sha ?? null) ? p : undefined;
    if (!path && ours) {
      const at = (headBlobs ??= byBlob(head)).get(ours.sha) ?? [];
      path = at.length === 1 ? at[0] : undefined;
    }
    if (!teamPath && theirs) {
      const at = (teamBlobs ??= byBlob(team)).get(theirs.sha) ?? [];
      teamPath = at.length === 1 ? at[0] : undefined;
    }
    if (!path || !teamPath) {
      if (!opts.noRenames) return { again: true };
      path = p;
      teamPath = p;
    }
    holds.push({ path, teamPath, newPath: p, reason: 'both-changed', baseSha: st.get(1)?.sha ?? null });
    lines.set(p, null);
  }
  opts.first?.(holds);
  const names = [...new Set(holds.flatMap((h) => [h.path, h.teamPath]))];
  for (const [p, e] of treeEntries(top, team, names)) lines.set(p, e);
  git.updateIndexInfo(top, indexLines(lines, head.length));
  return { again: false, holds };
}

/** The side folder's index carries the team's entry at these paths (holds made earlier). */
export function takeTeamEntries(side: Pick<Side, 'dir'>, team: string, paths: readonly string[]): void {
  if (paths.length) git.updateIndexInfo(side.dir, indexLines(treeEntries(side.dir, team, paths), team.length));
}

/** Every session and Super file leaves the side folder's index: they are each Mac's own. */
export function dropMachineLocal(side: Pick<Side, 'dir' | 'contextRoot'>): void {
  const at = superPathspecs(side.dir, side.contextRoot);
  if (at) git.removeFromIndexForce(at.top, at.specs);
}

/** Does `rev` carry a machine-local (session or Super) file? THROWS when git cannot answer. */
export function carriesMachineLocal(gitCwd: string, contextRoot: string, rev: string): boolean {
  const at = superPathspecs(gitCwd, contextRoot);
  return !!at && git.treePathsMatching(at.top, rev, at.specs).length > 0;
}

// ─── the landing ───────────────────────────────────────────────────────────────────────────────

interface Journal {
  runId: string;
  branch: string;
  head: string;
  target: string;
  /** H's tree with the kept paths already the target's: what git compares the folder with. */
  from: string;
  /** The remote commit the target merged (the version a file held during recovery stands against). */
  team: string;
  kept: string[];
  /** Holds made for this landing: they go when it does not land. */
  holds: string[];
  home: string;
}

export interface LandInput {
  gitCwd: string;
  contextRoot: string;
  branch: string;
  head: string;
  /** The merge commit, or T itself for a fast-forward. */
  target: string;
  team: string;
  holds: readonly NewHold[];
  /** Files the checkpoint left out because they hold a secret. */
  keptOut: ReadonlySet<string>;
  /** After some starts a file somebody keeps writing is held instead of starting again. */
  holdBusy: boolean;
  home: string;
  message: string;
  author?: { name: string; email: string };
}

export type LandOutcome =
  | { landed: true; commit: string; held: number }
  /** `edited`: a file the merge changes was edited since the checkpoint. `moved`: a new commit on the branch. */
  | { landed: false; why: 'edited' | 'moved' | 'switched' };

interface RawChange { path: string; from: TreeEntry | null; to: TreeEntry | null }

/** Every path that differs between two trees or commits, renames split. THROWS. */
function changes(top: string, a: string, b: string): RawChange[] {
  const parts = runGit(top, ['diff-tree', '-r', '-z', '--raw', '--no-abbrev', '--no-renames', a, b]).split('\0');
  const out: RawChange[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const m = /^:(\d{6}) (\d{6}) ([0-9a-f]+) ([0-9a-f]+) /.exec(parts[i]!);
    if (!m) continue;
    const entry = (mode: string, sha: string): TreeEntry | null => (EMPTY.test(mode) ? null : { mode, sha });
    out.push({ path: parts[i + 1]!, from: entry(m[1]!, m[3]!), to: entry(m[2]!, m[4]!) });
  }
  return out;
}

/**
 * For a changed path: the other change that is the SAME file on this disk under another spelling
 * (`Readme.ts` goes, `README.ts` comes; a Mac's disk does not tell them apart), if there is one.
 */
function spellings(top: string, all: readonly RawChange[]): (path: string) => RawChange | undefined {
  const by = new Map<string, RawChange[]>();
  for (const c of all) by.set(foldPath(c.path), [...(by.get(foldPath(c.path)) ?? []), c]);
  return (path) => by.get(foldPath(path))?.find((c) => c.path !== path && sameOnDisk(top, c.path, path));
}

const list = (raw: string): string[] => raw.split('\0').filter((p) => p !== '');

/** `update-index --refresh` exits 1 when a file differs: that is its answer, not a failure. */
function refreshIndex(top: string): void {
  try { runGit(top, ['update-index', '-q', '--refresh']); } catch { rethrowBroken(); }
}

/**
 * Land `target` on the checked-out branch in one step. Refused before anything is written when the
 * branch is not where the merge left it, or a file the merge changes was edited meanwhile (the
 * caller starts again from the checkpoint). THROWS on a git failure: {@link recoverSync} finishes.
 */
export function landMerge(o: LandInput): LandOutcome {
  setStage('landing');
  const top = git.topLevel(o.gitCwd);
  if (!top) throw new GitSyncError('No git repository found for this project.');
  if (git.currentBranch(top) !== o.branch) return { landed: false, why: 'switched' };
  if (git.revParse(top, 'HEAD') !== o.head) return { landed: false, why: 'moved' };

  const local = superPathspecs(o.gitCwd, o.contextRoot);
  // Nothing may refuse for ever: every path the merge changes that is not H's on this disk.
  const all = changes(top, o.head, o.target);
  const spelled = spellings(top, all);
  /** A hold whose file the team only spelled another way: one file on this disk, both names are its. */
  const bothNames = (h: NewHold): NewHold => {
    const now = h.teamPath === h.path ? spelled(h.path) : undefined;
    return now?.to ? { ...h, teamPath: now.path, newPath: now.path } : h;
  };
  const holds = o.holds.map(bothNames);
  const kept = new Set<string>(heldPaths(holds));
  for (const p of heldPaths(heldOn(readHeld(o.contextRoot), o.branch))) kept.add(p);
  if (local) for (const p of git.diffNames(top, `${o.head}..${o.target}`, local.specs)) kept.add(p);

  refreshIndex(top);
  const staged = new Set(list(runGit(top, ['diff', '--cached', '--name-only', '-z', '--no-renames', o.head])));
  const differs = new Set([...list(runGit(top, ['diff', '--name-only', '-z', '--no-renames', '--ignore-submodules=dirty'])), ...staged]);
  const prefix = brainPrefix(o.gitCwd, o.contextRoot);
  const edited: string[] = [];
  const inTheWay: string[] = [];
  const blocked = new Set<string>();
  for (const c of all) {
    if (kept.has(c.path)) continue;
    // App data this Mac keeps off its disk (a path it calls local) is missing on purpose: git
    // writes the team's copy and the pull record takes it off again. Never an edit to wait for.
    if (!staged.has(c.path) && prefix !== null && underApps(prefix, c.path) && diskEntry(join(top, c.path)).kind === 'none') continue;
    if (differs.has(c.path)) { edited.push(c.path); continue; }
    if (c.from || !c.to) continue;
    // Under a file or a link where the team has a folder: git, or {@link makeRoom}, takes that away.
    if (!contained(top, c.path)) { blocked.add(blockerOf(top, c.path)); continue; }
    // The file this merge renames only in its letters' case is no stranger in the way.
    if (spelled(c.path)) continue;
    const there = diskEntry(join(top, c.path));
    if (there.kind === 'other') blocked.add(c.path);
    if (there.kind === 'none' || there.kind === 'other') continue;
    if (diskShas(top, [c.path]).get(c.path) === c.to.sha) { inTheWay.push(c.path); continue; }
    // Ignored: no checkpoint would ever take it. Anything else is new since the checkpoint.
    if (git.isIgnored(top, c.path) === true && !o.keptOut.has(c.path)) inTheWay.push(c.path);
    else edited.push(c.path);
  }
  const late: NewHold[] = [];
  const base = edited.length ? git.mergeBase(top, o.head, o.team) : null;
  const wasBase = base ? treeEntries(top, base, edited) : new Map<string, TreeEntry | null>();
  for (const p of edited) {
    const secret = o.keptOut.has(p);
    if ((!secret && !o.holdBusy) || (prefix !== null && underApps(prefix, p))) {
      logStep(`landing waits: ${p} was edited meanwhile`);
      return { landed: false, why: 'edited' };
    }
    const h = bothNames({ path: p, teamPath: p, reason: secret ? 'kept-out' : 'busy', baseSha: wasBase.get(p)?.sha ?? null });
    late.push(h);
    for (const x of [h.path, h.teamPath]) kept.add(x);
  }

  // A file held only now: the merge carries the team's entry for it, as for every other hold.
  let target = o.target;
  if (late.length) {
    const names = late.flatMap((h) => [h.path, h.teamPath]);
    const want = treeEntries(top, o.team, names);
    const has = treeEntries(top, target, names);
    if ([...want].some(([p, e]) => (has.get(p)?.sha ?? null) !== (e?.sha ?? null))) {
      target = commitTree(top, treeWith(top, target, want), [o.head, o.team], o.message, o.author);
    }
  }

  const made = makeHolds(o.contextRoot, top, o.branch, o.team, [...holds, ...late]);
  const keptList = [...kept];
  const keptEntries = treeEntries(top, target, keptList);
  const from = keptList.length ? treeWith(top, o.head, keptEntries) : runGit(top, ['rev-parse', `${o.head}^{tree}`]).trim();
  const journal: Journal = {
    runId: currentRunId() ?? '', branch: o.branch, head: o.head, target, from, team: o.team, kept: keptList, holds: made.map((h) => h.id), home: o.home,
  };
  ensureSyncStateDir(o.contextRoot);
  writeJsonAtomic(landingJournalPath(o.contextRoot), journal);
  // git writes over what an ignore line covers without a word, a whole folder too: it goes to `kept/`.
  for (const p of [...inTheWay, ...ignoredUnder(top, [...blocked])]) keepAside(o.contextRoot, join(top, p), p, 'in-the-way');
  if (keptList.length) git.updateIndexInfo(top, indexLines(keptEntries, o.head.length));

  let cut = false;
  try {
    runGit(top, ['read-tree', '-m', '-u', from, target]);
    if (git.revParse(top, 'HEAD') !== o.head || git.currentBranch(top) !== o.branch) cut = true;
    else moveBranch(top, o.branch, target, o.head);
  } catch (err) {
    if (runBroken()) throw err;
    // git refused (a file changed in this very moment) or the branch moved under it: the recovery
    // ends it, forward or back, without touching what somebody wrote.
    logStep(`landing refused: ${(err as Error).message.split('\n')[0]}`);
    cut = true;
  }
  if (cut) {
    const r = recoverSync(o.contextRoot, {});
    if (!r.done) throw new GitSyncError('The landing of the team\'s update could not be finished; the next sync does it.');
    if (git.revParse(top, 'HEAD') === target) return { landed: true, commit: target, held: made.length };
    return { landed: false, why: git.currentBranch(top) === o.branch ? 'moved' : 'switched' };
  }
  unlinkSync(landingJournalPath(o.contextRoot));
  return { landed: true, commit: target, held: made.length };
}

function moveBranch(top: string, branch: string, to: string, from: string): void {
  runGit(top, ['update-ref', '-m', 'dreamcontext: team update', `refs/heads/${branch}`, to, from]);
}

// ─── recovery ──────────────────────────────────────────────────────────────────────────────────


function readJournal(contextRoot: string): Journal | null {
  const file = landingJournalPath(contextRoot);
  let text: string;
  try { text = readFileSync(file, 'utf-8'); } catch { return null; }
  const oid = (v: unknown): boolean => typeof v === 'string' && /^[0-9a-f]{40,64}$/.test(v);
  try {
    const j = JSON.parse(text) as Partial<Journal>;
    if (oid(j.head) && oid(j.target) && oid(j.from) && oid(j.team) && typeof j.branch === 'string' && Array.isArray(j.kept) && Array.isArray(j.holds) && typeof j.home === 'string') return j as Journal;
  } catch { /* below */ }
  // It is written whole before the landing starts (a temp file and a rename), so a broken one is
  // not ours to act on: nothing in it can say which bytes are git's.
  logSync(contextRoot, 'the landing record could not be read; set aside');
  try { keepBytes(contextRoot, 'run.json', 'unreadable', Buffer.from(text)); unlinkSync(file); } catch { /* the next sync */ }
  return null;
}

/** git's own lock files a dead run can leave: the index's, and those of the refs it was moving. */
function gitLockFiles(top: string): string[] {
  const dirs = new Set<string>();
  for (const a of ['--absolute-git-dir', '--git-common-dir']) {
    const d = runGit(top, ['rev-parse', a]).trim();
    if (d) dirs.add(isAbsolute(d) ? d : join(top, d));
  }
  const out = new Set<string>();
  const walk = (dir: string): void => {
    let names: Dirent[];
    try { names = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const n of names) {
      if (n.isDirectory()) walk(join(dir, n.name));
      else if (n.isFile() && n.name.endsWith('.lock')) out.add(join(dir, n.name));
    }
  };
  for (const d of dirs) {
    for (const f of ['index.lock', 'HEAD.lock', 'packed-refs.lock', 'ORIG_HEAD.lock']) if (existsSync(join(d, f))) out.add(join(d, f));
    walk(join(d, 'refs'));
  }
  return [...out];
}

/**
 * Remove git lock files that date from the dead run and have not changed for 10 s. Returns how long
 * to wait for one that is too fresh to judge, or 0. One from before that run is somebody else's.
 */
function clearGitLocks(contextRoot: string, top: string, from: number): number {
  let wait = 0;
  for (const f of gitLockFiles(top)) {
    let mtime: number;
    try { mtime = statSync(f).mtimeMs; } catch { continue; }
    if (mtime < from - 2_000) continue;
    const rest = SECOND_LOOK_MS - (Date.now() - mtime);
    if (rest > 0) { wait = Math.max(wait, rest); continue; }
    logSync(contextRoot, `removed a dead run's ${f.split(sep).slice(-2).join('/')}`);
    try { unlinkSync(f); } catch { /* gone */ }
  }
  return wait;
}

/**
 * What every lock holder does first (C5): the side folders of dead runs go, the git lock files a
 * dead run left go, and a landing that was cut is finished: forward when the branch is where it
 * was, back to the branch's own version when it moved. It can run twice. `waitMs`: a leftover git
 * lock is too fresh to tell from a living one.
 */
export function recoverSync(contextRoot: string, o: { cleanFrom?: number } = {}): RecoverOutcome {
  const projectRoot = dirname(contextRoot);
  let from = o.cleanFrom ?? Infinity;
  try {
    const left = JSON.parse(readFileSync(leftoverPath(contextRoot), 'utf-8')) as { from?: unknown };
    if (typeof left.from === 'number') from = Math.min(from, left.from);
  } catch { /* none */ }
  let sides: string[] = [];
  try { sides = readdirSync(sideParent(projectRoot)); } catch { /* none */ }
  // This run's own side folder is open while its landing recovers.
  sides = sides.filter((s) => s !== currentRunId());
  const journalThere = existsSync(landingJournalPath(contextRoot));
  if (!Number.isFinite(from) && !sides.length && !journalThere) return { done: true };
  const top = git.topLevel(projectRoot);
  if (!top) return { done: true };

  if (Number.isFinite(from)) {
    const waitMs = clearGitLocks(contextRoot, top, from);
    if (waitMs > 0) return { done: false, waitMs };
  }
  for (const s of sides) removeSide(top, join(realpathSync(sideParent(projectRoot)), s));
  const j = journalThere ? readJournal(contextRoot) : null;
  if (j) finishLanding(contextRoot, top, j);
  removeQuietly(leftoverPath(contextRoot));
  return { done: true };
}

/** The C5 table over every path the landing writes. */
function finishLanding(contextRoot: string, top: string, j: Journal): void {
  const head = git.revParse(top, 'HEAD');
  if (!head) throw new GitSyncError('The interrupted landing could not be finished: git names no commit.');
  const forward = git.currentBranch(top) === j.branch && (head === j.head || head === j.target);
  const target = forward ? j.target : head;
  const all = changes(top, j.from, j.target);
  const paths = all.map((c) => c.path);
  const want = forward ? new Map(all.map((c) => [c.path, c.to] as const)) : treeEntries(top, target, paths);
  const disk = diskShas(top, paths);
  const spelled = spellings(top, all);
  const prefix = brainPrefix(dirname(contextRoot), contextRoot);
  const write: string[] = [];
  const remove: string[] = [];
  const submodules: string[] = [];
  const busy: NewHold[] = [];
  for (const c of all) {
    const w = want.get(c.path) ?? null;
    // Under a file or a link that has to go first: nothing is read or changed through one.
    const there: DiskEntry = contained(top, c.path) ? diskEntry(join(top, c.path)) : { kind: 'none' };
    const abs = join(top, c.path);
    const now = disk.get(c.path) ?? null;
    if (w?.mode === '160000') { // a submodule: its index entry and a folder, never its content
      if (there.kind !== 'other') submodules.push(c.path);
      if (there.kind !== 'none' && there.kind !== 'other' && [c.to, c.from].some((e) => e && e.sha === now)) remove.push(c.path);
      continue;
    }
    if (there.kind === 'none' || there.kind === 'other') { if (w) write.push(c.path); continue; }
    const twin = spelled(c.path);
    if (twin && (want.get(twin.path) ?? null)) {
      if (!w) continue; // one file on this disk: the name that stays decides about it
    } else if (twin && w) { try { renameSync(join(top, twin.path), abs); } catch { /* it has the right spelling */ } }
    if (now === (w?.sha ?? null)) {
      if (there.kind === 'file' && w && w.mode !== '120000' && there.mode !== w.mode) chmodSync(abs, w.mode === '100755' ? 0o755 : 0o644);
      continue;
    }
    const gits = [c.to, c.from, twin?.to, twin?.from].some((e) => e && e.sha === now);
    if (gits || (there.kind === 'file' && c.to && isCutOff(top, abs, there.size, c.to.sha))) {
      if (!gits && there.kind === 'file' && there.size > 0) keepBytes(contextRoot, c.path, 'cut-off', readFileSync(abs));
      (w ? write : remove).push(c.path);
      continue;
    }
    if (prefix !== null && underApps(prefix, c.path)) {
      // App data is never held: what was written since is kept and becomes my copy in the pull
      // record, whose own plan decides between the two.
      if (there.kind !== 'file') continue;
      const bytes = readFileSync(abs);
      keepBytes(contextRoot, c.path, 'app-data', bytes);
      const at = splitAppPath(prefix, c.path);
      if (at) adoptPullCopy({ projectRoot: dirname(contextRoot), home: j.home }, at.slug, at.rel, bytes, !!c.from);
      (w ? write : remove).push(c.path);
      continue;
    }
    if (forward) busy.push(twin && w ? { path: twin.path, teamPath: c.path, newPath: c.path, reason: 'busy', baseSha: null } : { path: c.path, teamPath: c.path, reason: 'busy', baseSha: null });
  }

  // The index first: `checkout-index` writes what it says, and every path of the landing is known.
  const entries = new Map(want);
  for (const [p, e] of treeEntries(top, target, j.kept)) entries.set(p, e);
  git.updateIndexInfo(top, indexLines(entries, j.head.length));
  for (const p of remove) {
    if (!contained(top, p)) continue;
    const abs = join(top, p);
    try { unlinkSync(abs); } catch { continue; }
    for (let d = dirname(abs); d !== top && d.startsWith(top + sep); d = dirname(d)) { try { rmdirSync(d); } catch { break; } }
  }
  for (const p of write) makeRoom(contextRoot, top, j.branch, p, 'file');
  for (const p of submodules) { makeRoom(contextRoot, top, j.branch, p, 'folder'); mkdirSync(join(top, p), { recursive: true }); }
  if (write.length) runGit(top, ['checkout-index', '-f', '-q', '-z', '--stdin'], { stdin: write.map((p) => `${p}\0`).join(''), file: write[0] });
  // The index says these files are here. One that is not would read as MY deletion at the next
  // checkpoint and leave with it: the record stays, and nothing is sent until it is written.
  const missing = write.find((p) => !contained(top, p) || ['none', 'other'].includes(diskEntry(join(top, p)).kind));
  if (missing) throw new GitSyncError(`The team's ${missing} could not be written here; the next sync tries again.`);
  refreshIndex(top);

  if (forward) {
    // One that had to make room for the team's folder is an ordinary file beside it now.
    const still = busy.filter((h) => diskEntry(join(top, h.path)).kind !== 'none');
    if (still.length) {
      const base = git.mergeBase(top, j.head, j.team);
      const was = base ? treeEntries(top, base, still.map((h) => h.path)) : new Map<string, TreeEntry | null>();
      makeHolds(contextRoot, top, j.branch, j.team, still.map((h) => ({ ...h, baseSha: was.get(h.path)?.sha ?? null })));
    }
    if (head === j.head) moveBranch(top, j.branch, j.target, j.head);
  } else {
    const mine = new Set(j.holds);
    for (const h of readHeld(contextRoot)) if (mine.has(h.id)) dropHeld(contextRoot, h);
  }
  logSync(contextRoot, `finished a landing cut short (run ${j.runId}): ${forward ? 'forward' : 'back to the branch'}, ${write.length + remove.length} files written, ${busy.length} left as somebody wrote them`);
  unlinkSync(landingJournalPath(contextRoot));
}

/**
 * The team has a file at `p` where this disk has a folder, or a folder where it has a file: what is
 * in the way moves aside, so both are whole. Mine (a held file, or one git would send) goes beside
 * it as `<name>~mine`, where the next sync sends it like any new file, and its hold ends: no hold
 * can keep a file where the team's folder has to be. What git ignores goes to `kept/`: under a new
 * name an ignore line might not cover it any more.
 */
function makeRoom(contextRoot: string, top: string, branch: string, p: string, what: 'file' | 'folder'): void {
  const parts = p.split('/');
  let at = '';
  let there: DiskEntry = { kind: 'none' };
  for (let i = 0; i < parts.length; i++) {
    at = at ? `${at}/${parts[i]}` : parts[i]!;
    there = diskEntry(join(top, at));
    if (there.kind === 'none') return;
    if ((there.kind === 'other') !== (i < parts.length - 1 || what === 'folder')) break;
    if (i === parts.length - 1) return;
  }
  const abs = join(top, at);
  if (there.kind === 'other') { try { rmdirSync(abs); return; } catch { /* something is in it */ } }
  const files = there.kind !== 'other' ? [at] : isRepo(abs) ? [] : filesIn(top, at);
  const holds = heldOn(readHeld(contextRoot), branch);
  const prefix = brainPrefix(dirname(contextRoot), contextRoot);
  const ignored = new Set(list(runGit(top, ['check-ignore', '--no-index', '-z', '--stdin'], { stdin: files.map((f) => `${f}\0`).join(''), okUpTo: 1, file: at })));
  let aside = `${at}~mine`;
  for (let n = 2; diskEntry(join(top, aside)).kind !== 'none'; n++) aside = `${at}~mine-${n}`;
  for (const f of files) {
    const hold = holds.find((h) => h.path === f);
    if (!hold && (ignored.has(f) || (prefix !== null && underApps(prefix, f)))) continue;
    const to = `${aside}${f.slice(at.length)}`;
    mkdirSync(dirname(join(top, to)), { recursive: true });
    renameSync(join(top, f), join(top, to));
    if (hold) dropHeld(contextRoot, hold);
    logSync(contextRoot, `${f} made room for the team's ${p}: it is ${to} now`);
  }
  if (diskEntry(abs).kind !== 'none') keepAside(contextRoot, abs, at, 'in-the-way');
}

/** The file or link that stands where the team has a folder of `p`. */
function blockerOf(top: string, p: string): string {
  let at = '';
  for (const part of p.split('/')) {
    at = at ? `${at}/${part}` : part;
    if (diskEntry(join(top, at)).kind !== 'other') break;
  }
  return at;
}

/** What git ignores at or under `paths`: a wholly ignored folder as one, another git folder never. */
function ignoredUnder(top: string, paths: readonly string[]): string[] {
  if (!paths.length) return [];
  return list(runGit(top, ['--literal-pathspecs', 'ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z', '--', ...paths]))
    .map((p) => p.replace(/\/$/, ''))
    .filter((p) => !isRepo(join(top, p)));
}

/** A folder with a git of its own (a submodule, a clone). */
function isRepo(abs: string): boolean {
  try { lstatSync(join(abs, '.git')); return true; } catch { return false; }
}

/** Every file under a folder of the repo, links as they are, another git folder as one thing. */
function filesIn(top: string, folder: string): string[] {
  const out: string[] = [];
  for (const n of readdirSync(join(top, folder), { withFileTypes: true })) {
    const p = `${folder}/${n.name}`;
    if (n.isDirectory() && !isRepo(join(top, p))) out.push(...filesIn(top, p)); else out.push(p);
  }
  return out;
}

/** Is the file the beginning of what git was writing there? */
function isCutOff(top: string, abs: string, size: number, sha: string): boolean {
  if (size === 0) return true;
  try {
    if (size >= git.blobSize(top, sha)) return false;
    const whole = git.readBlob(top, sha);
    return !!whole && whole.subarray(0, size).equals(readFileSync(abs));
  } catch { rethrowBroken(); return false; }
}
