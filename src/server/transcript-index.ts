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
 *
 * The base's own listing is kept here too ({@link LIST_MS}, re-read only when the base moved):
 * a miss probes the real projects' folders and the new temp folders from it, and the request path
 * never lists the 17,600 folders itself (that listing was the server's 0.3-2.5 s stalls while new
 * folders kept appearing, CPU profile of the load gate, 2026-12-14).
 */

import { promises as fsp, realpathSync, watch, type FSWatcher } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { settledMtime } from '../lib/file-identity.js';
import {
  setTranscriptIndexHost,
  TEMP_PROJECT_DIR,
  TRANSCRIPT_FRESH_MAX,
  TRANSCRIPT_NEW_DIR_HOT_MS,
  type HostFolders,
  type TranscriptIndexHost,
} from '../lib/transcript-locate.js';

export const SWEEP_MS = 60_000;
/** How often the hot folders are re-read (and the base's listing, when no watcher runs). */
export const LIST_MS = 2_000;
export const SWEEP_CONCURRENCY = 4;

/** `mtimeMs` as `settledMtime` gives it: NaN when a name added right after the listing could hide. */
interface FolderEntry { mtimeMs: number; ids: string[] }

export interface TranscriptIndex {
  /** Resolves once the first build is complete (the host is ready from then on). */
  ready: Promise<void>;
  /** Run one sweep now (tests; the timer runs them otherwise). */
  sweep(): Promise<void>;
  /** Re-read the base's listing now if it moved, then the hot folders (tests; the timer runs it otherwise). */
  list(): Promise<void>;
  stop(): void;
  /** Tests: the hot folders as a lookup reads them now. */
  view(): HostFolders | null;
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
export function startTranscriptIndex(opts: { home?: string; sweepMs?: number; listMs?: number; concurrency?: number; install?: boolean; now?: () => number } = {}): TranscriptIndex {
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
      const listedAt = Date.now();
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
      next.set(name, { mtimeMs: settledMtime(mtimeMs, listedAt), ids });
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

  // The base's own listing (hotFolders): real projects for good, a temp folder while it is new.
  // Kept here, never on the request path. A full listing of the 17,600 names runs at start, with
  // every sweep and when the base moved and no watcher runs; otherwise a watcher on the base adds
  // and drops single names (re-listing every 2 s while folders keep appearing made ~1.5 MB of
  // long-lived garbage a second: 400-600 ms collector pauses, CPU profile 2026-12-15).
  const clock = opts.now ?? Date.now;
  let listed: HostFolders | null = null;
  let names = new Set<string>();
  let real = new Set<string>();
  let fresh = new Map<string, number>();
  const capFresh = () => { while (fresh.size > TRANSCRIPT_FRESH_MAX) fresh.delete(fresh.keys().next().value as string); };
  const runList = async (): Promise<void> => {
    const listedAt = Date.now();
    let mtimeMs: number;
    try { mtimeMs = (await fsp.stat(base)).mtimeMs; } catch { return; }
    if (listed && listed.mtimeMs === mtimeMs) return;
    let list: string[];
    try { list = await fsp.readdir(base); } catch { return; }
    const now = clock();
    const nextNames = new Set(list);
    const nextReal = new Set<string>();
    const nextFresh = new Map<string, number>();
    if (listed) for (const [d, at] of fresh) if (nextNames.has(d) && now - at < TRANSCRIPT_NEW_DIR_HOT_MS && now >= at) nextFresh.set(d, at);
    for (const d of list) {
      if (!TEMP_PROJECT_DIR.test(d)) nextReal.add(d);
      else if (listed && !names.has(d)) nextFresh.set(d, now);
    }
    names = nextNames; real = nextReal; fresh = nextFresh;
    // Bounded: 150 new temp folders a minute must not grow the hot set without end.
    capFresh();
    // `mtimeMs` is the base's at a FULL listing only: an exact lookup trusts the names for it.
    listed = { mtimeMs: settledMtime(mtimeMs, listedAt), names, real, fresh };
  };

  // The hot folders' transcripts, read here every LIST_MS (async; only folders whose mtime moved
  // are re-read), so a screen's poll finds a new conversation from the index alone, with no
  // synchronous probe of hundreds of folders on the request path (the second stall, 2026-12-15).
  const refreshHot = async (): Promise<void> => {
    if (!listed) return;
    const dirs = [...real, ...fresh.keys()];
    await pool(dirs, concurrency * 2, async (name) => {
      const dir = join(base, name);
      const listedAt = Date.now();
      let mtimeMs: number;
      try { const st = await fsp.lstat(dir); if (!st.isDirectory()) return; mtimeMs = st.mtimeMs; } catch { return; }
      const had = folders.get(name);
      if (had && had.mtimeMs === mtimeMs) return;
      let entries: string[] = [];
      try { entries = await fsp.readdir(dir); } catch { /* vanished */ }
      const ids: string[] = [];
      for (const e of entries) if (e.endsWith('.jsonl')) ids.push(e.slice(0, -'.jsonl'.length));
      folders.set(name, { mtimeMs: settledMtime(mtimeMs, listedAt), ids });
      for (const id of ids) byId.set(id, name);
    });
  };

  // The watcher: single names added or gone, applied in small batches.
  const pending = new Set<string>();
  let applyTimer: ReturnType<typeof setTimeout> | null = null;
  const applyPending = async (): Promise<void> => {
    applyTimer = null;
    if (!listed) { pending.clear(); return; } // the first full listing holds them
    const batch = [...pending];
    pending.clear();
    const now = clock();
    let changed = false;
    for (const name of batch) {
      let isDir = false;
      try { isDir = (await fsp.lstat(join(base, name))).isDirectory(); } catch { /* gone */ }
      if (isDir && !names.has(name)) {
        names.add(name);
        if (TEMP_PROJECT_DIR.test(name)) fresh.set(name, now); else real.add(name);
        changed = true;
      } else if (!isDir && names.has(name)) {
        names.delete(name); real.delete(name); fresh.delete(name);
        changed = true;
      }
    }
    capFresh();
    // A new view (same full-listing mtime): an exact lookup's memo of unseen folders starts over.
    if (changed && listed) listed = { ...listed };
  };
  let watcher: FSWatcher | null = null;
  try {
    watcher = watch(base, { persistent: false }, (_ev, filename) => {
      if (!filename || stopped) return;
      pending.add(String(filename));
      if (!applyTimer) { applyTimer = setTimeout(() => { void applyPending().catch(() => {}); }, 50); applyTimer.unref?.(); }
    });
    watcher.on('error', () => { try { watcher?.close(); } catch { /* closed */ } watcher = null; });
  } catch { watcher = null; }

  let ticking: Promise<void> | null = null;
  /** The base's listing when it moved and nothing watches it (or always, `force`), then the hot folders. */
  const tick = (force: boolean): Promise<void> => {
    if (ticking) return ticking;
    ticking = (async () => {
      if (force || !watcher) await runList();
      await refreshHot();
    })().catch(() => {}).finally(() => { ticking = null; });
    return ticking;
  };
  const list = (): Promise<void> => tick(true);

  const sweep = (): Promise<void> => {
    if (running) return running;
    // Every sweep re-lists the base too: a watcher event lost is repaired within one sweep.
    running = runSweep().then(() => runList()).finally(() => { running = null; });
    return running;
  };

  const host: TranscriptIndexHost = {
    ready: (b) => complete && isOurs(b),
    lookup: (b, id) => (isOurs(b) ? byId.get(id) ?? null : null),
    hotFolders: (b) => (isOurs(b) ? listed : null),
  };
  if (opts.install !== false) setTranscriptIndexHost(host);

  const ready = Promise.all([list(), sweep()]).then(() => list()).then(() => undefined, () => { /* the full probe stays in use */ });
  const timer = setInterval(() => { if (!stopped) void sweep().catch(() => {}); }, opts.sweepMs ?? SWEEP_MS);
  timer.unref?.();
  const listTimer = setInterval(() => { if (!stopped) void tick(false); }, opts.listMs ?? LIST_MS);
  listTimer.unref?.();

  return {
    ready,
    sweep,
    list,
    view: () => listed,
    stop: () => {
      stopped = true;
      clearInterval(timer);
      clearInterval(listTimer);
      if (applyTimer) clearTimeout(applyTimer);
      try { watcher?.close(); } catch { /* closed */ }
      if (opts.install !== false) setTranscriptIndexHost(null);
    },
    stats,
  };
}
