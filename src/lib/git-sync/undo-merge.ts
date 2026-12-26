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
 *  5. {@link finishUndo}: what a person wrote, without the team's change git had joined into it, goes back over
 *     my own version. Where the two cannot be told apart, the whole text, held against the team's of then.
 *
 * Cut before 3, the merge is open as it was. Cut after it, the next sync goes on from the plan, but only where
 * nothing was touched in between: every file as the plan knows it, and HEAD. Else nothing more is put back or
 * taken away ({@link leaveUndo}): each file of that merge that is not my own version is a question, and one
 * note says so.
 */

import { existsSync, readFileSync, rmSync, statSync, unlinkSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { hasConflictMarkers, keepBothMarkedSides, mergeTexts, validMarkdown } from './auto-merge.js';
import { GitSyncError } from './git-errors.js';
import * as git from './git.js';
import { blockerOf, contained, diskEntry, diskShas, entryContent, holdUnproven, indexLines, keepAside, keepBytes, keptFile, onDisk, putFile, sameOnDisk, treeEntries, withTempIndex, writeJsonAtomic } from './held-files.js';
import { filesIn, isCutOff, list, unmerged } from './side-merge.js';
import { ensureSyncStateDir, logSync, rethrowBroken, runGit, syncStateDir } from './sync-run.js';

/** One text set aside. `back`: the copy that goes back to `path`; null: none. `told`: what is only in `kept/` is named. */
interface Aside { path: string; kept: string; back: string | null; told: boolean; link: boolean; mode: string; at: number; /** It cannot be told from the team's change: held, against this. */ base?: string }
interface Undo { branch: string; head: string; team: string; /** Every file it may touch, with each text this undo knows for it: as it began, mine, what goes back. */ was: Record<string, (string | null)[]>; items: Aside[]; /** All done; this is still to be told. */ note?: string }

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

/**
 * `typed` without what git had joined into it: my version (`mine`) and his edit of the joined text, no more.
 * `sure`: with the team's change joined in again it is `typed`, byte for byte. Where both changed one place it has his.
 */
function onlyWritten(mine: Buffer, joined: Buffer, typed: Buffer): { text: Buffer; sure: boolean } | null {
  const [m, j, t] = [mine, joined, typed].map((b) => git.decodeText(b));
  if (m === null || j === null || t === null) return null;
  const his = mergeTexts(m!, j!, t!, '--theirs');
  return his === null ? null : { text: Buffer.from(his), sure: mergeTexts(j!, m!, his) === t };
}

/** Steps 1 to 4. THROWS when a text cannot be shown to be safe, or git refuses; while MERGE_HEAD is there, nothing was changed. */
export function undoOldMerge(contextRoot: string, top: string, branch: string): void {
  const [head, open, last] = [git.revParse(top, 'HEAD'), git.mergeHeadSha(top), readUndo(contextRoot)];
  const before = open || last?.note ? null : last, team = open ?? before?.team;
  if (!head || !team) throw new GitSyncError('git does not name the two sides of the open merge');
  if (last && !last.note && (last.head !== head || last.team !== team)) throw new GitSyncError(`an earlier one on ${last.branch} is not finished yet`);
  const items = before?.items ?? [], was = before?.was ?? {};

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
  if (open) for (const p of new Set([...names, ...there])) was[p] = [shas.get(p) ?? null, mine.get(p)?.sha ?? null];
  // Of a cut run every text is in the plan already.
  if (open) for (const p of there) {
    const [e, sha] = [diskEntry(join(top, p)), shas.get(p)];
    if ((e.kind !== 'file' && e.kind !== 'link') || !sha) throw new GitSyncError(`${p} is a git folder of its own, or changes right now`);
    if ([mine.get(p), theirs.get(p)].some((x) => x?.sha === sha && x.mode === (e.kind === 'link' ? '120000' : e.mode))) continue;
    const bytes = e.kind === 'link' ? Buffer.from(e.target) : readFileSync(join(top, p));
    const kept = aside(p, 'undone', bytes);
    const text = bytes.toString('utf-8');
    const gits = joined.get(p)?.sha === sha || [...(stages.get(p)?.values() ?? [])].some((x) => x.sha === sha);
    const marked = e.kind === 'file' && hasConflictMarkers(text);
    const typed = marked && unnamed(text) !== unnamed(git.readBlob(top, `${made}:${p}`)?.toString('utf-8') ?? '');
    const both = typed && /\.md$/i.test(p) ? keepBothMarkedSides(text) : '';
    // A file I had moved: the team has no such name to hold it against, so there his places alone go back, and it is said.
    const alone = !theirs.get(p);
    const [my, git1] = [mine.get(p), joined.get(p) ?? theirs.get(p)];
    const his = !marked && !gits && e.kind === 'file' && my && git1 ? onlyWritten(entryContent(top, p, my).bytes, entryContent(top, p, git1).bytes, bytes) : null;
    const back = marked ? (both && validMarkdown(both) ? aside(p, 'undone-both', Buffer.from(both)) : null) : gits ? null : his && (his.sure || alone) ? aside(p, 'undone-mine', his.text) : kept;
    if (back) was[p]!.push(runGit(top, ['hash-object', '--stdin', ...(e.kind === 'link' ? [] : ['--path', p])], { stdin: readFileSync(keptFile(contextRoot, back)!) }).trim());
    items.push({ path: p, kept, back, told: (typed && !back) || (!!his && !his.sure && alone), link: e.kind === 'link', mode: e.kind === 'link' ? '120000' : e.mode, at: e.mtimeMs, ...(back === kept && !alone ? { base: theirs.get(p)!.sha } : {}) });
  }
  // Staged by hand, and another text on the disk since: git would forget it.
  if (open) for (const [p, e] of staged) {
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
    writeJsonAtomic(undoPath(contextRoot), { branch, head, team, was, items } satisfies Undo);
    rmSync(mergeHead(top), { force: true });
    back();
  });
  // One file under two spellings goes with the one git takes away.
  for (const p of names) if (mine.get(p) && onDisk(top, p).kind === 'none') putFile(top, p, entryContent(top, p, mine.get(p)!));
  runGit(top, ['reset', '-q', '--mixed', head]);
  logSync(contextRoot, `old merge: undone, ${items.length} text${items.length === 1 ? '' : 's'} set aside`);
}

/** Did somebody go on by hand from a half-way undo? Then both versions of each file are kept and sleep is asked. The note; null: nobody did. */
function leaveUndo(contextRoot: string, top: string, branch: string, undo: Undo): string | null {
  const paths = Object.keys(undo.was), here = git.revParse(top, 'HEAD') === undo.head;
  // The newest the team is known to have: a pull by hand may have brought it into my history already.
  const team = git.revParse(top, `refs/remotes/origin/${branch}`) ?? undo.team;
  const [mine, then] = [undo.head, undo.team].map((rev) => treeEntries(top, rev, paths)) as [ReturnType<typeof treeEntries>, ReturnType<typeof treeEntries>];
  if (here && [...diskShas(top, paths)].every(([p, sha]) => sha === null || undo.was[p]!.includes(sha) || (mine.get(p) && isCutOff(top, join(top, p), statSync(join(top, p)).size, mine.get(p)!.sha)))) return null;
  // What git had not written back yet: gone from the disk, it would read as my delete.
  if (here) {
    for (const p of paths) if (mine.get(p) && onDisk(top, p).kind === 'none') putFile(top, p, entryContent(top, p, mine.get(p)!));
    runGit(top, ['reset', '-q', '--mixed', undo.head]);
  }
  const look: string[] = [];
  for (const [p, sha] of diskShas(top, paths)) {
    const [my, t] = [mine.get(p)?.sha ?? null, then.get(p)?.sha ?? null];
    if (sha === my || (my === null && t === null)) continue;
    look.push(p);
    // The team has no such name to hold a file against that I had moved: it is only named.
    if (t !== null || sha === null) holdUnproven(contextRoot, top, branch, team, [{ path: p, reason: 'both-changed', baseSha: sha === t ? t : null }]);
  }
  return `A team merge an older version left open was taken back only half way, and files or commits changed since, so it was left as it is. To look at: ${look.join(', ') || 'nothing'}. The texts of that merge are kept in _dream_context/state/.brain-merge: ${undo.items.map((i) => i.kept).join(', ') || 'none'}.`;
}

/**
 * Step 5, once no merge is open; `cut`: a run before this one left the plan. Returns what is to be told ('' for
 * nothing); null: there was nothing to finish on this branch. THROWS as {@link undoOldMerge} does.
 */
export function finishUndo(contextRoot: string, top: string, branch: string, cut: boolean): string | null {
  let undo = readUndo(contextRoot);
  if (!undo || undo.branch !== branch || undo.note) return undo?.branch === branch ? undo.note! : null;
  let note = cut ? leaveUndo(contextRoot, top, branch, undo) : null;
  if (note === null) {
    if (cut) { undoOldMerge(contextRoot, top, branch); undo = readUndo(contextRoot)!; }
    const mine = treeEntries(top, undo.head, undo.items.map((i) => i.path));
    const left: string[] = [];
    for (const i of undo.items) {
      if (i.told) left.push(`${i.path} (${i.kept})`);
      if (!i.back) continue;
      const bytes = readFileSync(keptFile(contextRoot, i.back)!);
      // Only where nothing is, or my own version: anything else was written this very moment.
      const free = contained(top, i.path) && (onDisk(top, i.path).kind === 'none' || diskShas(top, [i.path]).get(i.path) === (mine.get(i.path)?.sha ?? ''));
      if (free) {
        putFile(top, i.path, { bytes, link: i.link ? bytes.toString() : null, mode: i.mode });
        if (!i.link) utimesSync(join(top, i.path), i.at / 1000, i.at / 1000);
      } else if (!cut) left.push(`${i.path} (${i.back})`);
      if (i.base) holdUnproven(contextRoot, top, branch, undo.team, [{ path: i.path, reason: 'both-changed', baseSha: i.base }]);
    }
    note = left.length ? `An unfinished team merge was taken back and made again. Written into it and kept beside it, in _dream_context/state/.brain-merge: ${left.join(', ')}.` : '';
  }
  if (note) { logSync(contextRoot, `old merge: ${note}`); writeJsonAtomic(undoPath(contextRoot), { ...undo, note } satisfies Undo); } else undoTold(contextRoot);
  return note;
}

/** The note was in a sync's answer: until then every sync says it, also after a kill. */
export function undoTold(contextRoot: string): void { unlinkSync(undoPath(contextRoot)); }
