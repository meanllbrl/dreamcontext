/**
 * Plan hafiza-sureci C5 (was dev-json-bolme C4): the dashboard server lets go of its parsed recall data
 * after a quiet spell through the one memo clock, and the next build reads the disk again and gives the
 * same corpus. The models no longer live in the server: they sit in the recall worker, which exits when
 * idle (tests/unit/recall-worker-lifecycle.test.ts).
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { buildCorpusCached } from '../../src/lib/recall-corpus-cache.js';
import { _resetMemoClock, memoClockTick, memoLastUsedAt, releaseAllMemos } from '../../src/lib/memo-clock.js';

const MIN = 60_000;
let dir: string;
let root: string;

beforeAll(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'dc-idle-')));
  root = join(dir, 'proj', '_dream_context');
  mkdirSync(join(root, 'knowledge'), { recursive: true });
  writeFileSync(join(root, 'knowledge', 'orbit.md'), '---\nname: orbit\ndescription: orbit tiles\n---\n## Tiles\nsquare orbit tiles\n');
});
afterAll(() => { _resetMemoClock(); rmSync(dir, { recursive: true, force: true }); });

describe('idle release (C5)', () => {
  it('drops the parsed corpus: the next build reads the disk again and gives the same corpus', () => {
    buildCorpusCached(root);
    const a = buildCorpusCached(root);
    const parse = vi.spyOn(JSON, 'parse');
    buildCorpusCached(root);
    const warm = parse.mock.calls.length;
    releaseAllMemos();
    parse.mockClear();
    const b = buildCorpusCached(root);
    const cold = parse.mock.calls.length;
    parse.mockRestore();
    // Warm: only the small per-call reads (config); cold: the cache manifest and buckets are parsed again.
    expect(cold).toBeGreaterThan(warm);
    expect(b.map((d) => [d.relPath, d.title, d.body])).toEqual(a.map((d) => [d.relPath, d.title, d.body]));
  });

  it('a corpus build stamps the clock, and the tick releases it only after the quiet window', () => {
    _resetMemoClock();
    buildCorpusCached(root);
    const used = memoLastUsedAt();
    expect(used).toBeGreaterThan(0);
    expect(memoClockTick(used + 29 * MIN)).toBe(false);
    expect(memoClockTick(used + 31 * MIN)).toBe(true);
    // Released once: a second tick with nothing used since does nothing.
    expect(memoClockTick(used + 62 * MIN)).toBe(false);
  });
});
