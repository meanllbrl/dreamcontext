import { existsSync, lstatSync, readFileSync, readdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import type { MergeClass } from './semantic-merge.js';
import { keepBytes } from './held-files.js';
import { logSync } from './sync-run.js';

/**
 * The report an OLDER version wrote beside a merge it left open for an agent. No sync writes one any
 * more (2026-12-23: what two people changed at the same place is held for the next sleep,
 * `held-files.ts`); an open merge that still has one is taken back (`undo-merge.ts`).
 *
 * Lives at `<contextRoot>/state/.brain-merge/`, gitignored (table C).
 */

const MERGE_DIR = 'state/.brain-merge';
const REPORT_FILE = 'report.json';

export interface DeferredEntry {
  path: string;
  class: MergeClass;
  reason: string;
  basePath: string;
  oursPath: string;
  theirsPath: string;
}

export interface ConflictReport {
  startedAt: number;
  remoteRef: string;
  resolvedByCli: string[];
  deferred: DeferredEntry[];
  /**
   * full-repo only: real code/non-brain files git couldn't auto-merge. Kept
   * SEPARATE from `deferred` (brain prose that an agent can reconcile) because a
   * code conflict is NEVER an agent job — the human resolves it in their editor.
   * Present ⇒ the report is a `code-conflict` handoff, not an `awaiting-agent` one.
   */
  codeConflicts?: string[];
  status: 'awaiting-agent';
}

function mergeDir(contextRoot: string): string {
  return join(contextRoot, MERGE_DIR);
}

function reportPath(contextRoot: string): string {
  return join(mergeDir(contextRoot), REPORT_FILE);
}

export function readConflictReport(contextRoot: string): ConflictReport | null {
  const p = reportPath(contextRoot);
  if (!existsSync(p)) return null;
  try {
    return JSON.parse(readFileSync(p, 'utf-8')) as ConflictReport;
  } catch {
    return null;
  }
}

/**
 * Remove `report.json` AND every base/ours/theirs snapshot file. Called at:
 * `--continue` success (after re-scrub + push), `--resume` start (supersede
 * the OLD pull-only report before a fresh attempt), and stale-report
 * auto-clear (the reentrancy guard's clause 4). A LIVE `pendingAgentMerge:true`
 * report is never routed through this by the guard — see sync-engine.ts.
 */
export function clearConflictReport(contextRoot: string): void {
  const report = readConflictReport(contextRoot);
  if (report) {
    for (const d of report.deferred) {
      for (const rel of [d.basePath, d.oursPath, d.theirsPath]) {
        try {
          unlinkSync(join(contextRoot, rel));
        } catch {
          /* already gone */
        }
      }
    }
  }
  try {
    unlinkSync(reportPath(contextRoot));
  } catch {
    /* already gone */
  }
}

/**
 * An older version's report and its snapshots, with no merge open any more: they hold both texts of
 * what it could not merge, so they go to `kept/` for 30 days instead of being deleted. Never throws.
 */
export function retireReport(contextRoot: string): void {
  let names: string[];
  try { names = readdirSync(mergeDir(contextRoot)); } catch { return; }
  for (const n of names) {
    if (n !== REPORT_FILE && !/\.(base|ours|theirs)\.md$/.test(n)) continue;
    const abs = join(mergeDir(contextRoot), n);
    try {
      if (!lstatSync(abs).isFile()) continue;
      keepBytes(contextRoot, n, 'old-merge', readFileSync(abs));
      unlinkSync(abs);
      logSync(contextRoot, `an older version's ${n} moved to kept/`);
    } catch { /* the next sync */ }
  }
}
