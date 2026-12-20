/**
 * Render jobs (plan studio-video C5, S2): one job record per asset on disk,
 * `<project>/out/studio/<slug>/job.json` `{pid, kind, n, progress, startedAt, by, state}`, written
 * under a file lock. The version number is reserved first; the render runs in a detached worker
 * (`dreamcontext studio __render`), so `studio render` and the app's Render button start it and
 * return (`--wait` waits). A job whose pid is gone reads as `failed`; a second start while one runs
 * is refused ("already rendering").
 *
 * S2: a render runs only from the owner's button (owner key + own page, checked by the route) or the
 * agent's own CLI; a synced board alone runs nothing. The argv is fixed, no shell, `--no-install`,
 * the composition matches its regex and the entry passed `lstat` + `realpath` (asset.ts). The pid
 * is only ever used for `kill(pid, 0)`.
 */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { acquireFileLockWithin, releaseFileLock } from '../file-lock.js';
import { ensureDir, isProblem, patchStudio, readAsset, resolveAssetHome, type AssetHome } from './asset.js';
import { commitVersion, failVersion, reserveVersion } from './versions.js';
import { indexVersion } from './index.js';

export type RenderKind = 'preview' | 'export';
export interface RenderJob {
  pid: number;
  kind: RenderKind;
  n: number;
  progress: number;
  startedAt: string;
  by: 'owner' | 'agent';
  state: 'running' | 'failed' | 'done';
  error?: string;
}

export class RenderError extends Error {
  constructor(public code: 'already_rendering' | 'not_renderable' | 'problem' | 'not_found', message: string) { super(message); }
}

export const jobFile = (home: AssetHome): string => join(home.versions, 'job.json');
const PROGRESS_RE = /Rendered\s+(\d+)\s*\/\s*(\d+)/;

function alive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
}

/** The job as it stands; a running job whose worker is gone reads as failed. */
export function readJob(home: AssetHome): RenderJob | null {
  let raw: Partial<RenderJob>;
  try { raw = JSON.parse(readFileSync(jobFile(home), 'utf-8')) as Partial<RenderJob>; } catch { return null; }
  if (!raw || typeof raw.n !== 'number') return null;
  const job: RenderJob = {
    pid: typeof raw.pid === 'number' ? raw.pid : 0,
    kind: raw.kind === 'export' ? 'export' : 'preview',
    n: raw.n,
    progress: typeof raw.progress === 'number' ? Math.min(1, Math.max(0, raw.progress)) : 0,
    startedAt: typeof raw.startedAt === 'string' ? raw.startedAt : '',
    by: raw.by === 'owner' ? 'owner' : 'agent',
    state: raw.state === 'failed' || raw.state === 'done' ? raw.state : 'running',
    ...(typeof raw.error === 'string' ? { error: raw.error } : {}),
  };
  // A worker gets a moment to write its pid; after that a dead pid is a dead render.
  const young = Date.now() - Date.parse(job.startedAt) < 15_000;
  if (job.state === 'running' && !alive(job.pid) && !(job.pid === 0 && young)) return { ...job, state: 'failed', error: job.error ?? 'the render stopped (its process is gone)' };
  return job;
}

function writeJob(home: AssetHome, job: RenderJob): void {
  ensureDir(home.versions);
  const file = jobFile(home);
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(job, null, 2)}\n`, 'utf-8');
  renameSync(tmp, file);
}

export function clearJob(home: AssetHome): void {
  try { rmSync(jobFile(home), { force: true }); } catch { /* gone */ }
}

/** The fixed command of a render: `npx --no-install remotion render <entry> <composition> <out> [--scale 0.5]`. */
export function renderArgv(home: AssetHome, out: string, kind: RenderKind): { cmd: string; args: string[]; cwd: string } {
  if (!home.project || !home.entry || !home.composition) throw new RenderError('not_renderable', 'this video has no Remotion project to render');
  return {
    cmd: process.env.DREAMCONTEXT_STUDIO_NPX || 'npx',
    args: ['--no-install', 'remotion', 'render', home.entry, home.composition, out, ...(kind === 'preview' ? ['--scale', '0.5'] : []), '--overwrite'],
    cwd: home.project,
  };
}

/** The temp output a render writes before it becomes `r<N>.mp4` (never matched as a version). */
export const partFile = (home: AssetHome, n: number): string => join(home.versions, `${home.prefix}${n}.rendering.mp4`);

export interface StartDeps {
  /** Start the detached worker (tests replace it); returns its pid. */
  spawnWorker?: (args: string[], cwd: string) => number;
}

function spawnCli(args: string[], cwd: string): number {
  const entry = process.env.DREAMCONTEXT_CLI || process.argv[1];
  if (!entry) throw new RenderError('not_renderable', 'the dreamcontext CLI could not be found to run the render');
  const child = spawn(process.execPath, [entry, ...args], { cwd, detached: true, stdio: 'ignore', env: { ...process.env } });
  child.unref();
  return child.pid ?? 0;
}

/** Start a render: reserve the number, write the job, start the worker, return. */
export async function startRender(contextRoot: string, slug: string, kind: RenderKind, by: 'owner' | 'agent', deps: StartDeps = {}): Promise<RenderJob> {
  const row = readAsset(contextRoot, slug);
  if (!row) throw new RenderError('not_found', `no Studio asset '${slug}'`);
  if (isProblem(row.asset)) throw new RenderError('problem', `${row.asset.problem}. Fix: ${row.asset.fix}`);
  if (row.asset.kind !== 'video' || row.asset.home !== 'repo') throw new RenderError('not_renderable', 'only a video with a Remotion project renders');
  const home = resolveAssetHome(contextRoot, slug, row.asset);
  if (isProblem(home)) throw new RenderError('problem', `${home.problem}. Fix: ${home.fix}`);
  ensureDir(home.versions);
  const lock = join(home.versions, '.job.lock');
  const held = await acquireFileLockWithin(lock, { waitMs: 5_000, staleMs: 30_000, verifyPidLiveness: true });
  if (!held) throw new RenderError('already_rendering', 'already rendering');
  try {
    const cur = readJob(home);
    if (cur && cur.state === 'running') throw new RenderError('already_rendering', `already rendering r${cur.n}`);
    const n = await reserveVersion(home, { from: 'render', render: kind, by });
    const job: RenderJob = { pid: 0, kind, n, progress: 0, startedAt: new Date().toISOString(), by, state: 'running' };
    writeJob(home, job);
    const pid = (deps.spawnWorker ?? spawnCli)(['studio', '__render', slug, String(n), kind], home.project ?? home.local);
    const next = { ...job, pid };
    writeJob(home, next);
    return next;
  } finally {
    releaseFileLock(lock);
  }
}

export interface WorkerDeps {
  /** Run the render command (tests pass a fake); resolves with its exit code and last output. */
  run?: (cmd: string, args: string[], cwd: string, onLine: (line: string) => void) => Promise<{ code: number; tail: string }>;
  captionAllowed?: boolean;
}

function runCommand(cmd: string, args: string[], cwd: string, onLine: (line: string) => void): Promise<{ code: number; tail: string }> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, CI: '1' } });
    let tail = '';
    const feed = (b: Buffer) => {
      const text = b.toString();
      tail = (tail + text).slice(-2000);
      for (const l of text.split(/\r|\n/)) if (l.trim()) onLine(l);
    };
    child.stdout.on('data', feed);
    child.stderr.on('data', feed);
    child.on('error', (e) => resolve({ code: 127, tail: e.message }));
    child.on('close', (code) => resolve({ code: code ?? 1, tail }));
  });
}

/** The detached worker: render, then make it the version and index it; on failure skip its number. */
export async function runRenderWorker(contextRoot: string, slug: string, n: number, kind: RenderKind, deps: WorkerDeps = {}): Promise<{ ok: boolean; error?: string }> {
  const row = readAsset(contextRoot, slug);
  if (!row || isProblem(row.asset)) return { ok: false, error: 'the asset is gone' };
  const home = resolveAssetHome(contextRoot, slug, row.asset);
  if (isProblem(home)) return { ok: false, error: home.problem };
  const prev = readJob(home);
  const job: RenderJob = { pid: process.pid, kind, n, progress: 0, startedAt: prev?.startedAt ?? new Date().toISOString(), by: prev?.by ?? 'agent', state: 'running' };
  writeJob(home, job);
  const out = partFile(home, n);
  const fail = (error: string) => {
    failVersion(home, n, error);
    writeJob(home, { ...job, state: 'failed', error: error.slice(-400) });
    try { rmSync(out, { force: true }); } catch { /* none */ }
    return { ok: false, error };
  };
  let argv;
  try { argv = renderArgv(home, out, kind); } catch (e) { return fail((e as Error).message); }
  let last = 0;
  const res = await (deps.run ?? runCommand)(argv.cmd, argv.args, argv.cwd, (line) => {
    const m = PROGRESS_RE.exec(line);
    if (!m) return;
    const p = Number(m[1]) / Math.max(1, Number(m[2]));
    if (Date.now() - last < 700 && p < 1) return;
    last = Date.now();
    job.progress = p;
    writeJob(home, job);
  });
  if (res.code !== 0 || !existsSync(out)) return fail(res.tail.trim().split('\n').filter(Boolean).slice(-2).join(' ') || `remotion exited ${res.code}`);
  let v;
  try {
    v = commitVersion(home, n, out, { from: 'render', render: kind });
    rmSync(out, { force: true });
  } catch (e) {
    return fail((e as Error).message);
  }
  // The new render is what he sees next: a pinned older current gives way to it (as an import does).
  if (row.asset.current) { try { await patchStudio(contextRoot, slug, { current: null }); } catch { /* the viewer still falls back to a stale pin by name */ } }
  // The render is saved: an index failure leaves it a good version (found later by its name), never "failed".
  try { indexVersion(contextRoot, { slug, title: row.name, asset: row.asset, home, version: v, captionAllowed: deps.captionAllowed ?? false }); } catch { /* searchable by name and tags; the next version indexes again */ }
  clearJob(home);
  return { ok: true };
}
