/**
 * Plan hafiza-v2-ayar C1/D1/D13: the one reader of the memory switch file and its one writer.
 * Fictional vault; a temp folder per test.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, readdirSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  MEMORY_V2_MIN_VERSION, clearMemoryVersionCache, isMemoryV2, memoryMarkPath, memoryV2LockPath, memoryVersion, writeMemoryV2Mark,
} from '../../src/lib/memory-version.js';

let dir: string;
let root: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'dc-memver-'));
  root = join(dir, '_dream_context');
  mkdirSync(join(root, 'core'), { recursive: true });
  clearMemoryVersionCache();
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const semver = (v: string): number[] => v.split('.').map((n) => Number(n));
const cmp = (a: string, b: string): number => {
  const x = semver(a); const y = semver(b);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
};

describe('memoryVersion', () => {
  it('reads an absent mark as V1', () => {
    expect(memoryVersion(root)).toEqual({ version: 1 });
    expect(isMemoryV2(root)).toBe(false);
  });

  it('reads a written mark as V2 with its fields', () => {
    const now = new Date('2026-12-17T10:00:00Z');
    writeMemoryV2Mark(root, { by: 'person:fixture-owner', now });
    expect(memoryVersion(root)).toEqual({ version: 2, since: now.toISOString(), by: 'person:fixture-owner', requires: MEMORY_V2_MIN_VERSION });
    expect(isMemoryV2(root)).toBe(true);
  });

  it('reads a symlinked mark as V1 and never through the link', () => {
    const elsewhere = join(dir, 'elsewhere.json');
    writeFileSync(elsewhere, JSON.stringify({ version: 2 }));
    symlinkSync(elsewhere, memoryMarkPath(root));
    expect(memoryVersion(root)).toEqual({ version: 1, problem: 'symlink' });
  });

  it('reads a mark reached through a linked core/ that leaves the vault as V1', () => {
    const outside = join(dir, 'outside-core');
    mkdirSync(outside);
    writeFileSync(join(outside, 'memory.json'), JSON.stringify({ version: 2 }));
    rmSync(join(root, 'core'), { recursive: true });
    symlinkSync(outside, join(root, 'core'));
    expect(memoryVersion(root)).toEqual({ version: 1, problem: 'symlink' });
  });

  it('reads a folder in the mark place as V1 with a problem', () => {
    mkdirSync(memoryMarkPath(root));
    expect(memoryVersion(root)).toEqual({ version: 1, problem: 'not-a-file' });
  });

  it('reads a malformed regular mark as V2 with a problem (one way)', () => {
    writeFileSync(memoryMarkPath(root), '{ not json');
    expect(memoryVersion(root)).toEqual({ version: 2, problem: 'malformed' });
    clearMemoryVersionCache();
    writeFileSync(memoryMarkPath(root), JSON.stringify({ version: 1 }));
    expect(memoryVersion(root)).toEqual({ version: 2, problem: 'malformed' });
  });

  it('sees a changed mark through its cache', () => {
    writeFileSync(memoryMarkPath(root), '{ not json');
    expect(memoryVersion(root).problem).toBe('malformed');
    writeFileSync(memoryMarkPath(root), JSON.stringify({ version: 2, since: '2026-12-17T00:00:00Z', by: 'b', requires: '0.50.6' }));
    const later = new Date(Date.now() + 5_000);
    utimesSync(memoryMarkPath(root), later, later);
    expect(memoryVersion(root)).toEqual({ version: 2, since: '2026-12-17T00:00:00Z', by: 'b', requires: '0.50.6' });
  });

  it('never throws, even with no vault at all', () => {
    expect(memoryVersion(join(dir, 'missing'))).toEqual({ version: 1 });
  });
});

describe('writeMemoryV2Mark', () => {
  it('is create-only: a second write throws and keeps the first mark', () => {
    writeMemoryV2Mark(root, { by: 'a', now: new Date('2026-12-17T10:00:00Z') });
    const first = readFileSync(memoryMarkPath(root), 'utf-8');
    expect(() => writeMemoryV2Mark(root, { by: 'b' })).toThrow();
    expect(readFileSync(memoryMarkPath(root), 'utf-8')).toBe(first);
  });

  it('never writes through a symlinked mark', () => {
    const elsewhere = join(dir, 'elsewhere.json');
    symlinkSync(elsewhere, memoryMarkPath(root));
    expect(() => writeMemoryV2Mark(root, { by: 'a' })).toThrow();
    expect(() => readFileSync(elsewhere)).toThrow();
  });

  it('refuses a linked core/', () => {
    const outside = join(dir, 'outside-core');
    mkdirSync(outside);
    rmSync(join(root, 'core'), { recursive: true });
    symlinkSync(outside, join(root, 'core'));
    expect(() => writeMemoryV2Mark(root, { by: 'a' })).toThrow(/link/);
    expect(readdirSync(outside)).toEqual([]);
  });

  it('leaves no temp file behind', () => {
    writeMemoryV2Mark(root, { by: 'a' });
    expect(readdirSync(join(root, 'core'))).toEqual(['memory.json']);
  });

  it('writes version 2 and the required version', () => {
    const mark = writeMemoryV2Mark(root, { by: 'a' });
    expect(mark.version).toBe(2);
    expect(JSON.parse(readFileSync(memoryMarkPath(root), 'utf-8')).requires).toBe(MEMORY_V2_MIN_VERSION);
  });
});

describe('constants', () => {
  it('names the activation lock under state/.locks', () => {
    expect(memoryV2LockPath(root)).toBe(join(root, 'state', '.locks', 'memory-v2.lock'));
  });

  it('MEMORY_V2_MIN_VERSION is the version this work ships in (D13)', () => {
    const pkg = JSON.parse(readFileSync(join(__dirname, '..', '..', 'package.json'), 'utf-8')) as { version: string };
    expect(MEMORY_V2_MIN_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
    if (cmp(pkg.version, MEMORY_V2_MIN_VERSION) >= 0) {
      // At the cut and later: the package carries at least the version it asks teammates for.
      expect(cmp(MEMORY_V2_MIN_VERSION, pkg.version)).toBeLessThanOrEqual(0);
    } else {
      // Before the cut's version bump: the requirement is exactly the next patch.
      const [a, b, c] = semver(pkg.version);
      expect(MEMORY_V2_MIN_VERSION).toBe(`${a}.${b}.${c + 1}`);
    }
  });
});
