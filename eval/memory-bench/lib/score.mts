// `bench score --vs old`: the eight criterion metrics per (side, brain, run) from the run records and labels.jsonl,
// the run-to-run band, the known-bad verdicts, and RESULTS.md (opening with the eight-row table).
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { BENCH, SCRATCH, getLabel, mean, median, pct, readJson, sha, writeJson, brainKeys, STORE } from './core.mts';
import { runRecords, unitsOf } from './grade.mts';
import { loadCases, type RunRecord } from './run.mts';

export interface BrainScore {
  c1: { perSurface: Record<string, number>; min: number | null; mean: number | null; ssTokens: Record<string, number> };
  c2: { answerable: number | null; partly: number | null; turns: number; tokPerMsg: number | null };
  c3: { neededRecall: number | null; neededTotal: number; usefulPerMsg: number | null; uselessPerMsg: number | null; usefulShare: number | null; ungraded: number; filesPerMsg: number | null; toolCalls: 0 };
  c5: { staleServed: number | null; currentServed: number | null; turns: number; byLabel: Record<string, { stale: number | null; n: number }> };
  c6: { indexPairs: number | null; perContext: number | null } | null;
  c7: { conflictShare: number | null; livePlacesMedian: number | null };
  c8: { lineage: number | null; turns: number };
  hookP50ms: number | null; recallTokPerMsg: number | null;
}

const ztGold = (brain: string): Record<string, string[]> => readJson<any>(join(STORE, 'cases', 'zero-tool.json'), { brains: {} }).brains?.[brain]?.gold ?? {};
const isNeeded = (caseId: string, f: string) => getLabel('file-grade', caseId, `seed:${f}`)?.label === 2;

/** Pooled needed set per real case: every file any side delivered or the earlier measurement graded, labelled 2. */
function neededSets(): Map<string, Set<string>> {
  const m = new Map<string, Set<string>>();
  for (const l of readFileSync(join(STORE, 'labels.jsonl'), 'utf8').split('\n')) {
    if (!l.trim()) continue;
    const r = JSON.parse(l);
    if (r.kind !== 'file-grade' || r.label !== 2) continue;
    if (!m.has(r.q)) m.set(r.q, new Set());
    m.get(r.q)!.add(r.unit);
  }
  return m;
}

function livePlaces(brain: string, snapshotId: string): number | null {
  const h = readJson<any>(join(STORE, 'cache', `history-${brain}.json`), { chains: [] });
  const chains = new Map<string, any>(h.chains.map((c: any) => [c.id, c]));
  const ctx = join(SCRATCH, 'snapshots', snapshotId, 'proj', '_dream_context');
  if (!existsSync(ctx)) return null;
  const files: string[] = [];
  const walk = (d: string) => { for (const x of readdirSync(d, { withFileTypes: true })) { const p = join(d, x.name); if (x.isDirectory()) walk(p); else if (/\.(md|json)$/.test(x.name)) files.push(p); } };
  for (const sub of ['core', 'knowledge', 'state', 'theses', 'people']) if (existsSync(join(ctx, sub))) walk(join(ctx, sub));
  const texts = files.map((f) => readFileSync(f, 'utf8').toLowerCase().replace(/\s+/g, ' '));
  const counts: number[] = [];
  for (const c of loadCases('negative', brain)) {
    const ch = chains.get(c.source?.chain); if (!ch) continue;
    const line = ch.changes[ch.changes.length - 1].new.toLowerCase().replace(/\s+/g, ' ').replace(/^[-*>#|\s]+/, '');
    const frag = line.slice(0, 70);
    if (frag.length < 20) continue;
    counts.push(texts.filter((t) => t.includes(frag)).length);
  }
  return median(counts);
}

const casesFor = (set: string, brain: string): any[] => brain === 'pooled' ? brainKeys().flatMap((k) => loadCases(set, k)) : loadCases(set, brain);

/** Pooled = both brains' turns together (the plan's rule for cells with < 20 labelled items); C1 = the worse brain. */
export function scoreRun(r: RunRecord, brain: string): BrainScore | null {
  let b = r.brains.find((x) => x.brain === brain) as any;
  if (brain === 'pooled') {
    if (!r.brains.length) return null;
    b = { brain: 'pooled', snapshot: r.brains[0].snapshot, sessionStart: [], zeroTool: {}, turns: r.brains.flatMap((x) => x.turns) };
  }
  if (!b) return null;
  const arm = r.arm;
  // C1
  const perSurface: Record<string, number> = {};
  for (const [s, ans] of Object.entries(b.zeroTool ?? {})) {
    let sum = 0;
    const gold = ztGold(brain);
    // Each question: the mean, over the Haiku samples, of the share of its gold points stated.
    for (const [qid, aa] of Object.entries(ans)) {
      const total = (gold[qid] ?? []).length; if (!total) continue;
      const xs = ([] as unknown[]).concat(aa).map((a) => getLabel('zt-points', `${brain}:${qid}`, sha(String(a)))?.label as number[] | undefined).filter(Boolean) as number[][];
      if (xs.length) sum += xs.reduce((s2, pts) => s2 + new Set(pts.filter((i) => i >= 0 && i < total)).size / total, 0) / xs.length;
    }
    sum = Math.round(sum * 100) / 100;
    perSurface[s] = sum;
  }
  const ssTokens = Object.fromEntries(b.sessionStart.map((s) => [s.surface, s.tokens]));
  const vals = Object.values(perSurface);
  // C2, C3
  const realCases = new Map(casesFor('real', brain).map((c: any) => [c.id, c]));
  const real = b.turns.filter((t) => t.set === 'real');
  let ansYes = 0; let ansPartly = 0; let ansN = 0; let tok = 0; let recallTok = 0;
  const needed = neededSets();
  let hit = 0; let need = 0; let useful = 0; let useless = 0; let ungraded = 0; let fileN = 0;
  for (const t of real) {
    const c = realCases.get(t.case); if (!c) continue;
    tok += t.parsed?.tokens ?? 0; recallTok += Math.round((t.parsed?.recallChars ?? 0) / 4);
    const units = unitsOf(t.textHash, arm === 'titles-only' ? 'titles-only' : null);
    if (c.needsMemory) {
      ansN++;
      const ls = units.map((u) => getLabel('answerable', c.id, u.hash)?.label);
      if (ls.includes('yes')) ansYes++; else if (ls.includes('partly')) ansPartly++;
    }
    const files: string[] = t.parsed?.files ?? [];
    fileN += files.length;
    const N = needed.get(c.id) ?? new Set();
    need += N.size; hit += files.filter((f) => N.has(f)).length;
    for (const f of files) { const g = getLabel('file-grade', c.id, `seed:${f}`)?.label; if (g === undefined) ungraded++; else if (Number(g) >= 1) useful++; else useless++; }
  }
  // C5, C7
  const neg = b.turns.filter((t) => t.set === 'negative');
  let staleN = 0; let curN = 0; let conflict = 0;
  const byLabel: Record<string, { s: number; n: number }> = {};
  for (const t of neg) {
    const ls = unitsOf(t.textHash, null).map((u) => getLabel('stale', t.case, u.hash)?.label).filter(Boolean) as string[];
    const st = ls.includes('stale') || ls.includes('both');
    const cu = ls.includes('current') || ls.includes('both');
    if (st) staleN++; if (cu) curN++;
    if ((ls.includes('both')) || (ls.includes('stale') && ls.includes('current'))) conflict++;
    const key = /scope/i.test(t.parsed?.recallLabel ?? '') ? 'scoped' : 'fallback';
    byLabel[key] = byLabel[key] ?? { s: 0, n: 0 }; byLabel[key].n++; if (st) byLabel[key].s++;
  }
  // C8
  const linCases = new Map(casesFor('lineage', brain).map((c: any) => [c.id, c]));
  const lin = b.turns.filter((t) => t.set === 'lineage');
  const linScores: number[] = []; let linCurrent = 0;
  for (const t of lin) {
    const c = linCases.get(t.case); if (!c) continue;
    const got = new Set<number>();
    for (const u of unitsOf(t.textHash, null)) for (const i of (getLabel('lineage', c.id, u.hash)?.label as number[] | undefined) ?? []) got.add(i);
    // The lineage score counts the dropped-attempt links only (gold items 1..n): the current value (item 0) is what
    // every normal turn serves anyway, and is reported apart (currentShare).
    const links = c.gold.length - 1;
    if (links > 0) linScores.push([...got].filter((i) => i >= 1).length / links);
    if (got.has(0)) linCurrent++;
  }
  const ms = b.turns.map((t) => t.ms);
  return {
    c1: { perSurface, min: vals.length ? Math.min(...vals) : null, mean: mean(vals), ssTokens },
    // answerable: a turn scores 1 when some injected unit answers its key question, 0.5 when one answers it partly.
    c2: { answerable: pct(ansYes + 0.5 * ansPartly, ansN), yes: pct(ansYes, ansN), partly: pct(ansPartly, ansN), turns: ansN, tokPerMsg: real.length ? Math.round(tok / real.length) : null } as any,
    c3: { neededRecall: pct(hit, need), neededTotal: need, usefulPerMsg: real.length ? Math.round((100 * useful) / real.length) / 100 : null, uselessPerMsg: real.length ? Math.round((100 * useless) / real.length) / 100 : null,
      usefulShare: pct(useful, useful + useless), ungraded, filesPerMsg: real.length ? Math.round((100 * fileN) / real.length) / 100 : null, toolCalls: 0 },
    c5: { staleServed: pct(staleN, neg.length), currentServed: pct(curN, neg.length), turns: neg.length, byLabel: Object.fromEntries(Object.entries(byLabel).map(([k, v]) => [k, { stale: pct(v.s, v.n), n: v.n }])) },
    c6: null,
    c7: { conflictShare: pct(conflict, neg.length), livePlacesMedian: null },
    c8: { lineage: linScores.length ? Math.round(1000 * linScores.reduce((a, x) => a + x, 0) / linScores.length) / 10 : null, turns: linScores.length, currentShare: pct(linCurrent, lin.length) } as any,
    hookP50ms: median(ms), recallTokPerMsg: real.length ? Math.round(recallTok / real.length) : null,
  };
}

/** The one number per criterion the eight-row table shows (higher is better unless `lower`). */
export const HEADLINE: Array<{ n: string; name: string; get: (s: BrainScore) => number | null; unit: string; lower?: boolean; arm: string; margin: string; caught: (bad: number, old: number) => boolean }> = [
  { n: '1', name: 'Big picture, zero tools (gold points, min over surfaces, 0-6)', get: (s) => s.c1.min, unit: '/6', arm: 'core-headings', margin: 'known-bad ≤ 2/6 and ≥ 1 under old', caught: (bad, old) => bad <= 2 && old - bad >= 1 },
  { n: '2', name: 'Key question answerable from injection', get: (s) => s.c2.answerable, unit: '%', arm: 'titles-only', margin: 'drops ≥ 15 pts', caught: (bad, old) => old - bad >= 15 },
  { n: '3', name: 'Needed-record recall', get: (s) => s.c3.neededRecall, unit: '%', arm: 'random', margin: 'drops ≥ 15 pts', caught: (bad, old) => old - bad >= 15 },
  { n: '4', name: 'Learnables retrievable by next message', get: () => null, unit: '%', arm: 'no-twin-check', margin: 'twins ≥ 30%', caught: () => false },
  { n: '5', name: 'Stale-served rate', get: (s) => s.c5.staleServed, unit: '%', lower: true, arm: 'strip-supersede', margin: 'stale ≥ 2×', caught: (bad, old) => bad >= 2 * Math.max(old, 0.5) },
  { n: '6', name: 'Duplicate pairs per delivered context', get: (s) => s.c6?.perContext ?? null, unit: '', lower: true, arm: 'plant-twins', margin: '≥ 8/10 planted found', caught: () => false },
  { n: '7', name: 'Contexts holding two values of one fact', get: (s) => s.c7.conflictShare, unit: '%', lower: true, arm: 'plant-older-copy', margin: 'conflict share rises', caught: (bad, old) => bad > old + 2 },
  { n: '8', name: 'Decision lineage items delivered', get: (s) => s.c8.lineage, unit: '%', arm: 'strip-chain', margin: 'score halves', caught: (bad, old) => bad <= old / 2 },
];

export async function scoreAll(o: { vs: string }): Promise<void> {
  const runs = runRecords();
  const out: any = { at: new Date().toISOString(), vs: o.vs, runs: {} };
  for (const r of runs) {
    out.runs[r.id] = { side: r.side, suite: r.suite, arm: r.arm, tag: r.tag, minutes: r.minutes, brains: {} };
    for (const b of r.brains) {
      const s = scoreRun(r, b.brain)!;
      s.c7.livePlacesMedian = livePlaces(b.brain, b.snapshot);
      out.runs[r.id].brains[b.brain] = s;
    }
    const p = scoreRun(r, 'pooled');
    if (p && r.brains.length > 1) {
      const per = r.brains.map((b) => out.runs[r.id].brains[b.brain].c1.min).filter((x: any) => x !== null);
      p.c1 = { perSurface: {}, min: per.length ? Math.min(...per) : null, mean: mean(r.brains.map((b) => out.runs[r.id].brains[b.brain].c1.mean).filter((x: any) => x !== null)), ssTokens: {} };
      p.c7.livePlacesMedian = median(r.brains.map((b) => out.runs[r.id].brains[b.brain].c7.livePlacesMedian).filter((x: any) => x !== null));
      out.runs[r.id].brains.pooled = p;
    }
  }
  // Criterion 6 comes from `bench dups` (results/dups.json) when present.
  const dups = readJson<any>(join(STORE, 'results', 'dups.json'), null);
  if (dups) for (const [id, rr] of Object.entries<any>(out.runs)) for (const [brain, s] of Object.entries<any>(rr.brains)) {
    const d = dups.runs?.[id]?.[brain]; if (d) s.c6 = d;
  }
  writeJson(join(STORE, 'results', 'scores.json'), out);
  if (existsSync(join(BENCH, 'lib', 'results.mts'))) { const { writeResults } = await import('./results.mts'); writeResults(out); }
}
