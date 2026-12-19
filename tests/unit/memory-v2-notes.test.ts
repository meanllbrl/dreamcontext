/**
 * The move to V2 carries the memory notes into records (plan v2-tasima-kok): each bullet of
 * `core/2.memory.md` becomes one record superseding it, once, with its tags; the prose file keeps its
 * words; a rerun writes nothing; a brain moved before this step gets it through `update`.
 * Fictional vault; a fake HOME per test.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { leadInGroupLines, moveNotesToRecords, noteText, notesCarried, paragraphNotesAsBullets, pruneCarriedNotes, withoutBullets } from '../../src/lib/memory-v2-notes.js';
import { bulletId, splitBullets } from '../../src/lib/memory-record.js';
import { buildMemoryIndex, MEMORY_REL } from '../../src/lib/memory-index.js';
import { bulletSuperseded, liveRecords, loadFold, resetRecordsMemo, writeRecord } from '../../src/lib/records-store.js';
import { clearMemoryVersionCache, writeMemoryV2Mark } from '../../src/lib/memory-version.js';
import { runMigrations } from '../../src/lib/migration-runner.js';
import { backupRoot, markNotesMoveDone, MEMORY_V2_SETTLE_INSTRUCTION, notesMoveMarked, runMemoryV2, runNotesMove } from '../../src/migrations/0.50.4-memory-v2.js';
import { recordsView } from '../../src/lib/memory-view.js';
import { activateMemoryV2, OLD_CLOUD_INDEX_FILES } from '../../src/lib/memory-v2-activate.js';
import { moveOutcome } from '../../src/lib/memory-v2-outcome.js';

const OWNER = 'fixture-owner';

const MEMORY = `---
name: active-decisions
type: memory
---

## Active Memory

> Ship events: \`core/CHANGELOG.json\`.

## Technical Decisions

- **★★★ Re-run the gates on the commit you ship** → \`patterns/build.md\`.
- **Lantern search stays keyword-only** (2026-12-17, 3 measurements): no gain from embeddings.

## Known Issues

- **The desktop app freezes its bundle at build time**: replace both copies,
  then reopen it (2026-11-29).
- **Never name the key folder in a command** (since 2026-11-30): the hook blocks it.
`;

let tmp: string;
let home: string;
let root: string;
const prevPerson = process.env.DREAMCONTEXT_PERSON;

function makeVault(): string {
  const r = join(tmp, 'lantern', '_dream_context');
  for (const d of ['core', 'knowledge', 'people', 'state']) mkdirSync(join(r, d), { recursive: true });
  writeFileSync(join(r, 'core', '0.soul.md'), '---\nname: soul\n---\n\n## Core\n\n- Lantern is a reading app.\n');
  writeFileSync(join(r, 'core', MEMORY_REL.split('/')[1]!), MEMORY);
  writeFileSync(join(r, 'core', 'RULES.json'), JSON.stringify({ version: 1, rules: [] }));
  writeFileSync(join(r, 'core', 'CHANGELOG.json'), '[]\n');
  writeFileSync(join(r, 'people', 'people.json'), JSON.stringify({ version: 1, people: { [OWNER]: { name: 'Fixture Owner', emails: ['owner@example.test'], role: 'owner' } } }));
  writeFileSync(join(r, 'state', '.config.json'), JSON.stringify({ setupVersion: '0.50.6' }));
  return r;
}

const bulletIds = (): string[] => splitBullets(readFileSync(join(root, MEMORY_REL), 'utf-8')).map((b) => bulletId(MEMORY_REL, b.heading, b.lead, b.ordinal));
const live = () => { resetRecordsMemo(); return liveRecords(loadFold(root).fold).filter((r) => r.kind !== 'alert'); };

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'v2-notes-'));
  home = join(tmp, 'home');
  mkdirSync(join(home, '.dreamcontext', 'me'), { recursive: true });
  writeFileSync(join(home, '.dreamcontext', 'me', 'me.json'), JSON.stringify({ emails: ['owner@example.test'] }));
  process.env.DREAMCONTEXT_PERSON = OWNER;
  clearMemoryVersionCache();
  resetRecordsMemo();
  root = makeVault();
});

afterEach(() => {
  if (prevPerson === undefined) delete process.env.DREAMCONTEXT_PERSON; else process.env.DREAMCONTEXT_PERSON = prevPerson;
  rmSync(tmp, { recursive: true, force: true });
});

describe('notes into records', () => {
  it('each bullet becomes one record that supersedes it; the prose file keeps every word', () => {
    const before = readFileSync(join(root, MEMORY_REL), 'utf-8');
    writeFileSync(join(root, 'core', 'memory-tags.json'), JSON.stringify({ version: 1, entries: { [bulletIds()[0]!]: { file: MEMORY_REL, paths: ['engineering/release'], at: '2026-01-01T00:00:00.000Z', run: 'sleep-20260101-abcdef' } } }));
    const res = moveNotesToRecords(root, { home, now: new Date('2026-12-19T10:00:00.000Z'), run: 'migrate-20261219-abcdef' });
    expect(res.moved).toHaveLength(4);
    expect(readFileSync(join(root, MEMORY_REL), 'utf-8')).toBe(before);

    const recs = live();
    expect(recs).toHaveLength(4);
    expect(recs.filter((r) => r.kind === 'decision')).toHaveLength(2);
    expect(recs.filter((r) => r.kind === 'fact')).toHaveLength(2);
    const gates = recs.find((r) => r.text.startsWith('★★★ Re-run the gates'))!;
    expect(gates.paths).toEqual(['engineering/release']);
    expect(gates.confidence).toBeGreaterThan(recs.find((r) => r.text.startsWith('Lantern search'))!.confidence);
    // Continuation lines joined, bold removed, nothing cut.
    expect(recs.map((r) => r.text)).toContain('The desktop app freezes its bundle at build time: replace both copies, then reopen it (2026-11-29).');
    // The note's own date is its time.
    expect(recs.find((r) => r.text.startsWith('Lantern search'))!.createdAt).toBe('2026-12-17T12:00:00.000Z');

    const { fold } = loadFold(root);
    for (const b of splitBullets(before)) expect(bulletSuperseded(fold, bulletId(MEMORY_REL, b.heading, b.lead, b.ordinal), b.text)).toBe(true);
    expect(notesCarried(root)).toBe(4);
  });

  it('a rerun writes nothing; ids are deterministic across two clones', () => {
    moveNotesToRecords(root, { home });
    const lines = readFileSync(join(root, 'core', 'records.jsonl'), 'utf-8');
    const again = moveNotesToRecords(root, { home });
    expect(again.moved).toEqual([]);
    expect(readFileSync(join(root, 'core', 'records.jsonl'), 'utf-8')).toBe(lines);

    const other = join(tmp, 'clone');
    mkdirSync(other);
    const root2 = (() => { const keep = root; root = join(other, '_dream_context'); mkdirSync(root, { recursive: true }); return keep; })();
    for (const d of ['core', 'state']) mkdirSync(join(root, d), { recursive: true });
    writeFileSync(join(root, MEMORY_REL), MEMORY);
    moveNotesToRecords(root, { home });
    const ids2 = live().map((r) => r.id).sort();
    root = root2;
    expect(live().map((r) => r.id).sort()).toEqual(ids2);
  });

  it('a note a live record already holds is superseded by that record, never written twice', () => {
    const held = writeRecord(root, { text: 'Lantern search stays keyword-only (2026-12-17, 3 measurements): no gain from embeddings.', kind: 'decision', by: 'agent' });
    const res = moveNotesToRecords(root, { home });
    expect(res.moved.find((m) => m.record === held.id)).toBeTruthy();
    expect(live().filter((r) => r.text.startsWith('Lantern search'))).toHaveLength(1);
  });

  it('the session-start memory section stops printing the moved bullets; the index serves the records', () => {
    writeMemoryV2Mark(root, { by: OWNER, now: new Date('2026-12-19T10:00:00.000Z') });
    clearMemoryVersionCache();
    moveNotesToRecords(root, { home });
    const idx = buildMemoryIndex(root, { gate: OWNER, home }).records;
    const bullets = idx.filter((r) => r.id.startsWith('b-') && r.source.file === MEMORY_REL);
    expect(bullets.every((b) => b.status === 'superseded')).toBe(true);
    expect(idx.some((r) => r.text?.includes('Lantern search stays keyword-only'))).toBe(true);
  });

  it('the Records page lists them', () => {
    moveNotesToRecords(root, { home });
    const v = recordsView(root, { home, gate: OWNER });
    expect(v.rows.filter((r) => r.status === 'current')).toHaveLength(4);
  });

  it('noteText keeps every word on one line', () => {
    expect(noteText('**A** b\n  c **d**')).toBe('A b c d');
  });
});

describe('notes into records: the update step for a brain moved before it', () => {
  it('V1: nothing; V2: carried once behind a backup, counted in the report, then done', () => {
    expect(runNotesMove(root, { home }).filesTouched).toEqual([]);
    expect(existsSync(join(root, 'core', 'records.jsonl'))).toBe(false);

    writeMemoryV2Mark(root, { by: OWNER, now: new Date('2026-12-19T10:00:00.000Z') });
    clearMemoryVersionCache();
    writeFileSync(join(root, 'state', '.memory-v2-report.json'), JSON.stringify({ press: 'pabc', at: '2026-12-19T10:00:00.000Z', by: OWNER, tagged: 0, leftForSleep: 49, backupDir: '/x', backupBytes: 1, recordsBefore: 1 }));
    const r = runNotesMove(root, { home });
    expect(r.failedCount ?? 0).toBe(0);
    expect(r.summary).toMatch(/^Carried 4 memory notes into records/);
    expect(readdirSync(backupRoot(home))).toHaveLength(1);
    expect(JSON.parse(readFileSync(join(root, 'state', '.memory-v2-report.json'), 'utf-8')).recordsMoved).toBe(4);
    expect(notesMoveMarked(root)).toBe(true);
    expect(runNotesMove(root, { home }).filesTouched).toEqual([]);

    // The tagging pass after the move skips the store's records (they are no rules): it never fails on them.
    expect(runMemoryV2(root, { home }).failedCount ?? 0).toBe(0);
    const again = runMigrations(root, '0.50.4', '0.50.4');
    expect(again).toMatchObject({ failedSteps: 0 });
    expect(live()).toHaveLength(4);
  });
});

describe('notes into records: the press', () => {
  it('a press carries the notes before its mark and names the count in its report', async () => {
    const res = await activateMemoryV2(root, { by: OWNER, home, now: new Date('2026-12-19T10:00:00.000Z'), localHalf: async () => ({ installed: [], removed: [] } as never) });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.report.recordsMoved).toBe(4);
    expect(live()).toHaveLength(4);
    expect(notesMoveMarked(root)).toBe(true);
  });
});

describe('the move outcome: counted by code, never a fixed "moved"', () => {
  it('nothing carried: named so, with the real numbers', () => {
    const o = moveOutcome(root, { tagged: 0, leftForSleep: 49 }, home);
    expect(o.verdict).toBe('nothing');
    expect(o.line).toMatch(/^Outcome: NOTHING CARRIED\. .*0 notes became records .*4 notes still only in core\/2\.memory\.md, 0 tagged, 49 left for sleep's tagging at the press; stayed files by design: soul and 0 other core files, 0 knowledge files, 0 rules\. This is not a finished move\.$/);
  });

  it('carried: every note a record; partial when some are still prose', () => {
    moveNotesToRecords(root, { home });
    expect(moveOutcome(root, { tagged: 3, leftForSleep: 0 }, home)).toMatchObject({ verdict: 'carried', recordsMoved: 4, notesLeft: 0, recordsNow: 4 });
    writeFileSync(join(root, MEMORY_REL), `${MEMORY}- **A new note written after the move**\n`);
    const o = moveOutcome(root, { tagged: 3, leftForSleep: 0 }, home, { light: true });
    expect(o).toMatchObject({ verdict: 'partial', notesLeft: 1 });
    expect(o.line).not.toMatch(/stayed files/);
  });

  it('after the notes step finished, a note sleep writes later is new prose, never "partly carried"', () => {
    writeMemoryV2Mark(root, { by: OWNER, now: new Date('2026-12-19T10:00:00.000Z') });
    clearMemoryVersionCache();
    runNotesMove(root, { home });
    writeFileSync(join(root, MEMORY_REL), `${MEMORY}- **A known issue sleep wrote after the move** (2026-12-20)\n`);
    expect(moveOutcome(root, { tagged: 0, leftForSleep: 0 }, home, { light: true })).toMatchObject({ verdict: 'carried', recordsMoved: 4, notesLeft: 0 });
  });
});

describe('the carried notes leave core/2.memory.md (19 Dec: the owner deleted them by hand)', () => {
  /** MEMORY with only the frame: frontmatter, headings, the quote line; no bullet. */
  const FRAME = `---
name: active-decisions
type: memory
---

## Active Memory

> Ship events: \`core/CHANGELOG.json\`.

## Technical Decisions


## Known Issues

`;

  it('withoutBullets drops a bullet with its continuation and keeps every other byte', () => {
    const starts = new Set(splitBullets(MEMORY).filter((b) => b.text.startsWith('**The desktop app')).map((b) => b.line));
    const next = withoutBullets(MEMORY, starts)!;
    expect(next).toBe(MEMORY.replace('- **The desktop app freezes its bundle at build time**: replace both copies,\n  then reopen it (2026-11-29).\n', ''));
    expect(withoutBullets(MEMORY, new Set())).toBe(MEMORY);
  });

  it('withoutBullets refuses a cut that would shift another bullet\'s id', () => {
    const md = '## Known Issues\n\n- **Same lead** one\n- **Same lead** two\n';
    const first = splitBullets(md)[0]!;
    expect(withoutBullets(md, new Set([first.line]))).toBeNull();
    const second = splitBullets(md)[1]!;
    expect(withoutBullets(md, new Set([second.line]))).toBe('## Known Issues\n\n- **Same lead** one\n');
  });

  it('pruneCarriedNotes takes out only bullets whose words the store keeps; a rewritten bullet stays', () => {
    moveNotesToRecords(root, { home });
    const rewritten = MEMORY.replace('no gain from embeddings.', 'no gain from embeddings, measured again.');
    writeFileSync(join(root, MEMORY_REL), rewritten);
    resetRecordsMemo();
    const r = pruneCarriedNotes(root);
    expect(r).toEqual({ removed: 3 });
    const left = readFileSync(join(root, MEMORY_REL), 'utf-8');
    expect(splitBullets(left).map((b) => b.text)).toEqual(['**Lantern search stays keyword-only** (2026-12-17, 3 measurements): no gain from embeddings, measured again.']);
    expect(left.startsWith('---\nname: active-decisions')).toBe(true);
    // Every removed word is in the store's supersede text.
    const { fold } = loadFold(root);
    const kept = [...fold.supersededBullets.values()].map((v) => v.text ?? '').join('\n');
    expect(kept).toContain('then reopen it (2026-11-29).');
    expect(pruneCarriedNotes(root)).toEqual({ removed: 0 });
  });

  it('pruneCarriedNotes leaves a linked memory file alone', () => {
    moveNotesToRecords(root, { home });
    const real = join(tmp, 'elsewhere.md');
    writeFileSync(real, MEMORY);
    rmSync(join(root, MEMORY_REL));
    symlinkSync(real, join(root, MEMORY_REL));
    expect(pruneCarriedNotes(root)).toEqual({ removed: 0 });
    expect(readFileSync(real, 'utf-8')).toBe(MEMORY);
  });

  it('the press: notes carried, bullets out after the mark, old cloud index archived into the backup', async () => {
    const emb = join(root, '.embeddings');
    mkdirSync(join(emb, 'e5'), { recursive: true });
    for (const n of OLD_CLOUD_INDEX_FILES) writeFileSync(join(emb, n), 'x'.repeat(10));
    writeFileSync(join(emb, 'cache.json'), '{}');
    writeFileSync(join(emb, 'dedup-log.jsonl'), '');
    const res = await activateMemoryV2(root, { by: OWNER, home, now: new Date('2026-12-19T10:00:00.000Z'), localHalf: async () => ({ installed: [], removed: [] } as never) });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.report).toMatchObject({ recordsMoved: 4, notesRemoved: 4, archived: { files: [...OLD_CLOUD_INDEX_FILES], bytes: 40 } });
    expect(res.healed).toContain('notes-pruned');
    expect(readFileSync(join(root, MEMORY_REL), 'utf-8')).toBe(FRAME);
    // The backup keeps the file as it was, and the archived index.
    expect(readFileSync(join(res.report.backupDir, 'brain', MEMORY_REL), 'utf-8')).toBe(MEMORY);
    for (const n of OLD_CLOUD_INDEX_FILES) {
      expect(existsSync(join(emb, n))).toBe(false);
      expect(readFileSync(join(res.report.backupDir, 'brain', '.embeddings', n), 'utf-8')).toBe('x'.repeat(10));
    }
    expect(readdirSync(emb).sort()).toEqual(['cache.json', 'dedup-log.jsonl', 'e5']);
    const stored = JSON.parse(readFileSync(join(root, 'state', '.memory-v2-report.json'), 'utf-8'));
    expect(stored).toMatchObject({ notesRemoved: 4, archived: { bytes: 40 } });
    expect(moveOutcome(root, stored, home, { light: true }).line).toMatch(/4 notes became records \(4 live records now\), 4 carried notes taken out of core\/2\.memory\.md, 0 notes still only in core\/2\.memory\.md.*old cloud search index \(0\.0 MB\) moved into the backup/);
    // A second press (already on) has nothing left to take out.
    const again = await activateMemoryV2(root, { by: OWNER, home, localHalf: async () => ({ installed: [], removed: [] } as never) });
    expect(again.ok && again.healed).not.toContain('notes-pruned');
  });

  it('update: a brain moved before this fix loses its carried bullets once, the store keeps their words', () => {
    writeMemoryV2Mark(root, { by: OWNER, now: new Date('2026-12-19T10:00:00.000Z') });
    clearMemoryVersionCache();
    moveNotesToRecords(root, { home });
    // The 0.50.6 move: notes carried, step marked done, bullets left in the file.
    markNotesMoveDone(root, 'Carried 4 memory notes into records at the press.');
    expect(notesMoveMarked(root)).toBe(true);
    const first = runNotesMove(root, { home });
    expect(first.summary).toMatch(/Took 4 carried memory notes out of core\/2\.memory\.md/);
    expect(first.filesTouched).toEqual([join(root, MEMORY_REL)]);
    expect(readFileSync(join(root, MEMORY_REL), 'utf-8')).toBe(FRAME);
    expect(runNotesMove(root, { home }).filesTouched).toEqual([]);
    expect(live()).toHaveLength(4);
  });
});

describe('the settle session never sleeps (a Super child is refused sleep start)', () => {
  it('its instruction says so and asks for no sleep', () => {
    expect(MEMORY_V2_SETTLE_INSTRUCTION).toContain('Never run `dreamcontext sleep start` in this session');
    expect(MEMORY_V2_SETTLE_INSTRUCTION).not.toMatch(/run the first V2 sleep/);
  });
});

describe('notes written as bold-lead paragraphs (a real project, 19 Dec: nine notes, none a bullet, "carried" 0)', () => {
  const PARA = `---
name: 2.memory
---

## Working Style Rules
<!-- LIFO: newest at top -->

**No apology draft before the root cause is proven (2026-10-29).** Check first,
then write.

**No security over-promise (2026-09-09).** Never say "fully encrypted".


---

## Technical Decisions
<!-- LIFO: newest at top -->

**Summary retry fix is not shipped (2026-12-14, founder):** too many requests.

> Archived: knowledge/archive/2.memory-2026-12.md (an old incident)

## Known Issues / Open Items

- **A bullet note stays a bullet** (2026-12-01): kept as it is.

**The gcloud session keeps dropping (5+ weeks):** service account not applied.

> Archived (2026-12-15): tool errors.
`;

  it('turns each into a bullet without changing a word; existing bullets keep their ids', () => {
    const { text, converted } = paragraphNotesAsBullets(PARA);
    expect(converted).toBe(4);
    const notes = splitBullets(text);
    expect(notes.map((b) => b.heading)).toEqual(['Working Style Rules', 'Working Style Rules', 'Technical Decisions', 'Known Issues / Open Items', 'Known Issues / Open Items']);
    expect(notes[0]!.text).toBe('**No apology draft before the root cause is proven (2026-10-29).** Check first,\nthen write.');
    const before = splitBullets(PARA)[0]!;
    expect(notes.find((b) => b.lead === before.lead)).toMatchObject({ text: before.text, ordinal: before.ordinal });
    // Every word survives: drop the list markers and indents, the text is the original.
    const a = PARA.split('\n'); const b = text.split('\n');
    expect(b).toHaveLength(a.length);
    b.forEach((l, i) => expect([a[i], `- ${a[i]}`, `  ${a[i]}`]).toContain(l));
    expect(paragraphNotesAsBullets(text)).toEqual({ text, converted: 0 });
    expect(paragraphNotesAsBullets(MEMORY)).toEqual({ text: MEMORY, converted: 0 });
  });

  it('the outcome counts a paragraph note as a note, never "carried" over nothing', () => {
    writeFileSync(join(root, MEMORY_REL), PARA);
    expect(moveOutcome(root, { tagged: 0, leftForSleep: 0 }, home, { light: true })).toMatchObject({ verdict: 'nothing', notesLeft: 5 });
  });

  it('the press carries them, takes them out, and the backup keeps the file as it was', async () => {
    writeFileSync(join(root, MEMORY_REL), PARA);
    const res = await activateMemoryV2(root, { by: OWNER, home, now: new Date('2026-12-19T10:00:00.000Z'), localHalf: async () => ({ installed: [], removed: [] } as never) });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.report).toMatchObject({ recordsMoved: 5, notesBulleted: 4, notesRemoved: 5 });
    expect(live().map((r) => r.text)).toContain('No apology draft before the root cause is proven (2026-10-29). Check first, then write.');
    const left = readFileSync(join(root, MEMORY_REL), 'utf-8');
    expect(splitBullets(left)).toEqual([]);
    expect(left).toContain('> Archived: knowledge/archive/2.memory-2026-12.md (an old incident)');
    expect(left).toContain('<!-- LIFO: newest at top -->');
    expect(readFileSync(join(res.report.backupDir, 'brain', MEMORY_REL), 'utf-8')).toBe(PARA);
    expect(moveOutcome(root, res.report, home, { light: true })).toMatchObject({ verdict: 'carried', recordsMoved: 5, notesLeft: 0 });
  });
});

describe('a lead-in and its list are one note (review 19 Dec: "Still open:" lists in three V1 brains)', () => {
  const LEADS = `---
name: 2.memory
---

## Technical Decisions

Key decisions:
- Expo Router v4 for navigation
- One SQLite file per user

**Still open:**

- Backend chat service needs \`mode: 'coach'\`
- Push tokens are not rotated

**A plain bold note (2026-12-01):** stands alone.

## Known Issues

- **Release checklist:**
- run the gates
- tag the cut
- **A note after the group** (2026-12-02): its own record.
`;

  it('the press folds a paragraph lead-in and its list into one bullet; a bullet lead-in group stays prose', () => {
    const { text, converted } = paragraphNotesAsBullets(LEADS);
    expect(converted).toBe(3);
    const notes = splitBullets(text);
    expect(notes.find((b) => b.text.startsWith('Key decisions:'))!.text).toBe('Key decisions:\n- Expo Router v4 for navigation\n- One SQLite file per user');
    expect(notes.find((b) => b.text.startsWith('**Still open:**'))!.text).toBe("**Still open:**\n\n- Backend chat service needs `mode: 'coach'`\n- Push tokens are not rotated");
    expect(notes.some((b) => b.text === 'Expo Router v4 for navigation')).toBe(false);
    // The bullet lead-in and its items: one group, never carried or cut piece by piece.
    const group = leadInGroupLines(text);
    expect(notes.filter((b) => group.has(b.line)).map((b) => b.text)).toEqual(['**Release checklist:**', 'run the gates', 'tag the cut']);
    expect(group.has(notes.find((b) => b.text.startsWith('**A note after'))!.line)).toBe(false);
  });

  it('the press carries the folded notes whole, leaves the bullet group in the file, and says so', async () => {
    writeFileSync(join(root, MEMORY_REL), LEADS);
    const res = await activateMemoryV2(root, { by: OWNER, home, now: new Date('2026-12-19T10:00:00.000Z'), localHalf: async () => ({ installed: [], removed: [] } as never) });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const texts = live().map((r) => r.text);
    expect(texts).toContain('Key decisions: - Expo Router v4 for navigation - One SQLite file per user');
    expect(texts).toContain("Still open: - Backend chat service needs `mode: 'coach'` - Push tokens are not rotated");
    expect(texts.some((t) => t === 'Still open:' || t === 'run the gates' || t === 'Release checklist:')).toBe(false);
    expect(res.report).toMatchObject({ recordsMoved: 4, notesBulleted: 3, notesRemoved: 4 });
    const left = readFileSync(join(root, MEMORY_REL), 'utf-8');
    expect(left).toContain('- **Release checklist:**\n- run the gates\n- tag the cut\n');
    expect(left).not.toContain('Key decisions:');
    // The group the move left as prose is counted, never hidden behind "carried".
    expect(moveOutcome(root, { tagged: 0, leftForSleep: 0 }, home, { light: true })).toMatchObject({ verdict: 'partial', notesLeft: 3 });
  });

  it('a carried bullet edited since, even by one sign or stop word, is never cut', () => {
    const md = '## Known Issues\n\n- **Latency** stays under 200ms (2026-12-01).\n- **Cache** is now off.\n';
    writeFileSync(join(root, MEMORY_REL), md);
    moveNotesToRecords(root, { home });
    // One stop word dropped: still hidden as the same note, but its words differ, so it stays.
    const edited = md.replace('is now off', 'is off');
    writeFileSync(join(root, MEMORY_REL), edited);
    resetRecordsMemo();
    expect(pruneCarriedNotes(root)).toEqual({ removed: 1 });
    expect(readFileSync(join(root, MEMORY_REL), 'utf-8')).toBe('## Known Issues\n\n- **Cache** is off.\n');
  });
});
