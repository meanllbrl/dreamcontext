// `bench knownbad [--side old]`: every criterion's known-bad arm on both brains, each run only on the rows it
// breaks (a doctored snapshot or a wrapped function, never a product flag). `titles-only` needs no new run: it is
// the same side's turns with the injected text cut to titles (parse.mts titlesOnly), graded as their own texts.
// `plant-twins` (criterion 6) and `no-twin-check` (criterion 4) are run by `bench dups` and the new-only runner.
import { join } from 'node:path';
import { BENCH, readJson, writeJson, STORE } from './core.mts';
import { runSuite, type RunRecord } from './run.mts';

export const ARM_PLAN: Array<{ arm: string; criterion: string; sets: string[]; surfaces: string[] }> = [
  { arm: 'core-headings', criterion: '1', sets: [], surfaces: ['super', 'child', 'member', 'codex'] },
  { arm: 'random', criterion: '3', sets: ['real'], surfaces: [] },
  { arm: 'strip-supersede', criterion: '5', sets: ['negative'], surfaces: [] },
  { arm: 'plant-older-copy', criterion: '7', sets: ['negative'], surfaces: [] },
  { arm: 'strip-chain', criterion: '8', sets: ['lineage'], surfaces: [] },
];

export async function runKnownBad(o: { side: string; brains: string[]; only: string | null }): Promise<void> {
  // titles-only: derived from every plain quick run of the side.
  const { readdirSync } = await import('node:fs');
  for (const f of readdirSync(join(STORE, 'runs')).filter((x) => x.startsWith(`${o.side}-quick-plain-`))) {
    const r = readJson<RunRecord>(join(STORE, 'runs', f), null as any);
    if (!r || (o.only && !o.only.split(',').includes('titles-only'))) continue;
    const d: RunRecord = { ...r, id: r.id.replace('-plain-', '-titles-only-'), arm: 'titles-only',
      brains: r.brains.map((b) => ({ ...b, sessionStart: [], zeroTool: {}, turns: b.turns.filter((t) => t.set === 'real') })) };
    writeJson(join(STORE, 'runs', `${d.id}.json`), d);
    console.log(`derived ${d.id}`);
  }
  const plan = ARM_PLAN.filter((a) => !o.only || o.only.split(',').includes(a.arm));
  // Two arms at a time: each already runs both brains side by side.
  for (let i = 0; i < plan.length; i += 2) {
    await Promise.all(plan.slice(i, i + 2).map((a) => runSuite({ side: o.side, suite: 'quick', brains: o.brains, arm: a.arm, tag: 'kb1', only: null, sets: a.sets, surfaces: a.surfaces })));
  }
}
