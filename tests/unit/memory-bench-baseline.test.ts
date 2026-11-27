/**
 * The W3 drivers (plan hafiza-en-iyi C6, C7, criteria 17 and 19) on synthetic cases, rows and one
 * synthetic transcript: recorded live reads the transcript's own hook record (a turn without one is a
 * `no-live-record` row, never a silent zero); scoring checks identities, takes the spread from the
 * installed build's runs, refuses to quote precision at 5% unlabelled or more, and counts problems by
 * cause; the fidelity check counts judge-free agreement per run, names every mismatch's cause by case
 * id, and compares the judged part against replay-vs-replay less its spread. Only the train half is ever
 * read. Fictional cast only. No model, no network.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { writeJsonl } from '../../scripts/memory-eval/lib.js';
import { heldReadsPath, sealCase, writeCases, type Case, type Delivered } from '../../scripts/memory-eval/bench/schema.js';
import type { SessionTurn } from '../../scripts/memory-eval/bench/evidence.js';
import type { ReplayRow } from '../../scripts/memory-eval/bench/replay.js';
import { freezeGateSlice, readGateSliceFile } from '../../scripts/memory-eval/bench/gate.js';
import {
  RECORDED_LIVE, buildBaseline, buildOfIdentity, compareStep, fidelity, sliceSpread, matchTurn, problemCause, recordedLive, recordedLiveRows, scoreDirs, trainCases,
} from '../../scripts/memory-eval/bench/baseline.js';

const V = 'acme-shop';
const A_ID = `tree:${'a'.repeat(40)}:${'b'.repeat(64)}`;
const B_SHA = 'c'.repeat(64);
const B_ID = `installed:${B_SHA}`;
const STDOUT = '[dispatch line]\n\n— Memory recall (judged, top 1) —\n  [knowledge] knowledge/checkout.md  (1k chars)\n';

let store: string;
beforeEach(() => { store = realpathSync(mkdtempSync(join(tmpdir(), 'memory-bench-baseline-'))); });
afterEach(() => rmSync(store, { recursive: true, force: true }));

function mk(id: string, o: Partial<Omit<Case, 'sha'>> = {}): Case {
  return sealCase({
    id, half: 'train', vault: V, host: 'claude', surface: 'owner', at: '2026-11-19T21:00:00.000Z', session: 's-1', turnIndex: 0,
    raw: 'how does the checkout work', prior: [], env: 'chat', kinds: ['agenda'], evidence: [{ source: 'trace', kind: 'read', ref: 'synthetic' }], headline: true,
    expect: { files: [{ rel: 'knowledge/checkout.md', vault: V, grade: 2, source: 'trace', state: 'exact', deliveredLive: null }], skills: [], rules: [], silence: false, never: { modelCall: false, peerFiles: true } },
    ...o,
  });
}

const dl = (o: Partial<Delivered> = {}): Delivered => ({
  files: [], skills: [], rules: [], patterns: [], peerFiles: [], recallHeader: null, modelCalls: 0, judged: 'absent',
  candidates: null, judgeInputHasTopic: null, chars: 10, ms: 100, judgeMs: null, usd: 0, exit: 0, ...o,
});
const hit = (o: Partial<Delivered> = {}): Delivered => dl({ files: [{ rel: 'knowledge/checkout.md', vault: V, form: 'full' }], recallHeader: 'judged', modelCalls: 1, judged: 'picked', candidates: ['knowledge/checkout.md', 'knowledge/cart.md'], judgeMs: 500, ...o });

const row = (caseId: string, build: string, identity: string, run: number, d: Delivered | null, problem: string | null = null): ReplayRow => ({
  caseId, build, identity, run, shape: 'claude', at: '2026-11-20T01:00:00.000Z', delivered: d, problem: d ? null : (problem ?? 'hook exit 1: boom'),
  prior: null, npmCalls: 0, shimCalls: 0, refusedCalls: 0, usd: 0,
});

const turn = (o: Partial<SessionTurn>): SessionTurn => ({ index: 0, line: 0, at: '2026-11-19T21:00:00.000Z', uuid: null, raw: 'how does the checkout work', images: false, prior: [], hookStdout: STDOUT, ...o });

describe('recorded live', () => {
  it('parses the turn\'s own hook record; no record, no turn, no transcript are no-live-record rows', () => {
    const cases = [mk('c1'), mk('c2', { raw: 'and the cart', turnIndex: 1 }), mk('c3', { raw: 'never typed', turnIndex: 2 }), mk('c4', { session: 's-gone' })];
    const turns: SessionTurn[] = [turn({}), turn({ index: 1, raw: 'and the cart', hookStdout: null })];
    const calls: string[] = [];
    const rows = recordedLiveRows(cases, (s) => { calls.push(s); return s === 's-1' ? turns : null; });
    expect(calls).toEqual(['s-1', 's-gone']); // once per session
    const by = new Map(rows.map((r) => [r.caseId, r]));
    expect(by.get('c1')!.delivered!.files).toEqual([{ rel: 'knowledge/checkout.md', vault: V, form: 'full' }]);
    expect(by.get('c1')!.delivered!.judged).toBe('absent');
    expect(by.get('c1')).toMatchObject({ build: RECORDED_LIVE, identity: RECORDED_LIVE, run: 0 });
    expect(by.get('c2')!.problem).toBe('no-live-record');
    expect(by.get('c3')!.problem).toBe('no-live-record: turn not found');
    expect(by.get('c4')!.problem).toBe('no-live-record: transcript not preserved');
  });

  it('an empty live record is an empty delivery, not a problem', () => {
    const rows = recordedLiveRows([mk('c1')], () => [turn({ hookStdout: '' })]);
    expect(rows[0]!.problem).toBeNull();
    expect(rows[0]!.delivered!.files).toEqual([]);
  });

  it('matchTurn prefers the case\'s turn index, else the nearest prompt with the same text', () => {
    const ts = [turn({ index: 0, at: '2026-11-19T20:00:00.000Z' }), turn({ index: 3, at: '2026-11-19T21:00:05.000Z' })];
    expect(matchTurn(ts, { raw: 'how does the checkout work', turnIndex: 0, at: '2026-11-19T21:00:00.000Z' })!.index).toBe(0);
    expect(matchTurn(ts, { raw: 'how does the checkout work', turnIndex: 9, at: '2026-11-19T21:00:00.000Z' })!.index).toBe(3);
    expect(matchTurn(ts, { raw: 'other', turnIndex: 0, at: '2026-11-19T21:00:00.000Z' })).toBeNull();
  });

  it('reads a preserved transcript through the manifest and writes the rows under the store', () => {
    const rel = join('claude', V, 'acct', 's-1.jsonl');
    mkdirSync(join(store, 'transcripts', 'claude', V, 'acct'), { recursive: true });
    writeFileSync(join(store, 'transcripts', rel), [
      { type: 'user', uuid: 'u1', timestamp: '2026-11-19T21:00:00.000Z', message: { role: 'user', content: 'how does the checkout work' } },
      { type: 'attachment', timestamp: '2026-11-19T21:00:01.000Z', attachment: { type: 'hook_success', hookEvent: 'UserPromptSubmit', hookName: 'UserPromptSubmit', stdout: STDOUT } },
      { type: 'assistant', timestamp: '2026-11-19T21:00:02.000Z', message: { role: 'assistant', content: [{ type: 'text', text: 'three steps' }] } },
    ].map((l) => JSON.stringify(l)).join('\n') + '\n');
    writeFileSync(join(store, 'transcripts', 'manifest.json'), JSON.stringify({ version: 1, updatedAt: '', files: { [rel]: { sha256: '', bytes: 1, host: 'claude', vault: V, source: '', via: 'vault', clonedAt: '' } } }));
    const { rows, path } = recordedLive(store, [mk('c1')]);
    expect(path).toBe(join(store, 'results', RECORDED_LIVE, 'rows.jsonl'));
    expect(rows[0]!.delivered!.files.map((f) => f.rel)).toEqual(['knowledge/checkout.md']);
    expect(existsSync(join(store, 'results', RECORDED_LIVE, 'meta.json'))).toBe(true);
  });
});

describe('train only', () => {
  it('trainCases never returns or logs a held case', () => {
    writeCases(store, [mk('t1'), mk('h1', { half: 'held' })]);
    expect(trainCases(store).map((c) => c.id)).toEqual(['t1']);
    expect(existsSync(heldReadsPath(store))).toBe(false);
  });
});

describe('scoring the result dirs', () => {
  function writeDirs(): Case[] {
    const cases = [mk('c1'), mk('c2', { session: 's-2' }), mk('c3', { session: 's-3' })];
    writeCases(store, cases);
    // A: one run; B: three runs (c2 flips on run 2); recorded live; a row of an unknown case is dropped.
    writeJsonl(join(store, 'results', 'ab', 'rows.jsonl'), [
      row('c1', 'tree-319a16137', A_ID, 0, hit()), row('c2', 'tree-319a16137', A_ID, 0, dl()), row('c3', 'tree-319a16137', A_ID, 0, null),
      ...[0, 1, 2].flatMap((r) => [row('c1', 'installed-0.41.23', B_ID, r, hit()), row('c2', 'installed-0.41.23', B_ID, r, r === 2 ? hit() : dl()), row('c3', 'installed-0.41.23', B_ID, r, hit())]),
      row('gone', 'installed-0.41.23', B_ID, 0, hit()),
    ]);
    writeJsonl(join(store, 'results', RECORDED_LIVE, 'rows.jsonl'), [row('c1', RECORDED_LIVE, RECORDED_LIVE, 0, hit({ judged: 'absent', candidates: null, judgeMs: null })), row('c2', RECORDED_LIVE, RECORDED_LIVE, 0, null, 'no-live-record')]);
    return cases;
  }

  it('scores every build and run, takes the spread from B, and writes baseline.json and BASELINE.md', () => {
    const cases = writeDirs();
    const scored = scoreDirs(store, ['ab', RECORDED_LIVE], cases);
    expect(scored.map((s) => [s.role, s.build.id, s.runs.length, s.cases])).toEqual([
      ['A', 'tree-319a16137', 1, 3], ['B', 'installed-0.41.23', 3, 3], [RECORDED_LIVE, RECORDED_LIVE, 1, 2],
    ]);
    expect(scored[1]!.droppedRows).toBe(1);
    expect(scored[0]!.problems).toEqual({ 'hook exit 1': 1 });
    expect(scored[2]!.problems).toEqual({ 'no-live-record': 1 });
    const out = buildBaseline(store, scored, { spendUsd: 3.5 });
    // B must-arrive per run: 2/3, 2/3, 3/3 -> spread 1/3.
    expect(out.file.spread.all!.mustArrive).toBeCloseTo(1 / 3);
    expect(out.file.spreadRuns).toBe(3);
    expect(out.file.reference).toMatchObject({ build: 'installed-0.41.23', identity: B_ID, version: '0.41.23', entrySha: B_SHA });
    expect(out.file.notes.spend).toBe('$3.50 booked so far (spend.jsonl)');
    const saved = JSON.parse(readFileSync(join(store, 'baseline.json'), 'utf-8')) as { rows: Array<{ precision: unknown; half: string }> };
    expect(saved.rows.every((r) => r.half === 'train')).toBe(true);
    expect(readFileSync(join(store, 'BASELINE.md'), 'utf-8')).toContain('## installed-0.41.23');
  });

  it('precision is not quoted at 5% unlabelled or more (no trace labels: everything delivered is unlabelled)', () => {
    const cases = writeDirs();
    // The cases grade only checkout.md; the candidates' cart.md is never delivered, so B is labelled... make one ungraded delivery:
    writeJsonl(join(store, 'results', 'extra', 'rows.jsonl'), [row('c1', 'installed-0.41.23', B_ID, 5, hit({ files: [{ rel: 'knowledge/cart.md', vault: V, form: 'full' }] }))]);
    const scored = scoreDirs(store, ['extra'], cases);
    const out = buildBaseline(store, scored, { spendUsd: 0, write: false });
    expect(out.file.notes['B installed-0.41.23']).toContain('not quoted: unlabelled share 100.0%');
    expect(out.file.rows.every((r) => r.precision === null)).toBe(true);
    expect(out.table.join('\n')).toContain('precision not quoted: unlabelled share 100.0%');
  });

  it('the table carries numbers and case counts only, no case text', () => {
    const cases = writeDirs();
    const out = buildBaseline(store, scoreDirs(store, ['ab', RECORDED_LIVE], cases), { spendUsd: 0, write: false });
    const t = out.table.join('\n');
    expect(t).toMatch(/^all\s+A: n=3\*/m);
    expect(t).not.toContain('how does the checkout work');
    expect(t).not.toContain('knowledge/');
  });

  it('slice spread is B\'s spread on the slice\'s own cases, stored beside the slice', () => {
    const cases = writeDirs();
    freezeGateSlice(store, ['c2', 'c3'], { perCaseMs: 8000, parallel: 2 });
    const r = sliceSpread(store, 'ab', cases);
    // On c2+c3, B must-arrive per run: 1/2, 1/2, 2/2 -> spread 1/2 (the full train's is 1/3).
    expect(r.spread.all!.mustArrive).toBeCloseTo(1 / 2);
    expect(r).toMatchObject({ build: 'installed-0.41.23', runs: 3, cases: 2 });
    const f = readGateSliceFile(store)!;
    expect(f.ids).toEqual(['c2', 'c3']);
    expect(f.spread!.all!.mustArrive).toBeCloseTo(1 / 2);
    expect(f.spreadFrom).toContain('ab');
  });

  it('a step compare reads candidate and reference from one run, with the baseline spread', () => {
    const cases = writeDirs();
    buildBaseline(store, scoreDirs(store, ['ab'], cases), { spendUsd: 0 });
    writeJsonl(join(store, 'results', 'step', 'rows.jsonl'), [
      ...['c1', 'c2', 'c3'].map((c) => row(c, 'tree-cand', A_ID, 0, hit())),
      ...['c1', 'c2', 'c3'].map((c) => row(c, 'installed-0.41.23', B_ID, 0, c === 'c1' ? hit() : dl())),
    ]);
    const better = compareStep(store, 'step', cases, 'tree-cand');
    expect(better.ref.build.id).toBe('installed-0.41.23');
    expect(better.comparison.pass).toBe(true);
    expect(better.comparison.verdicts.find((v) => v.kind === 'all' && v.metric === 'mustArrive')!.verdict).toBe('better');
    const worse = compareStep(store, 'step', cases, 'installed-0.41.23', 'tree-cand');
    // Three cases are a low sample: the verdict is reported, it does not gate alone.
    expect(worse.comparison.verdicts.find((v) => v.kind === 'all' && v.metric === 'mustArrive')).toMatchObject({ verdict: 'worse', gates: false });
    writeJsonl(join(store, 'results', 'half', 'rows.jsonl'), [row('c1', 'tree-cand', A_ID, 0, hit()), ...['c1', 'c2'].map((c) => row(c, 'installed-0.41.23', B_ID, 0, hit()))]);
    expect(() => compareStep(store, 'half', cases, 'tree-cand')).toThrow(/finish the run first/);
    // The reference may come from another dir: the candidate alone in one, B's three runs in 'ab'.
    writeJsonl(join(store, 'results', 'cand-only', 'rows.jsonl'), ['c1', 'c2', 'c3'].map((c) => row(c, 'tree-cand', A_ID, 0, hit())));
    const two = compareStep(store, 'cand-only,ab', cases, 'tree-cand', 'installed-0.41.23');
    expect(two.ref.runs).toEqual([0, 1, 2]);
    expect(two.comparison.pass).toBe(true);
  });

  it('a recorded-live row scores under its stand-in build; an unknown identity is refused', () => {
    expect(buildOfIdentity(RECORDED_LIVE, 'x')).toMatchObject({ id: RECORDED_LIVE, entrySha: RECORDED_LIVE });
    expect(() => buildOfIdentity('forged', 'x')).toThrow(/unknown build identity/);
  });

  it('problem causes drop everything after the cause (no stderr)', () => {
    expect(problemCause('hook exit 1: Error at /Users/kerem/acme')).toBe('hook exit 1');
    expect(problemCause('harness: unknown surface profile "x": more')).toBe('harness: unknown surface profile "x"');
    expect(problemCause('no-live-record: turn not found')).toBe('no-live-record: turn not found');
  });
});

describe('fidelity (criterion 17)', () => {
  const since = '2026-11-19T20:05:00.000Z';
  const cases = [
    mk('f1'), mk('f2', { session: 's-2' }), mk('f3', { session: 's-3' }), mk('f4', { session: 's-4' }),
    mk('early', { at: '2026-11-19T19:00:00.000Z' }), mk('super', { surface: 'super' }),
  ];
  const live = [
    row('f1', RECORDED_LIVE, RECORDED_LIVE, 0, hit({ judged: 'absent', candidates: null, patterns: ['patterns/acme.md'], rules: ['r1'] })),
    row('f2', RECORDED_LIVE, RECORDED_LIVE, 0, dl({ rules: ['r1'] })),
    row('f3', RECORDED_LIVE, RECORDED_LIVE, 0, hit({ judged: 'absent', candidates: null })),
    row('f4', RECORDED_LIVE, RECORDED_LIVE, 0, null, 'no-live-record'),
  ];
  const B = (caseId: string, run: number, d: Delivered | null): ReplayRow => row(caseId, 'installed-0.41.23', B_ID, run, d);
  const runs = [0, 1, 2].flatMap((r) => [
    B('f1', r, hit({ patterns: ['patterns/acme.md'], rules: ['r1'] })),
    B('f2', r, r === 1 ? dl({ rules: [] }) : dl({ rules: ['r1'] })), // run 1: the rule differs
    B('f3', r, r === 2 ? hit({ candidates: ['knowledge/cart.md'], files: [] }) : hit()), // run 2: the live file is no candidate
    B('f4', r, hit()),
    B('early', r, dl()), B('super', r, dl()),
  ]);

  it('scopes to owner train turns since the cutoff, counts judge-free agreement per run, and names every mismatch by case id', () => {
    const f = fidelity(cases, runs, live, since, 'installed-0.41.23');
    expect(f.cases).toBe(4);
    expect(f.noLiveRecord).toBe(1);
    expect(f.judgeFree.perRun.map((p) => [p.agree, p.of])).toEqual([[3, 3], [2, 3], [2, 3]]);
    expect(f.judgeFree.pass).toBe(false);
    expect(f.mismatches).toEqual(expect.arrayContaining([
      { caseId: 'f2', run: 1, causes: ['rule-differs'] },
      { caseId: 'f3', run: 2, causes: ['missing-candidate'] },
      { caseId: 'f4', run: 0, causes: ['no-live-record'] },
    ]));
    expect(JSON.stringify(f)).not.toContain('how does the checkout work');
  });

  it('compares the judged part live-vs-replay against replay-vs-replay less its spread', () => {
    const f = fidelity(cases, runs, live, since, 'installed-0.41.23');
    // On f1..f3: block present agrees everywhere but f3 run 2 (no files, header kept): present stays equal.
    expect(f.judged.present.liveVsReplay).toBeCloseTo(1);
    expect(f.judged.present.pass).toBe(true);
    // Files: f3 run 2 differs from live and from runs 0 and 1.
    expect(f.judged.files.liveVsReplay).toBeCloseTo((1 + 1 + 2 / 3) / 3);
    expect(f.judged.files.replayVsReplay).toBeCloseTo((1 + 2 / 3 + 2 / 3) / 3);
    expect(f.judged.files.spread).toBeCloseTo(1 / 3);
    expect(f.judged.files.pass).toBe(true);
  });

  it('all runs agreeing passes the judge-free part', () => {
    const clean = [0, 1, 2].flatMap((r) => [B('f1', r, hit({ patterns: ['patterns/acme.md'], rules: ['r1'] })), B('f3', r, hit())]);
    const f = fidelity(cases.filter((c) => c.id === 'f1' || c.id === 'f3'), clean, live, since, 'installed-0.41.23');
    expect(f.judgeFree.pass).toBe(true);
    expect(f.mismatches).toEqual([]);
  });
});
