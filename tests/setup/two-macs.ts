import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { updateSetupConfig, writeBrainLocal } from '../../src/lib/setup-config.js';
import { writeConflictReport } from '../../src/lib/git-sync/conflict-report.js';
import { resolveConflicts } from '../../src/lib/git-sync/semantic-merge.js';
import { readOursTheirsBase } from '../../src/lib/git-sync/git.js';
import { runBrainSync, type SyncOptions, type SyncResult } from '../../src/lib/git-sync/sync-engine.js';
import { readHeld, type HeldFile } from '../../src/lib/git-sync/held-files.js';
import { landingJournalPath } from '../../src/lib/git-sync/sync-run.js';

/** Two people's Macs in one test: a bare remote and two clones, real git, no network, no model. */

const dirs: string[] = [];

export function temp(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}

/** Call in `afterEach`. */
export function cleanUp(): void {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

const SAVED = { token: process.env.GITHUB_TOKEN, model: process.env.DREAMCONTEXT_BRAIN_MERGE_MODEL };

/** Call in `beforeAll` / `afterAll`: a dummy sign-in, and no real model. */
export function noNetwork(on: boolean): void {
  if (on) {
    process.env.GITHUB_TOKEN = 'e2e-dummy-token';
    process.env.DREAMCONTEXT_BRAIN_MERGE_MODEL = 'off';
    return;
  }
  for (const [k, v] of [['GITHUB_TOKEN', SAVED.token], ['DREAMCONTEXT_BRAIN_MERGE_MODEL', SAVED.model]] as const) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
}

export function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] });
}

export function write(repo: string, rel: string, text: string | Buffer): void {
  mkdirSync(dirname(join(repo, rel)), { recursive: true });
  writeFileSync(join(repo, rel), text);
}

export const read = (repo: string, rel: string): string => readFileSync(join(repo, rel), 'utf-8');
export const has = (repo: string, rel: string): boolean => existsSync(join(repo, rel));
export const ctx = (repo: string): string => join(repo, '_dream_context');

export interface Macs { a: string; b: string; bare: string }

export const NOTE = '_dream_context/knowledge/plan.md';
export const JSON_FILE = '_dream_context/knowledge/data.json';
export const CODE = 'src/app.ts';

export const note = (line: string, more = ''): string => `---\nname: plan\ndescription: The plan\ntags: [domain]\n---\n\n## Prices\n\n${line}\n\n## Later\n\n- Nothing yet.\n${more}`;
export const json = (v: string): string => `{\n  "v": 1,\n  "price": "${v}"\n}\n`;
export const code = (v: string): string => `const a = 1;\nconst price = "${v}";\nconst c = 3;\n`;

/** A pushes the base, B clones it; both on `main`, full-repo, auto sync on. */
export async function twoMacs(files: Record<string, string | Buffer> = {}): Promise<Macs> {
  const bare = temp('dc-2m-bare-');
  git(bare, 'init', '-q', '--bare', '-b', 'main');
  const a = join(temp('dc-2m-a-'), 'repo');
  mkdirSync(a);
  git(a, 'init', '-q', '-b', 'main');
  me(a, 'A');
  git(a, 'remote', 'add', 'origin', bare);
  mkdirSync(join(ctx(a), 'state'), { recursive: true });
  write(a, NOTE, note('- The price is 10.'));
  write(a, JSON_FILE, json('10'));
  write(a, CODE, code('10'));
  write(a, '_dream_context/core/CHANGELOG.json', '[]\n');
  for (const [p, t] of Object.entries(files)) write(a, p, t);
  updateSetupConfig(a, { brainRepo: { mode: 'full-repo', enabled: true, autoSync: true } });
  const first = await sync(a);
  if (first.action !== 'pushed') throw new Error(`the base was not pushed: ${first.action} ${first.note ?? ''}`);
  const b = join(temp('dc-2m-b-'), 'repo');
  git(dirname(b), 'clone', '-q', '--branch', 'main', bare, b);
  me(b, 'B');
  updateSetupConfig(b, { brainRepo: { mode: 'full-repo', enabled: true, autoSync: true } });
  return { a, b, bare };
}

function me(repo: string, name: string): void {
  git(repo, 'config', 'user.email', `${name.toLowerCase()}@dreamcontext.local`);
  git(repo, 'config', 'user.name', name);
}

export function sync(repo: string, mode: SyncOptions['mode'] = 'auto', more: Partial<SyncOptions> = {}): Promise<SyncResult> {
  return runBrainSync({ cwd: ctx(repo), mode, ...more });
}

/** Both changed the same line of the note, the JSON and the code file; A's is on the remote. */
export async function bothChanged(m: Macs, which: readonly string[] = [NOTE, JSON_FILE, CODE]): Promise<void> {
  const text = (p: string, v: string): string => (p === NOTE ? note(`- The price is ${v}.`) : p === JSON_FILE ? json(v) : code(v));
  for (const p of which) write(m.a, p, text(p, '20 (A)'));
  const r = await sync(m.a);
  if (r.action !== 'pushed') throw new Error(`A was not pushed: ${r.action} ${r.note ?? ''}`);
  for (const p of which) write(m.b, p, text(p, '30 (B)'));
}

/** What the remote's main has at `rel`, or null. */
export function remote(m: Pick<Macs, 'bare'>, rel: string): string | null {
  try { return git(m.bare, 'show', `main:${rel}`); } catch { return null; }
}

export const held = (repo: string): HeldFile[] => readHeld(ctx(repo));
export const heldNames = (repo: string): string[] => held(repo).map((h) => h.path).sort();

/** The folder is as a person left it: no open merge, nothing unmerged, no lock of anybody's. */
export function quiet(repo: string): { mergeHead: boolean; unmerged: string; lock: boolean; indexLock: boolean; journal: boolean; side: string[] } {
  const wt = git(repo, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).slice(1);
  return {
    mergeHead: has(repo, '.git/MERGE_HEAD'), unmerged: git(repo, 'ls-files', '-u').trim(), lock: has(repo, '_dream_context/state/.brain-merge/.lock'),
    indexLock: has(repo, '.git/index.lock'), journal: existsSync(landingJournalPath(ctx(repo))), side: wt,
  };
}
export const QUIET = { mergeHead: false, unmerged: '', lock: false, indexLock: false, journal: false, side: [] as string[] };

/** The texts of every original kept for 30 days. */
export function keptTexts(repo: string): string[] {
  const root = join(ctx(repo), 'state', '.brain-merge', 'kept');
  if (!existsSync(root)) return [];
  return readdirSync(root).flatMap((d) => readdirSync(join(root, d)).map((f) => readFileSync(join(root, d, f), 'utf-8')));
}

export const syncLog = (repo: string): string => (has(repo, '_dream_context/state/.brain-merge/sync-run.log') ? read(repo, '_dream_context/state/.brain-merge/sync-run.log') : '');

/**
 * A `git` in front of the real one: `body` is shell that runs first, with `$sub` the subcommand
 * (`-c k=v` skipped). Falls through to the real git. Returns what takes it away again.
 */
export function fakeGit(body: string): { dir: string; env: NodeJS.ProcessEnv; on: () => void; off: () => void } {
  const real = execFileSync('/usr/bin/which', ['git'], { encoding: 'utf-8' }).trim();
  const dir = temp('dc-fakegit-');
  writeFileSync(join(dir, 'git'), `#!/bin/sh\nskip=0\nsub=""\nfor x in "$@"; do\n  if [ $skip = 1 ]; then skip=0; continue; fi\n  case "$x" in -c|-C) skip=1;; *) sub="$x"; break;; esac\ndone\n${body}\nexec ${real} "$@"\n`);
  chmodSync(join(dir, 'git'), 0o755);
  const saved = process.env.PATH;
  const path = `${dir}:${saved}`;
  return { dir, env: { ...process.env, PATH: path }, on: () => { process.env.PATH = path; }, off: () => { process.env.PATH = saved; } };
}

/** A pid no process has. */
export function deadPid(): number {
  return spawnSync('true').pid!;
}

export function remove(repo: string, rel: string): void {
  unlinkSync(join(repo, rel));
}

export const CLI = resolve(__dirname, '../../dist/index.js');

/** The real command line in `repo`: how it ended and what it said. Never waits longer than `ms`. */
export function cli(repo: string, args: string[], env: NodeJS.ProcessEnv = process.env, ms = 60_000): { status: number | null; signal: NodeJS.Signals | null; out: string } {
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd: repo, env, encoding: 'utf-8', timeout: ms, stdio: ['ignore', 'pipe', 'pipe'] });
  return { status: r.status, signal: r.signal, out: `${r.stdout}${r.stderr}` };
}

/** What version 0.50.9 left behind: an open merge with markers in the folder, its report, `hours` old. */
export function openOldMerge(repo: string, o: { hours: number; pending?: boolean; /** My changes are committed and the team's fetched. */ ready?: boolean }): string[] {
  if (!o.ready) {
    git(repo, 'add', '-A');
    git(repo, 'commit', '-qm', 'my changes', '--allow-empty');
    git(repo, 'fetch', '-q', 'origin');
  }
  try { git(repo, 'merge', '--no-commit', '--no-ff', 'origin/main'); } catch { /* the conflicts */ }
  const unmerged = git(repo, 'diff', '--name-only', '--diff-filter=U').split('\n').filter(Boolean);
  const r = resolveConflicts(repo, unmerged, { fullRepo: true, appsPrefix: '_dream_context/apps/', contextRoot: ctx(repo) });
  writeConflictReport(ctx(repo), {
    remoteRef: 'origin/main', resolvedByCli: r.resolved,
    deferred: r.deferredToAgent.map((d) => ({ path: d.path, class: d.class, reason: 'overlapping edits to same section', ...readOursTheirsBase(repo, d.path) })),
    codeConflicts: r.deferredToHuman.map((d) => d.path),
  });
  const p = join(ctx(repo), 'state', '.brain-merge', 'report.json');
  const at = Date.now() - o.hours * 60 * 60_000;
  writeFileSync(p, JSON.stringify({ ...JSON.parse(readFileSync(p, 'utf-8')), startedAt: at }));
  for (const f of [...unmerged, '.git/MERGE_HEAD']) if (has(repo, f)) utimesSync(join(repo, f), new Date(at), new Date(at));
  if (o.pending !== false) writeBrainLocal(repo, { pendingAgentMerge: true });
  return unmerged;
}
