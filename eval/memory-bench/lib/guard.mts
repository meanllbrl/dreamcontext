// The ownership check after every run: nothing the run made landed in the real brains or in the real
// ~/.dreamcontext. The owner works live meanwhile, so "unchanged" is never asserted: a file changed since the
// run started is ours only if its name or content carries the run's marker (every bench session id starts
// `mbench-`) or the scratch path. The Claude account folder is out of scope: the model call signs in there
// (the owner's subscription, as in the earlier measurement's runs) and writes no dreamcontext data.
import { spawnSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';
import { BRAINS, REAL_HOME, SCRATCH, STORE } from './core.mts';

export interface GuardResult { ok: boolean; since: string; scanned: number; changedSince: number; offenders: string[] }

function changedFiles(root: string, sinceMs: number, prune: string[]): string[] {
  const mins = Math.max(1, Math.ceil((Date.now() - sinceMs) / 60000) + 1);
  const pr = prune.flatMap((p) => ['-path', join(root, p), '-prune', '-o']);
  const r = spawnSync('find', [root, ...pr, '-type', 'f', '-mmin', `-${mins}`, '-print'], { encoding: 'utf8', maxBuffer: 64 << 20 });
  return r.stdout.split('\n').filter(Boolean).filter((f) => { try { return statSync(f).mtimeMs >= sinceMs - 1000; } catch { return false; } });
}

export function ownershipCheck(sinceMs: number, marker = 'mbench-'): GuardResult {
  const offenders: string[] = [];
  let scanned = 0; let changed = 0;
  const marks = [new RegExp(`${marker}[0-9a-f]{12}`), new RegExp(`${SCRATCH.replace(/^\/private/, '').replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}/(work|snapshots|sides|texts)/`)];
  const look = (files: string[]) => {
    for (const f of files) {
      changed++;
      if (marks.some((m) => m.test(f))) { offenders.push(f); continue; }
      // A live session's digest is named by its own session id: a bench session's would carry the marker in its
      // name (caught above); a live one quoting the bench's output (the develop session itself) is not a leak.
      if (/\/\.session-digests\/[^/]+$/.test(f)) continue;
      try {
        if (statSync(f).size > 8_000_000) continue;
        scanned++;
        const t = readFileSync(f, 'utf8');
        if (marks.some((m) => m.test(t))) offenders.push(f);
      } catch { /* unreadable: skip */ }
    }
  };
  for (const b of Object.values(BRAINS)) {
    // `.recall-cache` is derived from the brain's own files: the owner's live CLI re-caches a task file that quotes
    // the bench's paths (this job's own notes). A real leak lands in a source file, which is scanned.
    look(changedFiles(b.project, sinceMs, ['.git/objects', 'node_modules', '_dream_context/media', '_dream_context/whiteboards', '_dream_context/.embeddings', '_dream_context/.recall-cache', 'workspace', '_dream_context/workspace']));
  }
  // The bench's own private store (when it lives under the real ~/.dreamcontext) is where it is meant to write.
  const store = relative(join(REAL_HOME, '.dreamcontext'), STORE);
  const own = store && !store.startsWith('..') && !isAbsolute(store) ? [store] : [];
  look(changedFiles(join(REAL_HOME, '.dreamcontext'), sinceMs, ['claude-accounts', 'codex-accounts', 'models', 'browsers', 'cache', 'logs/self-update.log', ...own]));
  return { ok: offenders.length === 0, since: new Date(sinceMs).toISOString(), scanned, changedSince: changed, offenders: offenders.slice(0, 50) };
}
