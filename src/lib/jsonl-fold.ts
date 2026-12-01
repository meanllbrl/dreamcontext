import { open, stat, type FileHandle } from 'node:fs/promises';

/**
 * Fold an append-only JSONL file INCREMENTALLY — the bytes already folded are never read again.
 *
 * Why it exists (task: the desktop app stays light on an 8GB MacBook Air): a live chat pane
 * polls its session stats every 5 s, and a Claude Code transcript is 20–53 MB. Re-reading and
 * re-parsing the whole file per poll per pane was the dashboard server's single biggest cost
 * (13 % of a 30 s CPU profile). A transcript only ever grows by whole lines at the end, so the
 * state folded so far is kept with the byte offset of the last newline it consumed, and the
 * next call reads only what was appended since. The live-data layer (plan canli-veri-katmani C2)
 * made it a factory: the transcript history keeps its own pool, bounded by bytes.
 *
 * An entry is resumed only when the file is provably the SAME file grown at the end: same
 * inode, size ≥ the folded offset, and the byte just before that offset is still a newline
 * (one 1-byte read — it catches an in-place rewrite to a larger size). Anything else (a
 * rotation to a new inode, a truncation, a rewrite) folds again from byte 0, as a NEW
 * generation (a process-wide counter, so two folds of one file never share one).
 *
 * Reads go in 1 MB chunks (the first fold of a 50 MB file too), lines are split on the byte
 * 0x0A so a multibyte character cut by a chunk boundary is reassembled before decoding, an
 * incomplete last line is left unfolded (the offset stops at its start, so it is read again,
 * whole, once its newline lands), and a line that is not JSON is skipped. One fold per
 * (path, key) runs at a time; concurrent callers share it.
 *
 * Tail mode (`startAt: 'tail'`): a fresh fold starts `tailBytes` before the end and folds from
 * the first whole line after that point (the fragment before the first newline is dropped). Until
 * that first newline is found the entry is SEEKING: it resumes with no newline check and no new
 * generation. A rewrite or truncation starts a new generation from the tail again.
 */

/** Read granularity. */
const CHUNK = 1024 * 1024;
/** The default folder's bound on folded files. An entry being folded is never evicted. */
const MAX_ENTRIES = 64;

export interface FoldOpts {
  /** Skip a line before paying for `JSON.parse` (a pre-filter such as a words-only regexp). */
  lineFilter?: (line: string) => boolean;
  /** Where a fresh fold starts: the file's first byte (default) or its last `tailBytes`. */
  startAt?: 'head' | 'tail';
  tailBytes?: number;
}

export interface FoldResult<S> {
  state: S;
  ino: number;
  /** Byte offset just past the last newline folded. */
  offset: number;
  /** Which fold from scratch this state belongs to (process-wide, never reused). */
  generation: number;
}

interface Entry<S> {
  ino: number;
  offset: number;
  state: S;
  generation: number;
  /** Tail mode, before the first newline after the start point was seen. */
  seeking: boolean;
  weight: number;
}

export interface JsonlFolder {
  fold<S>(path: string, key: string, init: () => S, step: (s: S, row: unknown) => void, opts?: FoldOpts): Promise<FoldResult<S>>;
  reset(): void;
  size(): number;
}

let generations = 0;

/** Feed every whole line in `buf` to `step`; returns how many bytes were consumed (up to and
 *  including the last newline). */
function feedLines<S>(buf: Buffer, state: S, step: (s: S, row: unknown) => void, filter: ((line: string) => boolean) | undefined): number {
  let start = 0;
  for (;;) {
    const nl = buf.indexOf(0x0a, start);
    if (nl === -1) return start;
    const line = buf.toString('utf-8', start, nl).trim();
    start = nl + 1;
    if (!line) continue;
    if (filter && !filter(line)) continue;
    let row: unknown;
    try { row = JSON.parse(line); } catch { continue; }
    step(state, row);
  }
}

/** True when the byte just before `offset` is a newline (offset 0: trivially true). */
async function newlineBefore(fh: FileHandle, offset: number): Promise<boolean> {
  if (offset === 0) return true;
  const b = Buffer.alloc(1);
  const { bytesRead } = await fh.read(b, 0, 1, offset - 1);
  return bytesRead === 1 && b[0] === 0x0a;
}

/**
 * A pool of folds. `maxBytes` + `weigh` bound it by what the states hold (least recently used
 * out first); without them it keeps at most {@link MAX_ENTRIES} files. A fold in progress is
 * never evicted.
 */
export function createJsonlFolder(bound: { maxBytes?: number; weigh?: (state: unknown) => number } = {}): JsonlFolder {
  const entries = new Map<string, Entry<unknown>>();
  const running = new Map<string, Promise<FoldResult<unknown>>>();
  let total = 0;

  function evict(): void {
    for (const [k, e] of entries) {
      const over = bound.maxBytes !== undefined ? total > bound.maxBytes : entries.size > MAX_ENTRIES;
      if (!over) return;
      if (running.has(k)) continue;
      entries.delete(k);
      total -= e.weight;
    }
  }

  function drop(k: string): void {
    const e = entries.get(k);
    if (e) { total -= e.weight; entries.delete(k); }
  }

  async function foldOnce<S>(k: string, path: string, init: () => S, step: (s: S, row: unknown) => void, opts: FoldOpts): Promise<FoldResult<S>> {
    const st = await stat(path);
    const fh = await open(path, 'r');
    try {
      let e = entries.get(k) as Entry<S> | undefined;
      if (e && (e.ino !== st.ino || st.size < e.offset || (!e.seeking && !(await newlineBefore(fh, e.offset))))) {
        drop(k);
        e = undefined;
      }
      if (!e) {
        generations += 1;
        const tail = opts.startAt === 'tail' && opts.tailBytes !== undefined && st.size > opts.tailBytes;
        e = { ino: st.ino, offset: tail ? st.size - (opts.tailBytes as number) : 0, state: init(), generation: generations, seeking: tail, weight: 0 };
      }
      // Re-insert so iteration order is least-recently-used first.
      entries.delete(k);
      entries.set(k, e as Entry<unknown>);
      let carry = Buffer.alloc(0);
      let pos = e.offset;
      while (pos < st.size) {
        const want = Math.min(CHUNK, st.size - pos);
        const chunk = Buffer.alloc(want);
        const { bytesRead } = await fh.read(chunk, 0, want, pos);
        // Nothing left (truncated between the stat and the read): stop at what was read. A short
        // read just continues from where it ended.
        if (bytesRead <= 0) break;
        pos += bytesRead;
        let data = carry.length ? Buffer.concat([carry, chunk.subarray(0, bytesRead)]) : chunk.subarray(0, bytesRead);
        if (e.seeking) {
          const nl = data.indexOf(0x0a);
          if (nl === -1) {
            // Still inside the fragment the tail starts in: all of it is dropped.
            e.offset += data.length;
            carry = Buffer.alloc(0);
            continue;
          }
          e.seeking = false;
          e.offset += nl + 1;
          data = data.subarray(nl + 1);
        }
        const used = feedLines(data, e.state, step, opts.lineFilter);
        e.offset += used;
        // The unterminated tail carries into the next chunk (a copy: a view would pin the chunk).
        carry = Buffer.from(data.subarray(used));
      }
      if (bound.weigh) {
        const w = bound.weigh(e.state);
        total += w - e.weight;
        e.weight = w;
      }
      return { state: e.state, ino: e.ino, offset: e.offset, generation: e.generation };
    } catch (err) {
      // The state was mutated line by line: a half-folded entry must never be resumed.
      drop(k);
      throw err;
    } finally {
      await fh.close().catch(() => {});
    }
  }

  return {
    fold<S>(path: string, key: string, init: () => S, step: (s: S, row: unknown) => void, opts: FoldOpts = {}): Promise<FoldResult<S>> {
      const k = `${key}\0${path}`;
      const inflight = running.get(k) as Promise<FoldResult<S>> | undefined;
      if (inflight) return inflight;
      const p = foldOnce(k, path, init, step, opts).finally(() => {
        running.delete(k);
        evict();
      });
      running.set(k, p as Promise<FoldResult<unknown>>);
      return p;
    },
    reset(): void {
      entries.clear();
      running.clear();
      total = 0;
    },
    size(): number {
      return entries.size;
    },
  };
}

const defaultFolder = createJsonlFolder();

/**
 * The state folded over every complete line of `path`, under `key` (one file can carry several
 * independent folds). `init` builds a fresh state; `step` mutates it with one parsed row. The
 * returned state is the cached one — callers derive their answer from it and never mutate it.
 * Rejects when the file cannot be stat'd or read (the caller decides what "no file" means).
 */
export async function foldJsonl<S>(path: string, key: string, init: () => S, step: (s: S, row: unknown) => void): Promise<S> {
  return (await defaultFolder.fold(path, key, init, step)).state;
}

/** Tests only: forget every folded file. */
export function resetJsonlFoldsForTests(): void {
  defaultFolder.reset();
}

/** Tests only: how many folds are cached. */
export function jsonlFoldCount(): number {
  return defaultFolder.size();
}
