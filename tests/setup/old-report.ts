import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ConflictReport, DeferredEntry } from '../../src/lib/git-sync/conflict-report.js';
import type { MergeClass } from '../../src/lib/git-sync/semantic-merge.js';

/** The report an older version wrote beside a merge it left open. No sync writes one any more. */

const MERGE_DIR = 'state/.brain-merge';

export interface WriteConflictReportInput {
  remoteRef: string;
  resolvedByCli: string[];
  deferred: { path: string; class: MergeClass; reason: string; base: string; ours: string; theirs: string }[];
  /** full-repo code/non-brain conflicts left in the tree for the human (no snapshots — git markers are the source). */
  codeConflicts?: string[];
}

/** A stable, filesystem-safe slug for a conflicted repo-relative path. */
function slugForPath(relPath: string): string {
  return relPath.replace(/[\\/]/g, '__');
}

export function writeConflictReport(contextRoot: string, input: WriteConflictReportInput): void {
  mkdirSync(join(contextRoot, MERGE_DIR), { recursive: true });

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
  writeFileSync(join(contextRoot, MERGE_DIR, 'report.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf-8');
}
