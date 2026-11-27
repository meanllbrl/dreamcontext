/**
 * Block-level 3-way merge for a knowledge page body (decision 3 of the notebook plan).
 *
 * Not `merge3Bodies` (that merges by `##` section and normalizes spacing). Here a body is cut
 * into blocks on blank lines, and the separators are tokens of their own, kept byte-exact, so
 * joining the tokens back always gives the original bytes. diff3 over those tokens: a region
 * only one side changed takes that side; a region both changed the same way takes it; a region
 * both changed differently is a conflict, never auto-resolved. The merged text carries the
 * other side's (`theirs`) text in each conflict range, so "Use Claude's" is the merged text as
 * is and "Keep mine" swaps `mine` into each range.
 */
import { diffArrays } from 'diff';

/** Split into alternating block / separator tokens; `tokens.join('')` is the input. */
export function tokenizeBlocks(text: string): string[] {
  if (text === '') return [];
  return text.split(/(\n(?:[ \t]*\r?\n)+)/).filter((t) => t !== '');
}

interface Hunk {
  /** Base token range [start, end) this hunk replaces. */
  start: number;
  end: number;
  side: 'mine' | 'theirs';
}

function hunksOf(base: string[], side: string[], name: 'mine' | 'theirs'): Hunk[] {
  const out: Hunk[] = [];
  let bi = 0;
  let open: Hunk | null = null;
  for (const part of diffArrays(base, side)) {
    const n = part.count ?? part.value.length;
    if (part.added) {
      if (!open) open = { start: bi, end: bi, side: name };
    } else if (part.removed) {
      if (!open) open = { start: bi, end: bi, side: name };
      bi += n;
      open.end = bi;
    } else {
      if (open) { out.push(open); open = null; }
      bi += n;
    }
  }
  if (open) out.push(open);
  return out;
}

/** Map a base range of one side to that side's tokens, via a diff alignment. */
function sliceSide(base: string[], side: string[], start: number, end: number): string[] {
  // Walk the alignment: collect side tokens aligned with base tokens in [start, end), plus
  // insertions that sit inside or at the edges of that range.
  const out: string[] = [];
  let bi = 0;
  for (const part of diffArrays(base, side)) {
    const n = part.count ?? part.value.length;
    if (part.added) {
      if (bi >= start && bi <= end) out.push(...part.value);
    } else if (part.removed) {
      bi += n;
    } else {
      for (let k = 0; k < n; k++) {
        if (bi >= start && bi < end) out.push(part.value[k]);
        bi++;
      }
    }
  }
  return out;
}

export interface MergeConflict {
  /** Range [start, end) in `merged` (string offsets) holding `theirs`. */
  start: number;
  end: number;
  mine: string;
  theirs: string;
}

export interface MergeResult {
  merged: string;
  conflicts: MergeConflict[];
}

export function mergeKnowledgeBodies(base: string, mine: string, theirs: string): MergeResult {
  if (mine === theirs) return { merged: mine, conflicts: [] };
  if (mine === base) return { merged: theirs, conflicts: [] };
  if (theirs === base) return { merged: mine, conflicts: [] };

  const b = tokenizeBlocks(base);
  const m = tokenizeBlocks(mine);
  const t = tokenizeBlocks(theirs);
  const all = [...hunksOf(b, m, 'mine'), ...hunksOf(b, t, 'theirs')].sort(
    (x, y) => x.start - y.start || x.end - y.end,
  );

  // Group hunks into regions: overlapping or touching hunks fall into one region.
  const regions: Array<{ start: number; end: number; sides: Set<string> }> = [];
  for (const h of all) {
    const last = regions[regions.length - 1];
    if (last && h.start <= last.end) {
      last.end = Math.max(last.end, h.end);
      last.sides.add(h.side);
    } else {
      regions.push({ start: h.start, end: h.end, sides: new Set([h.side]) });
    }
  }

  let merged = '';
  const conflicts: MergeConflict[] = [];
  let bi = 0;
  for (const r of regions) {
    merged += b.slice(bi, r.start).join('');
    const mineText = sliceSide(b, m, r.start, r.end).join('');
    const theirsText = sliceSide(b, t, r.start, r.end).join('');
    if (r.sides.size === 1) {
      merged += r.sides.has('mine') ? mineText : theirsText;
    } else if (mineText === theirsText) {
      merged += mineText;
    } else {
      const start = merged.length;
      merged += theirsText;
      conflicts.push({ start, end: merged.length, mine: mineText, theirs: theirsText });
    }
    bi = r.end;
  }
  merged += b.slice(bi).join('');
  return { merged, conflicts };
}

/** "Keep mine": the merged text with `mine` in every conflict range. */
export function keepMine(merged: string, conflicts: readonly MergeConflict[]): string {
  let out = '';
  let at = 0;
  for (const c of [...conflicts].sort((a, b) => a.start - b.start)) {
    out += merged.slice(at, c.start) + c.mine;
    at = c.end;
  }
  return out + merged.slice(at);
}
