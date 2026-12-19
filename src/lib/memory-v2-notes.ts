import { existsSync, lstatSync, readFileSync } from 'node:fs';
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
 * session start's memory section stops printing the bullet, the core and recall serve the record, and
 * sleep later removes the bullet from the prose. The file keeps every word until then and the press's
 * backup keeps it forever: nothing is erased.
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
  const bullets = splitBullets(readFileSync(file, 'utf-8'));
  if (bullets.length === 0) return out;
  const now = opts.now ?? new Date();
  const tags = readMemoryTagsRaw(root).entries;
  let fold = loadFold(root).fold;
  const storeOpts = opts.home ? { home: opts.home } : {};

  for (const b of bullets) {
    const id = bulletId(MEMORY_REL, b.heading, b.lead, b.ordinal);
    const text = noteText(b.text);
    if (!text || bulletSuperseded(fold, id, b.text)) { out.skipped += 1; continue; }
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
