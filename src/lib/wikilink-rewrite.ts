import {
  closeSync,
  constants,
  existsSync,
  lstatSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import { randomBytes } from 'node:crypto';
import fg from './glob.js';

// Wikilink pattern — mirrors recall.ts:202 (do NOT refactor recall.ts).
// Matches [[target]], [[target|alias]], [[target#anchor]].
// The regex captures only the full wikilink text; target extraction happens
// by splitting on '|' and '#' (first token only = the link target slug).
const WIKILINK_RE = /\[\[([^\]]+)\]\]/g;

export interface WikilinkRemap {
  /** Old slug (path-relative to knowledge/, without .md). */
  from: string;
  /** New slug (path-relative to knowledge/, without .md). */
  to: string;
}

/**
 * Rewrite inbound [[wikilinks]] in all .md files under contextRoot that
 * reference any of the given slug remaps.
 *
 * Safety contract:
 *  - Skips rewriting inside fenced code blocks (``` ... ```).
 *  - Swaps ONLY the link target token; preserves |alias and #anchor verbatim.
 *  - Writes atomically (tmp + renameSync) for each changed file.
 *  - Returns the list of files changed (absolute paths).
 *
 * Slug format: path-relative per knowledge-index.ts:63 (e.g. 'data-structures/default').
 */
/**
 * A writer for one rewritten file: given the file and a transform over its full text, write the
 * result and return true when the file changed. The dashboard passes the knowledge page-write
 * gate here, so a move's rewrite never loses a concurrent save.
 */
export type WikilinkFileWriter = (file: string, transform: (content: string) => string) => boolean;

/** Default writer: lstat skip (never a symlink), temp opened O_EXCL|O_NOFOLLOW, rename. */
export const defaultWikilinkWriter: WikilinkFileWriter = (file, transform) => {
  try {
    if (!lstatSync(file).isFile()) return false;
  } catch {
    return false;
  }
  let content: string;
  try {
    content = readFileSync(file, 'utf-8');
  } catch {
    return false;
  }
  const rewritten = transform(content);
  if (rewritten === content) return false;
  const tmp = `${file}.wl-${process.pid}-${randomBytes(4).toString('hex')}.tmp`;
  try {
    const fd = openSync(tmp, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0), 0o644);
    try { writeSync(fd, rewritten); } finally { closeSync(fd); }
    renameSync(tmp, file);
    return true;
  } catch {
    // Delete the orphaned tmp file if the write/rename failed (the original
    // file is left untouched and is simply omitted from `changed`).
    try {
      if (existsSync(tmp)) unlinkSync(tmp);
    } catch { /* ignore */ }
    return false;
  }
};

export function rewriteWikilinks(
  contextRoot: string,
  remaps: WikilinkRemap[],
  writer: WikilinkFileWriter = defaultWikilinkWriter,
): string[] {
  if (remaps.length === 0) return [];

  // Build a fast lookup: oldSlug -> newSlug
  const remapMap = new Map<string, string>(remaps.map((r) => [r.from, r.to]));

  // App data (`apps/<slug>/`) is never read or rewritten: it is the app's, not the brain's
  // prose, and a link never leads the walk out of the brain.
  const files = fg.sync('**/*.md', {
    cwd: contextRoot,
    absolute: true,
    ignore: ['node_modules/**', 'apps/**'],
    caseSensitiveMatch: false,
    followSymbolicLinks: false,
  });

  const changed: string[] = [];

  for (const file of files) {
    // Symlinked files are never read or rewritten (the walk lstats each one).
    try {
      if (!lstatSync(file).isFile()) continue;
    } catch {
      continue;
    }
    try {
      if (writer(file, (content) => rewriteFileContent(content, remapMap))) changed.push(file);
    } catch {
      /* a file that cannot be rewritten is left as it was */
    }
  }

  return changed;
}

/**
 * Rewrite wikilink targets in a single file's content string.
 * Exported for testing.
 * Skips content inside fenced code blocks (``` ... ```).
 */
export function rewriteFileContent(
  content: string,
  remapMap: Map<string, string>,
): string {
  // Split the file into fenced-code-block segments and normal text segments.
  // We only rewrite normal text segments.
  const segments = splitOnCodeFences(content);

  const rewrittenSegments = segments.map((seg) => {
    if (seg.isFenced) return seg.text;
    return seg.text.replace(WIKILINK_RE, (match, inner: string) => {
      // inner = target | target|alias | target#anchor | target#anchor|alias
      // The link target is the part before '|' and before '#'
      // Format: [[target]], [[target|alias]], [[target#anchor]], [[target#anchor|alias]]
      const pipeIdx = inner.indexOf('|');
      const hashIdx = inner.indexOf('#');

      let target: string;
      let rest: string; // everything after the target (|alias, #anchor, or both)

      if (pipeIdx !== -1 && hashIdx !== -1 && hashIdx < pipeIdx) {
        // Has anchor before alias: [[target#anchor|alias]]
        target = inner.slice(0, hashIdx);
        rest = inner.slice(hashIdx); // keep '#anchor|alias'
      } else if (pipeIdx !== -1) {
        // Has alias (no anchor before it): [[target|alias]]
        target = inner.slice(0, pipeIdx);
        rest = inner.slice(pipeIdx); // keep '|alias'
      } else if (hashIdx !== -1) {
        // Has anchor but no alias: [[target#anchor]]
        target = inner.slice(0, hashIdx);
        rest = inner.slice(hashIdx); // keep '#anchor'
      } else {
        target = inner;
        rest = '';
      }

      // `.trim()` is load-bearing for CRLF files: on `\r\n` content the line
      // splits leave a trailing `\r`, so a line-final `[[slug]]` yields a target
      // of `slug\r` — trimming restores the exact slug used as the remap key.
      const newTarget = remapMap.get(target.trim());
      if (!newTarget) return match; // not in remaps, leave unchanged
      return `[[${newTarget}${rest}]]`;
    });
  });

  // Join with '\n' (NOT ''): splitOnCodeFences partitions the file's lines and
  // each segment was reconstructed with `lines.join('\n')`, so the single line
  // break BETWEEN adjacent segments lives in neither. Concatenating segments
  // directly drops that newline at every fence boundary (eating blank lines and
  // even merging the text/fence lines). Because the segments are a contiguous
  // partition of all lines, `segments.join('\n')` is identical to the original
  // content when nothing is remapped — i.e. the round-trip is lossless.
  return rewrittenSegments.join('\n');
}

// ─── Internal helpers ─────────────────────────────────────────────────────────

interface Segment {
  text: string;
  isFenced: boolean;
}

/**
 * Split content into alternating non-fenced and fenced segments.
 * Fenced blocks start and end on lines whose trimmed content starts with ```.
 */
function splitOnCodeFences(content: string): Segment[] {
  const segments: Segment[] = [];
  // Use a line-by-line approach to detect fence boundaries reliably
  const lines = content.split('\n');
  let inFence = false;
  let current: string[] = [];

  for (const line of lines) {
    const trimmed = line.trimStart();
    if (!inFence && trimmed.startsWith('```')) {
      // Opening fence (may carry an info string e.g. ```ts): flush non-fenced
      // text, start fenced block.
      if (current.length > 0) {
        segments.push({ text: current.join('\n'), isFenced: false });
        current = [];
      }
      inFence = true;
      current.push(line);
    } else if (inFence && /^`{3,}\s*$/.test(trimmed)) {
      // Closing fence: ONLY a backticks-only line closes (per CommonMark a
      // closing fence carries no info string). A line like ```ts while already
      // inside a fence is content, not a close — so a wikilink after a nested
      // language-tagged line is NOT wrongly un-fenced and rewritten.
      current.push(line);
      segments.push({ text: current.join('\n'), isFenced: true });
      current = [];
      inFence = false;
    } else {
      current.push(line);
    }
  }

  if (current.length > 0) {
    segments.push({ text: current.join('\n'), isFenced: inFence });
  }

  return segments;
}
