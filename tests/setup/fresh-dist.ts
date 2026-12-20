/**
 * No test run starts on a stale `dist/`: many tests drive the built CLI, and on an old or missing
 * build they go red (or green) about code that is not the code under test.
 *
 * It lives HERE, in vitest's own global setup, because every way of starting the suite passes
 * through it. `builder heavy` also asks for a fresh build, but it reads the command line, and a
 * run written as `sh -c 'npx vitest run $(cat list)'` went past it with no dist/ at all
 * (2026-12-12: 408 files, four of them red for that alone).
 */
import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { distStaleReason } from '../../scripts/dist-inputs.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));

/** A lock older than this has no live build behind it (a build takes seconds). */
const LOCK_STALE_MS = 5 * 60_000;
/** Past the 60-min ceiling of a suite run: a run mark this old sits on a reused pid. */
const RUN_STALE_MS = 2 * 60 * 60_000;

export interface FreshDistOptions {
  root: string;
  build: (root: string) => void;
  log?: (line: string) => void;
  pollMs?: number;
  /** Mark this process as reading dist/ until {@link FreshDist.done} (not for an idle watcher). */
  hold?: boolean;
  pid?: number;
}

export interface FreshDist { state: 'fresh' | 'built'; done: () => void }

function buildCli(root: string): void {
  // The runner's own markers must not reach the build.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'NODE_ENV' && !k.startsWith('VITEST')));
  execSync('npm run build:cli', { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
}

const alive = (pid: number): boolean => {
  try { process.kill(pid, 0); return true; } catch (err) { return (err as NodeJS.ErrnoException).code === 'EPERM'; }
};

/** The lock and the run marks: in the checkout, not $TMPDIR, which differs between sessions. */
const stateDir = (root: string): string =>
  join(root, 'node_modules', '.cache', `dc-dist-${createHash('sha1').update(root).digest('hex').slice(0, 16)}`);

/** Take the checkout's build lock. Two runs building at once would each empty the other's dist/. */
async function lockBuild(root: string, pollMs: number): Promise<() => void> {
  const lock = join(stateDir(root), 'lock');
  const owner = join(lock, 'pid');
  mkdirSync(stateDir(root), { recursive: true });
  for (;;) {
    try {
      mkdirSync(lock);
      writeFileSync(owner, String(process.pid));
      return () => rmSync(lock, { recursive: true, force: true });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
    try {
      const pid = Number(readFileSync(owner, 'utf-8'));
      if ((pid && !alive(pid)) || Date.now() - statSync(lock).mtimeMs > LOCK_STALE_MS) rmSync(lock, { recursive: true, force: true });
    } catch { /* being taken or released right now */ }
    await new Promise((r) => setTimeout(r, pollMs));
  }
}

/** The other live test runs of this checkout that are reading its dist/. */
function otherRuns(root: string, self: number): number[] {
  const dir = join(stateDir(root), 'runs');
  let names: string[];
  try { names = readdirSync(dir); } catch { return []; }
  return names.map(Number).filter((pid) => {
    if (!pid || pid === self) return false;
    try {
      if (alive(pid) && Date.now() - statSync(join(dir, String(pid))).mtimeMs < RUN_STALE_MS) return true;
      rmSync(join(dir, String(pid)), { force: true });
    } catch { /* that run just ended */ }
    return false;
  });
}

function build(o: FreshDistOptions, why: string): void {
  o.log?.(`${why}: building the CLI before the tests (npm run build:cli)`);
  try {
    o.build(o.root);
  } catch (err) {
    const e = err as { stdout?: Buffer; stderr?: Buffer; message?: string };
    const out = `${e.stdout ?? ''}${e.stderr ?? ''}`.trim() || e.message;
    throw new Error(`NO TEST RAN: ${why}, and \`npm run build:cli\` failed:\n${out}`);
  }
  const still = distStaleReason(o.root);
  if (still !== null) throw new Error(`NO TEST RAN: ${still}, even after \`npm run build:cli\``);
}

/**
 * Build when `dist/` is not a build of the sources. Throws, and so stops the run, when it cannot,
 * or when another run is reading this dist/: a build empties it, and that run would go red for it.
 */
export async function ensureFreshDist(o: FreshDistOptions): Promise<FreshDist> {
  const self = o.pid ?? process.pid;
  const release = await lockBuild(o.root, o.pollMs ?? 500);
  try {
    const why = distStaleReason(o.root);
    if (why !== null) {
      const others = otherRuns(o.root, self);
      if (others.length > 0) {
        throw new Error(`NO TEST RAN: ${why}, and another test run of this checkout (pid ${others.join(', ')}) is reading dist/, so it is not rebuilt under it. Run this again when that run ends.`);
      }
      build(o, why);
    }
    const mark = join(stateDir(o.root), 'runs', String(self));
    if (o.hold) {
      mkdirSync(join(stateDir(o.root), 'runs'), { recursive: true });
      writeFileSync(mark, '');
    }
    return { state: why === null ? 'fresh' : 'built', done: () => { if (o.hold) rmSync(mark, { force: true }); } };
  } finally {
    release();
  }
}

/** What vitest's global setup hands us, as far as it is used here. */
interface Project {
  config: { watch?: boolean };
  onTestsRerun: (cb: () => Promise<void>) => void;
}

export default async function setup(project: Project): Promise<() => void> {
  const o: FreshDistOptions = {
    root: ROOT, build: buildCli, log: (l) => process.stderr.write(`[fresh-dist] ${l}\n`),
    // An idle watcher holds nothing: it would keep every other run from building.
    hold: !project.config.watch,
  };
  const { done } = await ensureFreshDist(o);
  // Watch mode runs this setup once; a rerun after an edit gets the same check.
  project.onTestsRerun(async () => { (await ensureFreshDist(o)).done(); });
  return done;
}
