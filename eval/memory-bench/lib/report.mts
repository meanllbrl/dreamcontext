// `bench report` (plan hafiza-olcum-araclarla C6): RESULTS.md against the absolute targets of targets.json.
// Order: 1) the rows that miss their target, 2) quality rows 1-8 + T, 3) efficiency E1-E4 and sleep S1-S4,
// 4) latency L and day-zero cost K, 5) the funnel, 6) the sanity pass, 7) bench cost and minutes, 8) the earlier
// tables as before (`bench score`). Every cell: value, target, gap, and new vs old. Only runs on the current pins
// count (R = pins.json, N = pins-N.json); injection runs are tagged e1, T runs are agent-runs/T-*.
// Aggregate numbers only, as RESULTS.md has always been: no case text, no file names, brains as A / B.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BENCH, STORE, brainKeys, brainLabel, getLabel, median, readJson } from './core.mts';
import { scoreRun, type BrainScore } from './score.mts';
import type { RunRecord } from './run.mts';
import { coverageOf } from './grade.mts';
import { agentRuns, type TResult, type TRun } from '../runners/agent.mts';
import { HOOK_CALL_USD, nightStart, nightTotal } from './spend.mts';
import { bashInsideReadOnly } from './agent-env.mts';
import { SCRATCH } from './core.mts';

/** A result's leaks under the current rule: a Bash leak recorded by an earlier parser is re-judged (a read-only
 *  command inside the copy, which Claude Code allows, is not a leak); a Read/Grep/Glob outside the copy stays one. */
export function leaksOf(runId: string, x: Pick<TResult, 'case' | 'rec'>, scratch = SCRATCH): string[] {
  const root = join(scratch, 'work', `${runId}-${x.case}`, 'proj');
  return x.rec.leaks.filter((l) => {
    if (!l.startsWith('bash:')) return true;
    const cmd = x.rec.bash.find((b) => b.startsWith(l.slice(5))) ?? l.slice(5);
    return !bashInsideReadOnly(cmd, root);
  });
}

export interface Target { name: string; unit: string; op: '>=' | '<='; abs?: number; absChild?: number; rel?: number; why: string }
export interface Cell { id: string; scope: string; value: number | null; old: number | null; bar: number | null; meets: boolean | null; gap: number | null; vsOld: string; note?: string }

const TARGETS = (): Record<string, Target> => readJson<any>(join(BENCH, 'targets.json'), { metrics: {} }).metrics;
const r1 = (x: number | null | undefined, d = 1): string => (x === null || x === undefined || Number.isNaN(x) ? '—' : String(Math.round(x * 10 ** d) / 10 ** d));

/** The bar a value must meet: the absolute target, and (for `<=` rows with `rel`) a share of old's value; the
 *  stricter of the two. `>=` rows with `rel` are not used. */
export function barOf(t: Target, old: number | null, child = false): number | null {
  const abs = child && t.absChild !== undefined ? t.absChild : t.abs;
  const rel = t.rel !== undefined && old !== null ? t.rel * old : undefined;
  if (t.op === '<=') { const xs = [abs, rel].filter((x): x is number => typeof x === 'number'); return xs.length ? Math.min(...xs) : null; }
  return abs ?? null;
}

/** One cell's verdicts: target (meets, gap; gap < 0 = short of the bar) and new vs old within `band`. */
export function judge(id: string, scope: string, value: number | null, old: number | null, band: number, o: { child?: boolean; targets?: Record<string, Target>; note?: string } = {}): Cell {
  const t = (o.targets ?? TARGETS())[id];
  const bar = t ? barOf(t, old, o.child) : null;
  const meets = value === null || bar === null ? null : t.op === '>=' ? value >= bar - 1e-9 : value <= bar + 1e-9;
  const gap = value === null || bar === null ? null : t.op === '>=' ? value - bar : bar - value;
  let vsOld = '—';
  if (value !== null && old !== null) {
    const d = value - old;
    vsOld = Math.abs(d) <= band + 1e-9 ? 'same' : (t?.op === '<=' ? d < 0 : d > 0) ? 'better' : 'worse';
  }
  return { id, scope, value, old, bar, meets, gap, vsOld, ...(o.note ? { note: o.note } : {}) };
}

// ── inputs ──────────────────────────────────────────────────────────────────────────────────────────────────

const pinsOf = (basis: string): Record<string, string> => readJson(join(STORE, basis === 'N' ? 'pins-N.json' : 'pins.json'), {});
const audit = (): Record<string, any> => readJson(join(STORE, 'cases', 'audit.json'), {});

/** An injection run, keeping only the brains measured on the current pin of its basis. */
export function loadRun(id: string, basis = 'R'): RunRecord | null {
  const r = readJson<RunRecord | null>(join(STORE, 'runs', `${id}.json`), null);
  if (!r) return null;
  const pins = pinsOf(basis);
  const brains = r.brains.filter((b) => pins[b.brain] === b.snapshot);
  return brains.length ? { ...r, brains } : null;
}

/** Rows 2 and 3 score audited in-brain key cases only; rows 5 and 8 audited ok cases (D6). */
export function auditedOnly(r: RunRecord, a: Record<string, any> = audit()): RunRecord {
  return { ...r, brains: r.brains.map((b) => ({ ...b, turns: b.turns.filter((t) => (t.set === 'real' ? a[t.case]?.ok && a[t.case]?.inBrain : a[t.case]?.ok !== false)) })) };
}

/** Correctness of one T result: key = "correct"; lineage = at least half the dropped-attempt links; stale = current. */
export function tCorrect(x: Pick<TResult, 'case' | 'set' | 'rec'>, label: unknown, links = 0): boolean {
  if (x.set === 'key' || x.set === 'nib') return label === 'correct';
  if (x.set === 'lineage') { const got = new Set(((label as number[]) ?? []).filter((i) => i >= 1)); return links > 0 ? got.size / links >= 0.5 : false; }
  if (x.set === 'stale') return label === 'current';
  return false;
}

export interface TStats { n: number; correct: number; correctPct: number | null; e1: number | null; e2: number | null; e3peak: number | null; e4s: number | null; e4u: number | null; staleShare: number | null; linItems: number | null; foundBy: Record<string, number>; leaks: number; perSet: Record<string, { n: number; correct: number }> }

/** T medians and shares over a run's in-brain results (nib excluded). Labels: agentLabel. */
export function tStats(run: TRun | null, labelOf: (x: TResult) => unknown, linksOf: (x: TResult) => number): TStats | null {
  if (!run) return null;
  const rs = run.results.filter((x) => x.set !== 'nib' && !x.rec.error);
  if (!rs.length) return null;
  const ok = rs.map((x) => ({ x, label: labelOf(x), c: tCorrect(x, labelOf(x), linksOf(x)) }));
  const cor = ok.filter((o) => o.c);
  const stale = ok.filter((o) => o.x.set === 'stale' && o.label !== undefined);
  const lin = ok.filter((o) => o.x.set === 'lineage' && o.label !== undefined && linksOf(o.x) > 0);
  const foundBy: Record<string, number> = {}; for (const o of ok) foundBy[o.x.foundBy] = (foundBy[o.x.foundBy] ?? 0) + 1;
  const perSet: Record<string, { n: number; correct: number }> = {};
  for (const o of ok) { const p = (perSet[o.x.set] ??= { n: 0, correct: 0 }); p.n++; if (o.c) p.correct++; }
  return {
    n: rs.length, correct: cor.length, correctPct: Math.round((1000 * cor.length) / rs.length) / 10,
    e1: median(cor.map((o) => o.x.rec.toolCalls)), e2: median(rs.map((x) => x.rec.tokens)), e3peak: median(rs.map((x) => x.rec.peakContext)),
    e4s: median(rs.map((x) => x.rec.seconds)), e4u: median(rs.map((x) => x.rec.usd)),
    staleShare: stale.length ? Math.round((1000 * stale.filter((o) => o.label === 'stale' || o.label === 'both').length) / stale.length) / 10 : null,
    linItems: lin.length ? Math.round(1000 * lin.reduce((s, o) => s + new Set(((o.label as number[]) ?? []).filter((i) => i >= 1)).size / linksOf(o.x), 0) / lin.length) / 10 : null,
    foundBy, leaks: run.results.filter((x) => leaksOf(run.id, x).length).length, perSet,
  };
}

/** D15: better = no quality row worse AND some efficiency row better beyond its band with none worse; worse = any
 *  quality row worse; else same. A row with a value but no matched old value (or too few cases) cannot be compared:
 *  the verdict is then "unresolved", never "not worse". */
export function efficiencyVerdict(quality: Cell[], efficiency: Cell[]): 'better' | 'same' | 'worse' | 'unresolved' {
  if (quality.some((c) => c.vsOld === 'worse')) return 'worse';
  if ([...quality, ...efficiency].some((c) => c.value !== null && c.vsOld === '—')) return 'unresolved';
  if (efficiency.some((c) => c.vsOld === 'worse')) return 'same';
  return efficiency.some((c) => c.vsOld === 'better') ? 'better' : 'same';
}

// ── the report ──────────────────────────────────────────────────────────────────────────────────────────────

export async function writeReport(): Promise<void> {
  const TG = TARGETS();
  const BR = brainKeys();
  const A = BR[0];
  const L = (b: string) => (b === 'pooled' ? 'both' : brainLabel(b));
  const aud = audit();
  const { agentLabel } = await import('./grade.mts');
  const { loadCases } = await import('./run.mts');
  const linkCount = new Map<string, number>();
  for (const b of BR) for (const c of loadCases('lineage', b) as any[]) linkCount.set(c.id, (c.gold?.length ?? 1) - 1);
  const linksOf = (x: TResult) => linkCount.get(x.case) ?? 0;

  // Injection runs (D9: old and new on R, new also on N; one run per side, tag e1).
  const inj = { old: loadRun('old-full-plain-e1'), new: loadRun('new-full-plain-e1'), oldQ: loadRun('old-quick-plain-e1'), newQ: loadRun('new-quick-plain-e1'), newQN: loadRun('new-quick-plain-e1-N', 'N') };
  const pooled = (r: RunRecord | null, filtered = true): BrainScore | null => (r ? scoreRun(filtered ? auditedOnly(r, aud) : r, r.brains.length > 1 ? 'pooled' : r.brains[0].brain) : null);
  const S = { old: pooled(inj.old), new: pooled(inj.new), newN: pooled(inj.newQN) };

  // T runs (C1).
  // A basis-N run counts only when measured on the current N pin (every brain), like the injection runs.
  const T = (id: string, basis = 'R') => { const r = agentRuns((x) => x.id === id)[0] ?? null; if (!r || basis !== 'N') return r; const pins = pinsOf('N'); const snaps = (r as any).snapshots as Record<string, string> | undefined; return snaps && Object.keys(snaps).length && Object.entries(snaps).every(([b, s]) => pins[b] === s) ? r : null; };
  const tr = { old: T('T-old-R-full-plain-sonnet'), aa: T('T-old-R-full-plain-sonnet-aa'), new: T('T-new-R-full-plain-sonnet'), newN: T('T-new-N-quick-plain-sonnet', 'N'),
    oldEmpty: T('T-old-R-full-empty-sonnet'), newEmpty: T('T-new-R-full-empty-sonnet'), opus: T('T-old-R-quick-plain-opus') };
  const ts = Object.fromEntries(Object.entries(tr).map(([k, v]) => [k, tStats(v, agentLabel as any, linksOf)])) as Record<keyof typeof tr, TStats | null>;
  const base = (side: 'old' | 'new') => median((tr[side === 'old' ? 'oldEmpty' : 'newEmpty']?.results ?? []).map((x) => x.rec.peakContext));
  const e3 = (st: TStats | null, side: 'old' | 'new') => (st?.e3peak != null && base(side) != null ? st.e3peak - (base(side) as number) : null);
  // A/A (D5): correctness tolerance = net difference in correct cases + 2, as points; efficiency band = spread of each median.
  const aaTolPts = ts.old && ts.aa ? ((Math.abs(ts.old.correct - ts.aa.correct) + 2) / ts.old.n) * 100 : 25;
  const aaBand = (k: keyof TStats) => (ts.old && ts.aa && typeof ts.old[k] === 'number' && typeof ts.aa[k] === 'number' ? Math.abs((ts.old[k] as number) - (ts.aa[k] as number)) : 0);
  const e3Band = ts.old && ts.aa ? Math.abs((e3(ts.old, 'old') ?? 0) - (e3(ts.aa, 'old') ?? 0)) : 0;

  // Quality cells per side vs old on R. N is compared only on what it ran: its T cases against old's results on the
  // same case ids, its injection rows against old's quick run (the same suite) on N's own brain.
  const oldOn = (key: 'new' | 'newN'): TStats | null => { if (key === 'new') return ts.old; const ids = new Set((tr.newN?.results ?? []).map((x) => x.case)); return tr.old ? tStats({ ...tr.old, results: tr.old.results.filter((x) => ids.has(x.case)) }, agentLabel as any, linksOf) : null; };
  const nBrains = (inj.newQN?.brains ?? []).map((b) => b.brain);
  const oldInjOn = (key: 'new' | 'newN'): BrainScore | null => (key === 'new' ? S.old : inj.oldQ && nBrains.length === 1 ? scoreRun(auditedOnly(inj.oldQ, aud), nBrains[0]) : null);
  // A median over fewer cases than this has no band that fits it (the A/A bands come from the full suite): no verdict.
  const MIN_E_CASES = 8;
  const quality = (key: 'new' | 'newN'): Cell[] => {
    const s = S[key]; const st = ts[key]; const cells: Cell[] = []; const oT = oldOn(key); const oS = oldInjOn(key);
    cells.push(judge('2', 'in-brain key, both', s?.c2 ? (s.c2 as any).yes : null, oS?.c2 ? (oS.c2 as any).yes : null, 2));
    cells.push(judge('3', 'in-brain, both', s?.c3.neededRecall ?? null, oS?.c3.neededRecall ?? null, 2));
    cells.push(judge('5', 'both', s?.c5.staleServed ?? null, oS?.c5.staleServed ?? null, 2));
    cells.push(judge('5T', 'agent with tools', st?.staleShare ?? null, oT?.staleShare ?? null, aaTolPts));
    cells.push(judge('7', 'both', s?.c7.conflictShare ?? null, oS?.c7.conflictShare ?? null, 2));
    cells.push(judge('8', 'both', s?.c8.lineage ?? null, oS?.c8.lineage ?? null, 2));
    cells.push(judge('8T', 'agent with tools', st?.linItems ?? null, oT?.linItems ?? null, aaTolPts));
    cells.push(judge('T', 'in-brain, both', st?.correctPct ?? null, oT?.correctPct ?? null, aaTolPts));
    return cells;
  };
  const efficiency = (key: 'new' | 'newN'): Cell[] => {
    const st = ts[key]; const few = (st?.n ?? 0) < MIN_E_CASES; const oT = few ? null : oldOn(key);
    const cells = [
      judge('E1', 'median', st?.e1 ?? null, oT?.e1 ?? null, aaBand('e1')),
      judge('E2', 'median', st?.e2 ?? null, oT?.e2 ?? null, aaBand('e2')),
      judge('E3', 'median', e3(st, 'new'), e3(oT, 'old'), e3Band),
      judge('E4s', 'median', st?.e4s ?? null, oT?.e4s ?? null, aaBand('e4s')),
      judge('E4u', 'median', st?.e4u ?? null, oT?.e4u ?? null, aaBand('e4u')),
    ];
    return few ? cells.map((c) => ({ ...c, note: `too few cases (${st?.n ?? 0} < ${MIN_E_CASES}): no verdict` })) : cells;
  };

  // Row 1 (coverage per surface, the worse brain) and 1u (zero-tool answers) from the quick runs' session starts.
  const nQ = Object.keys(readJson<any>(join(STORE, 'cases', 'zero-tool.json'), { brains: {} }).brains?.[A]?.gold ?? {}).length || 6;
  const surfaces = ['super', 'child', 'member', 'codex'];
  const only = (r: RunRecord | null, keep?: Set<string>) => (r?.brains ?? []).filter((b) => !keep || keep.has(b.brain));
  const cov = (r: RunRecord | null, s: string, keep?: Set<string>) => { const xs = only(r, keep).map((b) => { const h = b.sessionStart.find((x) => x.surface === s)?.textHash; return h ? coverageOf(b.brain, h) : null; }).filter((x): x is number => x !== null); return xs.length ? Math.min(...xs) * 100 : null; };
  const und = (r: RunRecord | null, s: string, keep?: Set<string>) => { const xs = only(r, keep).map((b) => scoreRun(r!, b.brain)?.c1.perSurface[s]).filter((x): x is number => typeof x === 'number'); return xs.length ? (Math.min(...xs) / nQ) * 100 : null; };
  // Old is read on the same brains as the run (N is brain A only), never the worse of both against one.
  const row1 = (r: RunRecord | null) => { const keep = new Set((r?.brains ?? []).map((b) => b.brain)); return surfaces.flatMap((s) => [judge('1', s, cov(r, s), cov(inj.oldQ, s, keep), 0, { child: s === 'child' }), judge('1u', s, und(r, s), und(inj.oldQ, s, keep), 10)]); };

  // Row 4: next-message and placement from the new-only rows (15 Dec, new side); not-in-brain share from the audit.
  const newOnly = readJson<any>(join(STORE, 'results', 'new-only-new.json'), { rows: [] }).rows as any[];
  const avgRow = (row: string) => { const xs = newOnly.filter((x) => x.row === row && typeof x.value === 'number').map((x) => x.value); return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null; };
  const keyAud = Object.values(aud).filter((v: any) => v.set === 'key' && v.ok);
  const notIn = keyAud.length ? (100 * keyAud.filter((v: any) => !v.inBrain).length) / keyAud.length : null;
  const row4 = [judge('4a', 'both (15 Dec, new)', avgRow('4a'), null, 0), judge('4b', 'both (15 Dec, new)', avgRow('4b'), null, 0), judge('4c', 'both, audited', notIn, null, 0, { note: 'same brain for both sides' })];

  // Sleep (D17): new = one sleep on brain A's seeded copy; old = the owner's last 10 real sleeps (not a seeded copy).
  // A sleep counts only when it did not fail AND its leak count was taken (a record from before the scoped tools has no
  // numeric `leaks`: unmeasured, so no S value and basis N built from it is not counted either).
  const sleepOk = (r: any): boolean => !!r && !r.failed && typeof r.leaks === 'number';
  // Basis N counts only when the measured sleep built the CURRENT N pin (a re-run sleep without --pin-n opens nothing).
  const nOk = (r: any): boolean => sleepOk(r) && !!r.pinnedN && pinsOf('N')[A] === r.pinnedN;
  const sleepState = (r: any): string => (!r ? 'not run' : r.failed ? 'FAILED run, no value' : typeof r.leaks !== 'number' ? 'NOT COUNTED: its leak count was not measured (it ran before the scoped sleep tools)' : `leaks ${r.leaks}`);
  const sn = readJson<any>(join(STORE, 'results', `sleep-new-${A}.json`), null);
  const sb = readJson<any>(join(STORE, 'results', `sleep-b8-${A}.json`), null);
  const ctrl = readJson<any>(join(STORE, 'results', 'control.json'), null)?.sleepCost?.[A]?.median ?? null;
  const sleep = [
    judge('S1', `brain ${L(A)}`, !sleepOk(sn) ? null : sn?.wallMin ?? null, ctrl?.wallMin ?? null, 0),
    judge('S2', `brain ${L(A)}`, !sleepOk(sn) ? null : sn?.tokens ?? null, ctrl?.tokens ?? null, 0),
    judge('S3', `brain ${L(A)}`, !sleepOk(sn) ? null : sn?.slowestAgentMin ?? null, ctrl?.wallMin ?? null, 0, { note: "old per-agent wall is not recorded; compared with old's whole wall (a looser bar than the plan's)" }),
    judge('S4', `brain ${L(A)}`, !sleepOk(sn) ? null : sn?.seeded?.pct ?? null, null, 0, { note: 'old sleep not run tonight' }),
  ];

  // Latency and day-zero cost.
  const lat = (side: string) => readJson<any>(join(STORE, 'results', `latency-${side}.json`), null);
  const lo = lat('old'); const ln = lat('new');
  const latMax = (l: any, k: string) => { const xs = BR.map((b) => l?.brains?.[b]?.[k]).filter((x: any) => typeof x === 'number'); return xs.length ? Math.max(...xs) : null; };
  const kusd = (l: any) => { const xs = BR.map((b) => l?.brains?.[b]?.modelCallsPerTurn).filter((x: any) => typeof x === 'number'); return xs.length ? Math.max(...xs) * HOOK_CALL_USD : null; };
  const ssTok = (r: RunRecord | null) => { const xs = (r?.brains ?? []).map((b) => b.sessionStart.find((x) => x.surface === 'super')?.tokens).filter((x): x is number => typeof x === 'number'); return xs.length ? Math.max(...xs) : null; };
  const injTok = (r: RunRecord | null) => (r ? pooled(r, false)?.c2.tokPerMsg ?? null : null);
  const lk = [
    judge('L50', 'worse brain', latMax(ln, 'p50'), latMax(lo, 'p50'), 300), judge('L95', 'worse brain', latMax(ln, 'p95'), latMax(lo, 'p95'), 600),
    judge('Lss', 'worse brain', latMax(ln, 'sessionStartMs'), latMax(lo, 'sessionStartMs'), 200),
    judge('Kinj', 'both', injTok(inj.newQ), injTok(inj.oldQ), 50), judge('Kss', 'worse brain', ssTok(inj.newQ), ssTok(inj.oldQ), 50),
    judge('Kusd', 'worse brain', kusd(ln), kusd(lo), 0.0005),
  ];

  const qNew = quality('new'); const eNew = efficiency('new'); const qN = quality('newN'); const eN = efficiency('newN');
  const verdictN = ts.newN || inj.newQN ? (nOk(sn) ? efficiencyVerdict(qN, eN) : 'unresolved') : null;
  const r1New = row1(inj.newQ); const r1N = row1(inj.newQN);
  const all = [...r1New, ...row4, ...qNew, ...eNew, ...sleep, ...lk];

  // ── RESULTS.md ──
  const fmt = (c: Cell) => { const t = TG[c.id]; const u = t?.unit === '%' ? '%' : ''; return `${r1(c.value, c.id.startsWith('K') && c.id !== 'Kusd' ? 0 : c.id === 'Kusd' || c.id === 'E4u' ? 4 : 1)}${c.value !== null ? u : ''}`; };
  const barTxt = (c: Cell) => { const t = TG[c.id]; return t ? `${t.op} ${r1(c.bar, c.id === 'Kusd' || c.id === 'E4u' ? 4 : 1)}${t.unit === '%' ? '%' : ''}` : '—'; };
  const line = (c: Cell, oldTxt = true) => `| ${c.id} | ${TG[c.id]?.name ?? c.id} | ${c.scope} | ${fmt(c)} | ${barTxt(c)} | ${c.meets === null ? 'no value' : c.meets ? 'meets' : `misses by ${r1(Math.abs(c.gap as number), 2)}`} | ${oldTxt ? fmt({ ...c, value: c.old }) : '—'} | ${c.vsOld} |${c.note ? ` ${c.note}` : ''}`;
  const head = ['| row | what | scope | value | target | gap | old | new vs old | note', '|---|---|---|---|---|---|---|---|---|'];
  const O: string[] = [];
  O.push('# Memory bench results', '');
  O.push(`Written by \`bench report\` at ${new Date().toISOString()}. Targets: \`targets.json\` (plan hafiza-olcum-araclarla D2). Sides: old = the installed 0.50.3 build, new = ${readJson<any>(join(BENCH, 'sides.json'), {})?.new?.commit?.slice(0, 10) ?? '—'}. Basis R = both brains as they are (pins ${BR.map((b) => `${L(b)}`).join(', ')}), N = brain ${L(A)} after one sleep of the new side. Brains A and B; "both" = pooled (D8). Aggregate numbers only (README).`, '');

  O.push('## 1) Rows that miss their target (new on R)', '');
  const miss = all.filter((c) => c.meets === false);
  O.push(...(miss.length ? [...head, ...miss.map((c) => line(c))] : ['None.']), '');
  const noVal = all.filter((c) => c.meets === null && TG[c.id]);
  if (noVal.length) O.push(`No value yet (not run or not graded): ${noVal.map((c) => `${c.id}${c.scope && !/both|median/.test(c.scope) ? ` (${c.scope})` : ''}`).join(', ')}.`, '');

  O.push('## 2) Quality: rows 1-8 and T', '');
  O.push(...head, ...r1New.map((c) => line(c)), ...row4.map((c) => line(c, false)), ...qNew.map((c) => line(c)), '');
  O.push(`T (agent with tools, Sonnet, ${ts.new?.n ?? 0} in-brain cases new / ${ts.old?.n ?? 0} old): correctness tolerance from the A/A pair = ${r1(aaTolPts)} points; differences under it are below T's resolution (D4/D5). Rows 2 and 3 count audited in-brain cases only; 5 and 8 audited ok cases.`, '');
  if (inj.newQN || ts.newN) { O.push(`### New on basis N (brain ${L(A)} after the new side's own sleep)`, '', ...(nOk(sn) ? [] : [`Basis N is not counted (${sleepOk(sn) ? 'the measured sleep did not build the current N pin' : `its sleep is ${sleepState(sn)}`}): these rows are shown, not counted, and N's verdict is unresolved.`, '']), ...head, ...r1N.filter((c) => c.scope === 'super' || c.scope === 'codex').map((c) => line(c)), ...qN.map((c) => line(c)), ...eN.map((c) => line(c)), ''); }

  O.push('## 3) Efficiency (E, D15) and sleep (S, D17)', '');
  O.push(...head, ...eNew.map((c) => line(c)), ...sleep.map((c) => line(c)), '');
  O.push(`Efficiency verdict new vs old (D15): **R ${efficiencyVerdict(qNew, eNew)}**${verdictN ? `, **N ${verdictN}**` : ''}. E bands = the A/A spread of each median (E1 ${r1(aaBand('e1'))}, E2 ${r1(aaBand('e2'), 0)}, E3 ${r1(e3Band, 0)}, E4 ${r1(aaBand('e4s'))} s). E3 = median peak context minus the empty-brain baseline (old ${r1(base('old'), 0)}, new ${r1(base('new'), 0)} tokens).`);
  O.push(`Sleep: new = one sleep on brain ${L(A)}'s seeded copy${sn ? ` (${sleepState(sn)}${sn.failed ? '' : `; ${r1(sn.wallMin, 2)} min, ${r1(sn.tokens / 1e6, 2)}M tokens, $${r1(sn.usd, 2)}, ${sn.subAgents} sub-agents, seeded ${sn.seeded?.handled}/${sn.seeded?.total}, owner questions ${sn.ownerQuestions}`})` : ' (not run)'}${sb ? `; B8 sleep: ${sleepState(sb)}` : ''}; old = the median of the owner's last 10 real sleeps (${ctrl ? `${r1(ctrl.wallMin, 2)} min, ${r1(ctrl.tokens / 1e6, 2)}M tokens, ${ctrl.subAgents} sub-agents` : 'not read'}): real sleeps of the live brain, not the same seeded copy, so S compares sizes of work, not a matched pair.`, '');
  // B8 (the W3 candidate the S rows chose): the same seeded copy, slept by the side with the twin listing.
  if (sleepOk(sb) && sleepOk(sn)) {
    const cls = ['twins', 'misses', 'stale', 'due', 'notDueSkipped'];
    O.push('### B8 candidate (twin listing) beside new, same seeded copy, one run each', '', '| | min | tokens | $ | ' + cls.join(' | ') + ' | handled |', '|---|---|---|---|' + cls.map(() => '---|').join('') + '---|');
    for (const [n, r] of [['new', sn], ['b8', sb]] as const) O.push(`| ${n} | ${r1(r.wallMin, 2)} | ${r1(r.tokens / 1e6, 2)}M | ${r1(r.usd, 2)} | ${cls.map((k) => r.seeded?.[k] ?? '—').join(' | ')} | ${r.seeded?.handled}/${r.seeded?.total} |`);
    const moved = sb.wallMin < sn.wallMin && sb.tokens < sn.tokens;
    const s4ok = (sb.seeded?.handled ?? 0) >= (sn.seeded?.handled ?? 0);
    O.push('', `B8 ships when S1-S3 move and S4 is not worse: S1-S3 ${moved ? 'moved' : 'did not move'}, S4 ${s4ok ? 'not worse' : 'worse'} → **${moved && s4ok ? 'ships' : 'does not ship on this evidence'}**. One run per side: a single sleep's variance is not measured, so this is a direction, not a proof. Due checks on a copy cannot be verified by the sleep (no live system to check), so "due" counts are not a product miss.`, '');
  }
  if (sn?.agents?.length) O.push(`Per agent (new):${sn.agents.map((a: any) => `${a.agent} ${r1(a.wallMin, 2)} min ${r1(a.tokens / 1000, 0)}k tok`).join('; ')}. Seeded classes: ${Object.entries(sn.seeded ?? {}).filter(([k]) => !['handled', 'total', 'pct'].includes(k)).map(([k, v]) => `${k} ${v}`).join(', ')}.`, '');

  O.push('## 4) Latency (L) and day-zero cost (K)', '');
  O.push(...head, ...lk.map((c) => line(c)), '');
  const share = (l: any) => BR.map((b) => `${L(b)} ${r1(l?.brains?.[b]?.modelShare)}%`).join(', ');
  O.push(`One message at a time on a warm route server (D10). In-hook model share of hook time: old ${share(lo)}; new ${share(ln)}.`, '');

  O.push('## 5) Where it is lost (funnel, D11) and how the agent found it', '');
  O.push('| run | set | cases | S1 in reach | S2 shortlisted | S3 delivered | S4 states it | in session start |', '|---|---|---|---|---|---|---|---|');
  for (const id of ['old-full-plain-e1', 'new-full-plain-e1', 'new-quick-plain-e1-N']) {
    const f = readJson<any>(join(STORE, 'results', `funnel-${id}.json`), null);
    if (!f) { O.push(`| ${id} | — | not run | | | | | |`); continue; }
    for (const [set, v] of Object.entries<any>(f.summary)) if (v.n) O.push(`| ${id} | ${set} | ${v.n} | ${r1(v.s1)}% | ${r1(v.s2)}% | ${r1(v.s3)}% | ${r1(v.s4)}% | ${r1(v.ss)}% |`);
    if (f.unmatched) O.push(`| ${id} | (no shortlist line matched) | ${f.unmatched} | | | | | |`);
  }
  O.push('');
  const fb = (k: keyof typeof ts) => (ts[k] ? Object.entries(ts[k]!.foundBy).sort((a, b) => b[1] - a[1]).map(([w, n]) => `${w} ${n}`).join(', ') : '—');
  O.push(`T, where the answer came from (injected = already in the hook text, recall/grep+read = it searched then read the evidence file): old ${fb('old')}; new ${fb('new')}${ts.newN ? `; new on N ${fb('newN')}` : ''}.`, '');

  // Known-bad arms on T (C9) and the Opus check (D3).
  const armRun = (a: string) => T(`T-old-R-full-${a}-sonnet`);
  const sameCases = (arm: TRun | null) => { const ids = new Set((arm?.results ?? []).map((x) => x.case)); return tr.old ? { ...tr.old, results: tr.old.results.filter((x) => ids.has(x.case)) } : null; };
  const arms: string[] = [];
  const dn = armRun('drop-needed'); if (dn) { const a = tStats(dn, agentLabel as any, linksOf); const o = tStats(sameCases(dn), agentLabel as any, linksOf); const moved = a && o && (o.correctPct ?? 0) - (a.correctPct ?? 0) >= 50; arms.push(`drop-needed (key): correct ${r1(o?.correctPct)}% → ${r1(a?.correctPct)}% (${moved ? 'moves T' : 'T blind'}; margin −50 points)`); }
  const sc = armRun('strip-chain'); if (sc) { const a = tStats(sc, agentLabel as any, linksOf); const o = tStats(sameCases(sc), agentLabel as any, linksOf); const moved = a && o && (a.linItems ?? 0) <= (o.linItems ?? 0) / 2; arms.push(`strip-chain (lineage): items ${r1(o?.linItems)}% → ${r1(a?.linItems)}% (${moved ? 'moves 8T' : '8T blind'}; margin halves)`); }
  const ss2 = armRun('strip-supersede'); if (ss2) { const a = tStats(ss2, agentLabel as any, linksOf); const o = tStats(sameCases(ss2), agentLabel as any, linksOf); const moved = a && o && (a.staleShare ?? 0) >= Math.max(2 * (o.staleShare ?? 0), 1); arms.push(`strip-supersede (stale): stale answers ${r1(o?.staleShare)}% → ${r1(a?.staleShare)}% (${moved ? 'moves 5T' : '5T blind'}; margin at least doubles)`); }
  const ho = armRun('hooks-off'); if (ho) { const calls = (r: TRun | null) => median((r?.results ?? []).map((x) => x.rec.toolCalls)); const o = calls(sameCases(ho)); const a = calls(ho); const moved = a !== null && o !== null && a - o >= 1; arms.push(`hooks-off (key): median calls ${r1(o)} → ${r1(a)} (${moved ? 'moves E1' : 'E blind to injection'}; margin +1)`); }
  let opusLine = 'Opus check: not run.';
  if (tr.opus && tr.old) {
    let dis = 0; let n = 0;
    for (const x of tr.opus.results) { const y = tr.old.results.find((r) => r.case === x.case); if (!y) continue; n++; if (tCorrect(x, agentLabel(x), linksOf(x)) !== tCorrect(y, agentLabel(y), linksOf(y))) dis++; }
    opusLine = `Opus check (D3): Opus and Sonnet disagree on correctness in ${dis} of ${n} quick cases${dis >= 2 ? ': T should run on Opus this epoch' : ': Sonnet stands'}.`;
  }
  O.push('### Known-bad arms for T (on old) and the Opus check', '', ...(arms.length ? arms.map((x) => `- ${x}`) : ['- not run']), `- A/A: correct ${ts.old?.correct ?? '—'} vs ${ts.aa?.correct ?? '—'} of ${ts.old?.n ?? '—'}; medians calls ${r1(ts.old?.e1)} / ${r1(ts.aa?.e1)}, tokens ${r1(ts.old?.e2, 0)} / ${r1(ts.aa?.e2, 0)}.`, `- ${opusLine}`, `- Leaks (reads outside the copy, or a program other than a read-only one): ${Object.values(tr).reduce((s, r) => s + (r?.results.filter((x) => leaksOf(r.id, x).length).length ?? 0), 0)} of ${Object.values(tr).reduce((s, r) => s + (r?.results.length ?? 0), 0)} sessions. Deny probe: ${readJson<any>(join(STORE, 'results', 'deny-probe.json'), null)?.ok ? 'pass' : 'not passed'}.`, '');
  const auds = Object.values(aud) as any[];
  O.push(`Case audit (D6): ${auds.length} audited, ${auds.filter((v) => !v.ok).length} dropped, key questions in brain ${auds.filter((v) => v.set === 'key' && v.ok && v.inBrain).length}, not in brain ${auds.filter((v) => v.set === 'key' && v.ok && !v.inBrain).length}, flipped by T ${auds.filter((v) => v.flippedBy).length}.`, '');

  O.push('## 6) Sanity pass (D18)', '');
  const san = join(BENCH, 'sanity.md');
  O.push(existsSync(san) ? readFileSync(san, 'utf8').trim() : 'Not written yet.', '');

  O.push('## 7) Bench cost and minutes', '');
  const start = nightStart();
  const spend = (existsSync(join(STORE, 'spend.jsonl')) ? readFileSync(join(STORE, 'spend.jsonl'), 'utf8').split('\n') : []).filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter((x) => x && (!start || String(x.at) >= start));
  const by: Record<string, number> = {}; for (const s of spend) { const k = String(s.run || String(s.purpose).split(':')[0]); by[k] = (by[k] ?? 0) + Number(s.usd ?? 0); }
  O.push('| command | $ |', '|---|---|', ...Object.entries(by).sort((a, b) => b[1] - a[1]).map(([k, v]) => `| ${k} | ${r1(v, 2)} |`), '');
  const mins = [...Object.values(inj).filter(Boolean).map((r) => [r!.id, r!.minutes] as const), ...Object.values(tr).filter(Boolean).map((r) => [r!.id, r!.minutes] as const)];
  O.push(`Minutes: ${mins.map(([id, m]) => `${id} ${r1(m)}`).join('; ') || '—'}. Night total (bench + in-hook model calls, API-equivalent): $${r1(nightTotal(), 2)} since ${start ?? '—'} (cap $${readJson<any>(join(BENCH, 'targets.json'), {}).bench?.nightCapSet ?? 35}). Targets: quick ≤ 6 min and ≤ $2, full ≤ 15 min and ≤ $4, epoch ≤ 45 min and ≤ $30.`, '');

  // 8) the earlier tables, as `bench score` writes them.
  const { scoreAll } = await import('./score.mts');
  await scoreAll({ vs: 'old' });
  const earlier = readFileSync(join(BENCH, 'RESULTS.md'), 'utf8').replace(/^# Memory bench results\n/, '');
  O.push('## 8) Earlier tables (15 Dec epoch, `bench score`)', '', earlier.replace(/^## /gm, '### '));
  writeFileSync(join(BENCH, 'RESULTS.md'), O.join('\n').replace(/\n{3,}/g, '\n\n') + '\n');
  writeFileSync(join(STORE, 'results', 'report-cells.json'), JSON.stringify({ at: new Date().toISOString(), cells: all, newN: [...r1N, ...qN, ...eN], verdict: { R: efficiencyVerdict(qNew, eNew), N: verdictN }, t: ts }, null, 2));
  console.log(JSON.stringify({ misses: miss.map((c) => `${c.id}:${c.scope}`), noValue: noVal.length, verdict: efficiencyVerdict(qNew, eNew) }));
}
