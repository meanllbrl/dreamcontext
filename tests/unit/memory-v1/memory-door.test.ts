/**
 * `memory write|raise|resolve` on a V1 brain (plan hafiza-v2-ayar step 2): refused with the one
 * line, exit 1, and nothing of V2 is created (no core/records.jsonl, no core/memory.json).
 * On V2 the same door writes.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { runMemoryRaise, runMemoryResolve, runMemoryWrite, type MemoryDoorCtx } from '../../../src/cli/commands/memory.js';
import { MEMORY_V1_REFUSAL } from '../../../src/lib/memory-v1/dispatch.js';
import { RECORDS_REL, resetRecordsMemo } from '../../../src/lib/records-store.js';
import { MEMORY_MARK_REL } from '../../../src/lib/memory-version.js';
import { makeVault, type Vault } from './_vault.js';

let v: Vault;
let n = 0;

function ctx(): MemoryDoorCtx {
  n += 1;
  return { root: v.root, home: v.home, env: { CLAUDE_CODE_SESSION_ID: 'sess-mv1' }, gate: null, turn: `u-${n}`, now: new Date(Date.UTC(2026, 11, 17, 10, n)) };
}

beforeEach(() => {
  resetRecordsMemo();
  n = 0;
  v = makeVault('door');
});

afterEach(() => v.cleanup());

describe('memory door on V1 (no mark)', () => {
  it('write is refused with the exact line and exit 1', () => {
    const r = runMemoryWrite('The release goes out from main only', { kind: 'fact' }, ctx());
    expect(r.code).toBe(1);
    expect(r.line).toBe(MEMORY_V1_REFUSAL);
    expect(MEMORY_V1_REFUSAL).toBe('This project is on memory V1; turn it on in Settings › Memory › Memory search');
    expect(r.json.ok).toBe(false);
  });

  it('raise and resolve are refused the same way', () => {
    for (const r of [runMemoryRaise('r-anything', ctx()), runMemoryResolve('r-anything', ctx())]) {
      expect(r.code).toBe(1);
      expect(r.line).toBe(MEMORY_V1_REFUSAL);
    }
  });

  it('no refused verb creates core/records.jsonl or core/memory.json', () => {
    runMemoryWrite('The release goes out from main only', { kind: 'fact' }, ctx());
    runMemoryRaise('r-x', ctx());
    runMemoryResolve('r-x', ctx());
    expect(existsSync(join(v.root, RECORDS_REL))).toBe(false);
    expect(existsSync(join(v.root, MEMORY_MARK_REL))).toBe(false);
  });
});

describe('memory door on V2 (mark written)', () => {
  it('write writes a record', () => {
    v.v2();
    const r = runMemoryWrite('The release goes out from main only', { kind: 'fact' }, ctx());
    expect(r.code).toBe(0);
    expect(r.line).not.toBe(MEMORY_V1_REFUSAL);
    expect(existsSync(join(v.root, RECORDS_REL))).toBe(true);
  });
});
