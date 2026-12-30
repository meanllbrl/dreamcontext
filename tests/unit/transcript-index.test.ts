import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

/** Every synchronous fs call transcript-locate makes, counted (the C1 budget invariant). */
const syncCalls = { n: 0, readdir: 0 };
vi.mock('node:fs', async (orig) => {
  const real = await orig<typeof import('node:fs')>();
  const count = <F extends (...a: never[]) => unknown>(f: F): F => ((...a: Parameters<F>) => { syncCalls.n++; return f(...a); }) as F;
  return {
    ...real,
    default: real,
    existsSync: count(real.existsSync),
    statSync: count(real.statSync),
    readdirSync: count(((...a: Parameters<typeof real.readdirSync>) => { syncCalls.readdir++; return real.readdirSync(...a); }) as typeof real.readdirSync),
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
      expect(findInProjectsBase(base, id)).toBe(p); // newest: an exact lookup lists the moved base once
      await idx.list(); // the host's next listing (LIST_MS)
      syncCalls.n = 0;
      expect(findInProjectsBase(base, MISSING)).toBeNull();
      expect(syncCalls.n).toBeLessThanOrEqual(REAL_DIRS + TRANSCRIPT_FRESH_MAX + 1 + 2);
      const early = '55555555-5555-4555-8555-555555555555';
      const pe = writeFlat(early, made[0]); // pushed out of the hot set: found once swept
      await idx.sweep();
      expect(findInProjectsBase(base, early)).toBe(pe);
    } finally { idx.stop(); for (const d of made) rmSync(d, { recursive: true, force: true }); }
  });

  it('a screen\'s poll (display) never lists the base on the request path, even while new folders keep appearing', async () => {
    const idx = startTranscriptIndex({ home, sweepMs: 3_600_000, listMs: 3_600_000 });
    const made: string[] = [];
    try {
      await idx.ready;
      syncCalls.readdir = 0;
      syncCalls.n = 0;
      for (let round = 0; round < 5; round++) {
        const d = join(base, `-private-var-folders-x-T-poll-${round}`);
        mkdirSync(d); made.push(d); // the base moves before every poll, as 150 folders a minute do
        expect(findInProjectsBase(base, MISSING, { mode: 'display' })).toBeNull();
      }
      expect(syncCalls.readdir).toBe(0);
      expect(syncCalls.n).toBeLessThanOrEqual(5 * (REAL_DIRS + 1));
      expect(locateStats.listings).toBe(0);
      expect(locateStats.fullScans).toBe(0);
      // A conversation in a folder made since the host's listing shows up once it lists again.
      const id = '66666666-6666-4666-8666-666666666666';
      const p = writeFlat(id, made[4]);
      expect(findInProjectsBase(base, id, { mode: 'display' })).toBeNull();
      await idx.list();
      expect(findInProjectsBase(base, id, { mode: 'display' })).toBe(p);
      expect(syncCalls.readdir).toBe(0);
      // The same id from an exact lookup: found, from the memo.
      expect(findInProjectsBase(base, id)).toBe(p);
    } finally { idx.stop(); for (const d of made) rmSync(d, { recursive: true, force: true }); }
  });

  it('an exact lookup finds a conversation in a folder made after the host\'s listing', async () => {
    const idx = startTranscriptIndex({ home, sweepMs: 3_600_000, listMs: 3_600_000 });
    const d = join(base, '-private-var-folders-x-T-brand-new');
    try {
      await idx.ready;
      mkdirSync(d);
      const id = '77777777-7777-4777-8777-777777777777';
      const p = writeFlat(id, d);
      expect(findInProjectsBase(base, id)).toBe(p);
      expect(locateStats.fullScans).toBe(0);
      // Misses at the same base mtime share that one listing.
      syncCalls.readdir = 0;
      expect(findInProjectsBase(base, MISSING)).toBeNull();
      expect(findInProjectsBase(base, '88888888-8888-4888-8888-888888888888')).toBeNull();
      expect(syncCalls.readdir).toBe(0);
    } finally { idx.stop(); rmSync(d, { recursive: true, force: true }); }
  });

  it('a new folder joins the hot set from the watcher, with no full listing of the base', async () => {
    const idx = startTranscriptIndex({ home, sweepMs: 3_600_000, listMs: 3_600_000 });
    const d = join(base, '-private-var-folders-x-T-watched');
    try {
      await idx.ready;
      const fullAt = idx.view()?.mtimeMs;
      mkdirSync(d);
      for (let i = 0; i < 100 && !idx.view()?.fresh.has('-private-var-folders-x-T-watched'); i++) await new Promise((r) => setTimeout(r, 20));
      expect(idx.view()?.fresh.has('-private-var-folders-x-T-watched')).toBe(true);
      expect(idx.view()?.mtimeMs).toBe(fullAt); // still the full listing's: exact lookups stay safe
      rmSync(d, { recursive: true, force: true });
      for (let i = 0; i < 100 && idx.view()?.names.has('-private-var-folders-x-T-watched'); i++) await new Promise((r) => setTimeout(r, 20));
      expect(idx.view()?.names.has('-private-var-folders-x-T-watched')).toBe(false);
    } finally { idx.stop(); rmSync(d, { recursive: true, force: true }); }
  });

  it('the first project folder of a Mac that had none when the server started is found at once', async () => {
    const fresh = mkdtempSync(join(tmpdir(), 'transcript-index-first-'));
    const idx = startTranscriptIndex({ home: fresh, sweepMs: 3_600_000, listMs: 3_600_000 });
    try {
      await idx.ready; // no ~/.claude/projects yet
      const d = join(fresh, '.claude', 'projects', '-private-var-folders-x-T-first');
      mkdirSync(d, { recursive: true });
      await idx.list(); // the folder is listed before its chat is written
      const id = '99999999-9999-4999-8999-999999999999';
      const p = writeFlat(id, d);
      expect(findInProjectsBase(join(fresh, '.claude', 'projects'), id)).toBe(p);
    } finally { idx.stop(); rmSync(fresh, { recursive: true, force: true }); }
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
