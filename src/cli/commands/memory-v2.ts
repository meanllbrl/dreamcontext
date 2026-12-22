import type { Command } from 'commander';
import { join } from 'node:path';
import { ensureContextRoot } from '../../lib/context-path.js';
import { memoryVersion } from '../../lib/memory-version.js';
import { folderBytes, memoryV2PressedAt, readStoredReport, type StoredReport } from '../../lib/memory-v2-activate.js';
import { moveOutcome } from '../../lib/memory-v2-outcome.js';

/**
 * `dreamcontext memory v2 status` (plan hafiza-v2-ayar C6): read-only. There is no CLI turn-on
 * (D11): the move runs only from Settings › Memory › Memory search. It prints the version and,
 * when there is one, the move's report: what was tagged, what is left for the first V2 sleep,
 * the records already there before the move, and the backup folder with its size.
 */

/** Bytes as people read them: "1.2 MB". */
export function humanBytes(n: number): string {
  if (!Number.isFinite(n) || n < 1024) return `${Math.max(0, Math.round(n || 0))} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v >= 10 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

/** Where the move's backup is and how its tags are undone: every backup and run, the first named as from before the move. */
function backupAndUndoLines(report: StoredReport, bytes: number): string[] {
  const lines: string[] = [];
  lines.push(`Backup from before the move: ${report.backupDir} (${humanBytes(bytes)}). It is never deleted.`);
  for (const b of (report.backups ?? []).slice(1)) lines.push(`Later backup of this move: ${b}.`);
  const runs = report.runs?.length ? report.runs : report.run ? [report.run] : [];
  for (const r of runs) lines.push(`Tags added by the move can be undone with: dreamcontext memory undo ${r}.`);
  return lines;
}

/** The status lines (pure over its inputs; exported for tests). */
export function memoryV2StatusLines(
  info: ReturnType<typeof memoryVersion>,
  report: StoredReport | null,
  pressedHere: string | null,
  backupBytesNow: number | null,
): string[] {
  const lines: string[] = [];
  const bytes = report ? backupBytesNow ?? report.backupBytes : 0;
  if (info.version === 2) {
    lines.push(`Memory V2${info.since ? ` since ${info.since}` : ''}${info.by ? ` (by ${info.by})` : ''}.`);
    if (info.problem === 'malformed') lines.push('The mark core/memory.json does not read cleanly; run `dreamcontext doctor`.');
  } else {
    lines.push('Memory V1. Move to V2 in Settings › Memory › Memory search.');
    if (report && pressedHere) {
      lines.push(`A move was started on this Mac (press ${report.press}) and stopped before it finished; press Move to V2 again.`);
      lines.push(...backupAndUndoLines(report, bytes));
    }
    return lines;
  }
  if (!report || !report.press) {
    lines.push('No move report on this Mac (the move was made on another one).');
    return lines;
  }
  if (typeof report.recordsMoved === 'number') {
    const para = report.notesBulleted ? ` (${report.notesBulleted} written as paragraphs, made list items first, no word changed)` : '';
    const out = `${para}${report.notesRemoved ? `; ${report.notesRemoved} taken out of core/2.memory.md, their words kept in the records` : ''}`;
    lines.push(`Memory notes carried into records: ${report.recordsMoved}${out}.`);
  }
  else lines.push('Memory notes carried into records: not yet (the next `dreamcontext update` carries them).');
  lines.push(`Tagged in the move: ${report.tagged} rules and notes.`);
  lines.push(`Left for the first V2 sleep: ${report.leftForSleep}.`);
  if (report.recordsBefore > 0) lines.push(`Records already kept before the move: ${report.recordsBefore}.`);
  if (report.archived?.files.length) lines.push(`Old cloud search index moved into ${join(report.archived.dir, 'brain', '.embeddings')}: ${report.archived.files.join(', ')} (${(report.archived.bytes / 1024 / 1024).toFixed(1)} MB; nothing reads it since cloud search left recall).`);
  lines.push(...backupAndUndoLines(report, bytes));
  lines.push('The move to V2 itself cannot be turned off.');
  for (const w of report.warnings ?? []) lines.push(`Warning: ${w}`);
  return lines;
}

export function registerMemoryV2Command(memory: Command): void {
  const v2 = memory
    .command('v2')
    .description('The new memory (V2): see whether this project moved and what the move did');

  v2
    .command('status')
    .description("Show this project's memory version and the move's report (read-only)")
    .option('--json', 'Emit JSON')
    .action((opts: { json?: boolean }) => {
      const root = ensureContextRoot();
      const info = memoryVersion(root);
      const report = readStoredReport(root);
      const pressedHere = memoryV2PressedAt(root);
      const backupBytesNow = report?.backupDir ? folderBytes(report.backupDir) || null : null;
      // What the move really did, counted now (never the fixed text of a "done").
      const outcome = info.version === 2 ? moveOutcome(root, report) : null;
      if (opts.json) {
        console.log(JSON.stringify({
          ...info,
          ...(outcome ? { outcome } : {}),
          ...(report ? { report: { ...report, ...(backupBytesNow !== null ? { backupBytes: backupBytesNow } : {}) } } : {}),
          ...(pressedHere ? { pressedHere } : {}),
        }));
        return;
      }
      const lines = memoryV2StatusLines(info, report, pressedHere, backupBytesNow);
      if (outcome) lines.splice(1, 0, outcome.line);
      for (const line of lines) console.log(line);
    });
}
