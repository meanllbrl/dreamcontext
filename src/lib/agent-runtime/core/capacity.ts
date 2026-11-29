/**
 * Capacity marks (plan gemini-esitlik C5, D6): "this model, on this account of this tool, had no
 * server capacity a moment ago". Written from wherever a classifier ran (the bridge process,
 * `t3-run`, the server); read by the ladder and the tools route.
 *
 * File: `~/.dreamcontext/t3/capacity-marks.json`, 0600, written by temp file + rename.
 * Schema: `{ "version": 1, "marks": { "<tool>/<account>/<model>": { "at": ms, "until": ms } } }`,
 * keyed by the exact model id sent (effort included: `flash-medium` was refused while
 * `flash-high` answered). `until` = `at` + 15 minutes. A malformed file reads as empty; expired
 * entries are dropped on every write; key parts are checked before a write, so no part can carry
 * a `/` or a path.
 */
import { chmodSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

/** How long a mark keeps a model out of the ladder (D6: "15 dakika sonra yeniden denenir"). */
export const CAPACITY_MARK_MS = 15 * 60_000;

export const CAPACITY_MARKS_FILE = (home: string = homedir()): string => join(home, '.dreamcontext', 't3', 'capacity-marks.json');

export interface CapacityMark { at: number; until: number }
export interface CapacityMarks { version: 1; marks: Record<string, CapacityMark> }

export interface CapacityOpts { home?: string; now?: number }

const TOOL_RE = /^[a-z][a-z0-9-]{0,31}$/;
const ACCOUNT_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,127}$/;
/** The account part when a tool has no account choice. */
export const NO_ACCOUNT = 'default';

/** The mark key, or null when a part fails its pattern. */
export function capacityKey(tool: string, account: string | null | undefined, model: string): string | null {
  const acct = account || NO_ACCOUNT;
  if (!TOOL_RE.test(tool) || !ACCOUNT_RE.test(acct) || !MODEL_RE.test(model)) return null;
  return `${tool}/${acct}/${model}`;
}

const empty = (): CapacityMarks => ({ version: 1, marks: {} });

/** Every mark on disk, unexpired or not. A missing, unreadable, symlinked or malformed file is empty. */
export function readCapacityMarks(o: CapacityOpts = {}): CapacityMarks {
  const file = CAPACITY_MARKS_FILE(o.home);
  try {
    const st = lstatSync(file);
    if (!st.isFile()) return empty();
    const raw = JSON.parse(readFileSync(file, 'utf-8')) as unknown;
    if (!raw || typeof raw !== 'object' || (raw as { version?: unknown }).version !== 1) return empty();
    const marks = (raw as { marks?: unknown }).marks;
    if (!marks || typeof marks !== 'object' || Array.isArray(marks)) return empty();
    const out = empty();
    for (const [k, v] of Object.entries(marks as Record<string, unknown>)) {
      const parts = k.split('/');
      if (parts.length !== 3 || capacityKey(parts[0]!, parts[1]!, parts[2]!) !== k) continue;
      const m = v as { at?: unknown; until?: unknown } | null;
      if (!m || typeof m.at !== 'number' || typeof m.until !== 'number' || !Number.isFinite(m.at) || !Number.isFinite(m.until)) continue;
      out.marks[k] = { at: m.at, until: m.until };
    }
    return out;
  } catch {
    return empty();
  }
}

function writeMarks(marks: CapacityMarks, home?: string): void {
  const file = CAPACITY_MARKS_FILE(home);
  const dir = dirname(file);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const staged = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 10)}.tmp`;
  try {
    writeFileSync(staged, JSON.stringify(marks) + '\n', { mode: 0o600, flag: 'wx' });
    chmodSync(staged, 0o600);
    renameSync(staged, file);
  } catch (e) {
    rmSync(staged, { force: true });
    throw e;
  }
}

/**
 * Mark `model` (the exact id sent) as without capacity for 15 minutes. Returns the mark, or null
 * when a key part is invalid or the file cannot be written (a lost mark only costs one more try).
 */
export function markCapacity(tool: string, account: string | null | undefined, model: string, o: CapacityOpts = {}): CapacityMark | null {
  const key = capacityKey(tool, account, model);
  if (!key) return null;
  const now = o.now ?? Date.now();
  const current = readCapacityMarks(o);
  const next = empty();
  for (const [k, m] of Object.entries(current.marks)) if (m.until > now) next.marks[k] = m;
  const mark = { at: now, until: now + CAPACITY_MARK_MS };
  next.marks[key] = mark;
  try {
    writeMarks(next, o.home);
    return mark;
  } catch {
    return null;
  }
}

/** When the live mark on this model ends (ms), or null when there is none. */
export function capacityUntil(tool: string, account: string | null | undefined, model: string, o: CapacityOpts = {}): number | null {
  const key = capacityKey(tool, account, model);
  if (!key) return null;
  const now = o.now ?? Date.now();
  const m = readCapacityMarks(o).marks[key];
  return m && m.until > now ? m.until : null;
}

/** Every live mark of one tool and account, model id → until (ms): what `models()` merges into its list. */
export function liveCapacityMarks(tool: string, account: string | null | undefined, o: CapacityOpts = {}): Record<string, number> {
  const prefix = capacityKey(tool, account, 'x');
  if (!prefix) return {};
  const head = prefix.slice(0, -1);
  const now = o.now ?? Date.now();
  const out: Record<string, number> = {};
  for (const [k, m] of Object.entries(readCapacityMarks(o).marks)) if (k.startsWith(head) && m.until > now) out[k.slice(head.length)] = m.until;
  return out;
}
