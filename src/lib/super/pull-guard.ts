/**
 * Super Agent records never come in from the team (security review, 0.40.2). Main's record
 * (`state/.super-agent.json`) and every member Super's record, read marks and handoff
 * (`state/.super/`) are this Mac's alone and kept out of git by `.gitignore` only. A teammate who
 * force-adds one could hand a member Super a pending job that starts it with nobody pressing
 * anything, so a pull carrying any of them stops, the way incoming app data does.
 *
 * Names are enough, content is never read. The same names leave the index in every sync's staging
 * pass ({@link superStagePass}) and on `dreamcontext update` (migration 0.40.2).
 *
 * What this Mac's SESSIONS said goes the same way (2026-11-07: the owner's Super agenda on a
 * teammate's computer). `state/.sleep.json` keeps every session's last reply and the bookmarks
 * caught from it, and a Super turn ends on what waits on the owner ("the plan waits for your
 * yes"), so it carries the agenda's Waiting on you in the agent's own words. An install from
 * before its ignore line committed it, `.gitignore` never untracks a tracked file, and every sync
 * pushed it on. The same holds for the sleep history, session titles and digests, the handoff
 * log, the tool handoff's conversation text and peer mail (letters between THIS Mac's projects).
 * They are {@link SESSION_LOCAL_PATHSPECS}: dropped from every sync commit and every merge
 * (`git-sync/side-merge.ts`), and untracked on update.
 */

import { brainPrefix } from '../agents/agent-sync.js';
import * as git from '../git-sync/git.js';
import { commitTree } from '../git-sync/held-files.js';
import { runGit } from '../git-sync/sync-run.js';
import { setAsideForeignRecords } from './record-binding.js';
import { setAsideForeignSleepLines } from './sleep-foreign.js';

/** A repo-relative path that is the brain's sleep state (any case). */
export function isSleepStatePath(p: string): boolean {
  return /(^|\/)state\/\.sleep\.json$/i.test(p);
}

/** Incoming non-deletion entries of Super records in `HEAD...remoteRef`, or null when git cannot answer. */
export function incomingSuperRecords(gitCwd: string, contextRoot: string, remoteRef: string): string[] | null {
  const prefix = brainPrefix(gitCwd, contextRoot);
  if (prefix === null) return [];
  try {
    const top = git.topLevel(gitCwd);
    if (!top) return null;
    const specs = [`:(icase)${prefix}state/.super-agent.json`, `:(icase)${prefix}state/.super`];
    return git.rawEntries(top, `HEAD...${remoteRef}`, specs).filter((e) => e.newMode !== '000000').map((e) => e.path);
  } catch {
    return null;
  }
}

/** {@link SESSION_LOCAL_PATHSPECS} under the brain prefix, case-insensitive. */
export function sessionPathspecs(prefix: string): string[] {
  return SESSION_LOCAL_PATHSPECS.map((p) => `:(icase)${prefix}${p}`);
}

/**
 * A commit this push would send that ADDS or CHANGES a Super or session file (against its first
 * parent; a removal passes), or null. The stage pass cleans a sync's own commit only; a commit
 * made outside the sync (`git add -A && git commit`, the sleep hint's commit) while a teammate's
 * `!` line had un-ignored one would otherwise leave with it. THROWS when git cannot answer: the
 * caller holds the push.
 */
export function machineLocalInPushRange(gitCwd: string, contextRoot: string, remoteRef: string | null): string | null {
  const at = superPathspecs(gitCwd, contextRoot);
  if (!at) return null;
  const ref = remoteRef && git.revParse(gitCwd, remoteRef) ? remoteRef : null;
  if (!ref) {
    // No remote-tracking ref (a first push to an empty remote): every commit ever made would be
    // "to push", and an old install's history would hold the push for good (edge-case review r2).
    // That history is the owner's to clean (taking it out rewrites it); the tip sent is checked.
    return git.treePathsMatching(at.top, 'HEAD', at.specs).length > 0 ? (git.revParse(gitCwd, 'HEAD') ?? 'HEAD') : null;
  }
  for (const c of git.commitsToPush(gitCwd, ref)) {
    if (git.commitEntries(at.top, c, at.specs).some((e) => e.newMode !== '000000')) return c;
  }
  return null;
}

/**
 * Take the Super and session files out of the commits a push would send (edge-case review r2: an
 * old install's checkpoint commits, never pushed, would otherwise hold every sync). The commits
 * on top of `remoteRef` become ONE commit with the same tree minus those files; the files stay on
 * disk. Only when `remoteRef` exists and is an ancestor of HEAD (after the merge, as a push needs
 * anyway), and only when those commits touch nothing but the brain folder and the top
 * `.gitignore` (a brain sync's own commits): a project's code commits are never squashed, the push
 * waits for the owner instead. Returns true when it rewrote. THROWS when git fails midway (HEAD then sits on
 * `remoteRef` with every change staged, and the next sync commits them through the stage pass).
 */
export function dropMachineLocalFromPushRange(gitCwd: string, contextRoot: string, remoteRef: string | null, author?: { name: string; email: string }): boolean {
  const at = superPathspecs(gitCwd, contextRoot);
  if (!at || !remoteRef || !git.revParse(gitCwd, remoteRef)) return false;
  if (!git.isAncestor(at.top, remoteRef, 'HEAD') || git.hasMergeHead(at.top)) return false;
  if (!onlyBrainInRange(at.top, brainPrefix(gitCwd, contextRoot) ?? '', remoteRef, 'HEAD')) return false;
  git.softReset(at.top, remoteRef);
  git.removeFromIndexForce(at.top, at.specs);
  git.commit(at.top, "chore(brain): sync (this Mac's session files taken out)", author);
  return true;
}

/** Do the commits of `tip` on top of `remoteRef`, taken together, change nothing but the brain folder and the top `.gitignore`? */
function onlyBrainInRange(top: string, prefix: string, remoteRef: string, tip: string): boolean {
  return git.rawEntries(top, `${remoteRef}..${tip}`).every((e) => e.path.startsWith(prefix) || e.path === '.gitignore');
}

/**
 * A secret sits only in an EARLIER version inside the commits not yet pushed: they become ONE
 * commit with the very same files, so the version with the secret is in nothing that is sent. By
 * the same rule as {@link dropMachineLocalFromPushRange}: only while the project's code is, in the
 * end, exactly the team's (code somebody still has to send is never squashed). The folder and the
 * index are not touched. `head`: the commit whose range was read; a commit made since is never
 * taken in. True: joined, or the branch moved meanwhile, so every gate looks again. False: these
 * commits are not ours to join. THROWS when git fails (the branch then stays).
 */
export function joinPushRange(gitCwd: string, contextRoot: string, remoteRef: string | null, head: string, author?: { name: string; email: string }): boolean {
  const top = git.topLevel(gitCwd);
  const team = top && remoteRef ? git.revParse(top, remoteRef) : null;
  const branch = top ? git.currentBranch(top) : null;
  if (!top || !team || !branch || !git.isAncestor(top, team, head) || git.hasMergeHead(top)) return false;
  if (!onlyBrainInRange(top, brainPrefix(gitCwd, contextRoot) ?? '', team, head)) return false;
  if (git.revParse(top, 'HEAD') !== head) return true;
  const same = git.revParse(top, `${head}^{tree}`) === git.revParse(top, `${team}^{tree}`);
  const next = same ? team : commitTree(top, `${head}^{tree}`, [team], 'chore(brain): sync (an earlier version with a secret in it left out)', author);
  runGit(top, ['update-ref', '-m', 'dreamcontext: a secret left out of what is sent', `refs/heads/${branch}`, next, head]);
  return true;
}

export const SESSION_FILES_HELD_NOTE = "Brain sync: the push waits. A commit not yet pushed carries this Mac's Super Agent or session files (sleep state, session history, peer mail), which never sync. Take them out of that commit (for example `git reset --soft @{u}`, then sync again) and the push goes on its own.";

export const SUPER_RECORD_PULL_NOTE = "Skipped the pull: the team's update carries a Super Agent record under _dream_context/state/ (.super-agent.json or .super/). Those stay on each Mac and never sync; ask whoever pushed it to remove it.";

/** The machine-local Super and session files, brain-relative (git pathspecs). */
export const SUPER_LOCAL_PATHSPECS = [
  'state/.super-agent.json',
  'state/.super-agent.json.*',
  'state/.super',
  'state/.agent-sessions.json',
  'state/.agent-sessions.*',
] as const;

/**
 * What this Mac's sessions said and did, brain-relative (git pathspecs; the 2026-11-07 leak, see
 * the header). Every one is in the brain `.gitignore` too (`BRAIN_LOCAL_GITIGNORE_ENTRIES`); this
 * list is what leaves the INDEX, for the brain that committed one before its line existed.
 */
export const SESSION_LOCAL_PATHSPECS = [
  'state/.sleep.json',
  // Another Mac's lines set aside from it (`sleep-foreign.ts`) and its atomic-write temp files.
  'state/.sleep.json.*',
  'state/.sleep-history.json',
  'state/.sleep-runs.jsonl',
  'state/.handoff-log.jsonl',
  'state/.session-titles.json',
  'state/.session-digests',
  'state/.agent-session-map',
  'state/.active-task',
  'state/.tool-handoff',
  'state/.run-sessions',
  'state/.peer-mail',
  // The retired Sleepy chat's messages: nothing writes it now, an old brain still tracks it.
  'state/.sleepy-chat.json',
] as const;

/** The sync's own lock, log and kept originals on this Mac (`git-sync/sync-run.ts`). */
export const SYNC_LOCAL_PATHSPECS = ['state/.brain-merge'] as const;

/** Every machine-local file that never rides a sync commit: the Super's, the sessions', the sync's own. */
export const MACHINE_LOCAL_PATHSPECS: readonly string[] = [...SUPER_LOCAL_PATHSPECS, ...SESSION_LOCAL_PATHSPECS, ...SYNC_LOCAL_PATHSPECS];

/** {@link MACHINE_LOCAL_PATHSPECS} rooted at the repo's top folder, with the top; null outside a repo. */
export function superPathspecs(gitCwd: string, contextRoot: string): { top: string; specs: string[] } | null {
  const prefix = brainPrefix(gitCwd, contextRoot);
  if (prefix === null) return null;
  const top = git.topLevel(gitCwd);
  if (!top) return null;
  // Case-insensitive (security review, 2026-11-07): on a Mac a tracked `.Sleep.json` IS this
  // Mac's `.sleep.json`, and a case-sensitive spec would leave it in every sync commit.
  return { top, specs: MACHINE_LOCAL_PATHSPECS.map((p) => `:(icase)${prefix}${p}`) };
}

/**
 * The sync's staging pass: whatever `.gitignore` says (a teammate's `!state/.super-agent.json`
 * pulled in beats every ignore line of ours, and a file an old install committed stays tracked
 * whatever it says), a Super or session file never stays in the index of a sync commit. Index
 * only (`--cached -f`); the file stays on disk. Returns the paths dropped. Best effort: the push
 * gate ({@link machineLocalInPushRange}) still holds a commit that carries one.
 */
export function superStagePass(gitCwd: string, contextRoot: string): string[] {
  const at = superPathspecs(gitCwd, contextRoot);
  if (!at) return [];
  try {
    const staged = git.indexPaths(at.top, at.specs);
    if (!staged.length) return [];
    // While HEAD still holds a pulled record's bytes: once this commit drops it, nothing would
    // tell a planted copy from this Mac's own (record-binding.ts).
    setAsideForeignRecords(contextRoot);
    // A tracked sleep state holds every Mac's lines that synced into it: this Mac keeps its own.
    if (staged.some(isSleepStatePath)) setAsideForeignSleepLines(contextRoot);
    git.removeFromIndexForce(at.top, at.specs);
    return staged;
  } catch {
    // Could not list them: drop them unlisted, a planted record set aside first as above.
    setAsideForeignRecords(contextRoot);
    try { git.removeFromIndexForce(at.top, at.specs); } catch { /* git cannot answer at all */ }
    return [];
  }
}
