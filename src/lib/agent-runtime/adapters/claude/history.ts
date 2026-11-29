/**
 * Where Claude keeps its sessions (plan gemini-esitlik D4: the Claude reader is the identity).
 * The same folders `transcript-sessions.ts` reads: `~/.claude/projects/`, plus the `projects/`
 * of every account sandbox the app knows (`claude-accounts.ts`), deduplicated by real path.
 */
import { closeSync, openSync, readSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { listClaudeAccounts } from '../../../claude-accounts.js';
import type { HistoryApi } from '../../contract.js';

const SESSION_RE = /^[A-Za-z0-9_-]{1,128}$/;
const HEAD_BYTES = 64 * 1024;

export function claudeHistorySources(home: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (dir: string): void => {
    let real = dir;
    try { real = realpathSync.native(dir); } catch { /* listed anyway: a reader skips a missing folder */ }
    if (seen.has(real)) return;
    seen.add(real);
    out.push(dir);
  };
  add(join(home, '.claude', 'projects'));
  let accounts: ReturnType<typeof listClaudeAccounts> = [];
  try { accounts = listClaudeAccounts(home); } catch { /* no register: one account */ }
  for (const a of accounts) if (a.configDir) add(join(a.configDir, 'projects'));
  return out;
}

/** The `cwd` the transcript's first lines record; null for a bad id or nothing readable. */
export function claudeCwdOf(sessionId: string, file: string): string | null {
  if (!SESSION_RE.test(sessionId)) return null;
  let fd: number | null = null;
  try {
    fd = openSync(file, 'r');
    const buf = Buffer.alloc(HEAD_BYTES);
    const n = readSync(fd, buf, 0, HEAD_BYTES, 0);
    for (const line of buf.subarray(0, n).toString('utf-8').split('\n')) {
      if (!line.trim()) continue;
      try {
        const r = JSON.parse(line) as { cwd?: unknown };
        if (typeof r.cwd === 'string' && r.cwd) return r.cwd;
      } catch { /* a cut last line */ }
    }
    return null;
  } catch {
    return null;
  } finally {
    if (fd !== null) try { closeSync(fd); } catch { /* closed */ }
  }
}

export const claudeHistory: HistoryApi = {
  sources: (home) => claudeHistorySources(home),
  cwdOf: (sessionId, file) => claudeCwdOf(sessionId, file),
};
