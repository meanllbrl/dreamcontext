// Where it is lost (plan hafiza-olcum-araclarla D11, C5): per audited in-brain case with evidence file f, on one
// injection run (the Super's turns):
//   S0 audited evidence  ·  S1 f within the keyword channel's reach (rank < LIST_MAIN in a full-depth rerun of the
//   side's own bm25Search on the same corpus and search, served by the route server's bench-only /bench/rank)  ·
//   S2 f among the logged shortlist keys (what the judge reads)  ·  S3 f among the delivered paths  ·  S4 the
//   delivered text states the answer (the row-2 / lineage / stale label). Plus "already in session start".
// `bench funnel --run <run id>` writes results/funnel-<run>.json and prints each stage as a share of S0.
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { SCRATCH, STORE, getLabel, readJson, writeJson } from './core.mts';
import { getSide } from './sides.mts';
import { loadCases, loadText, startRoute, type RunRecord } from './run.mts';
import { unitsOf } from './grade.mts';
import { fold } from '../mine/audit.mts';
import type { SnapshotInfo } from './snapshot.mts';

const words = (s: string) => new Set(fold(s).split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 4));
export function overlap(a: string, b: string): number { const A = words(a); const B = words(b); if (!A.size || !B.size) return 0; let i = 0; for (const x of A) if (B.has(x)) i++; return i / Math.min(A.size, B.size); }

/** The shortlist log line of one case: the one whose search shares the most words with the case's message. */
export function matchShortlist(lines: Array<{ q: string; keys: string[] }>, message: string): { q: string; keys: string[] } | null {
  let best: { q: string; keys: string[] } | null = null; let bs = 0;
  for (const l of lines) { const s = overlap(l.q, message); if (s > bs) { bs = s; best = l; } }
  return bs >= 0.5 ? best : null;
}

export interface FunnelRow { case: string; set: string; brain: string; evidence: string; s1rank: number | null; s1: boolean; s2: boolean; s3: boolean; s4: boolean; inSessionStart: boolean; matched: boolean }

export function summarize(rows: FunnelRow[]): Record<string, { n: number; s1: number | null; s2: number | null; s3: number | null; s4: number | null; ss: number | null }> {
  const out: Record<string, any> = {};
  for (const set of ['key', 'lineage', 'stale']) {
    const r = rows.filter((x) => x.set === set); const n = r.length;
    const p = (f: (x: FunnelRow) => boolean) => (n ? Math.round((1000 * r.filter(f).length) / n) / 10 : null);
    out[set] = { n, s1: p((x) => x.s1), s2: p((x) => x.s2), s3: p((x) => x.s3), s4: p((x) => x.s4), ss: p((x) => x.inSessionStart) };
  }
  return out;
}

export async function runFunnel(o: { run: string }): Promise<any> {
  const r = readJson<RunRecord | null>(join(STORE, 'runs', `${o.run}.json`), null);
  if (!r) throw new Error(`no run ${o.run}`);
  const aud = readJson<Record<string, any>>(join(STORE, 'cases', 'audit.json'), {});
  const side = getSide(r.side);
  const rows: FunnelRow[] = [];
  for (const b of r.brains) {
    const snap = readJson<SnapshotInfo>(join(SCRATCH, 'snapshots', b.snapshot, 'snapshot.json'), null as any);
    const logf = join(SCRATCH, 'work', `${r.id}-${b.brain}`, 'shortlists.jsonl');
    const lines = existsSync(logf) ? readFileSync(logf, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean) : [];
    const ssText = (b.sessionStart ?? []).filter((s) => s.surface === 'super').map((s) => loadText(s.textHash)).join('\n');
    // The route server writes its corpus cache beside the brain: never into the pinned snapshot, so a clone.
    const wdir = join(SCRATCH, 'work', `funnel-${r.id}-${b.brain}`);
    rmSync(wdir, { recursive: true, force: true }); mkdirSync(wdir, { recursive: true });
    for (const [from, to] of [[snap.proj, 'proj'], [snap.home, 'home']]) if (spawnSync('cp', ['-c', '-R', from, join(wdir, to)]).status !== 0) cpSync(from, join(wdir, to), { recursive: true });
    const route = await startRoute(side, join(wdir, 'proj', '_dream_context'), join(wdir, 'home'), null);
    try {
      const srcOf: Record<string, string> = { real: 'key', lineage: 'lineage', negative: 'stale' };
      for (const [src, set] of Object.entries(srcOf)) {
        const cases = new Map(loadCases(src, b.brain).map((c: any) => [c.id, c]));
        for (const t of b.turns.filter((x) => x.set === src && x.kind === 'super')) {
          const a = aud[t.case]; const c = cases.get(t.case);
          if (!a?.ok || !a.inBrain || !a.evidence?.path || !c) continue;
          const f = a.evidence.path;
          const message = String(c.prompt ?? c.question ?? c.words ?? '');
          const sl = matchShortlist(lines, message);
          let rank: number | null = null; let keyOf: string | null = null; let listMain = 25;
          if (sl) {
            const res = await (await fetch(`http://127.0.0.1:${route.port}/bench/rank`, { method: 'POST', body: JSON.stringify({ search: sl.q }) })).json() as any;
            listMain = res.listMain ?? 25;
            const i = (res.ranked ?? []).findIndex((x: any) => x.rel === f);
            rank = i >= 0 ? i : null;
            keyOf = Object.entries<string>(res.keyRel ?? {}).find(([, rel]) => rel === f)?.[0] ?? null;
          }
          const units = unitsOf(t.textHash, null);
          let s4 = false;
          if (set === 'key') s4 = units.some((u) => getLabel('answerable', t.case, u.hash)?.label === 'yes');
          if (set === 'lineage') s4 = units.some((u) => ((getLabel('lineage', t.case, u.hash)?.label as number[] | undefined) ?? []).some((i) => i >= 1));
          if (set === 'stale') s4 = units.some((u) => ['current', 'both'].includes(String(getLabel('stale', t.case, u.hash)?.label)));
          rows.push({ case: t.case, set, brain: b.brain, evidence: f, s1rank: rank, s1: rank !== null && rank < listMain, s2: !!(keyOf && sl?.keys.includes(keyOf)), s3: (t.parsed?.files ?? []).includes(f), s4, inSessionStart: ssText.includes(f), matched: !!sl });
        }
      }
    } finally { await route.stop(); }
  }
  const out = { run: r.id, side: r.side, at: new Date().toISOString(), summary: summarize(rows), unmatched: rows.filter((x) => !x.matched).length, rows };
  writeJson(join(STORE, 'results', `funnel-${r.id}.json`), out);
  console.log(JSON.stringify({ run: r.id, ...out.summary, unmatched: out.unmatched }));
  return out;
}
