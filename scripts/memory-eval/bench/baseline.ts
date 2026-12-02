// The W3 drivers (plan hafiza-en-iyi C6, C7, criteria 17 and 19): what the live hook really delivered,
// the baseline from the replay results, and the fidelity check. Train only: cases come from
// readCases(store, { half: 'train', caller: 'baseline' }) and nothing here reads held. Every output is
// written under the store; stdout carries numbers and case ids only, never a line of owner text.
//
//   vite-node --script scripts/memory-eval/bench/baseline.ts --recorded-live [--name recorded-live]
//   vite-node --script scripts/memory-eval/bench/baseline.ts --score <name>[,<name>…]
//   vite-node --script scripts/memory-eval/bench/baseline.ts --slice-spread <B run>          B's spread on the gate slice's cases
//   vite-node --script scripts/memory-eval/bench/baseline.ts --compare <run>[,<run>] --candidate <id> [--reference <id>]  a step's keep-or-revert read
//   vite-node --script scripts/memory-eval/bench/baseline.ts --fidelity <name> --since <ISO> [--build <build id>] [--live recorded-live]
//
// Exports (stable):
//   RECORDED_LIVE, transcriptIndex(store), matchTurn(turns, case), recordedLiveRows(cases, turnsOf)
//   buildOfIdentity(identity, id)      a result row's build, rebuilt from its identity (for scoring)
//   scoreDirs(store, names, cases, paired?)  every build and run of those result dirs, scored per kind
//                                      (paired: only cases every run of every replayed build answered)
//   buildBaseline(store, scored, rows) baseline.json + BASELINE.md (compare.writeBaseline) and the stdout table
//   fidelity(cases, runs, live, since) criterion 17's numbers and every judge-free mismatch with its cause
//   problemCause(problem)              a problem row's cause class (no stderr, no text)
//
// $0: no model call anywhere in this file.

import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { Args, isMain, ledgerTotal, readJsonl, write0600, writeJsonl } from '../lib.js';
import { assertIdentity, compareRuns, meanRows, readBaseline, spreadOf, writeBaseline, type BaselineFile, type Comparison, type Spread } from './compare.js';
import { linesOfFile, sessionTurns, type SessionTurn } from './evidence.js';
import { parseDelivery } from './parse-delivery.js';
import { storeRoot } from './paths.js';
import { buildIdentity, isProblem, isTreeBuild, readCases, type Build, type Case, type Delivered, type KindName, type ScoreRow } from './schema.js';
import { rate, scoreBuild, unpaired } from './score.js';
import { readGateSliceFile, setShaOf, slicePath } from './gate.js';
import type { ReplayRow } from './replay.js';

export const RECORDED_LIVE = 'recorded-live';
/** Precision is quoted for a build only below this unlabelled share (C6). */
export const UNLABELLED_MAX = 0.05;

const resultsOf = (store: string, name: string): string => join(store, 'results', name);
const rowsPath = (store: string, name: string): string => join(resultsOf(store, name), 'rows.jsonl');

/** THE case read of this file: the train half only. */
export const trainCases = (store: string): Case[] => readCases(store, { half: 'train', caller: 'baseline' });

// ─── recorded live ──────────────────────────────────────────────────────────

export interface SessionSource { path: string; host: 'claude' | 'codex' }

/** Session id -> its preserved main transcript (sub-agent files skipped; of two copies, the larger), as mine.ts groups them. */
export function transcriptIndex(store: string): Map<string, SessionSource> {
  const tdir = join(store, 'transcripts');
  const manifest = JSON.parse(readFileSync(join(tdir, 'manifest.json'), 'utf-8')) as { files: Record<string, { host: 'claude' | 'codex' }> };
  const out = new Map<string, SessionSource>();
  for (const [rel, e] of Object.entries(manifest.files)) {
    const parts = rel.split('/');
    if (e.host === 'claude' && parts.indexOf('subagents') > 0) continue;
    const sid = e.host === 'codex' ? (/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i.exec(rel)?.[1] ?? basename(rel, '.jsonl')) : basename(rel, '.jsonl');
    const path = join(tdir, rel);
    if (!existsSync(path)) continue;
    const prev = out.get(sid);
    if (!prev || statSync(path).size > statSync(prev.path).size) out.set(sid, { path, host: e.host });
  }
  return out;
}

/** The case's turn in its session: the prompt equal to `raw`, the one at `turnIndex` first, else the nearest in time. */
export function matchTurn(turns: readonly SessionTurn[], c: Pick<Case, 'raw' | 'turnIndex' | 'at'>): SessionTurn | null {
  const same = turns.filter((t) => t.raw === c.raw);
  if (!same.length) return null;
  const exact = same.find((t) => t.index === c.turnIndex);
  if (exact) return exact;
  const at = Date.parse(c.at);
  return [...same].sort((a, b) => Math.abs(Date.parse(a.at) - at) - Math.abs(Date.parse(b.at) - at))[0]!;
}

const emptyDelivered = (): Delivered => ({
  files: [], skills: [], rules: [], patterns: [], peerFiles: [], recallHeader: null, modelCalls: 0, judged: 'absent',
  candidates: null, judgeInputHasTopic: null, chars: 0, ms: 0, judgeMs: null, usd: 0, exit: 0,
});

/**
 * What the live hook injected on each case's turn, read from the transcript's own hook record, as replay
 * rows of the build `recorded-live`, run 0. A turn with no record is a `no-live-record` problem row.
 * `turnsOf` is called once per session (memory is bounded by one session).
 */
export function recordedLiveRows(cases: readonly Case[], turnsOf: (session: string, host: 'claude' | 'codex') => SessionTurn[] | null): ReplayRow[] {
  const bySession = new Map<string, Case[]>();
  for (const c of cases) (bySession.get(c.session) ?? bySession.set(c.session, []).get(c.session)!).push(c);
  const out: ReplayRow[] = [];
  const at = new Date().toISOString();
  for (const [session, cs] of bySession) {
    let turns: SessionTurn[] | null = null;
    try { turns = turnsOf(session, cs[0]!.host); } catch { turns = null; }
    for (const c of cs) {
      const row: ReplayRow = {
        caseId: c.id, build: RECORDED_LIVE, identity: RECORDED_LIVE, run: 0, shape: c.host === 'codex' ? 'codex' : 'claude', at,
        delivered: null, problem: null, prior: null, npmCalls: 0, shimCalls: 0, refusedCalls: 0, usd: 0,
      };
      const t = turns ? matchTurn(turns, c) : null;
      if (!turns) row.problem = 'no-live-record: transcript not preserved';
      else if (!t) row.problem = 'no-live-record: turn not found';
      else if (t.hookStdout === null) row.problem = 'no-live-record';
      else if (t.hookStdout.trim() === '') row.delivered = emptyDelivered();
      else {
        const d = parseDelivery(t.hookStdout, [], { exit: 0, ms: 0, shape: 'claude', vault: c.vault });
        if (isProblem(d)) row.problem = `live record unparseable: ${d.problem.split(':')[0]}`; else row.delivered = d;
      }
      out.push(row);
    }
  }
  return out;
}

export function recordedLive(store: string, cases: readonly Case[], name = RECORDED_LIVE): { rows: ReplayRow[]; path: string } {
  const idx = transcriptIndex(store);
  const rows = recordedLiveRows(cases, (session) => {
    const src = idx.get(session);
    return src ? sessionTurns(linesOfFile(src.path, src.host)) : null;
  });
  const path = rowsPath(store, name);
  writeJsonl(path, rows);
  write0600(join(resultsOf(store, name), 'meta.json'), JSON.stringify({ builds: [{ id: RECORDED_LIVE, identity: RECORDED_LIVE }], runs: 1, cases: cases.length, at: new Date().toISOString(), spendUsd: 0 }, null, 2));
  return { rows, path };
}

// ─── scoring the result dirs ────────────────────────────────────────────────

/** A result row's build from its identity. `recorded-live` becomes an installed-shaped stand-in (identity `installed:recorded-live`). */
export function buildOfIdentity(identity: string, id: string): Build {
  if (identity === RECORDED_LIVE) return { id: RECORDED_LIVE, dist: '', entrySha: RECORDED_LIVE };
  const t = /^tree:([0-9a-f]{40}):([0-9a-f]{64})$/.exec(identity);
  if (t) return { id, dist: '', commit: t[1]!, memoryHash: t[2]! };
  const i = /^installed:([0-9a-f]{64})$/.exec(identity);
  if (i) return { id, dist: '', entrySha: i[1]! };
  throw new Error(`unknown build identity ${identity.slice(0, 80)}`);
}

/** A problem's cause class: the text before the first colon (`harness` keeps its second part); never stderr. */
export function problemCause(p: string): string {
  const parts = p.split(':');
  return (p.startsWith('harness') || p.startsWith('no-live-record') ? parts.slice(0, 2).join(':') : parts[0]!).trim().slice(0, 60);
}

export interface ScoredBuild {
  build: Build;
  /** `A` (a tree build), `B` (the installed package), `recorded-live`, or the build id. */
  role: string;
  dirs: string[];
  runs: number[];
  cases: number;
  rows: ScoreRow[];
  /** Mean unlabelled share over runs (all kinds); null when nothing was delivered. */
  unlabelled: number | null;
  problems: Record<string, number>;
  droppedRows: number;
}

/** Every build and run in those result dirs, scored per kind on the train cases its rows cover. */
export function scoreDirs(store: string, names: readonly string[], cases: readonly Case[], paired = false): ScoredBuild[] {
  const known = new Map(cases.map((c) => [c.id, c]));
  const groups = new Map<string, { identity: string; id: string; dirs: Set<string>; rows: ReplayRow[] }>();
  const dropped = new Map<string, number>();
  for (const name of names) {
    const p = rowsPath(store, name);
    if (!existsSync(p)) throw new Error(`${p} does not exist`);
    for (const r of readJsonl<ReplayRow>(p)) {
      const key = `${r.identity}\u0000${r.build}`;
      if (!known.has(r.caseId)) { dropped.set(key, (dropped.get(key) ?? 0) + 1); continue; }
      const g = groups.get(key) ?? groups.set(key, { identity: r.identity, id: r.build, dirs: new Set(), rows: [] }).get(key)!;
      g.dirs.add(name);
      g.rows.push(r);
    }
  }
  // Paired (a keep-or-revert read): a case a hook failed on in any run of any replayed build leaves every
  // build's metrics, so one side's problem row never shrinks only its own denominators (score.ts).
  const replayed = [...groups.values()].filter((g) => g.identity !== RECORDED_LIVE);
  const skip = paired
    ? unpaired([...new Set(replayed.flatMap((g) => g.rows.map((r) => r.caseId)))].map((x) => known.get(x)!), replayed.flatMap((g) => [...new Set(g.rows.map((r) => r.run))].map((run) => g.rows.filter((r) => r.run === run))))
    : undefined;
  const out: ScoredBuild[] = [];
  for (const [key, g] of groups) {
    const build = buildOfIdentity(g.identity, g.id);
    const id = buildIdentity(build);
    const rows = g.rows.map((r) => ({ ...r, identity: id }));
    const caseSet = [...new Set(rows.map((r) => r.caseId))].map((x) => known.get(x)!);
    const runs = [...new Set(rows.map((r) => r.run))].sort((a, b) => a - b);
    const scored = runs.flatMap((run) => scoreBuild({ build, half: 'train', run, cases: caseSet, rows: rows.filter((r) => r.run === run), ...(skip ? { skip } : {}) }));
    assertIdentity(scored, build);
    const unl = scored.filter((r) => r.kind === 'all').map((r) => rate(r.unlabelledShare)).filter((x): x is number => x !== null);
    const problems: Record<string, number> = {};
    for (const r of rows) if (r.problem) problems[problemCause(r.problem)] = (problems[problemCause(r.problem)] ?? 0) + 1;
    const role = g.identity === RECORDED_LIVE ? RECORDED_LIVE : isTreeBuild(build) ? 'A' : 'B';
    out.push({ build, role, dirs: [...g.dirs], runs, cases: caseSet.length, rows: scored, unlabelled: unl.length ? unl.reduce((a, b) => a + b, 0) / unl.length : null, problems, droppedRows: dropped.get(key) ?? 0 });
  }
  return out;
}

const pct = (x: number | null | undefined): string => (x === null || x === undefined ? 'n/a' : `${(x * 100).toFixed(1)}%`);

/** Precision is quoted only below 5% unlabelled; otherwise the rows carry none and the note says why. */
export function precisionNote(s: ScoredBuild): { quoted: boolean; note: string } {
  if (s.unlabelled !== null && s.unlabelled < UNLABELLED_MAX) return { quoted: true, note: `quoted (unlabelled share ${pct(s.unlabelled)})` };
  return { quoted: false, note: `not quoted: unlabelled share ${pct(s.unlabelled)}` };
}

export interface BaselineOutput { file: BaselineFile; table: string[] }

/** baseline.json + BASELINE.md from the scored builds; the spread from the installed build's runs (B). */
export function buildBaseline(store: string, scored: readonly ScoredBuild[], o: { write?: boolean; spendUsd?: number } = {}): BaselineOutput {
  const ref = scored.filter((s) => s.role === 'B').sort((a, b) => b.runs.length - a.runs.length)[0] ?? null;
  const notes: Record<string, string> = {};
  let spread: Spread = {};
  if (ref && ref.runs.length >= 2) spread = spreadOf(ref.rows);
  else notes.spread = 'no spread: the installed build has fewer than two runs';
  const spend = o.spendUsd ?? ledgerTotal(join(store, 'spend.jsonl')).total;
  notes.spend = `$${spend.toFixed(2)} booked so far (spend.jsonl)`;
  const rows: ScoreRow[] = [];
  for (const s of scored) {
    const p = precisionNote(s);
    notes[`${s.role} ${s.build.id}`] = `${s.cases} cases, runs ${s.runs.join(',')}, from ${s.dirs.join('+')}; precision ${p.note}`;
    const probs = Object.entries(s.problems).sort((a, b) => b[1] - a[1]);
    notes[`${s.role} ${s.build.id} problems`] = probs.length ? probs.map(([k, n]) => `${k} x${n}`).join('; ') : 'none';
    if (s.droppedRows) notes[`${s.role} ${s.build.id} dropped`] = `${s.droppedRows} rows of cases not in the train set`;
    rows.push(...s.rows.map((r) => (p.quoted ? r : { ...r, precision: null })));
  }
  const refBuild = ref?.build;
  const entrySha = refBuild && !isTreeBuild(refBuild) ? refBuild.entrySha : '';
  if (ref) notes['B entry sha'] = entrySha;
  const version = /^installed-(.+)$/.exec(ref?.build.id ?? '')?.[1] ?? '';
  const file: BaselineFile = {
    version: 1, at: new Date().toISOString(), setSha: setShaOf(store),
    reference: { build: ref?.build.id ?? '', identity: refBuild ? buildIdentity(refBuild) : '', version, entrySha },
    spread, spreadRuns: ref?.runs.length ?? 0, rows, notes,
  };
  if (o.write !== false) writeBaseline(store, file);
  return { file, table: tableOf(scored) };
}

/** kind x build: must-arrive, zero-recall, skill-named, rule-arrived, violations (silence/machine/peer); numbers only. */
export function tableOf(scored: readonly ScoredBuild[]): string[] {
  const means = scored.map((s) => ({ s, m: meanRows(s.rows) }));
  const kinds = [...new Set(scored.flatMap((s) => s.rows.map((r) => r.kind)))] as KindName[];
  const lines = [`build columns: ${means.map(({ s }) => `${s.role}=${s.build.id} (${s.cases} cases, ${s.runs.length} runs, precision ${precisionNote(s).note})`).join(' | ')}`];
  for (const k of kinds) {
    const cells = means.map(({ s, m }) => {
      const r = m.get(k);
      if (!r) return `${s.role}: -`;
      const v = r.values;
      return `${s.role}: n=${r.cases}${r.lowSample ? '*' : ''} must ${pct(v.mustArrive)} zero ${pct(v.zeroRecall)} skill ${pct(v.skillNamed)} rule ${pct(v.ruleArrived)} viol ${v.silenceFiles === null ? '-' : v.silenceFiles.toFixed(2)}/${(v.machineCalls ?? 0).toFixed(1)}/${(v.peerLeaks ?? 0).toFixed(1)}`;
    });
    lines.push(`${k.padEnd(13)} ${cells.join('  |  ')}`);
  }
  lines.push('(* low sample: under 20 cases; viol = silence files per case / machine turns with a call / peer leaks)');
  return lines;
}

// ─── fidelity (criterion 17) ────────────────────────────────────────────────

export type MismatchCause = 'no-live-record' | 'replay-problem' | 'missing-candidate' | 'pattern-differs' | 'rule-differs';

export interface FidelityResult {
  since: string;
  build: string;
  cases: number;
  noLiveRecord: number;
  judgeFree: { perRun: Array<{ run: number; agree: number; of: number; rate: number | null }>; required: number; pass: boolean };
  mismatches: Array<{ caseId: string; run: number; causes: MismatchCause[] }>;
  judged: Record<'present' | 'files', { liveVsReplay: number | null; replayVsReplay: number | null; spread: number | null; pass: boolean | null }>;
}

const sameSet = (a: readonly string[], b: readonly string[]): boolean => { const x = new Set(a); const y = new Set(b); return x.size === y.size && [...x].every((v) => y.has(v)); };
const inCandidates = (cands: readonly string[], rel: string): boolean => cands.some((p) => p === rel || p === `_dream_context/${rel}` || p.endsWith(`/_dream_context/${rel}`));
const filesKey = (d: Delivered): string => d.files.map((f) => `${f.vault}::${f.rel}`).sort().join('\n');

/**
 * Criterion 17 on owner-surface train cases at or after `since`: the installed build's replay runs
 * against what the live hook recorded. Judge-free (pattern names, rule ids, every live file among the
 * replay's candidates) must agree on at least 90% of turns in every run. The judged part (recall block
 * present, files picked) must agree live-vs-replay no worse than replay-vs-replay, less its spread.
 */
export function fidelity(cases: readonly Case[], replayRows: readonly ReplayRow[], liveRows: readonly ReplayRow[], since: string, buildId: string): FidelityResult {
  const sinceMs = Date.parse(since);
  const scope = cases.filter((c) => c.half === 'train' && c.surface === 'owner' && Date.parse(c.at) >= sinceMs);
  const live = new Map(liveRows.map((r) => [r.caseId, r]));
  const runs = [...new Set(replayRows.map((r) => r.run))].sort((a, b) => a - b);
  const rep = new Map<string, ReplayRow>(replayRows.map((r) => [`${r.caseId}\u0000${r.run}`, r]));
  const mismatches: FidelityResult['mismatches'] = [];
  let noLive = 0;
  const per = runs.map((run) => ({ run, agree: 0, of: 0, rate: null as number | null }));
  for (const c of scope) {
    const l = live.get(c.id);
    const hasLive = !!l && !!l.delivered;
    if (!hasLive) noLive++;
    for (const p of per) {
      const r = rep.get(`${c.id}\u0000${p.run}`);
      if (!r) continue;
      if (!hasLive) { mismatches.push({ caseId: c.id, run: p.run, causes: ['no-live-record'] }); continue; }
      p.of++;
      const causes: MismatchCause[] = [];
      if (!r.delivered) causes.push('replay-problem');
      else {
        const ld = l!.delivered!;
        if (!sameSet(ld.patterns, r.delivered.patterns)) causes.push('pattern-differs');
        if (!sameSet(ld.rules, r.delivered.rules)) causes.push('rule-differs');
        const own = ld.files.filter((f) => f.vault === c.vault);
        const cands = r.delivered.candidates ?? r.delivered.files.map((f) => f.rel);
        if (own.some((f) => !inCandidates(cands, f.rel))) causes.push('missing-candidate');
      }
      if (causes.length) mismatches.push({ caseId: c.id, run: p.run, causes }); else p.agree++;
    }
  }
  for (const p of per) p.rate = p.of ? p.agree / p.of : null;
  const required = 0.9;

  // The judged part, on cases with a live record and every run delivered.
  const full = scope.filter((c) => live.get(c.id)?.delivered && runs.every((run) => rep.get(`${c.id}\u0000${run}`)?.delivered));
  const judged = {} as FidelityResult['judged'];
  for (const part of ['present', 'files'] as const) {
    const sig = (d: Delivered): string => (part === 'present' ? String(d.recallHeader !== null) : filesKey(d));
    const share = (f: (c: Case) => boolean): number | null => (full.length ? full.filter(f).length / full.length : null);
    const lr = runs.map((run) => share((c) => sig(live.get(c.id)!.delivered!) === sig(rep.get(`${c.id}\u0000${run}`)!.delivered!))).filter((x): x is number => x !== null);
    const pairs: number[] = [];
    for (let i = 0; i < runs.length; i++) for (let j = i + 1; j < runs.length; j++) {
      const v = share((c) => sig(rep.get(`${c.id}\u0000${runs[i]}`)!.delivered!) === sig(rep.get(`${c.id}\u0000${runs[j]}`)!.delivered!));
      if (v !== null) pairs.push(v);
    }
    const lrMean = lr.length ? lr.reduce((a, b) => a + b, 0) / lr.length : null;
    const rrMean = pairs.length ? pairs.reduce((a, b) => a + b, 0) / pairs.length : null;
    const spread = pairs.length >= 2 ? Math.max(...pairs) - Math.min(...pairs) : pairs.length ? 0 : null;
    judged[part] = { liveVsReplay: lrMean, replayVsReplay: rrMean, spread, pass: lrMean === null || rrMean === null || spread === null ? null : lrMean >= rrMean - spread - 1e-9 };
  }
  return {
    since, build: buildId, cases: scope.length, noLiveRecord: noLive,
    judgeFree: { perRun: per, required, pass: per.length > 0 && per.every((p) => p.rate !== null && p.rate >= required) },
    mismatches, judged,
  };
}

/**
 * B's spread on the frozen gate slice's own cases, from a run of B with at least two runs (W3's B3).
 * The gate compares slice means, whose run-to-run noise is larger than the full train's.
 */
export function sliceSpread(store: string, name: string, cases: readonly Case[]): { spread: Spread; build: string; runs: number; cases: number } {
  const f = readGateSliceFile(store);
  if (!f) throw new Error(`${slicePath(store)} does not exist: freeze the gate slice first`);
  const want = new Set(f.ids);
  const b = scoreDirs(store, [name], cases.filter((c) => want.has(c.id))).find((s) => s.role === 'B');
  if (!b || b.runs.length < 2) throw new Error(`${name} holds no installed build with two or more runs on the slice`);
  write0600(slicePath(store), JSON.stringify({ ...f, spread: spreadOf(b.rows), spreadFrom: `${name} (${b.build.id}, ${b.runs.length} runs, ${b.cases} cases)` }, null, 2) + '\n');
  return { spread: spreadOf(b.rows), build: b.build.id, runs: b.runs.length, cases: b.cases };
}

/**
 * A step's keep-or-revert read: the candidate tree against the reference on the full train half,
 * tolerance = the baseline's full-train spread of B. Interleaved in one run (D10), or the reference's
 * rows from another result dir of the same day (`names` lists every dir to read).
 */
export function compareStep(store: string, names: string | readonly string[], cases: readonly Case[], candidateId: string, referenceId?: string): { cand: ScoredBuild; ref: ScoredBuild; comparison: Comparison } {
  const list = typeof names === 'string' ? names.split(',').map((x) => x.trim()).filter(Boolean) : names;
  const name = list.join('+');
  const scored = scoreDirs(store, list, cases, true).filter((s) => s.role !== RECORDED_LIVE);
  const cand = scored.find((s) => s.build.id === candidateId);
  const ref = scored.find((s) => s !== cand && (referenceId ? s.build.id === referenceId : true));
  if (!cand || !ref) throw new Error(`${name}: need the candidate ${candidateId} and a reference${referenceId ? ` ${referenceId}` : ''}; found ${scored.map((s) => s.build.id).join(', ') || 'none'}`);
  if (cand.cases !== ref.cases) throw new Error(`${name}: candidate covers ${cand.cases} cases, reference ${ref.cases}: finish the run first`);
  return { cand, ref, comparison: compareRuns({ build: cand.build, rows: cand.rows }, { build: ref.build, rows: ref.rows }, readBaseline(store).spread) };
}

// ─── CLI ────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const a = new Args();
  const store = storeRoot();
  if (a.has('recorded-live')) {
    const name = a.str('name', RECORDED_LIVE);
    const cases = trainCases(store);
    const { rows, path } = recordedLive(store, cases, name);
    const probs: Record<string, number> = {};
    for (const r of rows) if (r.problem) probs[problemCause(r.problem)] = (probs[problemCause(r.problem)] ?? 0) + 1;
    console.log(`recorded live: ${rows.length} train cases, ${rows.filter((r) => r.delivered).length} with a live record -> ${path}`);
    for (const [k, n] of Object.entries(probs)) console.log(`  ${k}: ${n}`);
    return;
  }
  if (a.has('score')) {
    const names = a.str('score').split(',').map((s) => s.trim()).filter(Boolean);
    const cases = trainCases(store);
    const scored = scoreDirs(store, names, cases);
    const out = buildBaseline(store, scored);
    for (const l of out.table) console.log(l);
    for (const s of scored) {
      const probs = Object.entries(s.problems);
      console.log(`${s.role} ${s.build.id}: problems ${probs.length ? probs.map(([k, n]) => `${k} x${n}`).join(', ') : 'none'}`);
    }
    console.log(`spread from ${out.file.spreadRuns} runs of ${out.file.reference.build || '(none)'}; ${out.file.notes.spend}`);
    console.log(`-> ${join(store, 'baseline.json')}, ${join(store, 'BASELINE.md')}`);
    return;
  }
  if (a.has('slice-spread')) {
    const r = sliceSpread(store, a.str('slice-spread'), trainCases(store));
    console.log(`slice spread from ${r.build}: ${r.runs} runs on ${r.cases} slice cases -> ${slicePath(store)}`);
    for (const [k, m] of Object.entries(r.spread)) console.log(`  ${k}: must ${pct(m?.mustArrive)} skill ${pct(m?.skillNamed)} zero ${pct(m?.zeroRecall)}`);
    return;
  }
  if (a.has('compare')) {
    const { cand, ref, comparison } = compareStep(store, a.str('compare'), trainCases(store), a.str('candidate'), a.has('reference') ? a.str('reference') : undefined);
    const cm = meanRows(cand.rows); const rm = meanRows(ref.rows);
    console.log(`step ${cand.build.id} (${cand.runs.length} runs) vs ${ref.build.id} (${ref.runs.length} runs) on ${cand.cases} train cases, tolerance = baseline spread`);
    for (const [kind, c] of cm) {
      const r = rm.get(kind); if (!r) continue;
      const v = comparison.verdicts.filter((x) => x.kind === kind && x.verdict !== 'same' && x.verdict !== 'n/a').map((x) => `${x.metric} ${x.verdict}${x.gates ? '' : ' (low sample)'}`);
      console.log(`  ${kind} n=${c.cases}: must ${pct(r.values.mustArrive)} -> ${pct(c.values.mustArrive)}, skill ${pct(r.values.skillNamed)} -> ${pct(c.values.skillNamed)}, zero ${pct(r.values.zeroRecall)} -> ${pct(c.values.zeroRecall)}${v.length ? `; ${v.join(', ')}` : ''}`);
    }
    console.log(`verdict: ${comparison.pass ? 'no gated kind worse' : 'WORSE'}`);
    for (const f of comparison.failures) console.log(`  worse: ${f}`);
    if (!comparison.pass) process.exitCode = 1;
    return;
  }
  if (a.has('fidelity')) {
    const name = a.str('fidelity');
    const since = a.str('since');
    if (!name || !since || !Number.isFinite(Date.parse(since))) { console.error('usage: baseline.ts --fidelity <name> --since <ISO> [--build <build id>] [--live recorded-live]'); process.exit(2); }
    const cases = trainCases(store);
    const all = readJsonl<ReplayRow>(rowsPath(store, name));
    const buildId = a.str('build', all.find((r) => r.identity.startsWith('installed:'))?.build ?? '');
    const rows = all.filter((r) => r.build === buildId);
    if (!rows.length) { console.error(`no rows of build ${buildId || '(installed)'} in ${name}`); process.exit(2); }
    const live = readJsonl<ReplayRow>(rowsPath(store, a.str('live', RECORDED_LIVE)));
    const f = fidelity(cases, rows, live, new Date(since).toISOString(), buildId);
    write0600(join(store, 'results', 'fidelity.json'), JSON.stringify({ ...f, at: new Date().toISOString() }, null, 2) + '\n');
    console.log(`fidelity ${buildId} on ${f.cases} owner train turns since ${f.since} (${f.noLiveRecord} without a live record)`);
    for (const p of f.judgeFree.perRun) console.log(`  run ${p.run}: judge-free agree ${p.agree}/${p.of} (${pct(p.rate)}), required ${pct(f.judgeFree.required)}`);
    console.log(`  judge-free: ${f.judgeFree.pass ? 'PASS' : 'FAIL'}`);
    for (const part of ['present', 'files'] as const) {
      const j = f.judged[part];
      console.log(`  judged ${part}: live-vs-replay ${pct(j.liveVsReplay)}, replay-vs-replay ${pct(j.replayVsReplay)}, spread ${pct(j.spread)}: ${j.pass === null ? 'n/a' : j.pass ? 'PASS' : 'FAIL'}`);
    }
    for (const m of f.mismatches) console.log(`  mismatch ${m.caseId} run ${m.run}: ${m.causes.join(', ')}`);
    console.log(`-> ${join(store, 'results', 'fidelity.json')}`);
    return;
  }
  console.error('usage: baseline.ts --recorded-live [--name recorded-live] | --score <name>[,<name>…] | --fidelity <name> --since <ISO> [--build <id>] | --slice-spread <B run> | --compare <run> --candidate <build id> [--reference <build id>]');
  process.exit(2);
}

if (isMain(import.meta.url)) main().catch((e) => { console.error(e instanceof Error ? e.stack : e); process.exit(1); });
