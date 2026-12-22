import { spawn, type ChildProcess } from 'node:child_process';
import { lstatSync } from 'node:fs';
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { realPath } from '../real-path.js';
import { redactSecrets } from './credentials.js';
import { LabError, type InsightManifest } from './types.js';

/**
 * The data-pull step (`pull:` in an insight manifest).
 *
 * Some insights read a LOCAL copy of their data (`lab/data/*.json`) that a
 * separate script refreshes from the real source, and refuse a copy that is too
 * old. A sync that only re-ran the insight script could never cure that, so a
 * sync now runs the declared pull FIRST, then fetches. A failed pull fails the
 * sync (the prior data is kept and the card says why), so old data is never
 * re-stamped as fresh.
 *
 * Same trust model as `lab/scripts/*.mjs` (custom-script.ts): local code at the
 * repo's trust level, run as a child process, not a sandbox. The path must stay
 * inside the brain: no `..` out of the brain root, no symlink anywhere on it.
 */

/** Set in a pull's environment: a pull that itself calls `dreamcontext lab sync`
 *  must not start the same pull again (it would recurse forever). */
export const PULL_ENV_FLAG = 'DREAMCONTEXT_LAB_PULL';

const OUTPUT_TAIL_MAX = 1_500;
const SIGKILL_GRACE_MS = 2_000;
/** After the pull exits, how long its output may take to drain before the pipes are cut. */
const DRAIN_GRACE_MS = 500;

export interface PullOutcome {
  ok: boolean;
  /** The manifest's `pull.file`, for messages. */
  file: string;
  ms: number;
  /** Set when !ok: why, already redacted. */
  error?: string;
}

/** True inside a pull's own process tree (recursion guard). */
export function insidePull(): boolean {
  return process.env[PULL_ENV_FLAG] === '1';
}

/**
 * Absolute path of an insight's pull script, contained in the brain.
 * Throws a LabError for a missing file, a path outside the brain, a symlink
 * (on the file or on any directory between the brain root and it), or an
 * extension we do not know how to run.
 */
export function pullFilePath(contextRoot: string, manifest: InsightManifest): string {
  const file = manifest.pull?.file ?? '';
  if (!file) throw new LabError('`pull` is declared but names no file (use `pull: pull/<name>.mjs` or `pull: { file: … }`).');
  if (isAbsolute(file)) throw new LabError(`Pull path must be relative to lab/: ${file}`);
  const root = resolve(contextRoot);
  // manifest.path = <ctx>/lab/insights/<slug>.md → lab/ is two dirs up.
  const abs = resolve(dirname(dirname(manifest.path)), file);
  const rel = relative(root, abs);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
    throw new LabError(`Pull path escapes the brain: ${file}`);
  }
  // No symlink anywhere between the brain root and the file.
  let cur = root;
  for (const part of rel.split(sep)) {
    cur = join(cur, part);
    let st;
    try {
      st = lstatSync(cur);
    } catch {
      throw new LabError(`Pull script not found: ${file}`);
    }
    if (st.isSymbolicLink()) throw new LabError(`Pull path goes through a symlink (refused): ${file}`);
    if (cur === abs && !st.isFile()) throw new LabError(`Pull path is not a file: ${file}`);
  }
  // And the brain root itself resolves where we think (belt and braces).
  if (realPath(abs) !== join(realPath(root), rel)) {
    throw new LabError(`Pull path resolves outside the brain: ${file}`);
  }
  pullCommand(abs, file);
  return abs;
}

/** How to run a pull file, by extension. */
function pullCommand(abs: string, file: string): { cmd: string; args: string[] } {
  const ext = extname(abs).toLowerCase();
  if (ext === '.mjs' || ext === '.js' || ext === '.cjs') return { cmd: process.execPath, args: [abs] };
  if (ext === '.sh') return { cmd: '/bin/bash', args: [abs] };
  throw new LabError(`Pull script must be .mjs, .js, .cjs or .sh: ${file}`);
}

/** The configured ceiling: the manifest's, or the env override (tests). */
function timeoutMsFor(manifest: InsightManifest): number {
  const env = Number(process.env.DREAMCONTEXT_LAB_PULL_TIMEOUT_MS);
  if (Number.isFinite(env) && env > 0) return Math.floor(env);
  return (manifest.pull?.timeout_seconds ?? 300) * 1000;
}

/** One pull at a time per file in this process: concurrent cards sharing one
 *  pull wait on the same run instead of starting it again. */
const inFlight = new Map<string, Promise<PullOutcome>>();

/**
 * Run an insight's pull. Never rejects: a bad path, a non-zero exit or a
 * timeout comes back as `{ ok: false, error }`. `memo` (one per sync run) makes
 * a run pull each file once however many insights share it.
 */
export function runPull(
  contextRoot: string,
  manifest: InsightManifest,
  secretValues: string[],
  memo?: Map<string, Promise<PullOutcome>>,
): Promise<PullOutcome> {
  const file = manifest.pull?.file ?? '';
  let abs: string;
  try {
    abs = pullFilePath(contextRoot, manifest);
  } catch (err) {
    return Promise.resolve({ ok: false, file, ms: 0, error: (err as Error).message });
  }
  const remembered = memo?.get(abs);
  if (remembered) return remembered;
  let run = inFlight.get(abs);
  if (!run) {
    run = spawnPull(contextRoot, abs, file, timeoutMsFor(manifest), secretValues)
      .finally(() => inFlight.delete(abs));
    inFlight.set(abs, run);
  }
  memo?.set(abs, run);
  return run;
}

function spawnPull(
  contextRoot: string,
  abs: string,
  file: string,
  timeoutMs: number,
  secretValues: string[],
): Promise<PullOutcome> {
  const started = Date.now();
  const { cmd, args } = pullCommand(abs, file);
  const detached = process.platform !== 'win32';
  return new Promise<PullOutcome>((done) => {
    let child: ChildProcess;
    try {
      child = spawn(cmd, args, {
        // The project root, as if run by hand: `node _dream_context/lab/pull/x.mjs`.
        cwd: dirname(resolve(contextRoot)),
        env: { ...process.env, [PULL_ENV_FLAG]: '1' },
        stdio: ['ignore', 'pipe', 'pipe'],
        // Its own process group, so a timeout also stops what a .sh started.
        detached,
      });
    } catch (err) {
      done({ ok: false, file, ms: 0, error: `Pull ${file} could not be started: ${(err as Error).message}` });
      return;
    }
    let tail = '';
    const keep = (chunk: Buffer) => {
      tail = (tail + chunk.toString('utf-8')).slice(-OUTPUT_TAIL_MAX);
    };
    child.stdout?.on('data', keep);
    child.stderr?.on('data', keep);

    let timedOut = false;
    let settled = false;
    const kill = (sig: NodeJS.Signals) => {
      try {
        if (detached && child.pid) process.kill(-child.pid, sig);
        else child.kill(sig);
      } catch { /* already gone */ }
    };
    // The result is decided on `exit`, never only on `close`: a grandchild that
    // left the process group (a daemon, a browser helper) can hold the pipes
    // open forever, and `close` would then never come. After `exit` the output
    // gets a short grace to drain, then the pipes are cut.
    let exitInfo: { code: number | null; signal: NodeJS.Signals | null } | null = null;
    const settle = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(ceiling);
      child.stdout?.destroy();
      child.stderr?.destroy();
      const ms = Date.now() - started;
      const code = exitInfo?.code ?? null;
      if (!timedOut && code === 0) {
        done({ ok: true, file, ms });
        return;
      }
      const why = timedOut
        ? `timed out after ${Math.round(timeoutMs / 1000)}s (raise pull.timeout_seconds if the source is legitimately slow)`
        : exitInfo?.signal ? `stopped by ${exitInfo.signal}` : `exit ${code}`;
      const lastLines = tail.trim().split('\n').slice(-3).join(' | ').trim();
      const message = `Data pull ${file} failed (${why})${lastLines ? `: ${lastLines}` : ''}`;
      done({ ok: false, file, ms, error: redactSecrets(message, secretValues) });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill('SIGTERM');
      setTimeout(() => kill('SIGKILL'), SIGKILL_GRACE_MS).unref?.();
    }, timeoutMs);
    timer.unref?.();
    // Hard ceiling: whatever the child does, the run settles.
    const ceiling = setTimeout(settle, timeoutMs + SIGKILL_GRACE_MS + DRAIN_GRACE_MS);
    ceiling.unref?.();

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(ceiling);
      done({ ok: false, file, ms: Date.now() - started, error: `Pull ${file} could not be started: ${err.message}` });
    });
    child.on('exit', (code, signal) => {
      exitInfo = { code, signal };
      setTimeout(settle, DRAIN_GRACE_MS).unref?.();
    });
    child.on('close', () => settle());
  });
}
