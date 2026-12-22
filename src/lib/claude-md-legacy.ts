import { chmodSync, constants, copyFileSync, lstatSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';

/**
 * The block older dreamcontext versions wrote into a project's CLAUDE.md, before the
 * `dreamcontext:claude` fence existed. Exact markers only: the AGENTS.md start marker carries a
 * suffix and never matches `LEGACY_START`, while its end marker is the same string as
 * `LEGACY_END`, so blocks are counted by the start marker alone.
 */
export const LEGACY_START = '<!-- dreamcontext:start -->';
export const LEGACY_END = '<!-- dreamcontext:end -->';

export type LegacyPlan =
  | { kind: 'none' }
  | { kind: 'ambiguous'; reason: string }
  | { kind: 'change'; next: string; legacy: 'removed' | 'migrated' };

function countOf(text: string, needle: string): number {
  let n = 0;
  for (let i = text.indexOf(needle); i !== -1; i = text.indexOf(needle, i + needle.length)) n++;
  return n;
}

/**
 * Decide what happens to the old marked block of one CLAUDE.md text. Pure.
 *
 * - No exact start marker: nothing to do.
 * - Two or more start markers, a start with no end after it, or a block that overlaps the
 *   current fence: ambiguous, the text is left as it is.
 * - The block sits inside the current fence: nothing to do here (the fence refresh rewrites
 *   the fence body itself).
 * - The current fence exists elsewhere: the block and the line breaks right after it go.
 * - No current fence: the block is replaced in place by `currentBlockSpan`, so the project
 *   keeps its dreamcontext instructions.
 *
 * Every byte before the block is kept; the text after it is kept too (minus, on removal, the
 * line breaks that separated it from the block).
 */
export function planLegacyMigration(
  content: string,
  fenceStart: string,
  fenceEnd: string,
  currentBlockSpan: string,
): LegacyPlan {
  const starts = countOf(content, LEGACY_START);
  if (starts === 0) return { kind: 'none' };
  if (starts > 1) return { kind: 'ambiguous', reason: 'more than one old dreamcontext:start block' };

  const start = content.indexOf(LEGACY_START);
  const endMarker = content.indexOf(LEGACY_END, start + LEGACY_START.length);
  if (endMarker === -1) return { kind: 'ambiguous', reason: 'an old dreamcontext:start marker with no end marker' };
  const end = endMarker + LEGACY_END.length;

  const fStart = content.indexOf(fenceStart);
  const fEnd = fStart === -1 ? -1 : content.indexOf(fenceEnd, fStart + fenceStart.length);
  const fenceComplete = fStart !== -1 && fEnd !== -1;
  if (fenceComplete) {
    const fenceStop = fEnd + fenceEnd.length;
    if (start > fStart && end <= fEnd) return { kind: 'none' };
    const overlaps = start < fenceStop && end > fStart;
    if (overlaps) return { kind: 'ambiguous', reason: 'the old dreamcontext block overlaps the current block' };
    const after = content.slice(end).replace(/^(?:\r?\n)+/, '');
    return { kind: 'change', next: content.slice(0, start) + after, legacy: 'removed' };
  }
  if (fStart !== -1) return { kind: 'ambiguous', reason: 'the current block has a start marker with no end marker' };
  return {
    kind: 'change',
    next: content.slice(0, start) + currentBlockSpan + content.slice(end),
    legacy: 'migrated',
  };
}

function backupPath(target: string): string {
  const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  return `${target}.bak-${ts}`;
}

export interface SafeWriteResult {
  ok: boolean;
  backup?: string;
  warning?: string;
}

/** Test seams: let a test make one filesystem step fail. Never set in production. */
export const legacyWriteHooks: { beforeBackup?: () => void; beforeRename?: () => void } = {};

/**
 * Write `next` over `target` with a backup first: the original is copied (never over an
 * existing backup) and keeps its mode; no backup, no write. The new text goes to a temp file
 * beside the target carrying the original mode, then is renamed over it; any failure removes
 * the temp file and leaves the target as it was. Never throws.
 */
export function writeWithBackup(target: string, next: string): SafeWriteResult {
  let mode: number;
  try {
    const st = lstatSync(target);
    if (!st.isFile()) return { ok: false, warning: `${target} is not a regular file; left untouched` };
    mode = st.mode & 0o7777;
  } catch (e) {
    return { ok: false, warning: `could not read ${target}: ${(e as Error).message}` };
  }

  let backup = backupPath(target);
  try {
    legacyWriteHooks.beforeBackup?.();
    try {
      copyFileSync(target, backup, constants.COPYFILE_EXCL);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      backup = `${backup}-${randomBytes(3).toString('hex')}`;
      copyFileSync(target, backup, constants.COPYFILE_EXCL);
    }
    chmodSync(backup, mode);
  } catch (e) {
    return { ok: false, warning: `no backup of ${target} (${(e as Error).message}); left untouched` };
  }

  const tmp = `${target}.dctmp-${process.pid}-${randomBytes(4).toString('hex')}`;
  try {
    writeFileSync(tmp, next, { encoding: 'utf-8', mode, flag: 'wx' });
    chmodSync(tmp, mode);
    legacyWriteHooks.beforeRename?.();
    renameSync(tmp, target);
  } catch (e) {
    try { rmSync(tmp, { force: true }); } catch { /* best effort */ }
    return { ok: false, backup, warning: `could not rewrite ${target} (${(e as Error).message}); left untouched` };
  }
  return { ok: true, backup };
}
