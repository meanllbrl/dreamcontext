/**
 * The owner's ratings as memory records (plan puan-hafiza D5, C4): the rule channel's twin. Every
 * rating on the project's scorecard (this Mac's, machine-local, never synced) becomes ONE record of
 * type `example`: what he thought (<=2★ wrong, 3★ mixed, >=4★ right), the day, the work's title,
 * the lessons it taught, the rule it broke and the recording agent's reading.
 *
 * G1: his raw note is never in a record (it reaches only the rated subject's own block, D2).
 * Audience: a member's rating is `scope: member` (`source.file: member:<slug>`), so only that
 * member's sessions see it; the Super's is the person layer (`person:<gate>`, `project` with no
 * person layout), `source.file: scorecard:super`, dropped for every member session (C5).
 * Paths: only the paths of the rule a `dup:`/`rule:` flag links it to; no other path is made up.
 * Global members' cards are not read (D8). Never throws, never writes.
 */
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname } from 'node:path';
import { readCardNoWrite } from './agents/scorecard-peek.js';
import { dataLine, ratedItems, shownTitle, verdictOf, VERDICT_LABEL, type RatedItem } from './agents/rating-items.js';
import { slugKey, type MemoryLink, type MemoryRecord, type MemoryScope } from './memory-record.js';
import { loadWhenFor } from './memory-paths.js';

/** The Super's records' store name (C5 drops it for a member session). */
export const SUPER_RATING_SOURCE = 'scorecard:super';

/** `rt-<10 hex>` of the subject and the run key: stable across re-rates and rebuilds. */
export function ratingRecordId(subject: string, runKey: string): string {
  return `rt-${createHash('sha1').update(`${subject}\u0000${runKey}`).digest('hex').slice(0, 10)}`;
}

const VERDICT_WORD = { wrong: 'wrong', mixed: 'mixed', right: 'right' } as const;

/** One rating's record. Pure. `rulePaths`: each rule id's known paths (from the rule records). */
export function ratingToRecord(
  subject: string, runKey: string, stars: number, title: string, day: string, at: string, items: readonly RatedItem[],
  audience: { scope: MemoryScope; learnedBy: string }, rulePaths: ReadonlyMap<string, readonly string[]>,
): MemoryRecord {
  const verdict = verdictOf(stars);
  const links: MemoryLink[] = [];
  const paths: string[] = [];
  const lines: string[] = [`${VERDICT_WORD[verdict]} (${VERDICT_LABEL[verdict]}, ${stars}★) · ${day || '?'} · ${dataLine(title, 80) || 'untitled'}`];
  for (const it of items) {
    if (it.state === 'hidden') continue; // nothing is shown of it (undone, being written, a rule wins, a risk): no reading, no link
    if (it.state === 'lesson') lines.push(`Lesson: ${dataLine(it.lesson, 300)}`);
    if (it.state === 'dup') lines.push(`Broke rule ${it.rules.join(', ')}: ${dataLine(it.lesson, 300)}`);
    // His note with no lesson: its short reading, as his block shows it (never his sentence).
    if (it.state === 'note' && it.gist && !(it.noteByAgent && it.reading)) lines.push(`What he said, in short: ${dataLine(it.gist, 400)}`);
    if (it.reading) lines.push(`What happened (the recording agent's reading, not his words): ${dataLine(it.reading, 600)}`);
    // Every rule a flag names links it, held or not: the rule is what the rating is about.
    for (const id of it.rules) {
      const kind: MemoryLink['kind'] = it.state === 'dup' ? 'same' : 'contradicts';
      if (!links.some((l) => l.id === id)) links.push({ kind, id });
      for (const p of rulePaths.get(id) ?? []) if (!paths.includes(p)) paths.push(p);
    }
  }
  const head = `${VERDICT_LABEL[verdict]} (${stars}★): ${dataLine(title, 80) || 'untitled'}`;
  return {
    id: ratingRecordId(subject, runKey),
    title: head,
    key: slugKey(`${verdict} ${title}`),
    paths,
    unknownPaths: [],
    loadWhen: paths.length > 0 ? loadWhenFor(paths) : 'as the rated agent\'s own block (not on an event path)',
    type: 'example',
    scope: audience.scope,
    learnedBy: audience.learnedBy,
    severity: 'normal',
    always: false,
    links,
    source: { file: subject === 'super' ? SUPER_RATING_SOURCE : `member:${subject}`, anchor: runKey, at },
    status: 'active',
    text: lines.join('\n'),
    eventLoaded: paths.length > 0,
  };
}

/** Every rating of the project's scorecard as an `example` record. Never throws. */
export function ratingRecords(
  contextRoot: string,
  opts: { gate: string | null; home?: string; rulePaths?: ReadonlyMap<string, readonly string[]>; nowMs?: number },
): MemoryRecord[] {
  const home = opts.home ?? homedir();
  const file = readCardNoWrite(dirname(contextRoot), home);
  if (!file) return [];
  const out: MemoryRecord[] = [];
  const nowMs = opts.nowMs ?? Date.now();
  const rulePaths = opts.rulePaths ?? new Map<string, readonly string[]>();
  for (const [subject, card] of Object.entries(file.members)) {
    const audience = subject === 'super'
      ? { scope: (opts.gate ? `person:${opts.gate}` : 'project') as MemoryScope, learnedBy: opts.gate ? `person:${opts.gate}` : 'agent' }
      : { scope: 'member' as MemoryScope, learnedBy: opts.gate ? `person:${opts.gate}` : 'agent' };
    let items: RatedItem[] = [];
    try { items = ratedItems(card, nowMs); } catch { items = []; }
    for (const [runKey, r] of Object.entries(card.ratings)) {
      try {
        const mine = items.filter((it) => it.runKey === runKey);
        const day = (typeof r.runAt === 'string' ? r.runAt : typeof r.at === 'string' ? r.at : '').slice(0, 10);
        out.push(ratingToRecord(subject, runKey, r.stars, shownTitle(runKey, r), day, typeof r.at === 'string' ? r.at : '', mine, audience, rulePaths));
      } catch { /* one bad rating is no record */ }
    }
  }
  return out;
}
