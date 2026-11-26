/**
 * The board chats' store (task tahtada-ajanla-calisma, C5): per-card whole replaces, the same PUT
 * twice leaves the same file, tombstones refuse a late write, the file bound drops the oldest idle
 * cards first and names them, a vanished job reads `unknown`, a symlink is refused.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  BOARD_CHAT_MAX_BYTES, BOARD_CHAT_TOMBSTONE_MS, BoardChatError, boardChatsPath, deleteBoardChat, putBoardChat, readBoardChats, readCard,
} from '../../src/lib/whiteboards/board-chats.js';

let tmp: string;
let root: string;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'dc-board-chats-'));
  root = join(tmp, 'proj', '_dream_context');
  mkdirSync(join(root, 'state'), { recursive: true });
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

function card(id: string, over: Record<string, unknown> = {}, turn: Record<string, unknown> = {}) {
  return {
    id, board: 'calendar', anchor: { x: 10, y: 20 }, area: [0, 0, 100, 80], title: 'Five prices', open: true,
    model: { tool: 'claude', model: '' },
    turns: [{ id: `${id}-t1`, ask: 'Turn this into 5 prices', state: 'done', reply: 'Added 5.', editId: 'e1', ids: ['A', 'B'], startedAt: 1000, endedAt: 2000, ...turn }],
    ...over,
  };
}
const boards = new Set(['calendar', 'other']);
const fileText = () => readFileSync(join(root, 'state', '.board-chats.json'), 'utf-8');
const err = (fn: () => unknown): BoardChatError => { try { fn(); } catch (e) { return e as BoardChatError; } throw new Error('did not throw'); };

describe('board chats store (C5)', () => {
  it('per-card writes: two cards written separately both stay; a card is replaced whole', () => {
    putBoardChat(root, 'c1', card('c1'), boards);
    putBoardChat(root, 'c2', card('c2', { board: 'other' }), boards);
    putBoardChat(root, 'c1', card('c1', { title: 'Renamed' }), boards);
    const { cards } = readBoardChats(root, () => true);
    expect(cards.map((c) => c.id).sort()).toEqual(['c1', 'c2']);
    expect(cards.find((c) => c.id === 'c1')!.title).toBe('Renamed');
  });

  it('the same PUT twice leaves the same file (a retry is safe)', () => {
    putBoardChat(root, 'c1', card('c1'), boards);
    const once = fileText();
    putBoardChat(root, 'c1', card('c1'), boards);
    expect(fileText()).toBe(once);
  });

  it('a DELETE writes a tombstone that refuses a late PUT with 410; an absent id deletes fine', () => {
    putBoardChat(root, 'c1', card('c1'), boards);
    deleteBoardChat(root, 'c1');
    expect(readBoardChats(root, () => true).cards).toEqual([]);
    const e = err(() => putBoardChat(root, 'c1', card('c1'), boards));
    expect(e.status).toBe(410);
    expect(() => deleteBoardChat(root, 'never')).not.toThrow();
    expect(readBoardChats(root, () => true).tombstones).toContain('c1');
  });

  it('tombstones are pruned after 7 days', () => {
    deleteBoardChat(root, 'old', 0);
    putBoardChat(root, 'c1', card('c1'), boards, BOARD_CHAT_TOMBSTONE_MS + 10);
    expect(readBoardChats(root, () => true).tombstones).not.toContain('old');
    expect(() => putBoardChat(root, 'old', card('old'), boards, BOARD_CHAT_TOMBSTONE_MS + 20)).not.toThrow();
  });

  it('a card over 64 KB is 413; a malformed or mismatched one is 400', () => {
    const big = card('c1', {}, { reply: 'x'.repeat(1900) });
    big.turns = Array.from({ length: 40 }, (_, i) => ({ ...big.turns[0], id: `t${i}` }));
    expect(JSON.stringify(big).length).toBeGreaterThan(BOARD_CHAT_MAX_BYTES);
    expect(err(() => putBoardChat(root, 'c1', big, boards)).status).toBe(413);
    expect(err(() => putBoardChat(root, 'c1', card('c2'), boards)).status).toBe(400);
    expect(err(() => putBoardChat(root, 'c1', { ...card('c1'), turns: [] }, boards)).status).toBe(400);
    expect(err(() => putBoardChat(root, 'c1', card('c1', {}, { ids: ['bad id!'] }), boards)).status).toBe(400);
    expect(err(() => putBoardChat(root, 'c1', card('c1', {}, { state: 'weird' }), boards)).status).toBe(400);
    expect(err(() => putBoardChat(root, 'c1', card('c1', { board: '../x' }), boards)).status).toBe(400);
    expect(err(() => putBoardChat(root, '../x', card('c1'), boards)).status).toBe(400);
  });

  it('the file bound drops the oldest idle cards first and answers their ids; a running card stays', () => {
    const fat = (id: string, at: number, state = 'done') => {
      const c = card(id, {}, { startedAt: at, endedAt: at, reply: 'y'.repeat(1900), state, ...(state === 'running' ? { job: 'j1' } : {}) });
      c.turns = Array.from({ length: 25 }, (_, i) => ({ ...c.turns[0], id: `${id}t${i}` }));
      return c;
    };
    putBoardChat(root, 'run', fat('run', 1, 'running'), boards);
    const dropped: string[] = [];
    for (let i = 0; i < 12; i++) dropped.push(...putBoardChat(root, `c${i}`, fat(`c${i}`, 100 + i), boards).dropped);
    expect(dropped.length).toBeGreaterThan(0);
    expect(dropped[0]).toBe('c0');
    expect(dropped).not.toContain('run');
    expect(Buffer.byteLength(fileText())).toBeLessThanOrEqual(512 * 1024 + 2);
    const ids = readBoardChats(root, () => true).cards.map((c) => c.id);
    expect(ids).toContain('run');
    for (const d of dropped) expect(ids).not.toContain(d);
  });

  it('a card whose board is gone is dropped on the next write, never on a read', () => {
    putBoardChat(root, 'c1', card('c1', { board: 'other' }), boards);
    expect(readBoardChats(root, () => true).cards).toHaveLength(1);
    const { dropped } = putBoardChat(root, 'c2', card('c2'), new Set(['calendar']));
    expect(dropped).toEqual(['c1']);
  });

  it('a running turn whose job is gone, and a starting turn, read as unknown (never written back)', () => {
    putBoardChat(root, 'c1', card('c1', {}, { state: 'running', job: 'j1' }), boards);
    putBoardChat(root, 'c2', card('c2', {}, { state: 'running', job: 'j2' }), boards);
    putBoardChat(root, 'c3', card('c3', {}, { state: 'starting' }), boards);
    const read = readBoardChats(root, (_b, job) => job === 'j2');
    const st = (id: string) => read.cards.find((c) => c.id === id)!.turns[0].state;
    expect(st('c1')).toBe('unknown');
    expect(st('c2')).toBe('running');
    expect(st('c3')).toBe('unknown');
    expect(fileText()).toContain('"running"');
  });

  it('a malformed entry on disk is dropped, never a throw', () => {
    writeFileSync(join(root, 'state', '.board-chats.json'), JSON.stringify({ cards: { c1: card('c1'), bad: { id: 'bad' } }, tombstones: { x: 'no' } }));
    const r = readBoardChats(root, () => true);
    expect(r.cards.map((c) => c.id)).toEqual(['c1']);
    expect(r.tombstones).toEqual([]);
    writeFileSync(join(root, 'state', '.board-chats.json'), '{not json');
    expect(readBoardChats(root, () => true).cards).toEqual([]);
  });

  it('a symlinked file or state folder is refused, never followed', () => {
    const outside = join(tmp, 'outside.json');
    writeFileSync(outside, '{}');
    symlinkSync(outside, join(root, 'state', '.board-chats.json'));
    expect(err(() => putBoardChat(root, 'c1', card('c1'), boards)).code).toBe('unsafe_path');
    expect(readFileSync(outside, 'utf-8')).toBe('{}');
    const root2 = join(tmp, 'p2', '_dream_context');
    mkdirSync(root2, { recursive: true });
    mkdirSync(join(tmp, 'elsewhere'));
    symlinkSync(join(tmp, 'elsewhere'), join(root2, 'state'));
    expect(() => boardChatsPath(root2)).toThrow(BoardChatError);
    expect(existsSync(join(tmp, 'elsewhere', '.board-chats.json'))).toBe(false);
  });

  it('readCard keeps only the known fields', () => {
    const c = readCard({ ...card('c1'), extra: 'x', saved: 'failed' }) as Record<string, unknown>;
    expect(c.extra).toBeUndefined();
    expect(c.saved).toBeUndefined();
  });
});
