// `bench knownbad [--side old]`: every criterion's known-bad arm on both brains, each run only on the rows it
// breaks (a doctored snapshot or a wrapped function, never a product flag). `titles-only` needs no new run: it is
// the same side's turns with the injected text cut to titles (parse.mts titlesOnly), graded as their own texts.
// `plant-twins` (criterion 6) and `no-twin-check` (criterion 4) are run by `bench dups` and the new-only runner.
import { join } from 'node:path';
import { BENCH, readJson, writeJson, STORE } from './core.mts';
import { runSuite, type RunRecord } from './run.mts';

export const ARM_PLAN: Array<{ arm: string; criterion: string; sets: string[]; surfaces: string[] }> = [
  { arm: 'core-blank', criterion: '1', sets: [], surfaces: ['super', 'child', 'member', 'codex'] },
  { arm: 'random', criterion: '3', sets: ['real'], surfaces: [] },
  { arm: 'strip-supersede', criterion: '5', sets: ['negative'], surfaces: [] },
  { arm: 'plant-older-copy', criterion: '7', sets: ['negative'], surfaces: [] },
  { arm: 'strip-chain', criterion: '8', sets: ['lineage'], surfaces: [] },
];

export async function runKnownBad(o: { side: string; brains: string[]; only: string | null; suite?: 'quick' | 'full' }): Promise<void> {
  const suite = o.suite ?? 'quick';
  // titles-only: derived from every plain run of the side in this suite.
  const { readdirSync } = await import('node:fs');
  for (const f of readdirSync(join(STORE, 'runs')).filter((x) => x.startsWith(`${o.side}-${suite}-plain-`))) {
    const r = readJson<RunRecord>(join(STORE, 'runs', f), null as any);
    if (!r || (o.only && !o.only.split(',').includes('titles-only'))) continue;
    const d: RunRecord = { ...r, id: r.id.replace('-plain-', '-titles-only-'), arm: 'titles-only',
      brains: r.brains.map((b) => ({ ...b, sessionStart: [], zeroTool: {}, turns: b.turns.filter((t) => t.set === 'real') })) };
    writeJson(join(STORE, 'runs', `${d.id}.json`), d);
    console.log(`derived ${d.id}`);
  }
  // Criterion 1's arm reads the session start only (quick); the others run on the suite asked, like the rows they test.
  const plan = ARM_PLAN.filter((a) => (!o.only || o.only.split(',').includes(a.arm)) && (suite === 'quick' || a.sets.length));
  // Quick: two arms at a time (each runs both brains side by side). Full: one at a time, never two full runs at once.
  const step = suite === 'full' ? 1 : 2;
  for (let i = 0; i < plan.length; i += step) {
    await Promise.all(plan.slice(i, i + step).map((a) => runSuite({ side: o.side, suite, brains: o.brains, arm: a.arm, tag: 'kb1', only: null, sets: a.sets, surfaces: suite === 'full' ? [] : a.surfaces })));
  }
}
