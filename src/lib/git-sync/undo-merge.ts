/**
 * A merge an OLDER version left open in the project folder is taken back, and the sync makes it again in
 * the side folder like any other (owner, 2026-12-25: never mended in place).
 *
 *  1. Whatever stands where that merge or the undo writes, and is in neither side's commit, is copied to
 *     `kept/` and read back. When that cannot be shown nothing is undone, and the sync says so.
 *  2. git says whether it can put the files back as they were before the merge (it compares each with
 *     what was just copied and refuses one that changed since). Up to here nothing is changed.
 *  3. The plan ({@link Undo}) is written whole and the merge ends: MERGE_HEAD goes BEFORE any file does.
 *     A commit somebody makes from a half-way state then has one parent, and the next merge brings
 *     whatever of the team's it lacks; with MERGE_HEAD it would say the team's text was taken out.
 *  4. The files go back, then the index.
 *  5. {@link finishUndo}: what a person wrote goes back over my own version, as an edit like any other.
 *  6. {@link holdTakenBack}: such a text still has the team's change of that merge in it, and no commit here
 *     says whose it is. When the team changed that file again since, it is held, with the team's text of
 *     then as the base. A text that does not carry that change (written after the undo) is merged as any other.
 *
 * Cut after 3, the next sync does 1, 2, 4 and 5 from the plan; cut before, the merge is open as it was.
 */

import { existsSync, readFileSync, rmSync, statSync, unlinkSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { holdsSecret } from '../agents/agent-sync.js';
import { hasConflictMarkers, keepBothMarkedSides, validMarkdown } from './auto-merge.js';
import { GitSyncError } from './git-errors.js';
import * as git from './git.js';
import { blockerOf, comparer, contained, diskEntry, diskShas, entryContent, holdUnproven, indexLines, keepAside, keepBytes, keptFile, onDisk, putFile, sameOnDisk, treeEntries, withTempIndex, writeJsonAtomic } from './held-files.js';
import { isDerivedPath } from './semantic-merge.js';
import { filesIn, isCutOff, list, unmerged } from './side-merge.js';
import { ensureSyncStateDir, logSync, rethrowBroken, runGit, syncStateDir } from './sync-run.js';

/** One text set aside. `back`: the copy that goes back to `path`; null: it stays in `kept/`, and is named when `told`. */
interface Aside { path: string; kept: string; back: string | null; told: boolean; link: boolean; mode: string; at: number; /** Written while that merge was open. */ old: boolean }
interface Undo { branch: string; head: string; team: string; items: Aside[]; /** Steps 1 to 5 are over: which of those texts went back, by path. */ done?: Record<string, string> }

const undoPath = (contextRoot: string): string => join(syncStateDir(contextRoot), 'undo.json');

function readUndo(contextRoot: string): Undo | null {
  const file = undoPath(contextRoot);
  if (!existsSync(file)) return null;
  try { return JSON.parse(readFileSync(file, 'utf-8')) as Undo; } catch {
    // It is written whole or not at all, so this one is not ours; every copy it named is in `kept/`.
    keepAside(contextRoot, file, 'undo.json', 'unreadable');
    logSync(contextRoot, 'old merge: its record could not be read; set aside');
    return null;
  }
}

const mergeHead = (top: string): string => join(runGit(top, ['rev-parse', '--absolute-git-dir']).trim(), 'MERGE_HEAD');

/** Did an older version's sync open this merge? It wrote its report right after the merge, and never while another was open. */
export function openedBySync(gitCwd: string, startedAt: unknown): boolean {
  try {
    const at = statSync(mergeHead(gitCwd)).mtimeMs;
    return typeof startedAt === 'number' && at <= startedAt + 1000;
  } catch { rethrowBroken(); return false; }
}

/** git's own marks name the sides by whatever the merge was called with. */
const unnamed = (text: string): string => text.replace(/^([<|>]{7,}) .*$/gm, '$1');

/** Steps 1 to 4. THROWS when a text cannot be shown to be safe, or git refuses; while MERGE_HEAD is there, nothing was changed. */
export function undoOldMerge(contextRoot: string, top: string, branch: string): void {
  const [head, open, last] = [git.revParse(top, 'HEAD'), git.mergeHeadSha(top), readUndo(contextRoot)];
  const before = last?.done ? null : last;
  const team = open ?? before?.team;
  if (!head || !team) throw new GitSyncError('git does not name the two sides of the open merge');
  if (before && (before.head !== head || before.team !== team)) throw new GitSyncError(`an earlier one on ${before.branch} is not finished yet`);
  const earlier = open ? [] : before?.items ?? [];
  const items: Aside[] = [];

  // What git makes of the two sides (null: a git too old to say; then every joined text counts as somebody's).
  let made: string | null = null;
  try { made = runGit(top, ['merge-tree', '--write-tree', head, team], { okUpTo: 1 }).split('\n')[0]!; } catch { rethrowBroken(); }
  const stages = unmerged(top);
  const touched = [...new Set([...list(runGit(top, ['diff', '--cached', '--name-only', '-z', '--no-renames', head])), ...stages.keys()])];
  const [mine, theirs, joined] = [head, team, made].map((rev) => (rev ? treeEntries(top, rev, touched) : new Map())) as [ReturnType<typeof treeEntries>, ReturnType<typeof treeEntries>, ReturnType<typeof treeEntries>];
  const staged = new Map(list(runGit(top, ['ls-files', '-s', '-z'])).map((l) => /^(\d+) (\w+) 0\t([\s\S]+)$/.exec(l)).filter((m) => m !== null).map((m) => [m[3]!, { mode: m[1]!, sha: m[2]! }]));
  // A name the merge has nothing to do with stays on the disk as it is; so does a submodule's folder, unless a file of mine stood there.
  const names = touched.filter((p) => !(mine.get(p) ? [mine] : [theirs, staged]).some((m) => m.get(p)?.mode === '160000')
    && (!made || stages.has(p) || joined.get(p)?.sha !== mine.get(p)?.sha));

  // Every file and link that stands at one of these names, or where one of mine has to go.
  const there = new Set<string>();
  for (const p of names) {
    const at = blockerOf(top, p);
    const kind = diskEntry(join(top, at)).kind;
    if (kind === 'none' || (at !== p && !mine.get(p))) continue;
    if (kind !== 'other') there.add(at); else if (mine.get(p)) for (const f of filesIn(top, p)) there.add(f);
  }
  // Two spellings of one file on this disk: it stands under mine.
  for (const p of there) if (!mine.get(p) && [...there].some((q) => q !== p && mine.get(q) && sameOnDisk(top, p, q))) there.delete(p);

  const aside = (p: string, label: string, bytes: Buffer): string => {
    const rel = keepBytes(contextRoot, p, label, bytes);
    if (!readFileSync(keptFile(contextRoot, rel)!).equals(bytes)) throw new GitSyncError(`the copy of ${p} is not the file`);
    return rel;
  };
  const shas = diskShas(top, [...there]);
  for (const p of there) {
    const e = diskEntry(join(top, p));
    const sha = shas.get(p);
    if ((e.kind !== 'file' && e.kind !== 'link') || !sha) throw new GitSyncError(`${p} is a git folder of its own, or changes right now`);
    if ([mine.get(p), theirs.get(p)].some((x) => x?.sha === sha && x.mode === (e.kind === 'link' ? '120000' : e.mode))) continue;
    // Cut while git wrote my version there.
    if (!open && e.kind === 'file' && mine.get(p) && isCutOff(top, join(top, p), e.size, mine.get(p)!.sha)) continue;
    const bytes = e.kind === 'link' ? Buffer.from(e.target) : readFileSync(join(top, p));
    if (earlier.some((i) => i.path === p && readFileSync(keptFile(contextRoot, i.kept)!).equals(bytes))) continue;
    const kept = aside(p, 'undone', bytes);
    const text = bytes.toString('utf-8');
    const gits = joined.get(p)?.sha === sha || [...(stages.get(p)?.values() ?? [])].some((x) => x.sha === sha);
    const marked = e.kind === 'file' && hasConflictMarkers(text);
    const typed = marked && unnamed(text) !== unnamed(git.readBlob(top, `${made}:${p}`)?.toString('utf-8') ?? '');
    const both = typed && /\.md$/i.test(p) ? keepBothMarkedSides(text) : '';
    const back = marked ? (both && validMarkdown(both) ? aside(p, 'undone-both', Buffer.from(both)) : null) : gits ? null : kept;
    items.push({ path: p, kept, back, told: typed && !back, link: e.kind === 'link', mode: e.kind === 'link' ? '120000' : e.mode, at: e.mtimeMs, old: !!open });
  }
  // Staged by hand, and another text on the disk since: git would forget it.
  for (const [p, e] of staged) {
    if (e.mode === '160000' || !touched.includes(p) || [mine, theirs, joined].some((m) => m.get(p)?.sha === e.sha) || shas.get(p) === e.sha || diskShas(top, [p]).get(p) === e.sha) continue;
    aside(p, 'staged', git.readBlob(top, e.sha) ?? Buffer.alloc(0));
  }

  withTempIndex(top, head, (env) => {
    git.updateIndexInfo(top, indexLines(new Map(names.filter((p) => !there.has(p)).map((p) => [p, null])), head.length), env);
    if (there.size) runGit(top, ['update-index', '--add', '--replace', '-z', '--stdin'], { env, stdin: [...there].map((p) => `${p}\0`).join('') });
    const now = runGit(top, ['write-tree'], { env }).trim();
    for (const [p, e] of treeEntries(top, now, [...there])) if (e?.sha !== shas.get(p)) throw new GitSyncError(`${p} was edited just now`);
    const back = (...dry: string[]): string => runGit(top, ['-c', 'submodule.recurse=false', 'read-tree', ...dry, '-m', '-u', now, head], { env });
    back('-n');
    ensureSyncStateDir(contextRoot);
    writeJsonAtomic(undoPath(contextRoot), { branch, head, team, items: [...items, ...earlier] } satisfies Undo);
    rmSync(mergeHead(top), { force: true });
    back();
  });
  // One file under two spellings goes with the one git takes away.
  for (const p of names) if (mine.get(p) && onDisk(top, p).kind === 'none') putFile(top, p, entryContent(top, p, mine.get(p)!));
  runGit(top, ['reset', '-q', '--mixed', head]);
  logSync(contextRoot, `old merge: undone, ${items.length} text${items.length === 1 ? '' : 's'} set aside`);
}

/**
 * Step 5, once no merge is open; `cut`: a run before this one left the plan. Returns the texts that are only in
 * `kept/` now; null: there was nothing to finish on this branch. THROWS as {@link undoOldMerge} does.
 */
export function finishUndo(contextRoot: string, top: string, branch: string, cut: boolean): string[] | null {
  let undo = readUndo(contextRoot);
  if (!undo || undo.done || undo.branch !== branch) return null;
  // With a commit made since (by hand, a pull) the files are as somebody wants them: each text goes back or is named.
  if (cut && git.revParse(top, 'HEAD') === undo.head) { undoOldMerge(contextRoot, top, branch); undo = readUndo(contextRoot)!; }
  const was = treeEntries(top, undo.head, undo.items.map((i) => i.path));
  const left: string[] = [];
  const back: Record<string, string> = {};
  for (const i of undo.items) {
    if (!i.back) { if (i.told) left.push(`${i.path} (${i.kept})`); continue; }
    const copy = keptFile(contextRoot, i.back);
    if (!copy || !existsSync(copy)) { left.push(`${i.path} (its copy ${i.back} is gone)`); continue; }
    const bytes = readFileSync(copy);
    const now = onDisk(top, i.path);
    const same = now.kind === 'link' ? i.link && now.target === bytes.toString() : now.kind === 'file' && !i.link && readFileSync(join(top, i.path)).equals(bytes);
    // Only where nothing is, or my own version: anything else was written since.
    const free = contained(top, i.path) && (now.kind === 'none' || diskShas(top, [i.path]).get(i.path) === (was.get(i.path)?.sha ?? ''));
    if (!same && !free) { left.push(`${i.path} (${i.back})`); continue; }
    if (!same) putFile(top, i.path, { bytes, link: i.link ? bytes.toString() : null, mode: i.mode });
    if (i.old && !i.link && !holdsSecret(join(top, i.path), i.path)) back[i.path] = runGit(top, ['hash-object', '-w', '--', i.path], { file: i.path }).trim();
    if (!same && !i.link) utimesSync(join(top, i.path), i.at / 1000, i.at / 1000);
  }
  for (const l of left) logSync(contextRoot, `old merge: kept, not put back: ${l}`);
  writeJsonAtomic(undoPath(contextRoot), { ...undo, items: [], done: back } satisfies Undo);
  return left;
}

/** Step 6, before each merge until one of them brought the team's commit in. True: a file is held. */
export function holdTakenBack(contextRoot: string, top: string, branch: string, team: string): boolean {
  const undo = readUndo(contextRoot);
  if (!undo?.done || undo.branch !== branch) return false;
  if ([undo.team, team].some((c) => git.isAncestor(top, c, 'HEAD'))) { unlinkSync(undoPath(contextRoot)); return false; }
  const theirs = list(runGit(top, ['diff', '--name-only', '-z', '--no-renames', `${undo.head}...${undo.team}`]));
  const [was, then, now] = [undo.head, undo.team, team].map((rev) => treeEntries(top, rev, theirs)) as [ReturnType<typeof treeEntries>, ReturnType<typeof treeEntries>, ReturnType<typeof treeEntries>];
  const mine = diskShas(top, theirs);
  const base = git.mergeBase(top, undo.head, undo.team);
  const from = base ? treeEntries(top, base, theirs) : new Map();
  const { inIt } = comparer(top);
  const news = theirs.filter((p) => {
    const [w, t, n, b] = [was, then, now, from].map((m) => m.get(p)?.sha ?? null) as [string | null, string | null, string | null, string | null];
    const x = mine.get(p) ?? null;
    if (x === w || x === n || n === t || isDerivedPath(top, p)) return false;
    return (undo.done![p] !== undefined && inIt(w, undo.done![p]!, x)) || (w !== t && !inIt(b, t, w) && inIt(b, t, x));
  });
  holdUnproven(contextRoot, top, branch, team, news.map((path) => ({ path, reason: 'both-changed', baseSha: then.get(path)?.sha ?? null })));
  return news.length > 0;
}
