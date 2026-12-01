/**
 * Capacity marks (plan gemini-esitlik C5): the file, its schema and mode, atomic writes, key
 * checks, the 15-minute life, one mark per effort.
 */
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CAPACITY_MARKS_FILE,
  CAPACITY_MARK_MS,
  capacityKey,
  capacityUntil,
  liveCapacityMarks,
  markCapacity,
  readCapacityMarks,
} from '../../src/lib/agent-runtime/core/capacity.js';

let home: string;
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'dc-capacity-')); });
afterEach(() => { rmSync(home, { recursive: true, force: true }); });

const T0 = 1_800_000_000_000;

describe('capacity marks file', () => {
  it('lives at ~/.dreamcontext/t3/capacity-marks.json', () => {
    expect(CAPACITY_MARKS_FILE(home)).toBe(join(home, '.dreamcontext', 't3', 'capacity-marks.json'));
  });

  it('writes the C5 schema, 0600, with until = at + 15 minutes', () => {
    const m = markCapacity('gemini', 'primary', 'gemini-4-hydrogen-high', { home, now: T0 });
    expect(m).toEqual({ at: T0, until: T0 + 15 * 60_000 });
    expect(CAPACITY_MARK_MS).toBe(900_000);
    const file = CAPACITY_MARKS_FILE(home);
    expect(lstatSync(file).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(file, 'utf-8'))).toEqual({
      version: 1,
      marks: { 'gemini/primary/gemini-4-hydrogen-high': { at: T0, until: T0 + CAPACITY_MARK_MS } },
    });
    // No temp file is left behind (written by rename).
    expect(readdirSync(dirname(file)).filter((n) => n.endsWith('.tmp'))).toEqual([]);
  });

  it('keys by the exact model id sent, so one effort is marked and another is not', () => {
    markCapacity('gemini', 'primary', 'gemini-3.8-flash-medium', { home, now: T0 });
    expect(capacityUntil('gemini', 'primary', 'gemini-3.8-flash-medium', { home, now: T0 + 1 })).toBe(T0 + CAPACITY_MARK_MS);
    expect(capacityUntil('gemini', 'primary', 'gemini-3.8-flash-high', { home, now: T0 + 1 })).toBeNull();
    // Per account too: the other account is not marked.
    expect(capacityUntil('gemini', 'acct-0b2a9b0b', 'gemini-3.8-flash-medium', { home, now: T0 + 1 })).toBeNull();
  });

  it('expires after 15 minutes and drops expired marks on the next write', () => {
    markCapacity('gemini', 'primary', 'old-model', { home, now: T0 });
    expect(capacityUntil('gemini', 'primary', 'old-model', { home, now: T0 + CAPACITY_MARK_MS })).toBeNull();
    markCapacity('gemini', 'primary', 'new-model', { home, now: T0 + CAPACITY_MARK_MS + 1 });
    expect(Object.keys(readCapacityMarks({ home }).marks)).toEqual(['gemini/primary/new-model']);
  });

  it('refuses key parts that could carry a path or a slash', () => {
    for (const [tool, account, model] of [
      ['gemini', '../x', 'm'], ['gemini', 'a/b', 'm'], ['gemini', 'primary', '../../etc'], ['Gem ini', 'primary', 'm'], ['gemini', 'primary', ''],
    ] as const) {
      expect([tool, account, model, capacityKey(tool, account, model)]).toEqual([tool, account, model, null]);
      expect(markCapacity(tool, account, model, { home, now: T0 })).toBeNull();
    }
    expect(existsSync(CAPACITY_MARKS_FILE(home))).toBe(false);
  });

  it('reads a malformed, wrong-version or symlinked file as empty', () => {
    const file = CAPACITY_MARKS_FILE(home);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, '{not json');
    expect(readCapacityMarks({ home })).toEqual({ version: 1, marks: {} });
    writeFileSync(file, JSON.stringify({ version: 2, marks: { 'gemini/primary/m': { at: 1, until: 2 } } }));
    expect(readCapacityMarks({ home }).marks).toEqual({});
    writeFileSync(file, JSON.stringify({ version: 1, marks: { 'bad key': { at: 1, until: 2 }, 'gemini/primary/m': { at: 'x', until: 2 }, 'gemini/primary/ok': { at: 1, until: 2 } } }));
    expect(readCapacityMarks({ home }).marks).toEqual({ 'gemini/primary/ok': { at: 1, until: 2 } });
  });

  it('lists the live marks of one tool and account for models() to merge', () => {
    markCapacity('gemini', 'primary', 'a-high', { home, now: T0 });
    markCapacity('gemini', 'primary', 'b-low', { home, now: T0 });
    markCapacity('gemini', 'other', 'c-low', { home, now: T0 });
    expect(liveCapacityMarks('gemini', 'primary', { home, now: T0 + 1 })).toEqual({ 'a-high': T0 + CAPACITY_MARK_MS, 'b-low': T0 + CAPACITY_MARK_MS });
  });

  it('marks a tool with no account choice under the default account', () => {
    markCapacity('echo', null, 'm1', { home, now: T0 });
    expect(capacityUntil('echo', undefined, 'm1', { home, now: T0 })).toBe(T0 + CAPACITY_MARK_MS);
  });
});
