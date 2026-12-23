import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { MergeClass } from './semantic-merge.js';
import { keepBytes } from './held-files.js';
import { logSync } from './sync-run.js';

/**
 * The report an OLDER version wrote beside a merge it left open for an agent. No sync writes one any
 * more (2026-12-23: what two people changed at the same place is held for the next sleep,
 * `held-files.ts`); an open merge that still has one is finished from it ({@link readConflictReport}).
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

export interface WriteConflictReportInput {
  remoteRef: string;
  resolvedByCli: string[];
  deferred: { path: string; class: MergeClass; reason: string; base: string; ours: string; theirs: string }[];
  /** full-repo code/non-brain conflicts left in the tree for the human (no snapshots — git markers are the source). */
  codeConflicts?: string[];
}

function mergeDir(contextRoot: string): string {
  return join(contextRoot, MERGE_DIR);
}

function reportPath(contextRoot: string): string {
  return join(mergeDir(contextRoot), REPORT_FILE);
}

/** A stable, filesystem-safe slug for a conflicted repo-relative path. */
function slugForPath(relPath: string): string {
  return relPath.replace(/[\\/]/g, '__');
}

export function writeConflictReport(contextRoot: string, input: WriteConflictReportInput): void {
  const dir = mergeDir(contextRoot);
  mkdirSync(dir, { recursive: true });

  const deferred: DeferredEntry[] = input.deferred.map((d) => {
    const slug = slugForPath(d.path);
    const basePath = `${MERGE_DIR}/${slug}.base.md`;
    const oursPath = `${MERGE_DIR}/${slug}.ours.md`;
    const theirsPath = `${MERGE_DIR}/${slug}.theirs.md`;
    writeFileSync(join(contextRoot, basePath), d.base, 'utf-8');
    writeFileSync(join(contextRoot, oursPath), d.ours, 'utf-8');
    writeFileSync(join(contextRoot, theirsPath), d.theirs, 'utf-8');
    return { path: d.path, class: d.class, reason: d.reason, basePath, oursPath, theirsPath };
  });

  const report: ConflictReport = {
    startedAt: Date.now(),
    remoteRef: input.remoteRef,
    resolvedByCli: input.resolvedByCli,
    deferred,
    ...(input.codeConflicts && input.codeConflicts.length > 0 ? { codeConflicts: input.codeConflicts } : {}),
    status: 'awaiting-agent',
  };
  writeFileSync(reportPath(contextRoot), `${JSON.stringify(report, null, 2)}\n`, 'utf-8');
}

/** Rewrite the open report's code conflicts in place (empty = none left); everything else kept. */
export function setReportCodeConflicts(contextRoot: string, codeConflicts: string[]): void {
  const report = readConflictReport(contextRoot);
  if (!report) return;
  const { codeConflicts: _old, ...rest } = report;
  const next: ConflictReport = codeConflicts.length > 0 ? { ...rest, codeConflicts } : rest;
  writeFileSync(reportPath(contextRoot), `${JSON.stringify(next, null, 2)}\n`, 'utf-8');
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
