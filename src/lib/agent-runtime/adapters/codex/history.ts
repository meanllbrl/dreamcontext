/**
 * Where Codex keeps its sessions, for the neutral history reader (plan gemini-esitlik D4, D7).
 * Relocated, not upgraded: a Codex session stays a rollout under `<CODEX_HOME>/sessions/`, read
 * through today's helpers (`codex-threads.ts`); its read-time translation is unchanged.
 */
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { listCodexAccounts } from '../../../codex-accounts.js';
import { codexRolloutToClaudeJsonl, isCodexRollout } from '../../../codex-rollout.js';
import { CODEX_THREAD_RE, codexRolloutCwd } from '../../../t3-bridge/codex-threads.js';
import type { HistoryApi } from '../../contract.js';

/** Every account's `sessions/` folder, the machine's own `~/.codex` first. */
export function codexHistorySources(home: string): string[] {
  const out: string[] = [join(home, '.codex', 'sessions')];
  let accounts: ReturnType<typeof listCodexAccounts> = [];
  try { accounts = listCodexAccounts(home); } catch { /* no register: one account */ }
  for (const a of accounts) {
    const dir = join(a.home, 'sessions');
    if (!out.includes(dir)) out.push(dir);
  }
  return out;
}

/** The `cwd` the rollout's `session_meta` records; null for a bad id or an unreadable file. */
export function codexCwdOf(sessionId: string, file: string): string | null {
  if (!CODEX_THREAD_RE.test(sessionId)) return null;
  return codexRolloutCwd(file);
}

/** At most this many rollouts are listed per source, newest day first. */
export const CODEX_LIST_MAX = 2000;
const DATE_PART = /^\d{2,4}$/;
const ROLLOUT_FILE = /^rollout-.+-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i;

/** Rollouts past {@link CODEX_LIST_MAX} at each source's last listing, by source: counted, never silently dropped. */
const droppedBySource = new Map<string, number>();

/** How many rollouts the last listing of every source left out (past the cap), summed. */
export function codexRolloutsDropped(): number {
  let n = 0;
  for (const v of droppedBySource.values()) n += v;
  return n;
}

/** The owner's words for what the cap left out, or null when nothing was (shown beside `excludedNote`). */
export function codexDroppedNote(): string | null {
  const n = codexRolloutsDropped();
  return n > 0 ? `listelenmeyen ${n} eski Codex oturumu (her hesapta en yeni ${CODEX_LIST_MAX} okunur)` : null;
}

/**
 * The rollouts under one `sessions/` source: `YYYY/MM/DD/rollout-<ts>-<thread>.jsonl`, newest day
 * first, each with its thread id (lower case). Real folders and files only (a symlink is never
 * followed), bounded by {@link CODEX_LIST_MAX}; what the bound leaves out is counted
 * ({@link codexRolloutsDropped}). Core still checks every id and path (S3).
 */
export function listCodexRollouts(source: string, max: number = CODEX_LIST_MAX): Array<{ id: string; path: string }> {
  const out: Array<{ id: string; path: string }> = [];
  let dropped = 0;
  const dirs = (p: string): string[] => {
    try {
      return readdirSync(p, { withFileTypes: true }).filter((d) => d.isDirectory() && DATE_PART.test(d.name)).map((d) => d.name).sort().reverse();
    } catch { return []; }
  };
  for (const y of dirs(source)) for (const m of dirs(join(source, y))) for (const d of dirs(join(source, y, m))) {
    let files: string[] = [];
    try {
      files = readdirSync(join(source, y, m, d), { withFileTypes: true }).filter((f) => f.isFile()).map((f) => f.name).sort().reverse();
    } catch { continue; }
    for (const name of files) {
      const hit = ROLLOUT_FILE.exec(name);
      if (!hit || !CODEX_THREAD_RE.test(hit[1]!)) continue;
      if (out.length >= max) { dropped += 1; continue; }
      out.push({ id: hit[1]!.toLowerCase(), path: join(source, y, m, d, name) });
    }
  }
  droppedBySource.set(source, dropped);
  return out;
}

/**
 * `dropped`: an extra member beside the contract's, read by duck type (`history list` shows it);
 * a candidate for `HistoryApi` itself.
 */
export const codexHistory: HistoryApi & { dropped(): string | null } = {
  dropped: () => codexDroppedNote(),
  sources: (home) => codexHistorySources(home),
  list: (source) => listCodexRollouts(source),
  cwdOf: (sessionId, file) => codexCwdOf(sessionId, file),
  // Today's read-time translation (codex-rollout.ts), unchanged: a rollout in, Claude JSONL out.
  translate: (raw, file) => (isCodexRollout(file) ? codexRolloutToClaudeJsonl(raw) : raw),
};
