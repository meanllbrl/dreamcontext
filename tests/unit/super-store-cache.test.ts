/**
 * Plan canli-veri-katmani C5: the Super record is read and parsed again only when the file
 * changed, a read never shares an object with the cached parse, and a write that changes nothing
 * writes nothing.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, statSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SUPER_STATE_REL, readSuperState, resetSuperIndex, updateSuperState } from '../../src/lib/super/store.js';
import { emptySuperState } from '../../src/lib/super/types.js';
import { fileCacheStats, resetFileCacheForTests } from '../../src/lib/live-data/file-cache.js';
import { aged } from '../helpers/aged.js';

let dir: string;
let root: string;
let file: string;

beforeEach(() => {
  resetSuperIndex();
  resetFileCacheForTests();
  dir = mkdtempSync(join(tmpdir(), 'super-store-cache-'));
  root = join(dir, 'vault', '_dream_context');
  mkdirSync(join(root, 'state'), { recursive: true });
  file = join(root, SUPER_STATE_REL);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const record = (over: Record<string, unknown> = {}) => ({ ...emptySuperState(), session: 'sess-super', enabled: true, ...over });

describe('the cached Super record', () => {
  it('reads the file once while it is unchanged, and the cached read equals a fresh one', async () => {
    writeFileSync(file, JSON.stringify(record({ children: { 'c-1': { sessionId: 'c-1', brief: 'Fix', adopted: true, startedAt: 1 } } })));
    aged(file);
    const a = await readSuperState(root);
    const b = await readSuperState(root);
    expect(fileCacheStats().reads).toBe(1);
    expect(b).toEqual(a);
    resetFileCacheForTests();
    expect(await readSuperState(root)).toEqual(a);
  });

  it('hands every caller its own objects: mutating one read never reaches the next', async () => {
    writeFileSync(file, JSON.stringify(record({ children: { 'c-1': { sessionId: 'c-1', brief: 'Fix', adopted: true, startedAt: 1 } } })));
    aged(file);
    const a = await readSuperState(root);
    expect(Object.isFrozen(a.children)).toBe(false);
    a.children['c-1'].brief = 'changed';
    a.session = 'other';
    const b = await readSuperState(root);
    expect(b.children['c-1'].brief).toBe('Fix');
    expect(b.session).toBe('sess-super');
  });

  it('sees another process\'s write (a rename over the file)', async () => {
    writeFileSync(file, JSON.stringify(record({ session: 'one' })));
    aged(file);
    expect((await readSuperState(root)).session).toBe('one');
    const tmp = `${file}.other.tmp`;
    writeFileSync(tmp, JSON.stringify(record({ session: 'two' })));
    renameSync(tmp, file);
    expect((await readSuperState(root)).session).toBe('two');
  });

  it('an update that changes nothing writes nothing; a real change writes', async () => {
    await updateSuperState(root, (s) => { s.session = 'sess-super'; s.enabled = true; });
    const st1 = statSync(file, { bigint: true });
    const bytes1 = readFileSync(file, 'utf-8');
    await updateSuperState(root, (s) => { s.enabled = true; });
    const st2 = statSync(file, { bigint: true });
    expect(st2.ino).toBe(st1.ino);
    expect(st2.mtimeNs).toBe(st1.mtimeNs);
    expect(readFileSync(file, 'utf-8')).toBe(bytes1);
    await updateSuperState(root, (s) => { s.session = 'sess-new'; });
    expect(statSync(file, { bigint: true }).ino).not.toBe(st1.ino);
    expect((await readSuperState(root)).session).toBe('sess-new');
  });

  it('writes again when another writer replaced the file in between, even with the same content', async () => {
    await updateSuperState(root, (s) => { s.session = 'sess-super'; });
    const mine = readFileSync(file, 'utf-8');
    // Another writer puts different bytes, then ours would be the same text as last time.
    const tmp = `${file}.other.tmp`;
    writeFileSync(tmp, mine.replace('"session": "sess-super"', '"session": "theirs"'));
    renameSync(tmp, file);
    expect((await readSuperState(root)).session).toBe('theirs');
    await updateSuperState(root, (s) => { s.session = 'sess-super'; });
    expect(readFileSync(file, 'utf-8')).toBe(mine);
  });
});
