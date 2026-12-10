/**
 * The server's transcript index (plan yeniden-indirme-kok C1): session id → project folder for
 * the HOME `~/.claude/projects` base, built and kept OFF the request path.
 *
 * Why: that base held 17,637 folders on the owner's Mac (17,604 left behind by test and eval
 * runs), and every "exact" transcript miss probed each of them with a synchronous `existsSync`
 * on the server's only thread. Under load one miss took seconds and every request queued behind
 * it (Studio 8-20 s, `/api/health` p90 3.7 s). Here the folders are read with `fs.promises`
 * (at most {@link SWEEP_CONCURRENCY} at once), re-read every {@link SWEEP_MS} only when a
 * folder's mtime moved, and the new map replaces the old one in one assignment.
 *
 * Until the first build completes the host reports not-ready and `findInProjectsBase` keeps
 * today's full probe, so no caller ever reads a null from a half-built index.
 */

import { promises as fsp, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTranscriptIndexHost, type TranscriptIndexHost } from '../lib/transcript-locate.js';

export const SWEEP_MS = 60_000;
export const SWEEP_CONCURRENCY = 4;

interface FolderEntry { mtimeMs: number; ids: string[] }

export interface TranscriptIndex {
  /** Resolves once the first build is complete (the host is ready from then on). */
  ready: Promise<void>;
  /** Run one sweep now (tests; the timer runs them otherwise). */
  sweep(): Promise<void>;
  stop(): void;
  /** Tests: how many folders the last sweep re-read. */
  stats: { sweeps: number; lastReread: number; folders: number };
}

async function pool<T>(items: T[], n: number, fn: (item: T) => Promise<void>): Promise<void> {
  let i = 0;
  const workers = Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) {
      const item = items[i++];
      await fn(item);
    }
  });
  await Promise.all(workers);
}

function realOrSelf(p: string): string {
  try { return realpathSync.native(p); } catch { return p; }
}

/**
 * Build the index of `<home>/.claude/projects` and install it as the transcript index host.
 * Call once at server start; `stop()` removes the host and its timer.
 */
export function startTranscriptIndex(opts: { home?: string; sweepMs?: number; concurrency?: number; install?: boolean } = {}): TranscriptIndex {
  const base = join(opts.home ?? homedir(), '.claude', 'projects');
  const baseReal = realOrSelf(base);
  const concurrency = opts.concurrency ?? SWEEP_CONCURRENCY;
  let folders = new Map<string, FolderEntry>();
  let byId = new Map<string, string>();
  let complete = false;
  let running: Promise<void> | null = null;
  let stopped = false;
  const stats = { sweeps: 0, lastReread: 0, folders: 0 };
  /** A base string → whether it is this base, memoised (realpath once per distinct string). */
  const covers = new Map<string, boolean>();
  const isOurs = (b: string): boolean => {
    let v = covers.get(b);
    if (v === undefined) {
      v = b === base || realOrSelf(b) === baseReal;
      if (covers.size > 64) covers.clear();
      covers.set(b, v);
    }
    return v;
  };

  const runSweep = async (): Promise<void> => {
    let names: string[];
    try { names = await fsp.readdir(base); } catch { names = []; }
    const next = new Map<string, FolderEntry>();
    let reread = 0;
    await pool(names, concurrency, async (name) => {
      const dir = join(base, name);
      let mtimeMs: number;
      try {
        const st = await fsp.lstat(dir);
        if (!st.isDirectory()) return;
        mtimeMs = st.mtimeMs;
      } catch { return; }
      const had = folders.get(name);
      if (had && had.mtimeMs === mtimeMs) { next.set(name, had); return; }
      reread++;
      let entries: string[] = [];
      try { entries = await fsp.readdir(dir); } catch { /* vanished: an empty folder */ }
      const ids: string[] = [];
      for (const e of entries) if (e.endsWith('.jsonl')) ids.push(e.slice(0, -'.jsonl'.length));
      next.set(name, { mtimeMs, ids });
    });
    const nextById = new Map<string, string>();
    for (const [name, f] of next) for (const id of f.ids) nextById.set(id, name);
    // One assignment each: a lookup sees the old index or the new one, never half of either.
    folders = next;
    byId = nextById;
    complete = true;
    stats.sweeps++;
    stats.lastReread = reread;
    stats.folders = next.size;
  };

  const sweep = (): Promise<void> => {
    if (running) return running;
    running = runSweep().finally(() => { running = null; });
    return running;
  };

  const host: TranscriptIndexHost = {
    ready: (b) => complete && isOurs(b),
    lookup: (b, id) => (isOurs(b) ? byId.get(id) ?? null : null),
  };
  if (opts.install !== false) setTranscriptIndexHost(host);

  const ready = sweep().catch(() => { /* the full probe stays in use */ });
  const timer = setInterval(() => { if (!stopped) void sweep().catch(() => {}); }, opts.sweepMs ?? SWEEP_MS);
  timer.unref?.();

  return {
    ready,
    sweep,
    stop: () => {
      stopped = true;
      clearInterval(timer);
      if (opts.install !== false) setTranscriptIndexHost(null);
    },
    stats,
  };
}
