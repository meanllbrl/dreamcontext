// Metrics (plan hafiza-en-iyi C6). Pure: no IO except the pooled-label reader.
//
// Exports (stable):
//   scoreBuild({ build, half, run, cases, rows, grades? }) -> ScoreRow[]   one row per kind, HEADLINE cases only
//   strata({ build, half, run, cases, rows }) -> { byState, byLive, reportedOnly }
//   kindsOf(case)              every kind the case carries (its kinds, its surface, its host, and 'all')
//   gradesOf(cases, pooled?)   (case, vault, rel) -> grade, from each case's expectations then pooled labels
//   loadPooledGrades(path)     the pooled labels file (JSONL rows { caseId, vault, rel, grade })
//   arrived(row, file)         a must file reached the turn, or a booked prior put it in the context since the last start
//   IdentityMismatch           thrown when a row is not of the build being scored
//
// Definitions (per build, per kind, per half, per run):
//   mustArrive      reachable must files (grade 2) delivered, over reachable must files (item level)
//   allMustCases    cases where every must arrived, over cases with a must
//   zeroRecall      cases with a must on which no memory file (own or peer) was delivered at all
//   precision       delivered files graded 1 or 2, over delivered files with a grade; unlabelledShare beside it
//   skillNamed      skill cases where a directive line (`→ SKILL:`) names an expected skill
//   ruleArrived     rule cases where every expected rule's line is in the output
//   violations      files delivered on silence cases; machine cases with a model call or a recall block;
//                   cases with another vault's file where never.peerFiles holds
//   candidateCoverage   must files among the judge's candidates, on turns with a judge call (else n/a)
//   topicInJudgeInput   turns with a topic and a judge call whose judge input holds the topic (else n/a)
//   costPerTurnUsd, latencyMs   informational (the quoted latency is the serial sample's)
// A problem row (or a case with no row) counts in `problems` and in no other metric. A comparison scores
// every side on the paired cases only (`skip` = `unpaired(...)`): a case that is a problem in any run of any
// build is left out of every metric everywhere, so one side's hook failure never shrinks only its own
// denominators (0.41.24 gate: two reference problem rows read as a skill-named drop, 3/41 vs 3/40).
// "Reachable" is every
// must file the case lists: the clone step drops expectations whose file did not exist at the turn.

import { existsSync, readFileSync } from 'node:fs';
import {
  KIND_NAMES, buildIdentity,
  type Build, type Case, type Delivered, type ExpectFile, type FileState, type KindName, type Ratio, type ScoreRow,
} from './schema.js';
import type { ReplayRow } from './replay.js';

export class IdentityMismatch extends Error {}

export const LOW_SAMPLE = 20;

export const gradeKey = (caseId: string, vault: string, rel: string): string => `${caseId}\u0000${vault}\u0000${rel}`;

/** Pooled labels (D4's labeller over files a build delivered without a grade): last row per file wins. */
export function loadPooledGrades(path: string): Map<string, 0 | 1 | 2> {
  const out = new Map<string, 0 | 1 | 2>();
  if (!existsSync(path)) return out;
  for (const line of readFileSync(path, 'utf-8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const v = JSON.parse(line) as { caseId?: unknown; case?: unknown; vault?: unknown; rel?: unknown; grade?: unknown };
      const id = typeof v.caseId === 'string' ? v.caseId : typeof v.case === 'string' ? v.case : null;
      if (id && typeof v.vault === 'string' && typeof v.rel === 'string' && (v.grade === 0 || v.grade === 1 || v.grade === 2)) out.set(gradeKey(id, v.vault, v.rel), v.grade);
    } catch { /* torn line */ }
  }
  return out;
}

/** Each case's own expectations first; pooled labels fill files the case does not grade. */
export function gradesOf(cases: readonly Case[], pooled: ReadonlyMap<string, 0 | 1 | 2> = new Map()): Map<string, 0 | 1 | 2> {
  const out = new Map<string, 0 | 1 | 2>(pooled);
  for (const c of cases) for (const f of c.expect.files) out.set(gradeKey(c.id, f.vault, f.rel), f.grade);
  return out;
}

const KNOWN = new Set<string>(KIND_NAMES);

export function kindsOf(c: Case): KindName[] {
  const all = new Set<string>(['all', ...c.kinds, c.surface, c.host]);
  return KIND_NAMES.filter((k) => all.has(k) && KNOWN.has(k));
}

export const mustFiles = (c: Case): ExpectFile[] => c.expect.files.filter((f) => f.grade === 2);

const has = (d: Delivered, vault: string, rel: string): boolean =>
  d.files.some((f) => f.vault === vault && f.rel === rel) || d.peerFiles.some((f) => f.vault === vault && f.rel === rel);

/**
 * On the turn, or already in the context from an earlier prompt of the same replayed run. Booked
 * priors record what they delivered since the session's last start (`priorFiles`): a file there is
 * in the context and is not delivered again (the session marker), so it counts. A row without
 * `priorFiles` (an older run) falls back to every delivery of its `long-session` priors.
 */
export function arrived(row: ReplayRow, f: { vault: string; rel: string }): boolean {
  if (row.delivered && has(row.delivered, f.vault, f.rel)) return true;
  if (row.priorFiles) return row.priorFiles.includes(`${f.vault}:${f.rel}`);
  return (row.prior ?? []).some((d) => d !== null && has(d, f.vault, f.rel));
}

const candHas = (cands: readonly string[], rel: string): boolean =>
  cands.some((p) => p === rel || p === `_dream_context/${rel}` || p.endsWith(`/_dream_context/${rel}`) || p.endsWith(`::${rel}`));

const ratio = (hit: number, of: number): Ratio | null => (of > 0 ? { hit, of } : null);

const quantile = (xs: readonly number[], q: number): number => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))]!;
};

export interface ScoreInput {
  build: Build;
  half: 'train' | 'held';
  run: number;
  cases: readonly Case[];
  rows: readonly ReplayRow[];
  grades?: ReadonlyMap<string, 0 | 1 | 2>;
  /** Cases left out of every metric (not paired across the comparison); their problem rows still count. */
  skip?: ReadonlySet<string>;
}

/** Case ids without a usable row (no row, a problem, nothing delivered) in at least one of the row sets. */
export function unpaired(cases: readonly Case[], rowSets: ReadonlyArray<readonly ReplayRow[]>): Set<string> {
  const out = new Set<string>();
  for (const rs of rowSets) {
    const ok = new Set(rs.filter((r) => !r.problem && r.delivered).map((r) => r.caseId));
    for (const c of cases) if (!ok.has(c.id)) out.add(c.id);
  }
  return out;
}

/** Every row must be this build's, this run's, and of a case in the set (C5: rows of another identity are refused). */
export function checkRows(build: Build, run: number, cases: readonly Case[], rows: readonly ReplayRow[]): Map<string, ReplayRow> {
  const id = buildIdentity(build);
  const ids = new Set(cases.map((c) => c.id));
  const byCase = new Map<string, ReplayRow>();
  for (const r of rows) {
    if (r.identity !== id || r.build !== build.id) throw new IdentityMismatch(`row ${r.caseId} is of ${r.build} (${r.identity}), not of ${build.id} (${id})`);
    if (r.run !== run) throw new IdentityMismatch(`row ${r.caseId} is of run ${r.run}, not run ${run}`);
    if (!ids.has(r.caseId)) throw new IdentityMismatch(`row ${r.caseId} names a case outside the scored set`);
    if (byCase.has(r.caseId)) throw new IdentityMismatch(`two rows for case ${r.caseId} in one run`);
    byCase.set(r.caseId, r);
  }
  return byCase;
}

/** The C6 metrics over a group of cases (one kind). */
export function scoreGroup(build: Build, half: 'train' | 'held', run: number, kind: KindName, cases: readonly Case[], byCase: ReadonlyMap<string, ReplayRow>, grades: ReadonlyMap<string, 0 | 1 | 2>, skip: ReadonlySet<string> = new Set()): ScoreRow {
  let mustHit = 0, mustOf = 0, allHit = 0, allOf = 0, zeroHit = 0, zeroOf = 0;
  let precHit = 0, precOf = 0, unl = 0, delivered = 0;
  let skillHit = 0, skillOf = 0, ruleHit = 0, ruleOf = 0;
  let silenceFiles = 0, machineCalls = 0, peerLeaks = 0;
  let covHit = 0, covOf = 0, topHit = 0, topOf = 0;
  let problems = 0;
  const usd: number[] = [];
  const ms: number[] = [];
  for (const c of cases) {
    const row = byCase.get(c.id);
    if (!row || row.problem || !row.delivered) { problems++; continue; }
    if (skip.has(c.id)) continue;
    const d = row.delivered;
    usd.push(d.usd);
    if (!d.lostInput) ms.push(d.ms); // a lost-input row's time was re-read, not measured
    const must = mustFiles(c);
    if (must.length) {
      const got = must.filter((f) => arrived(row, f)).length;
      mustHit += got; mustOf += must.length;
      allOf++; if (got === must.length) allHit++;
      zeroOf++; if (d.files.length + d.peerFiles.length === 0) zeroHit++;
      if (d.candidates !== null) {
        for (const f of must.filter((x) => x.vault === c.vault)) { covOf++; if (candHas(d.candidates, f.rel)) covHit++; }
      }
    }
    for (const f of [...d.files, ...d.peerFiles]) {
      delivered++;
      const g = grades.get(gradeKey(c.id, f.vault, f.rel));
      if (g === undefined) { unl++; continue; }
      precOf++; if (g >= 1) precHit++;
    }
    if (c.expect.skills.length) { skillOf++; if (c.expect.skills.some((s) => d.skills.includes(s.name))) skillHit++; }
    if (c.expect.rules.length) { ruleOf++; if (c.expect.rules.every((r) => d.rules.includes(r.id))) ruleHit++; }
    if (c.expect.silence) silenceFiles += d.files.length + d.peerFiles.length;
    if (c.expect.never.modelCall && (d.modelCalls > 0 || d.recallHeader !== null)) machineCalls++;
    if (c.expect.never.peerFiles && d.peerFiles.some((f) => f.vault !== c.vault)) peerLeaks++;
    if (d.judgeInputHasTopic !== null) { topOf++; if (d.judgeInputHasTopic) topHit++; }
  }
  return {
    build: build.id,
    identity: buildIdentity(build),
    half, kind, run,
    cases: cases.length,
    lowSample: cases.length < LOW_SAMPLE,
    mustArrive: ratio(mustHit, mustOf),
    allMustCases: ratio(allHit, allOf),
    zeroRecall: ratio(zeroHit, zeroOf),
    precision: ratio(precHit, precOf),
    unlabelledShare: ratio(unl, delivered),
    skillNamed: ratio(skillHit, skillOf),
    ruleArrived: ratio(ruleHit, ruleOf),
    violations: { silenceFiles, machineCalls, peerLeaks },
    candidateCoverage: ratio(covHit, covOf),
    topicInJudgeInput: ratio(topHit, topOf),
    costPerTurnUsd: usd.length ? usd.reduce((a, b) => a + b, 0) / usd.length : null,
    latencyMs: ms.length ? { p50: quantile(ms, 0.5), p90: quantile(ms, 0.9) } : null,
    problems,
  };
}

/** One ScoreRow per kind that has headline cases (a `later-state` must never enters these, D5). */
export function scoreBuild(i: ScoreInput): ScoreRow[] {
  const byCase = checkRows(i.build, i.run, i.cases, i.rows);
  const grades = i.grades ?? gradesOf(i.cases);
  const headline = i.cases.filter((c) => c.half === i.half && c.headline);
  const groups = new Map<KindName, Case[]>();
  for (const c of headline) for (const k of kindsOf(c)) { if (!groups.has(k)) groups.set(k, []); groups.get(k)!.push(c); }
  return KIND_NAMES.filter((k) => groups.has(k)).map((k) => scoreGroup(i.build, i.half, i.run, k, groups.get(k)!, byCase, grades, i.skip));
}

export interface Strata {
  /** Must-arrive per D5 label of the must file, over every case of the half (headline or not). */
  byState: Partial<Record<FileState, Ratio>>;
  /** Must-arrive split by whether the live hook had delivered the file (a delivered-then-opened file favours the live build). */
  byLive: { live: Ratio | null; notLive: Ratio | null; unknown: Ratio | null };
  /** The reported-only stratum (cases with a `later-state` must): never in the headline, a keep decision or the gate. */
  reportedOnly: ScoreRow | null;
}

export function strata(i: ScoreInput): Strata {
  const byCase = checkRows(i.build, i.run, i.cases, i.rows);
  const grades = i.grades ?? gradesOf(i.cases);
  const half = i.cases.filter((c) => c.half === i.half);
  const st: Record<string, { hit: number; of: number }> = {};
  const live = { live: { hit: 0, of: 0 }, notLive: { hit: 0, of: 0 }, unknown: { hit: 0, of: 0 } };
  for (const c of half) {
    const row = byCase.get(c.id);
    if (!row || !row.delivered) continue;
    for (const f of mustFiles(c)) {
      const hit = arrived(row, f) ? 1 : 0;
      const s = (st[f.state] ??= { hit: 0, of: 0 }); s.of++; s.hit += hit;
      const l = f.deliveredLive === true ? live.live : f.deliveredLive === false ? live.notLive : live.unknown;
      l.of++; l.hit += hit;
    }
  }
  const byState: Partial<Record<FileState, Ratio>> = {};
  for (const [k, v] of Object.entries(st)) byState[k as FileState] = v;
  const rep = half.filter((c) => !c.headline);
  return {
    byState,
    byLive: { live: ratio(live.live.hit, live.live.of), notLive: ratio(live.notLive.hit, live.notLive.of), unknown: ratio(live.unknown.hit, live.unknown.of) },
    reportedOnly: rep.length ? scoreGroup(i.build, i.half, i.run, 'all', rep, byCase, grades) : null,
  };
}

/** hit / of, or null. */
export const rate = (r: Ratio | null | undefined): number | null => (r && r.of > 0 ? r.hit / r.of : null);
