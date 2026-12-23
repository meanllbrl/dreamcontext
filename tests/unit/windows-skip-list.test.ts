import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { WINDOWS_SKIPS } from '../windows-skip.js';

/** The Windows skip list is a record, not a dumping ground: every entry names a real test file
 *  once, with the reason it cannot pass on Windows. */
describe('tests/windows-skip.ts', () => {
  const root = join(__dirname, '..', '..');

  it('names only test files that exist, each whole-file entry once', () => {
    const files = WINDOWS_SKIPS.filter((s) => !s.test).map((s) => s.file);
    expect(new Set(files).size).toBe(files.length);
    const keys = WINDOWS_SKIPS.flatMap((s) => [s.test ?? ''].flat().map((t) => `${s.file}::${t}`));
    expect(new Set(keys).size).toBe(keys.length);
    for (const f of WINDOWS_SKIPS.map((s) => s.file)) {
      expect(f, f).toMatch(/^tests\/.+\.test\.ts$/);
      expect(existsSync(join(root, f)), f).toBe(true);
    }
  });

  it('gives every entry a real reason', () => {
    for (const s of WINDOWS_SKIPS) expect(s.reason.trim().length, s.file).toBeGreaterThan(30);
  });

  it('a list of tests is never empty, nor holds an empty name (either would skip nothing, or the whole file)', () => {
    for (const s of WINDOWS_SKIPS) {
      if (s.test === undefined) continue;
      const tests = [s.test].flat();
      expect(tests.length, s.file).toBeGreaterThan(0);
      for (const t of tests) expect(t.trim(), s.file).not.toBe('');
    }
  });

  it('names a test that is still in its file (a renamed one would silently run again)', () => {
    // A name is matched as it is printed; in the source its quotes may be escaped.
    const plain = (t: string) => t.replace(/\\(['"`\\])/g, '$1');
    for (const s of WINDOWS_SKIPS) {
      const source = plain(readFileSync(join(root, s.file), 'utf-8'));
      for (const t of [s.test ?? []].flat()) expect(source.includes(plain(t)), `${s.file}: ${t}`).toBe(true);
    }
  });

  it('a per-test entry matches its file and test name only', async () => {
    const { matchesSkip } = await import('../setup/windows-skips.js');
    const e = { file: 'tests/unit/a.test.ts', test: 'suite > one', reason: 'x'.repeat(40) };
    expect(matchesSkip(e, 'D:\\r\\tests\\unit\\a.test.ts', 'tests/unit/a.test.ts > suite > one thing')).toBe(true);
    expect(matchesSkip(e, '/r/tests/unit/b.test.ts', 'suite > one')).toBe(false);
    expect(matchesSkip(e, '/r/tests/unit/a.test.ts', 'suite > two')).toBe(false);
    const many = { ...e, test: ['suite > one', 'suite > three'] };
    expect(matchesSkip(many, '/r/tests/unit/a.test.ts', 'suite > three')).toBe(true);
    expect(matchesSkip(many, '/r/tests/unit/a.test.ts', 'suite > two')).toBe(false);
    expect(matchesSkip({ file: e.file, reason: e.reason }, '/r/tests/unit/a.test.ts', 'suite > one')).toBe(false);
  });
});
