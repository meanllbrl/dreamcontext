/**
 * The memory move lock as `sleep start` reads and holds it (plan hafiza-v2-ayar step 7, D6.2).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { acquireFileLock } from '../../../src/lib/file-lock.js';
import { memoryV2LockPath } from '../../../src/lib/memory-version.js';
import { holdMemoryMoveGuard, memoryMoveInProgress } from '../../../src/lib/memory-v1/move-guard.js';
import { makeVault, type Vault } from './_vault.js';

let v: Vault;
let lock: string;
const DEAD_PID = 2 ** 22 + 12345;

beforeEach(() => {
  v = makeVault('guard');
  lock = memoryV2LockPath(v.root);
});

afterEach(() => v.cleanup());

describe('memoryMoveInProgress', () => {
  it('no lock: not in progress', () => {
    expect(memoryMoveInProgress(v.root)).toBe(false);
  });

  it('a live holder: in progress', () => {
    expect(acquireFileLock(lock, Date.now(), 60_000)).toBe(true);
    expect(memoryMoveInProgress(v.root)).toBe(true);
  });

  it('a dead holder: not in progress, and its lock is cleared', () => {
    mkdirSync(dirname(lock), { recursive: true });
    writeFileSync(lock, JSON.stringify({ pid: DEAD_PID, at: Date.now() }));
    expect(memoryMoveInProgress(v.root)).toBe(false);
    expect(existsSync(lock)).toBe(false);
  });

  it('a fresh lock with no pid: held', () => {
    mkdirSync(dirname(lock), { recursive: true });
    writeFileSync(lock, 'garbage');
    expect(memoryMoveInProgress(v.root)).toBe(true);
    expect(readFileSync(lock, 'utf-8')).toBe('garbage');
  });

  it('works on both versions alike (a press starts on V1)', () => {
    expect(acquireFileLock(lock, Date.now(), 60_000)).toBe(true);
    expect(memoryMoveInProgress(v.root)).toBe(true);
    v.v2();
    expect(memoryMoveInProgress(v.root)).toBe(true);
  });
});

describe('holdMemoryMoveGuard', () => {
  it('takes the lock and its release frees it once', () => {
    const release = holdMemoryMoveGuard(v.root);
    expect(release).not.toBeNull();
    expect(existsSync(lock)).toBe(true);
    release!();
    expect(existsSync(lock)).toBe(false);
    // A second release never frees someone else's lock.
    expect(acquireFileLock(lock, Date.now(), 60_000)).toBe(true);
    release!();
    expect(existsSync(lock)).toBe(true);
  });

  it('null while a live process holds it', () => {
    expect(acquireFileLock(lock, Date.now(), 60_000)).toBe(true);
    expect(holdMemoryMoveGuard(v.root)).toBeNull();
  });

  it('reclaims a dead holder\'s lock', () => {
    mkdirSync(dirname(lock), { recursive: true });
    writeFileSync(lock, JSON.stringify({ pid: DEAD_PID, at: Date.now() }));
    const release = holdMemoryMoveGuard(v.root);
    expect(release).not.toBeNull();
    release!();
  });
});
