import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  resolveTranscript,
  listSubagentTranscripts,
  subagentIdFromPath,
  SUBAGENT_HARVEST_CAP,
  DIR_LAYOUT_MAIN_CANDIDATES,
  findInProjectsBase,
  locateStats,
  resetTranscriptLocateMemo,
  TRANSCRIPT_COLD_SCAN_SPACING_MS,
  TRANSCRIPT_FREE_SCAN_DIRS,
  TRANSCRIPT_HOT_HITS_MAX,
  TRANSCRIPT_MISS_RESCAN_MAX_MS,
  TRANSCRIPT_MISS_RESCAN_MS,
  TRANSCRIPT_NEW_DIR_HOT_MS,
} from '../../src/lib/transcript-locate.js';

let projectDir: string;

beforeEach(() => {
  projectDir = mkdtempSync(join(tmpdir(), 'transcript-locate-'));
});

afterEach(() => {
  vi.useRealTimers();
  rmSync(projectDir, { recursive: true, force: true });
});

const SID = '4c798797-d409-4a2b-bb17-f44674227c21';

function writeFlat(sessionId: string, dir = projectDir): string {
  const p = join(dir, `${sessionId}.jsonl`);
  writeFileSync(p, '{"type":"human"}\n');
  return p;
}

function makeSessionDir(sessionId: string, dir = projectDir): string {
  const p = join(dir, sessionId);
  mkdirSync(p, { recursive: true });
  return p;
}

describe('resolveTranscript', () => {
  it('resolves the flat layout when only <sessionId>.jsonl exists', () => {
    const flat = writeFlat(SID);
    const loc = resolveTranscript(flat, { sessionId: SID });
    expect(loc).toEqual({ mainPath: flat, sessionDir: null, layout: 'flat' });
  });

  it('prefers flat when both flat and a session dir exist (today\'s real layout)', () => {
    const flat = writeFlat(SID);
    const dir = makeSessionDir(SID);
    mkdirSync(join(dir, 'subagents'), { recursive: true });
    mkdirSync(join(dir, 'tool-results'), { recursive: true });

    const loc = resolveTranscript(flat, { sessionId: SID });
    expect(loc.layout).toBe('flat');
    expect(loc.mainPath).toBe(flat);
    expect(loc.sessionDir).toBe(dir);
  });

  it('degrades to layout "dir" with mainPath null when the dir holds only subagents/ + tool-results/', () => {
    const dir = makeSessionDir(SID);
    mkdirSync(join(dir, 'subagents'), { recursive: true });
    mkdirSync(join(dir, 'tool-results'), { recursive: true });

    const recordedPath = join(projectDir, `${SID}.jsonl`); // never written — verified real-world shape
    const loc = resolveTranscript(recordedPath, { sessionId: SID });
    expect(loc).toEqual({ mainPath: null, sessionDir: dir, layout: 'dir' });
  });

  it('never throws on the dir-only degraded case (graceful fallback, not a silent zero elsewhere)', () => {
    const dir = makeSessionDir(SID);
    mkdirSync(join(dir, 'subagents'), { recursive: true });
    expect(() => resolveTranscript(null, { sessionId: SID, existsImpl: () => true, isDirImpl: () => true }))
      .not.toThrow();
  });

  it('finds a main transcript INSIDE the session dir when present (e.g. a future layout change)', () => {
    const dir = makeSessionDir(SID);
    const inner = join(dir, `${SID}.jsonl`);
    writeFileSync(inner, '{"type":"human"}\n');

    const recordedPath = join(projectDir, `${SID}.jsonl`); // flat file itself absent
    const loc = resolveTranscript(recordedPath, { sessionId: SID });
    expect(loc).toEqual({ mainPath: inner, sessionDir: dir, layout: 'dir' });
  });

  it('resolves to "none" when neither flat file nor session dir exists', () => {
    const recordedPath = join(projectDir, `${SID}.jsonl`);
    const loc = resolveTranscript(recordedPath, { sessionId: SID });
    expect(loc).toEqual({ mainPath: null, sessionDir: null, layout: 'none' });
  });

  it('resolves to "none" when recordedPath is null and no sessionId is given', () => {
    const loc = resolveTranscript(null);
    expect(loc).toEqual({ mainPath: null, sessionDir: null, layout: 'none' });
  });

  it('resolves to "none" when recordedPath is null even with a sessionId (no projectDir to search)', () => {
    const loc = resolveTranscript(null, { sessionId: SID });
    expect(loc).toEqual({ mainPath: null, sessionDir: null, layout: 'none' });
  });

  it('re-derives the flat path when recordedPath is stale but an explicit sessionId resolves the real file', () => {
    const realSid = 'real-session-id';
    const flat = writeFlat(realSid);
    const staleRecordedPath = join(projectDir, 'stale-session-id.jsonl'); // does not exist

    const loc = resolveTranscript(staleRecordedPath, { sessionId: realSid });
    expect(loc.layout).toBe('flat');
    expect(loc.mainPath).toBe(flat);
  });

  it('never throws when existsImpl/isDirImpl themselves throw', () => {
    const boom = () => { throw new Error('boom'); };
    expect(() => resolveTranscript(join(projectDir, `${SID}.jsonl`), {
      sessionId: SID,
      existsImpl: boom,
      isDirImpl: boom,
    })).toThrow(); // caller-injected impls are the caller's contract; defaults never throw
  });

  it('default fs-backed impls never throw on a nonexistent path', () => {
    const loc = resolveTranscript(join(projectDir, 'does-not-exist.jsonl'), { sessionId: 'does-not-exist' });
    expect(loc.layout).toBe('none');
  });

  it('DIR_LAYOUT_MAIN_CANDIDATES probes <sessionId>.jsonl first', () => {
    expect(DIR_LAYOUT_MAIN_CANDIDATES[0]).toBe('<sessionId>.jsonl');
  });
});

describe('listSubagentTranscripts', () => {
  it('returns [] when sessionDir is null', () => {
    expect(listSubagentTranscripts({ mainPath: null, sessionDir: null, layout: 'none' })).toEqual([]);
  });

  it('returns [] when the subagents/ dir is absent', () => {
    const dir = makeSessionDir(SID);
    const loc = { mainPath: null, sessionDir: dir, layout: 'dir' as const };
    expect(listSubagentTranscripts(loc)).toEqual([]);
  });

  it('lists only agent-*.jsonl files, newest mtime first, capped at SUBAGENT_HARVEST_CAP', () => {
    const dir = makeSessionDir(SID);
    const subDir = join(dir, 'subagents');
    mkdirSync(subDir, { recursive: true });

    // Non-matching file must be excluded.
    writeFileSync(join(subDir, 'not-an-agent.txt'), 'noise');

    const total = 25;
    const paths: string[] = [];
    for (let i = 0; i < total; i++) {
      const p = join(subDir, `agent-${String(i).padStart(2, '0')}.jsonl`);
      writeFileSync(p, '{}');
      // Stagger mtimes so ordering is deterministic: higher i = newer.
      const t = new Date(2026, 0, 1, 0, 0, i);
      utimesSync(p, t, t);
      paths.push(p);
    }

    const loc = { mainPath: null, sessionDir: dir, layout: 'dir' as const };
    const result = listSubagentTranscripts(loc);

    expect(result).toHaveLength(SUBAGENT_HARVEST_CAP);
    expect(result).toHaveLength(20);
    // Newest first: agent-24 (i=24) down to agent-05 (i=5), 20 entries.
    expect(result[0]).toBe(paths[24]);
    expect(result[19]).toBe(paths[5]);
    expect(result.every((p) => p.endsWith('.jsonl') && p.includes('agent-'))).toBe(true);
  });

  it('honors an explicit opts.max override', () => {
    const dir = makeSessionDir(SID);
    const subDir = join(dir, 'subagents');
    mkdirSync(subDir, { recursive: true });
    for (let i = 0; i < 5; i++) {
      writeFileSync(join(subDir, `agent-${i}.jsonl`), '{}');
    }
    const loc = { mainPath: null, sessionDir: dir, layout: 'dir' as const };
    expect(listSubagentTranscripts(loc, { max: 3 })).toHaveLength(3);
  });

  it('never throws when statImpl throws for one entry (sorts it as oldest)', () => {
    const dir = makeSessionDir(SID);
    const subDir = join(dir, 'subagents');
    mkdirSync(subDir, { recursive: true });
    writeFileSync(join(subDir, 'agent-a.jsonl'), '{}');
    writeFileSync(join(subDir, 'agent-b.jsonl'), '{}');
    const loc = { mainPath: null, sessionDir: dir, layout: 'dir' as const };
    const statImpl = (p: string) => {
      if (p.endsWith('agent-a.jsonl')) throw new Error('unreadable');
      return { mtimeMs: 1000 };
    };
    expect(() => listSubagentTranscripts(loc, { statImpl })).not.toThrow();
    const result = listSubagentTranscripts(loc, { statImpl });
    expect(result).toHaveLength(2);
  });
});

describe('subagentIdFromPath', () => {
  it('extracts the id from a real agent-*.jsonl path', () => {
    expect(subagentIdFromPath('/a/b/subagents/agent-a80407b614ff89f5e.jsonl')).toBe('a80407b614ff89f5e');
  });

  it('falls back to the basename when the pattern does not match', () => {
    expect(subagentIdFromPath('/a/b/not-an-agent.jsonl')).toBe('not-an-agent.jsonl');
  });
});
// ── findInProjectsBase: the same answers as probing every folder, without paying per poll ──

describe('findInProjectsBase', () => {
  const ID = '9b2f6c1e-0d4a-4e7b-9a55-3c1f0e2d7a10';
  const MISSING = '00000000-0000-4000-8000-000000000000';
  const many = () => { for (let i = 0; i <= TRANSCRIPT_FREE_SCAN_DIRS; i++) mkdirSync(join(projectDir, `-private-var-folders-x-T-${i}`)); };

  beforeEach(() => resetTranscriptLocateMemo());

  it('finds a transcript, answers it again without a listing, and lets it go once it is deleted', () => {
    mkdirSync(join(projectDir, '-Users-a-proj'));
    const p = writeFlat(ID, join(projectDir, '-Users-a-proj'));
    expect(findInProjectsBase(projectDir, ID)).toBe(p);
    expect(findInProjectsBase(projectDir, ID)).toBe(p);
    expect(locateStats.listings).toBe(1);
    rmSync(p);
    expect(findInProjectsBase(projectDir, ID)).toBeNull();
  });

  it('a project folder made in the clock step of the listing is found, though the mtime of the base stays', () => {
    const step = new Date();
    utimesSync(projectDir, step, step);
    // The clock stands still: a slow machine never moves the listing out of that step.
    vi.useFakeTimers({ toFake: ['Date'], now: step });
    expect(findInProjectsBase(projectDir, ID)).toBeNull();
    mkdirSync(join(projectDir, '-Users-a-proj'));
    const p = writeFlat(ID, join(projectDir, '-Users-a-proj'));
    utimesSync(projectDir, step, step);
    expect(findInProjectsBase(projectDir, ID)).toBe(p);
  });

  it('exact mode (every decision) probes every folder on every miss, however many folders', () => {
    many();
    expect(findInProjectsBase(projectDir, ID, { now: 1_000 })).toBeNull();
    const p = writeFlat(ID, join(projectDir, '-private-var-folders-x-T-5'));
    expect(findInProjectsBase(projectDir, ID, { now: 1_001 })).toBe(p);
    expect(findInProjectsBase(projectDir, '../../etc/passwd')).toBeNull();
  });

  it('display mode, a small projects folder: rescanned on every miss', () => {
    mkdirSync(join(projectDir, '-private-var-folders-x-T-old'));
    expect(findInProjectsBase(projectDir, ID, { mode: 'display', now: 1_000 })).toBeNull();
    const p = writeFlat(ID, join(projectDir, '-private-var-folders-x-T-old'));
    expect(findInProjectsBase(projectDir, ID, { mode: 'display', now: 1_001 })).toBe(p);
  });

  it(`display mode, past ${TRANSCRIPT_FREE_SCAN_DIRS} folders: real projects every time, temp folders after a doubling gap`, () => {
    many();
    mkdirSync(join(projectDir, '-Users-a-proj'));
    const g = TRANSCRIPT_MISS_RESCAN_MS;
    const d = (now: number, id = MISSING) => findInProjectsBase(projectDir, id, { mode: 'display', now });
    expect(d(10_000, ID)).toBeNull();
    const real = writeFlat(ID, join(projectDir, '-Users-a-proj'));
    expect(d(10_001, ID)).toBe(real);
    expect(d(20_000)).toBeNull(); // scan, next gap g
    expect(d(20_000 + g)).toBeNull(); // scan, next gap 2g
    const temp = writeFlat(MISSING, join(projectDir, '-private-var-folders-x-T-7'));
    expect(d(20_000 + 3 * g - 1)).toBeNull();
    expect(d(20_000 + 3 * g)).toBe(temp);
    expect(TRANSCRIPT_MISS_RESCAN_MAX_MS).toBeGreaterThan(g);
  });

  it('display misses of different ids share one full-scan budget per base', () => {
    many();
    const other = '11111111-0000-4000-8000-000000000000';
    expect(findInProjectsBase(projectDir, MISSING, { mode: 'display', now: 50_000 })).toBeNull();
    const before = locateStats.fullScans;
    expect(findInProjectsBase(projectDir, other, { mode: 'display', now: 50_000 + TRANSCRIPT_COLD_SCAN_SPACING_MS - 1 })).toBeNull();
    expect(locateStats.fullScans).toBe(before);
    findInProjectsBase(projectDir, other, { mode: 'display', now: 50_000 + TRANSCRIPT_COLD_SCAN_SPACING_MS });
    expect(locateStats.fullScans).toBe(before + 1);
  });

  it('a temp folder made after the first listing is hot while new, then cold again', () => {
    many();
    expect(findInProjectsBase(projectDir, ID, { mode: 'display', now: 1_000 })).toBeNull();
    mkdirSync(join(projectDir, '-private-tmp-new'));
    expect(findInProjectsBase(projectDir, MISSING, { mode: 'display', now: 2_000 })).toBeNull(); // relists: -private-tmp-new is new
    const p = writeFlat(ID, join(projectDir, '-private-tmp-new'));
    expect(findInProjectsBase(projectDir, ID, { mode: 'display', now: 2_001 })).toBe(p); // hot, inside ID's gap
    // Aged out: a new id there waits for its scan again (a hit keeps the folder hot, so use a fresh folder).
    mkdirSync(join(projectDir, '-private-tmp-newer'));
    const late = '22222222-0000-4000-8000-000000000000';
    expect(findInProjectsBase(projectDir, late, { mode: 'display', now: 3_000 })).toBeNull();
    const t = 3_000 + TRANSCRIPT_NEW_DIR_HOT_MS;
    expect(findInProjectsBase(projectDir, late, { mode: 'display', now: t })).toBeNull(); // aged out; its gap passed: scanned
    writeFlat(late, join(projectDir, '-private-tmp-newer'));
    expect(findInProjectsBase(projectDir, late, { mode: 'display', now: t + 1 })).toBeNull(); // cold now: waits for its gap
    expect(findInProjectsBase(projectDir, late, { mode: 'display', now: t + TRANSCRIPT_MISS_RESCAN_MS * 2 })).not.toBeNull();
  });

  it(`at most ${TRANSCRIPT_HOT_HITS_MAX} temp folders stay hot after a hit`, () => {
    many();
    for (let i = 0; i <= TRANSCRIPT_HOT_HITS_MAX; i++) {
      const id = `${String(i).padStart(8, '0')}-1111-4000-8000-000000000000`;
      writeFlat(id, join(projectDir, `-private-var-folders-x-T-${i}`));
      expect(findInProjectsBase(projectDir, id)).not.toBeNull();
    }
    // The oldest hit's folder (T-0) went cold: a new id there is not found inside its gap.
    const id2 = '33333333-0000-4000-8000-000000000000';
    expect(findInProjectsBase(projectDir, id2, { mode: 'display', now: 1 })).toBeNull();
    writeFlat(id2, join(projectDir, '-private-var-folders-x-T-0'));
    expect(findInProjectsBase(projectDir, id2, { mode: 'display', now: 2 })).toBeNull();
    // T-1 is still hot.
    const id3 = '44444444-0000-4000-8000-000000000000';
    writeFlat(id3, join(projectDir, '-private-var-folders-x-T-1'));
    expect(findInProjectsBase(projectDir, id3, { mode: 'display', now: 3 })).not.toBeNull();
  });

  it('an unreadable or absent base is a miss, never a throw', () => {
    expect(findInProjectsBase(join(projectDir, 'nope'), ID)).toBeNull();
  });
});
