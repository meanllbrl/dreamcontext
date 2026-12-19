/**
 * The move to V2 carries the memory notes into records (plan v2-tasima-kok): each bullet of
 * `core/2.memory.md` becomes one record superseding it, once, with its tags; the prose file keeps its
 * words; a rerun writes nothing; a brain moved before this step gets it through `update`.
 * Fictional vault; a fake HOME per test.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { moveNotesToRecords, noteText, notesCarried } from '../../src/lib/memory-v2-notes.js';
import { bulletId, splitBullets } from '../../src/lib/memory-record.js';
import { buildMemoryIndex, MEMORY_REL } from '../../src/lib/memory-index.js';
import { bulletSuperseded, liveRecords, loadFold, resetRecordsMemo, writeRecord } from '../../src/lib/records-store.js';
import { clearMemoryVersionCache, writeMemoryV2Mark } from '../../src/lib/memory-version.js';
import { runMigrations } from '../../src/lib/migration-runner.js';
import { backupRoot, notesMoveMarked, runMemoryV2, runNotesMove } from '../../src/migrations/0.50.4-memory-v2.js';
import { recordsView } from '../../src/lib/memory-view.js';
import { activateMemoryV2 } from '../../src/lib/memory-v2-activate.js';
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
