// Baseline, comparison and the headline (plan hafiza-en-iyi C7, D10). Pure except the baseline files.
//
// Exports (stable):
//   METRICS                       the compared metrics: direction and tolerance (the spread, or zero)
//   valueOf(row, metric)          a ScoreRow's number for a metric, or null (not applicable)
//   meanRows(rows)                per kind, the mean over runs of one build (MeanRow)
//   spreadOf(rows)                per kind and metric: the largest pairwise difference among runs (max - min)
//   assertIdentity(rows, build)   refuses rows whose build or identity is not the one asked about
//   compareRuns(cand, ref, spread) -> { verdicts, pass, failures }   D10: paired, spread-aware; judge-free
//                                 checks allow no difference; a low-sample kind never gates alone
//   kindsBehind(final, earlier[], spread)   kinds where the final build is behind its best earlier build
//   headline({ A, B, final, spread, behind })   the one sentence of the report, chosen by rule
//   KIND_TR                       the report's Turkish name of each kind
//   readBaseline / writeBaseline / baselineMarkdown   <store>/baseline.json and BASELINE.md
//
// "Not worse" never compares against a stored number of another night: the reference runs beside the
// candidate each time, and the allowed difference per metric and kind is the run-to-run spread of the
// reference measured in W3 (three runs of B). A kind with no spread of its own takes the `all` kind's.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { write0600 } from '../lib.js';
import { KIND_NAMES, buildIdentity, type Build, type KindName, type ScoreRow } from './schema.js';
import { IdentityMismatch, rate } from './score.js';

export { IdentityMismatch };

export type Metric =
  | 'mustArrive' | 'allMustCases' | 'zeroRecall' | 'precision' | 'skillNamed' | 'ruleArrived'
  | 'silenceFiles' | 'candidateCoverage' | 'topicInJudgeInput' | 'machineCalls' | 'peerLeaks';

export interface MetricRule {
  /** up = higher is better. */
  better: 'up' | 'down';
  /** spread = allowed to differ by the reference's spread; zero = judge-free, no difference allowed. */
  tolerance: 'spread' | 'zero';
}

export const METRICS: Readonly<Record<Metric, MetricRule>> = Object.freeze({
  mustArrive: { better: 'up', tolerance: 'spread' },
  allMustCases: { better: 'up', tolerance: 'spread' },
  zeroRecall: { better: 'down', tolerance: 'spread' },
  precision: { better: 'up', tolerance: 'spread' },
  skillNamed: { better: 'up', tolerance: 'spread' },
  ruleArrived: { better: 'up', tolerance: 'spread' },
  silenceFiles: { better: 'down', tolerance: 'spread' },
  // Judge-free (D10). Candidate coverage on the hybrid tier embeds the query each run: when the
  // reference's own runs flip at the cut, its measured spread is used instead of zero (build note).
  candidateCoverage: { better: 'up', tolerance: 'zero' },
  topicInJudgeInput: { better: 'up', tolerance: 'zero' },
  machineCalls: { better: 'down', tolerance: 'zero' },
  peerLeaks: { better: 'down', tolerance: 'zero' },
});

export const METRIC_NAMES = Object.keys(METRICS) as Metric[];

/** A row's number: a share for ratios, files per silence case (the `silence` kind only), counts for the judge-free violations. */
export function valueOf(row: ScoreRow, m: Metric): number | null {
  switch (m) {
    case 'silenceFiles': return row.kind === 'silence' && row.cases > 0 ? row.violations.silenceFiles / row.cases : null;
    case 'machineCalls': return row.violations.machineCalls;
    case 'peerLeaks': return row.violations.peerLeaks;
    default: return rate(row[m]);
  }
}

export interface MeanRow {
  build: string;
  identity: string;
  kind: KindName;
  cases: number;
  lowSample: boolean;
  runs: number;
  values: Record<Metric, number | null>;
  problems: number;
}

export function assertIdentity(rows: readonly ScoreRow[], build: Build): void {
  const id = buildIdentity(build);
  for (const r of rows) {
    if (r.build !== build.id || r.identity !== id) throw new IdentityMismatch(`score row ${r.kind}/run ${r.run} is of ${r.build} (${r.identity}), not of ${build.id} (${id})`);
  }
}

const byKind = (rows: readonly ScoreRow[]): Map<KindName, ScoreRow[]> => {
  const m = new Map<KindName, ScoreRow[]>();
  for (const r of rows) { if (!m.has(r.kind)) m.set(r.kind, []); m.get(r.kind)!.push(r); }
  return m;
};

const mean = (xs: Array<number | null>): number | null => {
  const v = xs.filter((x): x is number => x !== null);
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
};

/** Per kind, the mean over the runs of ONE build (refuses rows of two builds). */
export function meanRows(rows: readonly ScoreRow[]): Map<KindName, MeanRow> {
  const out = new Map<KindName, MeanRow>();
  if (rows.length && rows.some((r) => r.identity !== rows[0]!.identity || r.build !== rows[0]!.build)) throw new IdentityMismatch('meanRows: rows of more than one build');
  for (const [kind, rs] of byKind(rows)) {
    const values = {} as Record<Metric, number | null>;
    for (const m of METRIC_NAMES) values[m] = mean(rs.map((r) => valueOf(r, m)));
    out.set(kind, {
      build: rs[0]!.build, identity: rs[0]!.identity, kind,
      cases: Math.max(...rs.map((r) => r.cases)), lowSample: rs.some((r) => r.lowSample), runs: rs.length,
      values, problems: rs.reduce((a, r) => a + r.problems, 0),
    });
  }
  return out;
}

export type Spread = Partial<Record<KindName, Partial<Record<Metric, number>>>>;

/** The run-to-run spread of one build: per kind and metric, the largest pairwise difference (max - min) among its runs. */
export function spreadOf(rows: readonly ScoreRow[]): Spread {
  const out: Spread = {};
  if (rows.length && rows.some((r) => r.identity !== rows[0]!.identity)) throw new IdentityMismatch('spreadOf: rows of more than one build');
  for (const [kind, rs] of byKind(rows)) {
    const k: Partial<Record<Metric, number>> = {};
    for (const m of METRIC_NAMES) {
      const v = rs.map((r) => valueOf(r, m)).filter((x): x is number => x !== null);
      if (v.length >= 2) k[m] = Math.max(...v) - Math.min(...v);
    }
    out[kind] = k;
  }
  return out;
}

/** The allowed difference for a kind and metric. */
export function allowed(spread: Spread, kind: KindName, m: Metric): number {
  const own = spread[kind]?.[m];
  const all = spread.all?.[m];
  if (METRICS[m].tolerance === 'zero') {
    // Only candidate coverage may take a measured spread (the hybrid cut can flip run to run).
    return m === 'candidateCoverage' ? (own ?? all ?? 0) : 0;
  }
  return own ?? all ?? 0;
}

export type VerdictName = 'better' | 'worse' | 'same' | 'n/a';

export interface Verdict {
  kind: KindName;
  metric: Metric;
  cand: number | null;
  ref: number | null;
  /** Oriented: positive = the candidate is better. */
  diff: number | null;
  allowed: number;
  verdict: VerdictName;
  /** Whether this verdict can fail the gate (not low-sample; every compared metric gates). */
  gates: boolean;
}

const EPS = 1e-9;

export function judge(cand: number | null, ref: number | null, m: Metric, tol: number): { diff: number | null; verdict: VerdictName } {
  if (cand === null || ref === null) return { diff: null, verdict: 'n/a' };
  const diff = METRICS[m].better === 'up' ? cand - ref : ref - cand;
  if (diff > tol + EPS) return { diff, verdict: 'better' };
  if (diff < -tol - EPS) return { diff, verdict: 'worse' };
  return { diff, verdict: 'same' };
}

export interface Side { build: Build; rows: readonly ScoreRow[] }

export interface Comparison { verdicts: Verdict[]; pass: boolean; failures: string[] }

/**
 * D10: the candidate against the reference, both measured in the same run, means over their runs.
 * Fails when any gated kind is worse beyond its spread on any metric, a judge-free check is worse at
 * all, or the candidate has more problem rows than the reference. A low-sample kind is reported, never
 * gates alone (it is inside `all`, which gates).
 */
export function compareRuns(cand: Side, ref: Side, spread: Spread): Comparison {
  assertIdentity(cand.rows, cand.build);
  assertIdentity(ref.rows, ref.build);
  const c = meanRows(cand.rows);
  const r = meanRows(ref.rows);
  const verdicts: Verdict[] = [];
  const failures: string[] = [];
  for (const kind of KIND_NAMES) {
    const ck = c.get(kind); const rk = r.get(kind);
    if (!ck || !rk) continue;
    for (const m of METRIC_NAMES) {
      const tol = allowed(spread, kind, m);
      const { diff, verdict } = judge(ck.values[m], rk.values[m], m, tol);
      const gates = !ck.lowSample;
      verdicts.push({ kind, metric: m, cand: ck.values[m], ref: rk.values[m], diff, allowed: tol, verdict, gates });
      if (verdict === 'worse' && gates) failures.push(`${kind} ${m}: ${fmt(ck.values[m])} vs ${fmt(rk.values[m])} (allowed ${fmt(tol)})`);
    }
  }
  const cp = c.get('all')?.problems ?? 0;
  const rp = r.get('all')?.problems ?? 0;
  if (cp > rp) failures.push(`problem rows: candidate ${cp}, reference ${rp}`);
  return { verdicts, pass: failures.length === 0, failures };
}

const fmt = (x: number | null): string => (x === null ? 'n/a' : x.toFixed(3));

/** The metric that says whether a kind is served: its own where it has one, else must-arrive. */
export function primaryMetric(kind: KindName): Metric {
  if (kind === 'skill') return 'skillNamed';
  if (kind === 'rule') return 'ruleArrived';
  if (kind === 'silence') return 'silenceFiles';
  if (kind === 'machine') return 'machineCalls';
  return 'mustArrive';
}

/** Kinds where the final build is behind its best earlier build beyond the spread (C7). */
export function kindsBehind(final: ReadonlyMap<KindName, MeanRow>, earlier: ReadonlyArray<ReadonlyMap<KindName, MeanRow>>, spread: Spread): KindName[] {
  const out: KindName[] = [];
  for (const kind of KIND_NAMES) {
    const f = final.get(kind);
    if (!f || kind === 'all') continue;
    const m = primaryMetric(kind);
    const fv = f.values[m];
    if (fv === null) continue;
    const others = earlier.map((e) => e.get(kind)?.values[m]).filter((x): x is number => x !== null && x !== undefined);
    if (!others.length) continue;
    const best = METRICS[m].better === 'up' ? Math.max(...others) : Math.min(...others);
    if (judge(fv, best, m, allowed(spread, kind, m)).verdict === 'worse') out.push(kind);
  }
  return out;
}

/** The report's name of each kind (Turkish, no implementation words). */
export const KIND_TR: Readonly<Record<KindName, string>> = Object.freeze({
  all: 'tüm mesajlar', agenda: 'ajanda satırı', quote: 'alıntı', card: 'kart cevabı', 'task-ref': 'iş başlığı',
  picture: 'resimli mesaj', voice: 'sesli mesaj', telegram: 'Telegram', short: 'kısa devam mesajı', entity: 'numara ya da isim',
  skill: 'skill adı', rule: 'kurallar', 'long-session': 'uzun oturum', peer: 'başka proje', tr: 'Türkçe', 'tr-ascii': 'karaktersiz Türkçe',
  en: 'İngilizce', silence: 'sessiz kalması gerekenler', machine: 'makine mesajı', 'agent-search': 'ajanın kendi araması',
  owner: 'senin mesajın', super: 'Super', member: 'ekip üyesi', child: 'alt sohbet', dispatch: 'görev verme',
  claude: 'Claude oturumu', codex: 'Codex oturumu',
});

export type HeadlineKind = 'better' | 'returned' | 'not-yet';

export interface Headline {
  kind: HeadlineKind;
  sentence: string;
  /** Relative change of must-arrive against B, in percent (rounded); null when B's must-arrive is 0. */
  nVsB: number | null;
  /** The same against A. */
  nVsA: number | null;
  behind: KindName[];
}

const pct = (x: number | null): string => (x === null ? 'ölçülmedi' : `%${Math.round(x * 100)}`);
const rel = (a: number | null, b: number | null): number | null => (a === null || b === null || b === 0 ? null : Math.round(((a - b) / b) * 100));

/**
 * C7, on held, overall (`all`): "eskisinden %N daha iyi" when the final build beats A and B on
 * must-arrive beyond the spread and is not worse than the better of them on precision, skill-named
 * and zero-recall beyond the spread; "eski seviyesine döndü" when it is within the spread of A on
 * must-arrive and beats B; otherwise "henüz en iyi değil" with the kinds behind.
 */
export function headline(o: { A: MeanRow; B: MeanRow; final: MeanRow; spread: Spread; behind: readonly KindName[] }): Headline {
  const k: KindName = 'all';
  const mA = o.A.values.mustArrive; const mB = o.B.values.mustArrive; const mF = o.final.values.mustArrive;
  const tol = (m: Metric): number => allowed(o.spread, k, m);
  const beatsA = judge(mF, mA, 'mustArrive', tol('mustArrive')).verdict === 'better';
  const beatsB = judge(mF, mB, 'mustArrive', tol('mustArrive')).verdict === 'better';
  const guardsHold = (['precision', 'skillNamed', 'zeroRecall'] as const).every((m) => {
    const a = o.A.values[m]; const b = o.B.values[m]; const f = o.final.values[m];
    const known = [a, b].filter((x): x is number => x !== null);
    if (!known.length || f === null) return true;
    const better = METRICS[m].better === 'up' ? Math.max(...known) : Math.min(...known);
    return judge(f, better, m, tol(m)).verdict !== 'worse';
  });
  const nVsB = rel(mF, mB);
  const nVsA = rel(mF, mA);
  const behind = [...o.behind];
  if (beatsA && beatsB && guardsHold) {
    const n = nVsB === null ? `${Math.round(((mF ?? 0) - (mB ?? 0)) * 100)} puan` : `%${nVsB}`;
    const besideA = nVsA === null ? '' : `, 12 Kasım sürümüne göre %${nVsA}`;
    return { kind: 'better', nVsB, nVsA, behind, sentence: `Hafıza eskisinden ${n} daha iyi (kurulu sürüme göre${besideA}): gelmesi gereken dosyaların ${pct(mF)} kadarı geliyor; 12 Kasım sürümünde ${pct(mA)}, kurulu sürümde ${pct(mB)}.` };
  }
  const withinA = judge(mF, mA, 'mustArrive', tol('mustArrive')).verdict === 'same';
  if (withinA && beatsB) {
    return { kind: 'returned', nVsB, nVsA, behind, sentence: `Hafıza eski seviyesine döndü: gelmesi gereken dosyaların ${pct(mF)} kadarı geliyor; 12 Kasım sürümünde ${pct(mA)}, kurulu sürümde ${pct(mB)}.` };
  }
  const names = behind.map((x) => KIND_TR[x]);
  return {
    kind: 'not-yet', nVsB, nVsA, behind,
    sentence: names.length ? `Hafıza henüz en iyi değil; geride kalan türler: ${names.join(', ')}.` : `Hafıza henüz en iyi değil: gelmesi gereken dosyaların ${pct(mF)} kadarı geliyor; 12 Kasım sürümünde ${pct(mA)}, kurulu sürümde ${pct(mB)}.`,
  };
}

// ─── the baseline files ─────────────────────────────────────────────────────

export interface BaselineFile {
  version: 1;
  at: string;
  /** sha256 of the frozen set the baseline was measured on. */
  setSha: string;
  /** The build whose runs gave the spread (B, the installed package). */
  reference: { build: string; identity: string; version: string; entrySha: string };
  spread: Spread;
  spreadRuns: number;
  /** Every score row measured for the baseline (A, B's runs, recorded live, kept steps), train only. */
  rows: ScoreRow[];
  /** Free notes for BASELINE.md: spend so far, problem rows explained, the mode per vault. */
  notes: Record<string, string>;
}

export const baselinePath = (store: string): string => join(store, 'baseline.json');
export const baselineMdPath = (store: string): string => join(store, 'BASELINE.md');

export function readBaseline(store: string): BaselineFile {
  const p = baselinePath(store);
  if (!existsSync(p)) throw new Error(`${p} does not exist: measure the baseline (W3) first.`);
  const b = JSON.parse(readFileSync(p, 'utf-8')) as BaselineFile;
  if (b.version !== 1 || typeof b.spread !== 'object' || !Array.isArray(b.rows)) throw new Error(`${p} is not a baseline file`);
  if (b.rows.some((r) => r.half !== 'train')) throw new Error(`${p} holds a held row: the baseline is train only (D8)`);
  return b;
}

export function writeBaseline(store: string, b: BaselineFile): void {
  if (b.rows.some((r) => r.half !== 'train')) throw new Error('writeBaseline: the baseline is train only (D8)');
  write0600(baselinePath(store), JSON.stringify(b, null, 2) + '\n');
  write0600(baselineMdPath(store), baselineMarkdown(b));
}

const cell = (x: number | null, m: Metric): string => (x === null ? 'n/a' : m === 'machineCalls' || m === 'peerLeaks' ? x.toFixed(1) : m === 'silenceFiles' ? x.toFixed(2) : `${(x * 100).toFixed(1)}%`);

/** BASELINE.md: per build, per kind, every metric (mean over its runs), the spread beside it. */
export function baselineMarkdown(b: BaselineFile): string {
  const lines: string[] = [`# Memory baseline (train)`, '', `Measured ${b.at}. Set ${b.setSha.slice(0, 12)}. Spread from ${b.spreadRuns} runs of ${b.reference.build} (entry sha ${b.reference.entrySha}).`, ''];
  for (const [k, v] of Object.entries(b.notes)) lines.push(`- ${k}: ${v}`);
  if (Object.keys(b.notes).length) lines.push('');
  const builds = [...new Set(b.rows.map((r) => r.build))];
  const shown: Metric[] = ['mustArrive', 'allMustCases', 'zeroRecall', 'precision', 'skillNamed', 'ruleArrived', 'silenceFiles', 'candidateCoverage', 'topicInJudgeInput', 'machineCalls', 'peerLeaks'];
  for (const build of builds) {
    const means = meanRows(b.rows.filter((r) => r.build === build));
    const unl = b.rows.filter((r) => r.build === build && r.kind === 'all').map((r) => rate(r.unlabelledShare));
    lines.push(`## ${build}`, '', `Unlabelled share (all): ${unl.map((x) => (x === null ? 'n/a' : `${(x * 100).toFixed(1)}%`)).join(', ')}`, '');
    lines.push(`| kind | cases | ${shown.join(' | ')} | problems |`, `|${'---|'.repeat(shown.length + 3)}`);
    for (const kind of KIND_NAMES) {
      const m = means.get(kind);
      if (!m) continue;
      lines.push(`| ${kind}${m.lowSample ? ' (low sample)' : ''} | ${m.cases} | ${shown.map((x) => cell(m.values[x], x)).join(' | ')} | ${m.problems} |`);
    }
    lines.push('');
  }
  lines.push('## Spread', '', `| kind | ${shown.join(' | ')} |`, `|${'---|'.repeat(shown.length + 1)}`);
  for (const kind of KIND_NAMES) {
    const s = b.spread[kind];
    if (!s) continue;
    lines.push(`| ${kind} | ${shown.map((x) => (s[x] === undefined ? 'n/a' : cell(s[x]!, x))).join(' | ')} |`);
  }
  lines.push('');
  return lines.join('\n');
}
