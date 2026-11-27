/**
 * The free plan's KV write budget (plan tahta-uyku-kopya D8): this Mac counts its own writes per
 * UTC day in `~/.dreamcontext/share-edge/usage.json`, under a lock (two servers may count at once,
 * A6), written atomically. KV Free allows 1,000 writes a day; at 800 scene pushes slow to one per
 * 30 minutes, past 900 they stop, and the last 100 are kept for records and origin changes. The
 * count cannot see a second Mac on the same account (stated in the sheet's help line).
 */
import { homedir } from 'node:os';
import { join } from 'node:path';
import { withFileLockSync } from '../../file-lock.js';
import { KV_BUDGET_AT, KV_DAILY_WRITES, KV_SCENE_STOP_AT } from './contract.js';
import { ensureShareEdgeDir, readStoreFile, shareEdgeDir, writeStoreFile } from './credentials.js';

const USAGE = 'usage.json';

export interface Usage { day: string; writes: number }

/** The UTC day `YYYY-MM-DD` (Cloudflare resets at 00:00 UTC). */
export const utcDay = (now: number): string => new Date(now).toISOString().slice(0, 10);

function readUsage(home: string, now: number): Usage {
  const day = utcDay(now);
  let text: string | null = null;
  try { text = readStoreFile(home, USAGE); } catch { text = null; }
  if (text === null) return { day, writes: 0 };
  try {
    const v = JSON.parse(text) as { day?: unknown; writes?: unknown };
    if (v.day === day && typeof v.writes === 'number' && Number.isFinite(v.writes) && v.writes >= 0) return { day, writes: Math.floor(v.writes) };
  } catch { /* a broken file counts from zero */ }
  return { day, writes: 0 };
}

/** Today's count (no write). */
export function usageToday(home: string = homedir(), now: number = Date.now()): Usage {
  return readUsage(home, now);
}

/** What a write of this kind may do now. */
export type WriteKind = 'scene' | 'record';

/**
 * Asks for `n` writes of a kind and counts them when allowed: scene writes stop at
 * {@link KV_SCENE_STOP_AT}, record writes at {@link KV_DAILY_WRITES}. Returns the count after.
 */
export function takeWrites(n: number, kind: WriteKind, home: string = homedir(), now: number = Date.now()): { ok: boolean; usage: Usage } {
  ensureShareEdgeDir(home);
  return withFileLockSync(join(shareEdgeDir(home), '.usage.lock'), () => {
    const u = readUsage(home, now);
    const cap = kind === 'scene' ? KV_SCENE_STOP_AT : KV_DAILY_WRITES;
    if (u.writes + n > cap) return { ok: false, usage: u };
    const next = { day: u.day, writes: u.writes + n };
    writeStoreFile(home, USAGE, JSON.stringify(next));
    return { ok: true, usage: next };
  }, { waitMs: 2_000 });
}

/**
 * Hands back `n` writes taken by {@link takeWrites} that never reached KV (the call failed), so
 * the count holds only what Cloudflare accepted. `day` is the UTC day the writes were taken on:
 * once the day rolled over, nothing is handed back (today's count never pays for yesterday's).
 */
export function giveBackWrites(n: number, day: string, home: string = homedir(), now: number = Date.now()): void {
  if (n <= 0) return;
  ensureShareEdgeDir(home);
  withFileLockSync(join(shareEdgeDir(home), '.usage.lock'), () => {
    const u = readUsage(home, now);
    if (u.day !== day || u.writes === 0) return;
    writeStoreFile(home, USAGE, JSON.stringify({ day: u.day, writes: Math.max(0, u.writes - n) }));
  }, { waitMs: 2_000 });
}

/** Budget mode (D8): from {@link KV_BUDGET_AT} writes on, scene pushes come once per 30 minutes. */
export const inBudgetMode = (u: Usage): boolean => u.writes >= KV_BUDGET_AT;
