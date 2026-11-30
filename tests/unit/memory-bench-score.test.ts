/**
 * The C6 metrics (plan hafiza-en-iyi, criterion 12) on a hand-computed fixture: must-arrive at item
 * level and per case, zero-recall, precision with the unlabelled share and pooled labels, skill-named,
 * rule-arrived, the three violations, the judge-free metrics as not applicable where no judge ran, the
 * D5 label table, the split by live delivery, the reported-only stratum, long-session arrival on an
 * earlier prompt, and the refusal of rows of another identity. Fictional cast only.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { sealCase, validateScoreRow, type Case, type Delivered, type ExpectFile, type TreeBuild } from '../../scripts/memory-eval/bench/schema.js';
import { IdentityMismatch, gradeKey, gradesOf, kindsOf, loadPooledGrades, scoreBuild, strata, unpaired } from '../../scripts/memory-eval/bench/score.js';
import type { ReplayRow } from '../../scripts/memory-eval/bench/replay.js';
import { compareRuns } from '../../scripts/memory-eval/bench/compare.js';

const B: TreeBuild = { id: 'tree-acme0001', dist: '/tmp/acme/dist/index.js', commit: 'a'.repeat(40), memoryHash: 'b'.repeat(64) };
const OTHER: TreeBuild = { ...B, id: 'tree-acme0002', commit: 'c'.repeat(40) };
const V = 'acme-shop';
const AT = '2026-11-18T09:30:00.000Z';

const file = (rel: string, grade: 0 | 1 | 2, o: Partial<ExpectFile> = {}): ExpectFile => ({ rel, vault: V, grade, source: 'trace', state: 'exact', deliveredLive: null, ...o });

function mk(id: string, o: Partial<Omit<Case, 'sha'>>): Case {
  return sealCase({
    id, half: 'train', vault: V, host: 'claude', surface: 'owner', at: AT, session: `s-${id}`, turnIndex: 0, raw: 'x', prior: [], env: 'chat',
    kinds: [], evidence: [], headline: true,
    expect: { files: [], skills: [], rules: [], silence: false, never: { modelCall: false, peerFiles: true } },
    ...o,
  });
}

const dl = (o: Partial<Delivered> = {}): Delivered => ({
  files: [], skills: [], rules: [], patterns: [], peerFiles: [], recallHeader: null, modelCalls: 0, judged: 'absent',
  candidates: null, judgeInputHasTopic: null, chars: 100, ms: 1000, judgeMs: null, usd: 0, exit: 0, ...o,
});

const row = (caseId: string, d: Delivered | null, o: Partial<ReplayRow> = {}, b: TreeBuild = B): ReplayRow => ({
  caseId, build: b.id, identity: `tree:${b.commit}:${b.memoryHash}`, run: 0, shape: 'claude', at: AT,
  delivered: d, problem: d ? null : 'hook exit 1', prior: null, npmCalls: 0, shimCalls: 0, refusedCalls: 0, usd: d?.usd ?? 0, ...o,
});

const f = (rel: string, vault = V): Delivered['files'][number] => ({ rel, vault, form: 'full' });

// c1 agenda: musts a (live) and b (not live), c helps; delivered a, c and an ungraded z; one judge call.
const c1 = mk('c1', { kinds: ['agenda', 'tr'], expect: { files: [file('k/a.md', 2, { deliveredLive: true }), file('k/b.md', 2, { deliveredLive: false }), file('k/c.md', 1)], skills: [], rules: [], silence: false, never: { modelCall: false, peerFiles: true } } });
// c2 skill: must d (edited after), nothing delivered, the skill named; no judge call.
const c2 = mk('c2', { kinds: ['skill'], expect: { files: [file('k/d.md', 2, { state: 'edited-after' })], skills: [{ name: 'video-edit', source: 'incident' }], rules: [{ id: 'r1', source: 'incident' }], silence: false, never: { modelCall: false, peerFiles: true } } });
// c3 silence: a file and another vault's file delivered.
const c3 = mk('c3', { kinds: ['silence', 'short'], expect: { files: [], skills: [], rules: [], silence: true, never: { modelCall: false, peerFiles: true } } });
// c4 machine: a model call was made.
const c4 = mk('c4', { kinds: ['machine'], surface: 'machine', expect: { files: [], skills: [], rules: [], silence: false, never: { modelCall: true, peerFiles: true } } });
// c5 reported only: its must is later-state.
const c5 = mk('c5', { kinds: ['agenda'], headline: false, expect: { files: [file('k/f.md', 2, { state: 'later-state' })], skills: [], rules: [], silence: false, never: { modelCall: false, peerFiles: true } } });
// c6 a problem row.
const c6 = mk('c6', { kinds: ['agenda'], expect: { files: [file('k/g.md', 2)], skills: [], rules: [], silence: false, never: { modelCall: false, peerFiles: true } } });
const cases = [c1, c2, c3, c4, c5, c6];

const rows = [
  row('c1', dl({ files: [f('k/a.md'), f('k/c.md'), f('k/z.md')], modelCalls: 1, judged: 'picked', candidates: ['knowledge-x.md', 'k/a.md'], judgeInputHasTopic: true, judgeMs: 900, usd: 0.003, ms: 2000 })),
  row('c2', dl({ skills: ['video-edit'], rules: [], usd: 0 })),
  row('c3', dl({ files: [f('k/e.md')], peerFiles: [{ vault: 'other-shop', rel: 'k/p.md' }] })),
  row('c4', dl({ modelCalls: 1, judged: 'none', candidates: [], judgeInputHasTopic: null, judgeMs: 100, usd: 0.001 })),
  row('c5', dl({ files: [f('k/f.md')] })),
  row('c6', null),
];

const pooled = new Map([[gradeKey('c3', V, 'k/e.md'), 0 as const]]);
const grades = gradesOf(cases, pooled);

describe('scoreBuild', () => {
  const out = scoreBuild({ build: B, half: 'train', run: 0, cases, rows, grades });
  const all = out.find((r) => r.kind === 'all')!;

  it('every row validates and only headline cases enter', () => {
    for (const r of out) validateScoreRow(r);
    expect(all.cases).toBe(5); // c5 is reported-only
    expect(all.lowSample).toBe(true);
  });

  it('must-arrive, all-must, zero-recall', () => {
    expect(all.mustArrive).toEqual({ hit: 1, of: 3 }); // c1 a of a,b; c2 d missed; c6 a problem (not counted)
    expect(all.allMustCases).toEqual({ hit: 0, of: 2 });
    expect(all.zeroRecall).toEqual({ hit: 1, of: 2 }); // c2 got no file at all
  });

  it('precision over graded files, the unlabelled share beside it, pooled labels used', () => {
    // delivered: a(2) c(1) z(?) e(0, pooled) p(?) -> graded a,c,e: 2 of 3; unlabelled z,p: 2 of 5
    expect(all.precision).toEqual({ hit: 2, of: 3 });
    expect(all.unlabelledShare).toEqual({ hit: 2, of: 5 });
  });

  it('skill-named and rule-arrived', () => {
    expect(all.skillNamed).toEqual({ hit: 1, of: 1 });
    expect(all.ruleArrived).toEqual({ hit: 0, of: 1 });
  });

  it('violations: files on silence cases, machine model calls, peer leaks', () => {
    expect(all.violations).toEqual({ silenceFiles: 2, machineCalls: 1, peerLeaks: 1 });
  });

  it('judge metrics: from the judged turns only, not applicable where no judge ran', () => {
    expect(all.candidateCoverage).toEqual({ hit: 1, of: 2 }); // c1's a in, b out; c2 had no judge
    expect(all.topicInJudgeInput).toEqual({ hit: 1, of: 1 });
    const skill = out.find((r) => r.kind === 'skill')!;
    expect(skill.candidateCoverage).toBeNull();
    expect(skill.topicInJudgeInput).toBeNull();
    expect(skill.precision).toBeNull();
  });

  it('problems, cost and latency', () => {
    expect(all.problems).toBe(1);
    expect(all.costPerTurnUsd).toBeCloseTo(0.001);
    expect(all.latencyMs).toEqual({ p50: 1000, p90: 2000 });
  });

  it('kinds include the surface and the host; the agenda kind holds headline agenda cases only', () => {
    expect(kindsOf(c4)).toEqual(['all', 'machine', 'claude']);
    expect(out.map((r) => r.kind)).toEqual(['all', 'agenda', 'short', 'skill', 'tr', 'silence', 'machine', 'owner', 'claude']);
    const agenda = out.find((r) => r.kind === 'agenda')!;
    expect(agenda.cases).toBe(2); // c1, c6
    expect(agenda.mustArrive).toEqual({ hit: 1, of: 2 });
  });
});

describe('paired cases (skip = unpaired)', () => {
  // The other build's run had a problem on c2: c2 leaves both sides' metrics, c6 stays a problem.
  const otherRows = rows.map((r) => (r.caseId === 'c2' ? { ...r, delivered: null, problem: 'hook printed nothing' } : r));
  const skip = unpaired(cases, [rows, otherRows]);

  it('lists every case without a usable row in some set', () => {
    expect([...skip].sort()).toEqual(['c2', 'c6']);
  });

  it('a skipped case enters no metric, while this side\'s own problem rows still count', () => {
    const all = scoreBuild({ build: B, half: 'train', run: 0, cases, rows, grades, skip }).find((r) => r.kind === 'all')!;
    expect(all.skillNamed).toBeNull(); // c2 was the only skill case
    expect(all.mustArrive).toEqual({ hit: 1, of: 2 }); // c2's d no longer counted
    expect(all.problems).toBe(1); // c6 only: c2 was fine on this side
    const other = scoreBuild({ build: B, half: 'train', run: 0, cases, rows: otherRows, grades, skip }).find((r) => r.kind === 'all')!;
    expect(other.problems).toBe(2);
    expect(other.mustArrive).toEqual(all.mustArrive); // same denominators on both sides
  });
});

describe('paired cases through the gate comparison (the 0.41.24 false fail)', () => {
  // Same skill hits on both builds; the reference's second run failed on sk3.
  const sk = (id: string) => mk(id, { kinds: ['skill'], expect: { files: [], skills: [{ name: 'video-edit', source: 'incident' }], rules: [], silence: false, never: { modelCall: false, peerFiles: true } } });
  const sc = [sk('sk1'), sk('sk2'), sk('sk3')];
  const runOf = (b: TreeBuild, run: number, fail: string[] = []) => sc.map((c) => row(c.id, fail.includes(c.id) ? null : dl({ skills: c.id === 'sk1' ? ['video-edit'] : [] }), { run }, b));
  const cand = [runOf(B, 0), runOf(B, 1)];
  const score = (b: TreeBuild, sets: ReplayRow[][], skip?: Set<string>) => sets.flatMap((rs, run) => scoreBuild({ build: b, half: 'train', run, cases: sc, rows: rs, ...(skip ? { skip } : {}) }));

  it('unpaired, a reference problem reads as a skill-named drop; paired, it is the same', () => {
    const ref = [runOf(OTHER, 0), runOf(OTHER, 1, ['sk3'])];
    const before = compareRuns({ build: B, rows: score(B, cand) }, { build: OTHER, rows: score(OTHER, ref) }, {});
    const v = (c: typeof before) => c.verdicts.find((x) => x.kind === 'all' && x.metric === 'skillNamed')!.verdict; // low sample: read the verdict
    expect(v(before)).toBe('worse');
    const skip = unpaired(sc, [...cand, ...ref]);
    expect([...skip]).toEqual(['sk3']);
    const after = compareRuns({ build: B, rows: score(B, cand, skip) }, { build: OTHER, rows: score(OTHER, ref, skip) }, {});
    expect(v(after)).toBe('same');
    expect(after.failures).toEqual([]);
  });

  it('a candidate with more problem rows still fails once the skip applies', () => {
    const ref = [runOf(OTHER, 0), runOf(OTHER, 1)];
    const bad = [runOf(B, 0, ['sk2']), runOf(B, 1, ['sk2', 'sk3'])];
    const skip = unpaired(sc, [...bad, ...ref]);
    const c = compareRuns({ build: B, rows: score(B, bad, skip) }, { build: OTHER, rows: score(OTHER, ref, skip) }, {});
    expect(c.failures).toContain('problem rows: candidate 3, reference 0');
  });
});

describe('strata', () => {
  const s = strata({ build: B, half: 'train', run: 0, cases, rows, grades });
  it('must-arrive per D5 label, over every case of the half', () => {
    expect(s.byState).toEqual({ exact: { hit: 1, of: 2 }, 'edited-after': { hit: 0, of: 1 }, 'later-state': { hit: 1, of: 1 } });
  });
  it('split by whether the live hook had delivered the file', () => {
    expect(s.byLive).toEqual({ live: { hit: 1, of: 1 }, notLive: { hit: 0, of: 1 }, unknown: { hit: 1, of: 2 } });
  });
  it('the reported-only stratum holds the later-state case', () => {
    expect(s.reportedOnly!.cases).toBe(1);
    expect(s.reportedOnly!.mustArrive).toEqual({ hit: 1, of: 1 });
  });
});

describe('long-session arrival', () => {
  it('a must delivered on an earlier prompt of the run counts', () => {
    const c = mk('ls1', { kinds: ['long-session'], expect: { files: [file('k/a.md', 2)], skills: [], rules: [], silence: false, never: { modelCall: false, peerFiles: true } } });
    const r = row('ls1', dl(), { prior: [dl({ files: [f('k/a.md')] }), null] });
    const all = scoreBuild({ build: B, half: 'train', run: 0, cases: [c], rows: [r] }).find((x) => x.kind === 'all')!;
    expect(all.mustArrive).toEqual({ hit: 1, of: 1 });
  });
});

describe('files a booked prior put in the context (priorFiles)', () => {
  const c = mk('bp1', { kinds: ['agenda'], expect: { files: [file('k/a.md', 2), file('k/b.md', 2)], skills: [], rules: [], silence: false, never: { modelCall: false, peerFiles: true } } });
  const score = (r: ReplayRow) => scoreBuild({ build: B, half: 'train', run: 0, cases: [c], rows: [r] }).find((x) => x.kind === 'all')!;

  it('a must a prior delivered since the last start counts as arrived; zero-recall still reads the turn alone', () => {
    const all = score(row('bp1', dl(), { priorFiles: [`${V}:k/a.md`] }));
    expect(all.mustArrive).toEqual({ hit: 1, of: 2 });
    expect(all.zeroRecall).toEqual({ hit: 1, of: 1 });
  });

  it('the same rel of another vault does not count', () => {
    expect(score(row('bp1', dl(), { priorFiles: ['other-shop:k/a.md'] })).mustArrive).toEqual({ hit: 0, of: 2 });
  });

  it('a long-session prior delivered before a restart is not in priorFiles and no longer counts', () => {
    const r = row('bp1', dl({ files: [f('k/b.md')] }), { prior: [dl({ files: [f('k/a.md')] }), dl()], priorFiles: [] });
    expect(score(r).mustArrive).toEqual({ hit: 1, of: 2 });
  });
});

describe('identity', () => {
  it('refuses a row of another build, another run, or an unknown case', () => {
    expect(() => scoreBuild({ build: B, half: 'train', run: 0, cases, rows: [...rows.slice(0, 5), row('c6', null, {}, OTHER)] })).toThrow(IdentityMismatch);
    expect(() => scoreBuild({ build: B, half: 'train', run: 1, cases, rows })).toThrow(IdentityMismatch);
    expect(() => scoreBuild({ build: B, half: 'train', run: 0, cases: cases.slice(0, 2), rows })).toThrow(IdentityMismatch);
  });
});

describe('pooled labels', () => {
  it('reads the JSONL file; a case\'s own grade wins over a pooled one', () => {
    const d = mkdtempSync(join(tmpdir(), 'memory-bench-score-'));
    try {
      const p = join(d, 'labels.jsonl');
      writeFileSync(p, [JSON.stringify({ caseId: 'c1', vault: V, rel: 'k/z.md', grade: 1 }), JSON.stringify({ case: 'c1', vault: V, rel: 'k/a.md', grade: 0 }), 'torn'].join('\n'));
      const m = gradesOf(cases, loadPooledGrades(p));
      expect(m.get(gradeKey('c1', V, 'k/z.md'))).toBe(1);
      expect(m.get(gradeKey('c1', V, 'k/a.md'))).toBe(2);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });
});
