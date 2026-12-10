import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

/** Every synchronous fs call transcript-locate makes, counted (the C1 budget invariant). */
const syncCalls = { n: 0 };
vi.mock('node:fs', async (orig) => {
  const real = await orig<typeof import('node:fs')>();
  const count = <F extends (...a: never[]) => unknown>(f: F): F => ((...a: Parameters<F>) => { syncCalls.n++; return f(...a); }) as F;
  return {
    ...real,
    default: real,
    existsSync: count(real.existsSync),
    statSync: count(real.statSync),
    readdirSync: count(real.readdirSync),
  };
});

const { findInProjectsBase, findTranscriptBySessionId, locateStats, resetTranscriptLocateMemo, setTranscriptIndexHost, TRANSCRIPT_FRESH_MAX } =
  await import('../../src/lib/transcript-locate.js');
const { startTranscriptIndex } = await import('../../src/server/transcript-index.js');

const TEMP_DIRS = 17_600;
const REAL_DIRS = 30;
const ID_COLD = '11111111-1111-4111-8111-111111111111';
const ID_REAL = '22222222-2222-4222-8222-222222222222';
const MISSING = '00000000-0000-4000-8000-000000000000';

let home: string;
let base: string;
const tempName = (i: number) => `-private-var-folders-x-T-memory-bench-shim-${i}`;
const writeFlat = (id: string, dir: string) => { const p = join(dir, `${id}.jsonl`); writeFileSync(p, '{}\n'); return p; };

beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), 'transcript-index-'));
  base = join(home, '.claude', 'projects');
  mkdirSync(base, { recursive: true });
  for (let i = 0; i < TEMP_DIRS; i++) mkdirSync(join(base, tempName(i)));
  for (let i = 0; i < REAL_DIRS; i++) mkdirSync(join(base, `-Users-me-proj-${i}`));
  writeFlat(ID_COLD, join(base, tempName(1234)));
  writeFlat(ID_REAL, join(base, '-Users-me-proj-3'));
}, 120_000);

afterAll(() => {
  setTranscriptIndexHost(null);
  rmSync(home, { recursive: true, force: true });
});

beforeEach(() => { resetTranscriptLocateMemo(); setTranscriptIndexHost(null); });

describe('transcript index (C1)', () => {
  it('before the index is complete, a miss is the full probe: null means "no"', () => {
    const idx = startTranscriptIndex({ home, sweepMs: 3_600_000 });
    try {
      // Synchronously after start the first build is still running: the host is not ready.
      expect(findInProjectsBase(base, MISSING)).toBeNull();
      expect(locateStats.fullScans).toBe(1);
      expect(locateStats.indexAnswers).toBe(0);
      expect(findInProjectsBase(base, ID_COLD)).toBe(join(base, tempName(1234), `${ID_COLD}.jsonl`));
    } finally { idx.stop(); }
  });

  it('once complete, a miss makes at most (hot folders + 2) synchronous fs calls on 17,600 folders, and the same answers', async () => {
    const idx = startTranscriptIndex({ home, sweepMs: 3_600_000 });
    try {
      await idx.ready;
      expect(idx.stats.folders).toBe(TEMP_DIRS + REAL_DIRS);
      // Warm the base listing (one readdir, as today), then count a steady-state miss.
      findInProjectsBase(base, MISSING);
      syncCalls.n = 0;
      expect(findInProjectsBase(base, MISSING)).toBeNull();
      expect(syncCalls.n).toBeLessThanOrEqual(REAL_DIRS + 2);
      expect(locateStats.fullScans).toBe(0);
      // A cold folder's transcript comes from the index, still checked once on disk.
      syncCalls.n = 0;
      expect(findInProjectsBase(base, ID_COLD)).toBe(join(base, tempName(1234), `${ID_COLD}.jsonl`));
      expect(syncCalls.n).toBeLessThanOrEqual(REAL_DIRS + 2);
      expect(findInProjectsBase(base, ID_REAL)).toBe(join(base, '-Users-me-proj-3', `${ID_REAL}.jsonl`));
      // The public signature is unchanged and reaches the index too.
      expect(findTranscriptBySessionId([MISSING, ID_COLD], home)).toBe(join(base, tempName(1234), `${ID_COLD}.jsonl`));
      expect(locateStats.fullScans).toBe(0);
    } finally { idx.stop(); }
  });

  it('a session restarted in an old cold dc-board- folder is found after the next sweep (the ≤ 60 s accepted delay)', async () => {
    const old = join(base, '-private-var-folders-x-T-dc-board-old');
    mkdirSync(old);
    const idx = startTranscriptIndex({ home, sweepMs: 3_600_000 });
    try {
      await idx.ready;
      findInProjectsBase(base, MISSING); // first listing: the old folder is not "new"
      const id = '33333333-3333-4333-8333-333333333333';
      const p = writeFlat(id, old);
      expect(findInProjectsBase(base, id)).toBeNull(); // not in the index yet, not hot
      await idx.sweep();
      expect(idx.stats.lastReread).toBeGreaterThanOrEqual(1);
      expect(idx.stats.lastReread).toBeLessThan(10); // only moved folders are re-read
      expect(findInProjectsBase(base, id)).toBe(p);
    } finally { idx.stop(); rmSync(old, { recursive: true, force: true }); }
  });

  it(`more than ${TRANSCRIPT_FRESH_MAX} new temp folders: the hot set stays bounded and every one is still found`, async () => {
    const idx = startTranscriptIndex({ home, sweepMs: 3_600_000 });
    const made: string[] = [];
    try {
      await idx.ready;
      findInProjectsBase(base, MISSING);
      for (let i = 0; i < TRANSCRIPT_FRESH_MAX + 50; i++) { const d = join(base, `-private-var-folders-x-T-fresh-${i}`); mkdirSync(d); made.push(d); }
      const id = '44444444-4444-4444-8444-444444444444';
      const p = writeFlat(id, made[made.length - 1]);
      expect(findInProjectsBase(base, id)).toBe(p); // newest: hot
      syncCalls.n = 0;
      expect(findInProjectsBase(base, MISSING)).toBeNull();
      expect(syncCalls.n).toBeLessThanOrEqual(REAL_DIRS + TRANSCRIPT_FRESH_MAX + 1 + 2);
      const early = '55555555-5555-4555-8555-555555555555';
      const pe = writeFlat(early, made[0]); // pushed out of the hot set: found once swept
      await idx.sweep();
      expect(findInProjectsBase(base, early)).toBe(pe);
    } finally { idx.stop(); for (const d of made) rmSync(d, { recursive: true, force: true }); }
  });

  it('another account base keeps today\'s full probe', async () => {
    const other = mkdtempSync(join(tmpdir(), 'transcript-index-acct-'));
    const idx = startTranscriptIndex({ home, sweepMs: 3_600_000 });
    try {
      await idx.ready;
      mkdirSync(join(other, '-private-var-folders-x-T-a'));
      expect(findInProjectsBase(other, MISSING)).toBeNull();
      expect(locateStats.fullScans).toBe(1);
      expect(locateStats.indexAnswers).toBe(0);
    } finally { idx.stop(); rmSync(other, { recursive: true, force: true }); }
  });
});
