import { promises as fsp } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { git, homeContains } from './worktrees.js';

/**
 * Old branches go too (owner, 2026-12-20, the disk full a third time: "tüm geçmiş worktree'ler
 * branch'ler ve türevleri temizlenir"). Nothing is lost on the way:
 *
 *  - a branch whose work is home (dev, beta, the default branch, a remote branch, or the installed
 *    build's commit) is deleted: its commits live on there;
 *  - a branch with commits nowhere else, untouched for {@link UNMERGED_IDLE_MS}, is first written
 *    to a small git bundle under `~/.dreamcontext/backups/branches/` (only the commits home lacks),
 *    then deleted; `git fetch <bundle> <branch>:<branch>` brings it back;
 *  - NEVER deleted: a branch any worktree has checked out (a dirty tree's too), a branch a child
 *    that is not ended (or has an open question) names, a home branch itself, a branch touched in
 *    the last {@link FRESH_MS}, and any branch when git cannot say.
 *
 * Bundles older than {@link BUNDLE_KEEP_MS} are removed with the round.
 */

const DAY = 86_400_000;
/** An unmerged branch idle this long goes (after its bundle). */
export const UNMERGED_IDLE_MS = 7 * DAY;
/** A branch whose ref moved this recently is never touched (one being set up right now). */
export const FRESH_MS = DAY;
/** Branch bundles are kept this long. */
export const BUNDLE_KEEP_MS = 90 * DAY;

/** Branch names that are never deleted, whatever they hold. */
export const PROTECTED_BRANCHES = new Set(['main', 'master', 'dev', 'develop', 'beta', 'stable', 'release', 'production', 'prod', 'gh-pages']);

export function branchBackupDir(home: string = homedir()): string {
  return join(home, '.dreamcontext', 'backups', 'branches');
}

export interface BranchFacts {
  name: string;
  sha: string;
  /** Newest of the tip's commit time and the ref's own last move (epoch ms). */
  lastActive: number;
  /** The tip is home (D9) or in the installed build. null: git could not say. */
  home: boolean | null;
}

export type BranchVerdict =
  | { action: 'delete'; why: string }
  | { action: 'backup-delete'; why: string }
  | { action: 'keep'; why: string };

export interface BranchGuards {
  /** Branches some worktree has checked out (any repo state, dirty or not). */
  checkedOut: ReadonlySet<string>;
  /** Branch → why a live or waiting child still needs it. */
  held: ReadonlyMap<string, string>;
}

/** One branch's verdict. Pure. */
export function classifyBranch(b: BranchFacts, g: BranchGuards, now: number): BranchVerdict {
  if (PROTECTED_BRANCHES.has(b.name)) return { action: 'keep', why: 'a home branch' };
  if (g.checkedOut.has(b.name)) return { action: 'keep', why: 'a worktree has it checked out' };
  const held = g.held.get(b.name);
  if (held) return { action: 'keep', why: held };
  const idle = now - b.lastActive;
  if (idle < FRESH_MS) return { action: 'keep', why: 'touched in the last day' };
  if (b.home === null) return { action: 'keep', why: 'git could not say where its commits are' };
  if (b.home) return { action: 'delete', why: 'its work is home' };
  if (idle >= UNMERGED_IDLE_MS) return { action: 'backup-delete', why: `idle ${Math.floor(idle / DAY)}d, commits only here: bundled first` };
  return { action: 'keep', why: `unmerged, active ${Math.floor(idle / DAY)}d ago` };
}

/** Branches checked out in any worktree of `repo` (`git worktree list --porcelain`). null: unreadable. */
export async function checkedOutBranches(repo: string): Promise<Set<string> | null> {
  const r = await git(repo, ['worktree', 'list', '--porcelain']);
  if (r.code !== 0) return null;
  const out = new Set<string>();
  for (const l of r.stdout.split('\n')) if (l.startsWith('branch refs/heads/')) out.add(l.slice('branch refs/heads/'.length).trim());
  return out;
}

const mtime = async (p: string): Promise<number> => { try { return (await fsp.stat(p)).mtimeMs; } catch { return 0; } };

/** Every local branch of `repo` with its facts. `installedSha`: the running build's commit. */
export async function readBranches(repo: string, installedSha?: string | null): Promise<BranchFacts[] | null> {
  const r = await git(repo, ['for-each-ref', '--format=%(refname:short)%09%(objectname)%09%(committerdate:unix)', 'refs/heads']);
  if (r.code !== 0) return null;
  const common = await git(repo, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  const absGitDir = common.code === 0 && common.stdout.trim() ? common.stdout.trim() : join(repo, '.git');
  const installed = installedSha && /^[0-9a-f]{40}$/.test(installedSha) && (await git(repo, ['cat-file', '-e', `${installedSha}^{commit}`])).code === 0 ? installedSha : null;
  const out: BranchFacts[] = [];
  for (const line of r.stdout.split('\n')) {
    const [name, sha, when] = line.split('\t');
    if (!name || !sha) continue;
    const refMoved = await mtime(join(absGitDir, 'logs', 'refs', 'heads', name));
    let home = await homeContains(repo, `refs/heads/${name}`).catch(() => null);
    if (home !== true && installed) {
      const anc = await git(repo, ['merge-base', '--is-ancestor', sha, installed]);
      if (anc.code === 0) home = true;
    }
    out.push({ name, sha, lastActive: Math.max(Number(when) * 1000 || 0, refMoved), home });
  }
  return out;
}

export interface BranchPlanRow { repo: string; branch: string; sha: string; action: 'delete' | 'backup-delete'; why: string }
export interface BranchKeptRow { repo: string; branch: string; why: string }

/** What would go in each repo, and what stays. Removes nothing. */
export async function planBranchPrune(o: {
  repos: readonly string[]; held: ReadonlyMap<string, string>; now?: number; installedSha?: string | null;
}): Promise<{ items: BranchPlanRow[]; kept: BranchKeptRow[]; warnings: string[] }> {
  const now = o.now ?? Date.now();
  const items: BranchPlanRow[] = [];
  const kept: BranchKeptRow[] = [];
  const warnings: string[] = [];
  for (const repo of o.repos) {
    const checkedOut = await checkedOutBranches(repo);
    const branches = checkedOut ? await readBranches(repo, o.installedSha) : null;
    if (!checkedOut || !branches) { warnings.push(`${repo}: git could not list its branches, every branch kept`); continue; }
    for (const b of branches) {
      const v = classifyBranch(b, { checkedOut, held: o.held }, now);
      if (v.action === 'keep') kept.push({ repo, branch: b.name, why: v.why });
      else items.push({ repo, branch: b.name, sha: b.sha, action: v.action, why: v.why });
    }
  }
  return { items, kept, warnings };
}

const safeName = (s: string) => s.replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 80);

export interface BranchPruneResult {
  deleted: string[];
  backedUp: Array<{ repo: string; branch: string; file: string }>;
  failed: Array<{ repo: string; branch: string; message: string }>;
  bundlesRemoved: number;
}

/**
 * Carry out a branch plan. Each row is re-checked right before it acts: the branch still points
 * at the planned commit and no worktree has it checked out. A bundle that git did not write (or
 * that does not verify) stops that branch's delete.
 */
export async function applyBranchPrune(plan: { items: readonly BranchPlanRow[] }, o: { home?: string; now?: number } = {}): Promise<BranchPruneResult> {
  const home = o.home ?? homedir();
  const now = o.now ?? Date.now();
  const out: BranchPruneResult = { deleted: [], backedUp: [], failed: [], bundlesRemoved: 0 };
  const stamp = new Date(now).toISOString().slice(0, 10);
  for (const row of plan.items) {
    const fail = (message: string) => { out.failed.push({ repo: row.repo, branch: row.branch, message }); };
    try {
      const tip = await git(row.repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${row.branch}`]);
      if (tip.code !== 0 || tip.stdout.trim() !== row.sha) { fail('moved since the plan'); continue; }
      const co = await checkedOutBranches(row.repo);
      if (!co || co.has(row.branch)) { fail('checked out now'); continue; }
      if (row.action === 'backup-delete') {
        const dir = join(branchBackupDir(home), safeName(basename(row.repo)));
        await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
        const file = join(dir, `${stamp}-${safeName(row.branch)}-${row.sha.slice(0, 10)}.bundle`);
        // Only what home lacks: `^<home>` for each home branch that exists here.
        const excl: string[] = [];
        for (const h of PROTECTED_BRANCHES) {
          if ((await git(row.repo, ['show-ref', '--verify', '--quiet', `refs/heads/${h}`])).code === 0) excl.push(`^refs/heads/${h}`);
        }
        const made = await git(row.repo, ['bundle', 'create', file, `refs/heads/${row.branch}`, ...excl]);
        if (made.code !== 0) { await fsp.rm(file, { force: true }); fail(`bundle: ${made.stderr.trim().slice(0, 200) || `exit ${made.code}`}`); continue; }
        const ok = await git(row.repo, ['bundle', 'verify', '--quiet', file]);
        if (ok.code !== 0) { await fsp.rm(file, { force: true }); fail('bundle did not verify'); continue; }
        await fsp.appendFile(join(branchBackupDir(home), 'index.jsonl'), JSON.stringify({ at: new Date(now).toISOString(), repo: row.repo, branch: row.branch, sha: row.sha, file, restore: `git fetch ${file} ${row.branch}:${row.branch}` }) + '\n');
        out.backedUp.push({ repo: row.repo, branch: row.branch, file });
      }
      // `-D` after the checks above: home holds it, or the bundle does.
      const del = await git(row.repo, ['branch', '-D', '--', row.branch]);
      if (del.code !== 0) { fail(`git branch -D: ${del.stderr.trim().slice(0, 200)}`); continue; }
      out.deleted.push(`${basename(row.repo)}:${row.branch}`);
    } catch (err) {
      fail((err as Error).message);
    }
  }
  out.bundlesRemoved = await pruneOldBundles(home, now);
  return out;
}

/** Bundles past {@link BUNDLE_KEEP_MS} go (their index lines stay, as history). */
export async function pruneOldBundles(home: string = homedir(), now = Date.now()): Promise<number> {
  const root = branchBackupDir(home);
  let n = 0;
  let repos: string[];
  try { repos = await fsp.readdir(root); } catch { return 0; }
  for (const r of repos) {
    const dir = join(root, r);
    let files: string[];
    try { if (!(await fsp.lstat(dir)).isDirectory()) continue; files = await fsp.readdir(dir); } catch { continue; }
    for (const f of files) {
      if (!f.endsWith('.bundle')) continue;
      const p = join(dir, f);
      try {
        const st = await fsp.lstat(p);
        if (st.isFile() && now - st.mtimeMs >= BUNDLE_KEEP_MS) { await fsp.rm(p, { force: true }); n++; }
      } catch { /* raced */ }
    }
  }
  return n;
}
