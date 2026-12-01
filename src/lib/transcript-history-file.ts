import { randomBytes } from 'node:crypto';
import { createJsonlFolder } from './jsonl-fold.js';
import { createHistoryFold, historyItems, stepHistory, HISTORY_MAX_ITEMS, type ChatHistoryItem, type HistoryFold } from './transcript-history.js';

/**
 * A transcript's replay, folded INCREMENTALLY (plan canli-veri-katmani C3): the chat card and the
 * teammate drill-in poll a growing 30 MB transcript every 4 s, and each poll re-read and re-parsed
 * the whole file (3.3-3.7 s of event-loop lock per request, measured 2026-11-29). Now a poll reads
 * only what was appended since the last one.
 *
 * Kept apart from `transcript-history.ts`, which stays pure (no I/O) for the CLI's callers.
 *
 * The fold keeps the newest {@link RETAIN_ITEMS} items (twice the reply's cap), so its answer is
 * exactly `parseTranscriptHistoryEx(<the bytes folded>)`'s newest {@link HISTORY_MAX_ITEMS}, line
 * for line, at every step. Its pool is bounded by what the folds hold, never by how many.
 */

export const RETAIN_ITEMS = 1000;
/** The history pool: estimated characters the kept windows hold, in all. */
export const HISTORY_POOL_CHARS = 48 * 1024 * 1024;

/** This process: a `rev` from an earlier server never matches one from this one. */
const BOOT = randomBytes(4).toString('hex');

const folder = createJsonlFolder({ maxBytes: HISTORY_POOL_CHARS, weigh: (s) => (s as HistoryFold).weight });

export interface FileHistory {
  items: ChatHistoryItem[];
  truncated: boolean;
  /** Which bytes this answer is: `<boot>:<ino>:<generation>:<offset>`. Equal rev, equal items. */
  rev: string;
}

/**
 * The replay of `path` (default: a main transcript; `sidechain`: a sub-agent's own file), from its
 * first byte or, with `tailBytes`, from the first whole line of its last `tailBytes` when it was
 * first folded. Rejects when the file cannot be read (the caller's "no history").
 */
export async function historyOfFile(path: string, opts: { sidechain?: boolean; tailBytes?: number } = {}): Promise<FileHistory> {
  const sidechain = !!opts.sidechain;
  const key = `history:${sidechain ? 1 : 0}:${opts.tailBytes ?? 0}`;
  const r = await folder.fold(path, key, () => createHistoryFold({ sidechain, retain: RETAIN_ITEMS }), stepHistory, opts.tailBytes !== undefined ? { startAt: 'tail', tailBytes: opts.tailBytes } : {});
  // Synchronously after the fold settled: another fold of this key cannot have started yet, so the
  // items and the rev describe the same bytes.
  const { items, truncated } = historyItems(r.state, { max: HISTORY_MAX_ITEMS });
  return { items, truncated, rev: `${BOOT}:${r.ino}:${r.generation}:${r.offset}` };
}

/** Tests only. */
export function resetHistoryFoldsForTests(): void {
  folder.reset();
}
