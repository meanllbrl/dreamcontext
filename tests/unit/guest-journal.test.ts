// wb-paylasim-yetki D5, G5: guest-change records per share and round, and "Undo all" of a round.
import { describe, it, expect } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkGuestName } from '../../src/server/shares/guest-writes.js';
import {
  GuestRecordInvalidError,
  latestGuestRound, listGuestRecords, openGuestRound, readGuestRecord, recordGuestWrite, undoableGuestRounds, undoGuestRound, writeGuestRecord,
  type GuestRecord,
} from '../../src/lib/whiteboards/guest-journal.js';
import { createWhiteboard, guestJournalDir, identityKey, trashWhiteboard } from '../../src/lib/whiteboards/store.js';
import type { WhiteboardElement } from '../../src/lib/whiteboards/widgets.js';

const SHARE = 'AbCdEfGhIjKl';
const rect = (id: string, v: number, patch: Record<string, unknown> = {}): WhiteboardElement => ({ id, type: 'rectangle', x: 0, y: 0, version: v, versionNonce: 7, index: `a${id}`, ...patch });

/** One guest write on an in-memory board: merge the winning copies, fold them into the round. */
function guestWrite(board: WhiteboardElement[], rec: GuestRecord, copies: WhiteboardElement[], name = 'Ayşe'): GuestRecord {
  const before = new Map(board.map((e) => [e.id, e]));
  for (const c of copies) {
    const i = board.findIndex((e) => e.id === c.id);
    if (i >= 0) board[i] = c; else board.push(c);
  }
  return recordGuestWrite(rec, before, copies, name, Date.now());
}
const ownerEdit = (board: WhiteboardElement[], id: string, patch: Record<string, unknown>): void => {
  const i = board.findIndex((e) => e.id === id);
  board[i] = { ...board[i], ...patch, version: board[i].version + 1, versionNonce: 3 };
};
const fresh = (): GuestRecord => ({ share: SHARE, round: 1, names: [], at: new Date().toISOString(), undoneAt: null, added: [], changed: [], before: {}, after: {} });

describe('recordGuestWrite + undoGuestRound', () => {
  it('accumulates across writes and guests; undo puts back, removes adds', () => {
    const board = [rect('A', 2), rect('B', 2)];
    let rec = guestWrite(board, fresh(), [rect('A', 3, { x: 50 })]);
    rec = guestWrite(board, rec, [rect('N', 1)], 'Can');
    rec = guestWrite(board, rec, [rect('A', 4, { x: 90 })]);
    expect(rec.names).toEqual(['Ayşe', 'Can']);
    expect(rec.changed).toEqual(['A']);
    expect(rec.added).toEqual(['N']);
    expect(rec.before.A.x).toBe(0);
    const u = undoGuestRound({ elements: board }, rec);
    expect(u.skipped).toEqual([]);
    expect(board.find((e) => e.id === 'A')!.x).toBe(0);
    expect(board.find((e) => e.id === 'A')!.version).toBe(5);
    expect(board.find((e) => e.id === 'N')!.isDeleted).toBe(true);
  });

  it('skips and lists what the owner changed since', () => {
    const board = [rect('A', 2), rect('B', 2)];
    const rec = guestWrite(board, fresh(), [rect('A', 3, { x: 50 }), rect('B', 3, { x: 60 })]);
    ownerEdit(board, 'B', { x: 70 });
    const u = undoGuestRound({ elements: board }, rec);
    expect(u.skipped).toEqual(['B']);
    expect(board.find((e) => e.id === 'B')!.x).toBe(70);
    expect(board.find((e) => e.id === 'A')!.x).toBe(0);
  });

  it('guest, owner, guest on one element restores the owner copy (changed and added)', () => {
    const board = [rect('A', 2)];
    let rec = guestWrite(board, fresh(), [rect('A', 3, { x: 50 }), rect('N', 1, { x: 1 })]);
    ownerEdit(board, 'A', { x: 70 });
    ownerEdit(board, 'N', { x: 71 });
    rec = guestWrite(board, rec, [rect('A', 9, { x: 80 }), rect('N', 9, { x: 81 })]);
    expect(rec.before.A.x).toBe(70);
    expect(rec.added).toEqual([]);
    expect(rec.changed.sort()).toEqual(['A', 'N']);
    undoGuestRound({ elements: board }, rec);
    expect(board.find((e) => e.id === 'A')!.x).toBe(70);
    expect(board.find((e) => e.id === 'N')!.x).toBe(71);
  });
});

describe('records on disk', () => {
  const ctx = (): string => {
    const c = join(mkdtempSync(join(tmpdir(), 'dc-guest-journal-')), '_dream_context');
    mkdirSync(c, { recursive: true });
    return c;
  };

  it('after an undo a new guest write opens round 2, which is offered and undoes', () => {
    const root = ctx();
    const slug = createWhiteboard(root, 'Pano').slug;
    const now = Date.now();
    const r1 = openGuestRound(root, slug, SHARE, now);
    expect(r1.round).toBe(1);
    const board = [rect('A', 2)];
    writeGuestRecord(root, slug, guestWrite(board, r1, [rect('A', 3, { x: 5 })]), now);
    expect(undoableGuestRounds(root, slug, now).map((r) => r.round)).toEqual([1]);
    const rec = latestGuestRound(root, slug, SHARE)!;
    undoGuestRound({ elements: board }, rec);
    writeGuestRecord(root, slug, { ...rec, undoneAt: new Date(now).toISOString() }, now);
    expect(undoableGuestRounds(root, slug, now)).toEqual([]);
    const r2 = openGuestRound(root, slug, SHARE, now);
    expect(r2.round).toBe(2);
    writeGuestRecord(root, slug, guestWrite(board, r2, [rect('A', 9, { x: 9 })]), now);
    const offered = undoableGuestRounds(root, slug, now);
    expect(offered.map((r) => r.round)).toEqual([2]);
    undoGuestRound({ elements: board }, offered[0]);
    expect(board[0].x).toBe(0);
  });

  it('a record holding boundary ids and versions reads back and undoes', () => {
    const id = 'x'.repeat(64);
    const big = 999_999_999_999_999;
    const rec: GuestRecord = { ...fresh(), changed: [id], before: { [id]: rect(id, 5) }, after: { [id]: identityKey({ id, type: 'rectangle', version: big, versionNonce: 2 ** 31 - 1 }) } };
    const back = readGuestRecord(JSON.parse(JSON.stringify(rec)));
    expect(back).not.toBeNull();
    const board = [rect(id, big, { versionNonce: 2 ** 31 - 1, x: 99 })];
    expect(undoGuestRound({ elements: board }, back!).skipped).toEqual([]);
    expect(board[0].x).toBe(0);
  });

  it('records older than 30 days are pruned at the next write; a trashed board drops its records', async () => {
    const root = ctx();
    const slug = createWhiteboard(root, 'Eski').slug;
    const old = Date.now() - 31 * 24 * 3600 * 1000;
    writeGuestRecord(root, slug, { ...fresh(), added: ['A'], after: { A: '1:1' }, at: new Date(old).toISOString() }, old);
    writeGuestRecord(root, slug, { ...fresh(), share: 'ZZZZZZZZZZZZ', added: ['B'], after: { B: '1:1' } }, Date.now());
    expect(listGuestRecords(root, slug).map((r) => r.share)).toEqual(['ZZZZZZZZZZZZ']);
    await trashWhiteboard(root, slug);
    expect(listGuestRecords(root, slug)).toEqual([]);
  });

  it('a name of 40 astral characters the name route accepts writes a round that is offered and undoes', () => {
    const name = checkGuestName('😀'.repeat(40));
    expect(name).not.toBeNull();
    expect(name!.length).toBe(80);
    expect(checkGuestName('😀'.repeat(41))).toBeNull();
    const root = ctx();
    const slug = createWhiteboard(root, 'Emoji').slug;
    const now = Date.now();
    const board = [rect('A', 2)];
    writeGuestRecord(root, slug, guestWrite(board, openGuestRound(root, slug, SHARE, now), [rect('A', 3, { x: 5 })], name!), now);
    const offered = undoableGuestRounds(root, slug, now);
    expect(offered.map((r) => [r.round, r.names])).toEqual([[1, [name]]]);
    undoGuestRound({ elements: board }, offered[0]);
    expect(board[0].x).toBe(0);
  });

  it('a record that would not read back is never written', () => {
    const root = ctx();
    const slug = createWhiteboard(root, 'Kayıt').slug;
    const bad = { ...fresh(), names: ['x'.repeat(41)], added: ['A'], after: { A: '1:1' } };
    expect(() => writeGuestRecord(root, slug, bad, Date.now())).toThrow(GuestRecordInvalidError);
    expect(existsSync(join(guestJournalDir(root), `${slug}.${SHARE}.1.json`))).toBe(false);
    // recordGuestWrite never folds in a name the reader would refuse
    expect(recordGuestWrite(fresh(), new Map(), [rect('A', 1)], 'x'.repeat(41), Date.now()).names).toEqual([]);
  });

  it('an unreadable record on disk is never overwritten: the next write opens a higher round', () => {
    const root = ctx();
    const slug = createWhiteboard(root, 'Bozuk').slug;
    const now = Date.now();
    writeGuestRecord(root, slug, { ...fresh(), added: ['A'], after: { A: '1:1' } }, now);
    const file = join(guestJournalDir(root), `${slug}.${SHARE}.1.json`);
    writeFileSync(file, '{"share":"broken"');
    const next = openGuestRound(root, slug, SHARE, now);
    expect(next.round).toBe(2);
    writeGuestRecord(root, slug, guestWrite([rect('B', 2)], next, [rect('B', 3)]), now);
    expect(readFileSync(file, 'utf-8')).toBe('{"share":"broken"');
    expect(undoableGuestRounds(root, slug, now).map((r) => r.round)).toEqual([2]);
  });

  it('a symlinked .locks/guest is refused', () => {
    const root = ctx();
    const slug = createWhiteboard(root, 'Bağ').slug;
    const elsewhere = mkdtempSync(join(tmpdir(), 'dc-guest-elsewhere-'));
    mkdirSync(join(root, 'whiteboards', '.locks'), { recursive: true });
    symlinkSync(elsewhere, join(root, 'whiteboards', '.locks', 'guest'));
    expect(() => guestJournalDir(root)).toThrow();
    expect(() => writeGuestRecord(root, slug, { ...fresh(), added: ['A'], after: { A: '1:1' } }, Date.now())).toThrow();
    writeFileSync(join(elsewhere, `${slug}.${SHARE}.1.json`), JSON.stringify({ ...fresh(), added: ['A'], after: { A: '1:1' } }));
    expect(listGuestRecords(root, slug)).toEqual([]);
  });
});
