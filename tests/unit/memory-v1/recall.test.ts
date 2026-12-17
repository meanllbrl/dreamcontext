/**
 * Recall and the memory index by memory version (plan hafiza-v2-ayar steps 1-3).
 *
 * The fixture brain is the case the plan names: it holds core/records.jsonl with one record and
 * is V1. On V1 the index and the corpus are 8a99127b4's (no record doc, the fold never read); on
 * V2 the record is indexed. The corpus cache keys its store by the engine too.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { appendFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runMemoryWrite } from '../../../src/cli/commands/memory.js';
import { buildMemoryIndex, resetMemoryIndexMemo, soulBulletRecords } from '../../../src/lib/memory-index.js';
import { buildCorpus } from '../../../src/lib/recall.js';
import { engineFingerprint } from '../../../src/lib/recall-corpus-cache.js';
import { RECORDS_REL, resetRecordsMemo } from '../../../src/lib/records-store.js';
import { clearMemoryVersionCache, MEMORY_MARK_REL } from '../../../src/lib/memory-version.js';
import { makeVault, PLAIN_SOUL, type Vault } from './_vault.js';

let v: Vault;
const FACT = 'The staging database lives in the eu-west region';

/** A brain that holds one V2 record (written on V2) and is V1 again (the mark removed). */
function v1WithOneRecord(): void {
  v.v2();
  const r = runMemoryWrite(FACT, { kind: 'fact' }, {
    root: v.root, home: v.home, env: { CLAUDE_CODE_SESSION_ID: 'sess-r' }, gate: null, turn: 'u-1', now: new Date(Date.UTC(2026, 11, 17)),
  });
  expect(r.code).toBe(0);
  rmSync(join(v.root, MEMORY_MARK_REL));
  clearMemoryVersionCache();
  resetRecordsMemo();
  resetMemoryIndexMemo();
}

beforeEach(() => {
  resetRecordsMemo();
  resetMemoryIndexMemo();
  v = makeVault('recall');
  v.soul(PLAIN_SOUL);
  writeFileSync(join(v.root, 'knowledge', 'release.md'), '---\nname: release\ndescription: How we release\n---\n\nWe release from main.\n');
});

afterEach(() => v.cleanup());

describe('memory index', () => {
  it('V1: a brain holding records.jsonl indexes no record from it', () => {
    v1WithOneRecord();
    const { records } = buildMemoryIndex(v.root, { gate: null, home: v.home });
    expect(records.some((r) => r.source.file === RECORDS_REL)).toBe(false);
    expect(soulBulletRecords(v.root, null).every((r) => r.status === 'active')).toBe(true);
  });

  it('V1: the fold is never read (a broken records.jsonl changes nothing)', () => {
    const before = buildMemoryIndex(v.root, { gate: null, home: v.home });
    writeFileSync(join(v.root, RECORDS_REL), '{not json\n');
    resetRecordsMemo();
    const after = buildMemoryIndex(v.root, { gate: null, home: v.home });
    expect(after.notes).toEqual(before.notes);
    expect(after.records.map((r) => r.id)).toEqual(before.records.map((r) => r.id));
  });

  it('V2: the live record is indexed', () => {
    v1WithOneRecord();
    v.v2();
    resetRecordsMemo();
    const { records } = buildMemoryIndex(v.root, { gate: null, home: v.home });
    expect(records.some((r) => r.source.file === RECORDS_REL && r.text.includes('eu-west'))).toBe(true);
  });
});

describe('recall corpus (raw)', () => {
  it('V1: no record doc although records.jsonl holds one record', () => {
    v1WithOneRecord();
    const docs = buildCorpus(v.root, { types: ['knowledge', 'core'] });
    expect(docs.some((d) => d.relPath.replace(/\\/g, '/') === RECORDS_REL)).toBe(false);
    expect(docs.some((d) => d.relPath.replace(/\\/g, '/').endsWith('release.md'))).toBe(true);
  });

  it('V2: the record is one doc of the corpus', () => {
    v1WithOneRecord();
    v.v2();
    resetRecordsMemo();
    const docs = buildCorpus(v.root, { types: ['knowledge', 'core'] });
    expect(docs.some((d) => d.relPath.replace(/\\/g, '/') === RECORDS_REL && d.body.includes('eu-west'))).toBe(true);
  });
});

describe('corpus cache key', () => {
  it('the engine is part of the store fingerprint', () => {
    const v1 = engineFingerprint(v.root);
    v.v2();
    const v2 = engineFingerprint(v.root);
    expect(v1.startsWith('v1:')).toBe(true);
    expect(v2.startsWith('v2:')).toBe(true);
    expect(v1).not.toBe(v2);
  });

  it('the V1 fingerprint is stable across calls', () => {
    appendFileSync(join(v.root, 'knowledge', 'release.md'), '\nMore.\n');
    expect(engineFingerprint(v.root)).toBe(engineFingerprint(v.root));
  });
});
