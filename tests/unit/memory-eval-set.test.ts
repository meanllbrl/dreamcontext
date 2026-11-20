/**
 * The memory measurement's fixed set and report (plan hafiza-sirali, C2, criteria 3, 6 and 8), on a
 * synthetic fixture: one changed byte in any input or extract makes the comparison refuse; the
 * report's must-in-hand, precision, noise and template `Why:` counts; the sleep-line audit skips the
 * recall block's own file entries and still catches a hook directive. No model call, no real data.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { caseSha, setSha, SetMismatch, verifySet, type CaseExtract, type FixedSet } from '../../scripts/memory-eval/fixed-set.js';
import { sha256File } from '../../scripts/memory-eval/lib.js';
import { sleepLinesIn, type DeliveryRow } from '../../scripts/memory-eval/delivery.js';
import { deliveryNumbers, reachableMust } from '../../scripts/memory-eval/report.js';

interface Fixture {
  inputFiles: Record<string, string>;
  cases: Record<string, CaseExtract>;
  scenarios: FixedSet['scenarios'];
  rows: DeliveryRow[];
  blocks: Record<string, string>;
}
const FX = JSON.parse(readFileSync(join(__dirname, '..', 'fixtures', 'memory-eval', 'synthetic-set.json'), 'utf-8')) as Fixture;

let dir: string;
let set: FixedSet;

function buildSet(root: string): FixedSet {
  const inputs: Record<string, string> = {};
  for (const [rel, text] of Object.entries(FX.inputFiles)) {
    const p = join(root, rel);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, text);
    inputs[p] = sha256File(p);
  }
  const cases = Object.fromEntries(Object.entries(FX.cases).map(([id, e]) => [id, { extract: structuredClone(e), sha: caseSha(e) }]));
  const s: FixedSet = { version: 1, createdAt: '2026-01-12T00:00:00.000Z', inputs, cases, scenarios: FX.scenarios, sha: '' };
  s.sha = setSha(s);
  return s;
}

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'memory-eval-set-')); set = buildSet(dir); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('the fixed set refuses a changed byte', () => {
  it('verifies when nothing changed', () => {
    expect(() => verifySet(set)).not.toThrow();
  });

  it('refuses when one byte of an input file changes', () => {
    const p = Object.keys(set.inputs)[0]!;
    const text = readFileSync(p, 'utf-8');
    writeFileSync(p, text.replace('oven', 'oveN'));
    expect(() => verifySet(set)).toThrow(SetMismatch);
  });

  it('refuses when an input file is gone', () => {
    rmSync(Object.keys(set.inputs)[1]!);
    expect(() => verifySet(set)).toThrow(/Refusing to compare/);
  });

  it('refuses when one byte of an extract changes', () => {
    set.cases['syn-own-001']!.extract.raw = 'the oven timer alert, where were we!';
    expect(() => verifySet(set)).toThrow(/case syn-own-001/);
  });

  it('refuses when an extract and its hash are changed together (the set hash catches it)', () => {
    const c = set.cases['syn-own-002']!;
    c.extract.raw = 'tamam.';
    c.sha = caseSha(c.extract);
    expect(() => verifySet(set)).toThrow(/set hash/);
  });
});

describe('the report', () => {
  const blocks = (id: string) => ({ prompt: FX.blocks[id] ?? null, start: null });

  it('counts only reachable own-vault must files', () => {
    expect(reachableMust(FX.cases['syn-own-001']!).map(([k]) => k).sort()).toEqual(['feature/kitchen-display', 'task/oven-timer-alerts']);
  });

  it('computes must-in-hand, precision, noise and template Why lines', () => {
    const d = deliveryNumbers(set, FX.rows, blocks);
    expect(d.mustInHand).toEqual({ hit: 1, of: 2 });
    expect(d.mustByLabel['edited-after']).toEqual({ hit: 1, of: 1 });
    expect(d.mustByLabel['commit-version']).toEqual({ hit: 0, of: 1 });
    expect(d.missedMust).toEqual([{ id: 'syn-own-001', key: 'feature/kitchen-display', label: 'commit-version' }]);
    // delivered: oven (2), recipe (0), sleep-cleanup (unlabelled), recipe again on the filler turn (0)
    expect(d.precision).toEqual({ hit: 1, of: 3 });
    expect(d.unlabelled).toEqual({ hit: 1, of: 4 });
    expect(d.noise).toEqual({ turns: 1, files: 1, perTurn: 1 });
    expect(d.templateWhy).toBe(1);
    expect(d.hookMs.p90).toBe(900);
  });

  it('the sleep-line audit skips recall entries and still catches a hook directive', () => {
    expect(sleepLinesIn(FX.blocks['syn-own-001']!)).toEqual([]);
    expect(sleepLinesIn(FX.blocks['syn-own-002']!)).toEqual(['Sleep debt is high: consolidate before starting new work.']);
    const d = deliveryNumbers(set, FX.rows, blocks);
    expect(d.sleepLines.map((s) => s.id)).toEqual(['syn-own-002']);
  });

  it('a directive right after the recall block, past its blank line, is caught', () => {
    const t = '— Memory recall (BM25) —\n  [task] state/sleep.md  (1k chars)\n\nAuto sleep is ON: it runs after this session.\n';
    expect(sleepLinesIn(t)).toEqual(['Auto sleep is ON: it runs after this session.']);
  });
});

// label.ts and behaviour.ts stay on their branch (plan hafiza-en-iyi D2): their tests stay with them.
