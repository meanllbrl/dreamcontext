/**
 * bench-202611 shapes (plan hafiza-en-iyi C1, C5, C6, C8, SG8, criterion 25): each validator accepts
 * a well-formed record and refuses the broken ones; the one set reader refuses held outside the close
 * and logs every held id it hands back. Synthetic data only (acme-shop, Kerem Çınar).
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  HeldReadRefused, SchemaError, buildIdentity, caseSha, heldReads, readCases, relabelCases, sameBuild, sealCase,
  validateCase, validateDelivered, validatePublicReceipt, validateScoreRow, writeCases,
  type Case, type Delivered, type PublicReceipt, type ScoreRow,
} from '../../scripts/memory-eval/bench/schema.js';

const H64 = 'a'.repeat(64);
const H40 = 'b'.repeat(40);

function makeCase(id: string, half: 'train' | 'held', over: Partial<Omit<Case, 'sha'>> = {}): Case {
  return sealCase({
    id, half, vault: 'acme-shop', host: 'claude', surface: 'owner', at: '2026-01-12T09:30:00.000Z',
    session: 'sess-1', turnIndex: 3, raw: '[About agenda line "address step"] Kerem Çınar soruyor, ne durumda?',
    prior: [{ text: 'merhaba', at: '2026-01-12T09:00:00.000Z', start: true }], env: 'app-chat',
    kinds: ['agenda', 'tr', 'owner', 'claude'],
    expect: {
      files: [{ rel: 'state/checkout-address-step.md', vault: 'acme-shop', grade: 2, source: 'trace', state: 'exact', deliveredLive: false }],
      skills: [], rules: [], silence: false, never: { modelCall: false, peerFiles: true },
    },
    evidence: [{ source: 'trace', kind: 'read', ref: 'toolu_01' }],
    headline: true,
    ...over,
  });
}

describe('Case', () => {
  it('accepts a sealed case', () => {
    expect(validateCase(makeCase('c1', 'train')).id).toBe('c1');
  });

  it('refuses a case whose content changed after sealing', () => {
    const c = makeCase('c1', 'train');
    c.raw = 'tamam';
    expect(() => validateCase(c)).toThrow(/sha does not match/);
  });

  it('refuses a case with no expectation at all', () => {
    const c = makeCase('c1', 'train', { expect: { files: [], skills: [], rules: [], silence: false, never: { modelCall: false, peerFiles: true } } });
    expect(() => validateCase(c)).toThrow(/not a case/);
  });

  it('a later-state must file forces headline false', () => {
    const files = [{ rel: 'state/x.md', vault: 'acme-shop', grade: 2 as const, source: 'incident' as const, state: 'later-state' as const, deliveredLive: null }];
    const bad = makeCase('c1', 'train', { expect: { files, skills: [], rules: [], silence: false, never: { modelCall: false, peerFiles: true } } });
    expect(() => validateCase(bad)).toThrow(/headline must be false/);
    const ok = makeCase('c2', 'train', { headline: false, expect: { files, skills: [], rules: [], silence: false, never: { modelCall: false, peerFiles: true } } });
    expect(validateCase(ok).headline).toBe(false);
  });

  it('refuses an unknown kind, surface or state', () => {
    expect(() => validateCase({ ...makeCase('c1', 'train'), kinds: ['mystery'] })).toThrow(SchemaError);
    expect(() => validateCase({ ...makeCase('c1', 'train'), surface: 'robot' })).toThrow(/surface/);
  });

  it('caseSha ignores the sha field itself', () => {
    const c = makeCase('c1', 'train');
    expect(caseSha({ ...c, sha: 'x' })).toBe(c.sha);
  });
});

const delivered = (o: Partial<Delivered> = {}): Delivered => ({
  files: [{ rel: 'knowledge/checkout.md', vault: 'acme-shop', form: 'full' }], skills: [], rules: [], patterns: [], peerFiles: [],
  recallHeader: 'BM25', modelCalls: 0, judged: 'absent', candidates: null, judgeInputHasTopic: null,
  chars: 120, ms: 340, judgeMs: null, usd: 0, exit: 0, ...o,
});

describe('Delivered', () => {
  it('accepts a record and refuses judge fields on a turn with no judge call', () => {
    expect(validateDelivered(delivered()).recallHeader).toBe('BM25');
    expect(() => validateDelivered(delivered({ candidates: ['a.md'] }))).toThrow(/no judge call/);
    expect(validateDelivered(delivered({ judged: 'picked', modelCalls: 1, candidates: ['a.md'], judgeInputHasTopic: true, judgeMs: 900 })).judged).toBe('picked');
  });
});

describe('ScoreRow', () => {
  const row = (o: Partial<ScoreRow> = {}): ScoreRow => ({
    build: 'B', identity: `installed:${H64}`, half: 'train', kind: 'agenda', run: 0, cases: 24, lowSample: false,
    mustArrive: { hit: 10, of: 20 }, allMustCases: { hit: 8, of: 20 }, zeroRecall: { hit: 2, of: 20 }, precision: null,
    unlabelledShare: null, skillNamed: null, ruleArrived: null, violations: { silenceFiles: 0, machineCalls: 0, peerLeaks: 0 },
    candidateCoverage: null, topicInJudgeInput: null, costPerTurnUsd: 0.002, latencyMs: null, problems: 0, ...o,
  });
  it('accepts not-applicable metrics as null and refuses hit over of', () => {
    expect(validateScoreRow(row()).kind).toBe('agenda');
    expect(() => validateScoreRow(row({ mustArrive: { hit: 3, of: 2 } }))).toThrow(/mustArrive/);
    expect(() => validateScoreRow(row({ identity: 'tree:abc' }))).toThrow(/identity/);
  });
});

describe('PublicReceipt (SG8)', () => {
  const receipt = (): PublicReceipt => ({
    memoryHash: H64, commit: H40, verdict: 'pass', at: '2026-11-21T02:00:00.000Z', setSha: H64,
    reference: { version: '0.41.23', entrySha: H64 }, digest: H64,
    kinds: { all: { cases: 120, mustArrive: 0.61, skillNamed: 0.4, zeroRecall: 0.1, precision: null }, agenda: { cases: 22, mustArrive: 0.5, skillNamed: null, zeroRecall: 0.2, precision: 0.7 } },
    spendUsd: 4.2,
  });

  it('accepts the closed key set', () => {
    expect(validatePublicReceipt(receipt()).verdict).toBe('pass');
  });
  it('refuses an extra key anywhere', () => {
    expect(() => validatePublicReceipt({ ...receipt(), note: 'x' })).toThrow(/unknown key/);
    expect(() => validatePublicReceipt({ ...receipt(), reference: { version: '0.41.23', entrySha: H64, path: '/x' } })).toThrow(/unknown key/);
    const r = receipt() as unknown as { kinds: Record<string, Record<string, unknown>> };
    r.kinds.agenda!.vault = 'acme-shop';
    expect(() => validatePublicReceipt(r)).toThrow(/unknown key/);
  });
  it('refuses a path or text in a string field', () => {
    expect(() => validatePublicReceipt({ ...receipt(), commit: '/Users/kerem/projects/acme-shop' })).toThrow(/commit/);
    expect(() => validatePublicReceipt({ ...receipt(), at: 'last night' })).toThrow(/at/);
    expect(() => validatePublicReceipt({ ...receipt(), reference: { version: 'acme-shop', entrySha: H64 } })).toThrow(/version/);
  });
  it('refuses an unknown kind name and a share above 1', () => {
    expect(() => validatePublicReceipt({ ...receipt(), kinds: { 'acme-shop': { cases: 1, mustArrive: 1, skillNamed: null, zeroRecall: null, precision: null } } })).toThrow(/unknown kind/);
    expect(() => validatePublicReceipt({ ...receipt(), kinds: { all: { cases: 1, mustArrive: 1.5, skillNamed: null, zeroRecall: null, precision: null } } })).toThrow(/mustArrive/);
  });
});

describe('builds', () => {
  it('identity names the commit and hash of a tree build, the entry sha of the installed one', () => {
    const t = { id: 'C', dist: '/x/dist', commit: H40, memoryHash: H64 };
    const i = { id: 'B', dist: '/y/dist', entrySha: H64 };
    expect(buildIdentity(t)).toBe(`tree:${H40}:${H64}`);
    expect(buildIdentity(i)).toBe(`installed:${H64}`);
    expect(sameBuild(t, { ...t, memoryHash: 'c'.repeat(64) })).toBe(false);
  });
});

describe('the set reader (D8, criterion 25)', () => {
  let store: string;
  beforeEach(() => {
    store = mkdtempSync(join(tmpdir(), 'bench-schema-'));
    writeCases(store, [makeCase('t1', 'train'), makeCase('t2', 'train'), makeCase('h1', 'held')]);
  });
  afterEach(() => rmSync(store, { recursive: true, force: true }));

  it('train is read freely and logs nothing', () => {
    expect(readCases(store, { half: 'train', caller: 'gate' }).map((c) => c.id)).toEqual(['t1', 't2']);
    expect(existsSync(join(store, 'held-reads.log'))).toBe(false);
  });

  it('held and all refuse outside the close', () => {
    expect(() => readCases(store, { half: 'held', caller: 'gate' })).toThrow(HeldReadRefused);
    expect(() => readCases(store, { half: 'all', caller: 'fidelity' })).toThrow(HeldReadRefused);
    expect(heldReads(store)).toEqual([]);
  });

  it('a close read logs every held id with its caller', () => {
    expect(readCases(store, { half: 'held', caller: 'close', close: true }).map((c) => c.id)).toEqual(['h1']);
    readCases(store, { half: 'all', caller: 'close-2', close: true });
    const log = heldReads(store);
    expect(log.map((r) => [r.caller, r.id])).toEqual([['close', 'h1'], ['close-2', 'h1']]);
    expect(log.every((r) => /^\d{4}-\d{2}-\d{2}T/.test(r.at))).toBe(true);
  });

  it('labelling rewrites cases, hands none back and logs nothing', () => {
    const n = relabelCases(store, (c) => ({ ...c, evidence: [...c.evidence, { source: 'trace', kind: 'hindsight', ref: 'pass-1' }] }));
    expect(n).toBe(3);
    expect(heldReads(store)).toEqual([]);
    expect(readFileSync(join(store, 'cases.jsonl'), 'utf-8')).toContain('hindsight');
  });

  it('the writer refuses an invalid case and a duplicate id', () => {
    const bad = makeCase('t1', 'train');
    bad.raw = 'changed';
    expect(() => writeCases(store, [bad])).toThrow(SchemaError);
    expect(() => writeCases(store, [makeCase('t1', 'train'), makeCase('t1', 'train')])).toThrow(/duplicate/);
  });
});
