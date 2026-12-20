import { existsSync, lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { bulletId, splitBullets } from './memory-record.js';
import { MEMORY_REL } from './memory-index.js';
import { readMemoryTagsRaw } from './memory-tags.js';
import {
  NEAR_TWIN, appendRecordEvent, bulletSuperseded, deterministicId, loadFold, newEid, recordKey, textSimilarity, writeRecord, type RecordKind,
} from './records-store.js';

/**
 * The move to V2 carries the memory notes into records (plan v2-tasima-kok).
 *
 * V2's record is the one home of a fact or decision (plan hafiza-yeni-yon D7) and the core is built
 * from records (C8). Before this step the press only tagged, so a moved brain kept its decisions and
 * known issues as prose bullets of `core/2.memory.md`, the Records page showed none of them, and the
 * owner was told "notes are kept as records" about notes that were not.
 *
 * Each bullet of `core/2.memory.md` becomes ONE record that supersedes that bullet (its text bound to
 * the supersede, the way `memory write --supersedes <bullet id>` does), so the note has one home: the
 * session start's memory section stops printing the bullet and the core and recall serve the record.
 * Once the brain is V2 the move also takes the carried bullets out of the prose
 * ({@link pruneCarriedNotes}): a moved brain has no sleep right after it (the settle session may not
 * sleep, auto-sleep may be off), and the owner had to delete them by hand (19 Dec). Every word stays:
 * in the supersede's text in the store and in the move's backup.
 *
 * Deterministic and idempotent: the record id is the hash of its kind and key (two Macs moving the
 * same brain write one record), its source names the bullet, and a bullet already superseded, or a
 * note already held by a live record, is skipped. A rerun writes nothing.
 *
 * Kept as files (not records): the soul (identity), the extended core files (style, stack, flow:
 * reference documents), knowledge, the person file, rules (the Rules page). They are read whole or by
 * heading, as before.
 */

export interface NotesMove {
  /** Bullets that became records in this run. */
  moved: Array<{ bullet: string; record: string; kind: RecordKind }>;
  /** Bullets left as prose: already superseded, or empty after cleaning. */
  skipped: number;
}

export interface NotesMoveOpts {
  now?: Date;
  home?: string;
  /** The move's run id, carried on every event. */
  run?: string;
  /** List what would move, write nothing. */
  dryRun?: boolean;
}

/** Bullet date `(2026-12-17, …)` or `(since 2026-11-13)`: the note's own time, else null. */
function noteDate(text: string): string | null {
  const m = /\((?:since\s+)?(\d{4}-\d{2}-\d{2})\b/.exec(text);
  if (!m) return null;
  const t = Date.parse(`${m[1]}T12:00:00.000Z`);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

/** One line, markdown bold and list nesting removed; every word kept. */
export function noteText(bulletText: string): string {
  return bulletText
    .split('\n').map((l) => l.trim()).filter(Boolean).join(' ')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/** A heading names decisions → `decision`; anything else (known issues, notes) → `fact`. */
function kindOf(heading: string): RecordKind {
  return /decision|karar/i.test(heading) ? 'decision' : 'fact';
}

/** ★★★ or a warning mark: the note the core lists first. */
function confidenceOf(text: string): number {
  return /★★★|⚠️/.test(text) ? 0.9 : 0.7;
}

/** Notes the move has carried into records so far (distinct bullets, read from the store). Never throws. */
export function notesCarried(root: string): number {
  try {
    const prefix = `file:${MEMORY_REL}#`;
    const seen = new Set<string>();
    for (const e of loadFold(root).fold.events) {
      if (e.by !== 'migration' || (e.ev !== 'write' && e.ev !== 'supersede')) continue;
      if (typeof e.source === 'string' && e.source.startsWith(prefix)) seen.add(e.source);
    }
    return seen.size;
  } catch { return 0; }
}

const isLink = (p: string): boolean => { try { return lstatSync(p).isSymbolicLink(); } catch { return false; } };

/** Carry `core/2.memory.md`'s bullets into records (see the module note). Throws only on a store write failure. */
export function moveNotesToRecords(root: string, opts: NotesMoveOpts = {}): NotesMove {
  const out: NotesMove = { moved: [], skipped: 0 };
  const file = join(root, MEMORY_REL);
  if (!existsSync(file) || isLink(file) || isLink(join(root, 'core'))) return out;
  const md = readFileSync(file, 'utf-8');
  const bullets = splitBullets(md);
  if (bullets.length === 0) return out;
  // A lead-in and its list are one note the press could not fold into one bullet: they stay prose.
  const grouped = leadInGroupLines(md);
  const now = opts.now ?? new Date();
  const tags = readMemoryTagsRaw(root).entries;
  let fold = loadFold(root).fold;
  const storeOpts = opts.home ? { home: opts.home } : {};

  for (const b of bullets) {
    const id = bulletId(MEMORY_REL, b.heading, b.lead, b.ordinal);
    const text = noteText(b.text);
    if (!text || grouped.has(b.line) || bulletSuperseded(fold, id, b.text)) { out.skipped += 1; continue; }
    const kind = kindOf(b.heading);
    const key = recordKey(kind, text);
    // A live project record already says this note (written by hand or by sleep): the bullet is
    // superseded by THAT record, never a second record of the same thing.
    const twin = [...fold.records.values()].find((r) => r.status === 'live' && r.scope === 'project' && r.kind !== 'alert' && r.kind !== 'check'
      && (r.key === key || textSimilarity(r.text, text) >= NEAR_TWIN));
    const recordId = twin?.id ?? deterministicId(kind, key);
    if (opts.dryRun) {
      out.moved.push({ bullet: id, record: recordId, kind: twin?.kind ?? kind });
      continue;
    }
    const at = noteDate(b.text) ?? now.toISOString();
    const source = `file:${MEMORY_REL}#${id}`;
    if (twin) {
      appendRecordEvent(root, {
        eid: newEid(), id, ev: 'supersede', at: now.toISOString(), by: 'migration', successor: twin.id, targetText: b.text,
        because: 'moved to V2: a record already holds this note', source, ...(opts.run ? { run: opts.run } : {}),
      }, storeOpts);
      out.moved.push({ bullet: id, record: twin.id, kind: twin.kind });
      fold = loadFold(root).fold;
      continue;
    }
    const tag = tags[id];
    const paths = tag && !tag.removed ? (tag.paths ?? []) : [];
    const res = writeRecord(root, {
      id: recordId,
      text,
      kind,
      by: 'migration',
      scope: 'project',
      at,
      confidence: confidenceOf(b.text),
      ...(paths.length > 0 ? { paths } : {}),
      ...(opts.run ? { run: opts.run } : {}),
      source,
      supersedes: id,
      targetText: b.text,
      because: 'moved to V2: the note is kept as a record',
    }, { now, ...storeOpts });
    if (res.action === 'noop') { out.skipped += 1; continue; }
    out.moved.push({ bullet: id, record: res.id, kind });
    fold = loadFold(root).fold;
  }
  return out;
}

// ─── Paragraph notes (a brain that writes notes without a list marker) ──────

const isBlank = (l: string): boolean => l.trim() === '';
const isHeading = (l: string): boolean => /^#{1,6}\s/.test(l);
const isFence = (l: string): boolean => /^\s*(```|~~~)/.test(l);
/** A top-level list item (column 0), as {@link splitBullets} reads one. */
const isListItem = (l: string): boolean => /^(?:[-*+]|\d+[.)])\s/.test(l);
/** A line that starts something other than paragraph text: heading, list, quote, rule, comment, table, fence. */
const startsBlock = (l: string): boolean =>
  isHeading(l) || isFence(l) || /^\s*(?:[-*+]|\d+[.)])\s/.test(l) || /^\s*>/.test(l) || /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(l) || /^\s*<!--/.test(l) || /^\s*\|/.test(l);
/** Text that introduces what follows it: it ends with a colon (bold markers aside). */
const endsLeadIn = (text: string): boolean => /:\s*\**\s*$/.test(text.split('\n').pop() ?? '');

/** From line `from` (0-based, a list item), the end (exclusive) of the tight list there: items and their indented lines, to the first blank or other line. */
function tightListEnd(lines: string[], from: number): number {
  let j = from;
  while (j < lines.length && (isListItem(lines[j]!) || (j > from && /^\s+\S/.test(lines[j]!)))) j++;
  return j;
}

/**
 * 1-based start lines of the bullets of a lead-in group: a line ending with a colon (a paragraph or
 * a bullet: "Still open:", "**Key decisions:**") and the tight list right under it (at most one
 * blank line between; an item opening with its own bold lead ends it). The lead-in and its items are ONE note: the move never carries or cuts them
 * piece by piece, so a record never says "Still open:" alone and an item never loses what it was
 * listed under (review 19 Dec: 23 such lead-ins in three of the owner's brains). Pure.
 */
export function leadInGroupLines(markdown: string): Set<number> {
  const lines = markdown.split(/\r?\n/);
  const bullets = splitBullets(markdown);
  const group = new Set<number>();
  for (let n = 0; n < bullets.length; n++) {
    const b = bullets[n]!;
    const prev = n > 0 ? bullets[n - 1]! : null;
    // The nearest non-blank line above, past at most one blank line (1-based line number).
    let above = b.line - 1;
    if (above >= 1 && isBlank(lines[above - 1]!)) above -= 1;
    if (above < 1 || isBlank(lines[above - 1]!)) continue;
    if (prev && prev.endLine === above) {
      // Right under another bullet: a lead-in bullet opens a group; an item of a group goes on in it while tight.
      if (endsLeadIn(prev.text)) { group.add(prev.line); group.add(b.line); }
      // An item that opens with its own bold lead is a note of its own: the group ends before it.
      else if (group.has(prev.line) && above === b.line - 1 && !b.text.startsWith('**')) group.add(b.line);
      continue;
    }
    const l = lines[above - 1]!;
    if (!startsBlock(l) && !/^\s/.test(l) && endsLeadIn(l)) group.add(b.line);
  }
  return group;
}

/**
 * `markdown` with every top-level note written as a paragraph turned into a top-level bullet, when it
 * is one: a paragraph that opens with bold (`**Lead** (date): body`, a real project's memory file), or a
 * lead-in paragraph ending with a colon whose tight list follows (at most one blank line between).
 * `- ` goes before its first line and two spaces before each of its other lines; a lead-in's list is
 * indented into it, so the lead-in and its items become ONE note. No word changes; every bullet that
 * is not absorbed keeps its text and id, else the markdown comes back unchanged with `converted: 0`.
 * Any other paragraph, a quote, a comment or anything indented stays as it is. Pure.
 */
export function paragraphNotesAsBullets(markdown: string): { text: string; converted: number } {
  const lines = markdown.split('\n');
  let i = 0;
  if (lines[0]?.trim() === '---') {
    const end = lines.findIndex((l, n) => n > 0 && l.trim() === '---');
    if (end > 0) i = end + 1;
  }
  let converted = 0;
  let fence = false;
  const out = [...lines];
  const absorbed = new Set<number>(); // 1-based lines of list items folded into a lead-in
  const spans: Array<{ line: number; endLine: number }> = []; // each lead-in's bullet must cover its list
  for (; i < lines.length; i++) {
    const l = lines[i]!;
    if (isFence(l)) { fence = !fence; continue; }
    if (fence) continue;
    const prev = i > 0 ? lines[i - 1]! : '';
    const starts = !isBlank(l) && !startsBlock(l) && !/^\s/.test(l) && (i === 0 || isBlank(prev) || isHeading(prev) || /^\s*<!--.*-->\s*$/.test(prev));
    if (!starts) continue;
    let p = i + 1;
    while (p < lines.length && !isBlank(lines[p]!) && !startsBlock(lines[p]!)) p++;
    const k = p < lines.length && isBlank(lines[p]!) ? p + 1 : p; // the list may sit one blank line below
    const leadIn = endsLeadIn(lines[p - 1]!) && k < lines.length && isListItem(lines[k]!);
    if (!l.startsWith('**') && !leadIn) { i = p - 1; continue; }
    out[i] = `- ${l}`;
    for (let n = i + 1; n < p; n++) out[n] = `  ${lines[n]!}`;
    converted += 1;
    if (!leadIn) { i = p - 1; continue; }
    const end = tightListEnd(lines, k);
    for (let n = k; n < end; n++) {
      if (isListItem(lines[n]!)) absorbed.add(n + 1);
      out[n] = `  ${lines[n]!}`;
    }
    spans.push({ line: i + 1, endLine: end });
    i = end - 1;
  }
  if (converted === 0) return { text: markdown, converted: 0 };
  const text = out.join('\n');
  const key = (b: { heading: string; lead: string; ordinal: number }): string => `${b.heading}\u0000${b.lead}\u0000${b.ordinal}`;
  const before = splitBullets(markdown).filter((b) => !absorbed.has(b.line));
  const afterList = splitBullets(text);
  const after = new Map(afterList.map((b) => [key(b), b.text]));
  if (afterList.length !== before.length + converted) return { text: markdown, converted: 0 };
  for (const b of before) if (after.get(key(b)) !== b.text) return { text: markdown, converted: 0 };
  for (const s of spans) if (!afterList.some((b) => b.line === s.line && b.endLine === s.endLine)) return { text: markdown, converted: 0 };
  return { text, converted };
}

/**
 * Write {@link paragraphNotesAsBullets} into `core/2.memory.md`, so the move tags, carries and takes
 * out a paragraph note like any bullet (a real project, 19 Dec: none of its nine notes was a bullet, so the
 * move carried nothing and still said "carried"). Called by the press after its backup. Never throws;
 * returns how many notes it turned into bullets.
 */
export function bulletParagraphNotes(root: string): number {
  try {
    const file = join(root, MEMORY_REL);
    if (!existsSync(file) || isLink(file) || isLink(join(root, 'core'))) return 0;
    const text = readFileSync(file, 'utf-8');
    const conv = paragraphNotesAsBullets(text);
    if (conv.converted === 0) return 0;
    if (readFileSync(file, 'utf-8') !== text) return 0;
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    try {
      writeFileSync(tmp, conv.text, 'utf-8');
      renameSync(tmp, file);
    } catch {
      try { rmSync(tmp, { force: true }); } catch { /* gone */ }
      return 0;
    }
    return conv.converted;
  } catch { return 0; }
}

// ─── Taking the carried notes out of the prose ──────────────────────────────

/**
 * `markdown` without the top-level bullets that start on the given 1-based lines (each with its
 * continuation lines; see {@link splitBullets}). Every other line stays byte for byte. Null when the
 * cut would change any other bullet (its heading, text or place among same-lead bullets, so its id):
 * the caller then writes nothing. Pure.
 */
export function withoutBullets(markdown: string, starts: ReadonlySet<number>): string | null {
  const bullets = splitBullets(markdown);
  const cut = bullets.filter((b) => starts.has(b.line));
  if (cut.length === 0) return markdown;
  const lines = markdown.split('\n');
  const drop = new Set<number>();
  for (const b of cut) for (let n = b.line; n <= b.endLine; n++) drop.add(n - 1);
  const next = lines.filter((_, i) => !drop.has(i)).join('\n');
  const want = bullets.filter((b) => !starts.has(b.line));
  const got = splitBullets(next);
  if (got.length !== want.length) return null;
  for (let i = 0; i < got.length; i++) {
    const a = got[i]!; const w = want[i]!;
    if (a.heading !== w.heading || a.text !== w.text || a.lead !== w.lead || a.ordinal !== w.ordinal) return null;
  }
  return next;
}

export interface NotesPrune {
  /** Bullets taken out of `core/2.memory.md` (their words are in the store and the backup). */
  removed: number;
  /** The cut was refused: it would have changed another note. Nothing was written. */
  refused?: boolean;
}

/**
 * Take out of `core/2.memory.md` every bullet a record replaced, when the store keeps the bullet's
 * own words (the supersede's text is what the bullet says now, whitespace aside): those bullets are
 * already hidden from every V2 reader, so this changes no answer, only the file. A bullet superseded
 * with no text kept, edited since (even by one word or sign), or part of a lead-in group, stays. Frontmatter, headings and every other line stay byte for
 * byte; a cut that would shift another bullet's id writes nothing. Run only on a V2 brain. Never throws.
 */
export function pruneCarriedNotes(root: string, opts: { dryRun?: boolean } = {}): NotesPrune {
  try {
    const file = join(root, MEMORY_REL);
    if (!existsSync(file) || isLink(file) || isLink(join(root, 'core'))) return { removed: 0 };
    const text = readFileSync(file, 'utf-8');
    const fold = loadFold(root).fold;
    const grouped = leadInGroupLines(text);
    const ws = (t: string): string => t.replace(/\s+/g, ' ').trim();
    const starts = new Set<number>();
    for (const b of splitBullets(text)) {
      // Cut only when the store holds these exact words (hiding may match loosely; deleting never does),
      // and never one piece of a lead-in group.
      const kept = fold.supersededBullets.get(bulletId(MEMORY_REL, b.heading, b.lead, b.ordinal))?.text;
      if (kept && ws(kept) === ws(b.text) && !grouped.has(b.line)) starts.add(b.line);
    }
    if (starts.size === 0) return { removed: 0 };
    const next = withoutBullets(text, starts);
    if (next === null) return { removed: 0, refused: true };
    if (opts.dryRun) return { removed: starts.size };
    // Someone wrote the file since we read it: leave it, the next run sees the new text.
    if (readFileSync(file, 'utf-8') !== text) return { removed: 0 };
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    try {
      writeFileSync(tmp, next, 'utf-8');
      renameSync(tmp, file);
    } catch {
      try { rmSync(tmp, { force: true }); } catch { /* gone */ }
      return { removed: 0 };
    }
    return { removed: starts.size };
  } catch { return { removed: 0 }; }
}
