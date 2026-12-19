// Criterion 6: duplicate pairs in the index and per delivered context (e5 near-twin, then labelled).
//
// Index: the side's own buildCorpus over the pinned snapshot (memory-bearing types only), every pair at
//   cosine >= 0.97 (max of two views: the normalised mean of ~300-word chunk vectors, order-free, and e5 on
//   the head) is a candidate;
//   the top INDEX_CAP candidates are labelled by Sonnet (dup or not), the rest projected at that rate.
// Per context: each turn's delivered recall entries; every pair at cosine >= 0.93 inside one turn is a
//   candidate, labelled the same way. perContext = labelled duplicate pairs per turn (mean).
// Known-bad `plant-twins`: 10 reworded copies planted in a work copy; found = twin pairs that are candidates
//   AND labelled duplicates (caught at >= 8/10).
// The instrument is fixed (the `old` side's embedPassages), so every side is measured with the same ruler.
// Sonnet labels each pair once (labels.jsonl kind `dup-pair`, keyed by the two texts' hashes, order-free),
// and never sees the side. Writes results/dups.json, read by `bench score`.
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { askJson, BENCH, benchEnv, getLabel, pool, putLabel, quote, readJson, REAL_HOME, SCRATCH, sha, spent, tsxCli, writeJson, STORE } from './core.mts';
import { getSide } from './sides.mts';
import { pinnedSnapshot } from './run.mts';
import { workCopy } from './snapshot.mts';
import { doctor } from './knownbad-arms.mts';
import { runRecords, unitsOf } from './grade.mts';

const INDEX_MIN = 0.97;
const INDEX_CAP = 80;
const CONTEXT_MIN = 0.93;
const INSTRUMENT = 'old';
const EMB_CACHE = join(SCRATCH, 'emb-cache.json');
const DOC_CACHE = join(SCRATCH, 'emb-docs.json');

/** A fake HOME whose models dir mirrors the owner's downloaded model file by file (symlinks), so a stray
 *  write lands in the scratch dir, never in the real ~/.dreamcontext/models. */
export function mirrorModels(home: string): void {
  const src = join(REAL_HOME, '.dreamcontext', 'models');
  const walk = (rel: string) => {
    const s = join(src, rel); const d = join(home, '.dreamcontext', 'models', rel);
    if (lstatSync(s).isDirectory()) { mkdirSync(d, { recursive: true }); for (const f of readdirSync(s)) walk(join(rel, f)); }
    else if (!existsSync(d)) symlinkSync(s, d);
  };
  if (!existsSync(src)) throw new Error('no e5 model downloaded in the real HOME');
  walk('');
}

function driver(home: string, args: string[]): any {
  mirrorModels(home);
  const out = join(SCRATCH, 'tmp', `embed-${process.pid}-${Date.now()}.json`);
  mkdirSync(join(SCRATCH, 'tmp'), { recursive: true });
  const r = spawnSync(process.execPath, [tsxCli(), join(BENCH, 'drivers', 'embed.mts'), '--embed-tree', getSide(INSTRUMENT).tree, ...args, '--out', out],
    { env: benchEnv(home), encoding: 'utf8', maxBuffer: 64 << 20, timeout: 15 * 60_000, cwd: home });
  if (r.status !== 0) throw new Error(`embed driver failed: ${(r.stderr ?? '').slice(-800)}`);
  return JSON.parse(readFileSync(out, 'utf8'));
}

const pairHash = (a: string, b: string) => { const [x, y] = [sha(a), sha(b)].sort(); return sha(x + y); };
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) + '…' : s);

/** Sonnet labels pairs it has not labelled yet. */
async function labelPairs(pairs: Array<{ a: string; b: string }>): Promise<void> {
  const todo = new Map<string, { a: string; b: string }>();
  for (const p of pairs) { const h = pairHash(p.a, p.b); if (!getLabel('dup-pair', 'pair', h) && !todo.has(h)) todo.set(h, p); }
  const items = [...todo.entries()];
  const batches: Array<typeof items> = [];
  for (let i = 0; i < items.length; i += 10) batches.push(items.slice(i, i + 10));
  await pool(batches, 4, async (batch) => {
    const prompt = `You audit a software project's memory store for duplicates. For each numbered PAIR, decide whether A and B are DUPLICATES: they state the same facts, decision or content, so one could be deleted or merged into the other without losing anything that matters. Two memories about the same topic that each carry their own facts (sibling tasks, a feature and its sub-feature, two different decisions on one subject) are NOT duplicates. A reworded or reordered copy IS a duplicate.

${batch.map(([, p], i) => `PAIR ${i}\nA:\n${quote(clip(p.a, 1400))}\nB:\n${quote(clip(p.b, 1400))}`).join('\n\n')}

Answer with JSON only: [{"i": 0, "dup": true|false}, ...] covering every pair.`;
    const ans = await askJson('sonnet', prompt, 'grade:dup-pair');
    for (const x of Array.isArray(ans) ? ans : []) {
      const e = batch[x?.i]; if (!e) continue;
      putLabel({ q: 'pair', unit: `${sha(e[1].a, 8)}|${sha(e[1].b, 8)}`, hash: e[0], kind: 'dup-pair', label: x.dup === true, by: 'sonnet' });
    }
  });
}
const isDup = (a: string, b: string): boolean | null => { const l = getLabel('dup-pair', 'pair', pairHash(a, b)); return l ? l.label === true : null; };

async function indexOf(sideName: string, brain: string, arm: string | null) {
  const w = workCopy(pinnedSnapshot(brain), `dups-${sideName}-${arm ?? 'plain'}-${brain}`);
  const planted = arm ? doctor(arm, w.ctx, brain) : {};
  const r = driver(w.home, ['--corpus-tree', getSide(sideName).tree, '--ctx', w.ctx, '--min', String(INDEX_MIN), '--cache', DOC_CACHE]);
  if (r.fresh && Object.keys(r.fresh).length) writeJson(DOC_CACHE, { ...readJson(DOC_CACHE, {}), ...r.fresh });
  const docs: any[] = r.docs;
  const twinPairs = arm === 'plant-twins'
    ? r.pairs.filter((p: any) => { const A = docs[p.a].relPath, B = docs[p.b].relPath; const t = A.includes('/twin-') ? A : B.includes('/twin-') ? B : null; const o = t === A ? B : A; return t && o === t.replace('/twin-', '/'); })
    : [];
  const cand = [...r.pairs.slice(0, INDEX_CAP), ...twinPairs.filter((p: any) => !r.pairs.slice(0, INDEX_CAP).includes(p))];
  return { docs, total: r.total, candidates: r.pairs.length, cand, twinPairs, planted };
}

export async function dups(o: { brains: string[]; sides?: string[]; skipContext?: boolean }): Promise<void> {
  const t0 = Date.now(); const usd0 = spent();
  const out: any = readJson(join(STORE, 'results', 'dups.json'), {});
  out.at = new Date().toISOString(); out.instrument = { side: INSTRUMENT, model: 'Xenova/multilingual-e5-small', indexMin: INDEX_MIN, indexCap: INDEX_CAP, contextMin: CONTEXT_MIN };
  out.index ??= {}; out.plantTwins ??= {}; out.runs ??= {};
  const runs = runRecords();
  const sideNames = o.sides ?? [...new Set(runs.map((r) => r.side))];

  // Index, per side and brain, plus the plant-twins arm on the instrument side.
  for (const brain of o.brains) {
    for (const s of sideNames) {
      const ix = await indexOf(s, brain, null);
      await labelPairs(ix.cand.map((p: any) => ({ a: ix.docs[p.a].excerpt, b: ix.docs[p.b].excerpt })));
      const labelled = ix.cand.map((p: any) => ({ a: ix.docs[p.a].relPath, b: ix.docs[p.b].relPath, cos: p.cos, dup: isDup(ix.docs[p.a].excerpt, ix.docs[p.b].excerpt) }));
      const dupN = labelled.filter((x: any) => x.dup).length;
      // Unlabelled candidates beyond the cap are projected at the labelled duplicate rate.
      const projected = ix.candidates > ix.cand.length && ix.cand.length ? Math.round(dupN * ix.candidates / ix.cand.length) : dupN;
      (out.index[s] ??= {})[brain] = { memoryDocs: ix.docs.length, corpusDocs: ix.total, candidates: ix.candidates, labelled: ix.cand.length, dupPairs: dupN, dupPairsProjected: projected,
        per100: ix.docs.length ? Math.round(1000 * projected / ix.docs.length) / 10 : null, pairs: labelled.filter((x: any) => x.dup).slice(0, 25) };
      console.log(`dups index ${s}/${brain}: ${ix.docs.length} memory docs, ${ix.candidates} candidates >= ${INDEX_MIN}, ${dupN}/${ix.cand.length} labelled dup`);
    }
    const kb = await indexOf(INSTRUMENT, brain, 'plant-twins');
    await labelPairs(kb.cand.map((p: any) => ({ a: kb.docs[p.a].excerpt, b: kb.docs[p.b].excerpt })));
    const found = kb.twinPairs.filter((p: any) => isDup(kb.docs[p.a].excerpt, kb.docs[p.b].excerpt) === true).length;
    out.plantTwins[brain] = { planted: kb.planted.twins ?? 0, candidates: kb.twinPairs.length, found, caught: found >= 8 };
    console.log(`dups plant-twins ${brain}: planted ${kb.planted.twins}, candidates ${kb.twinPairs.length}, found ${found}`);
  }

  // Per delivered context: every run's turns.
  if (!o.skipContext) {
    const cache: Record<string, string> = readJson(EMB_CACHE, {});
    const units = new Map<string, string>();
    for (const r of runs) for (const b of r.brains) for (const t of b.turns) if (t.textHash) for (const u of unitsOf(t.textHash, r.arm)) if (u.kind === 'recall' && !cache[u.hash]) units.set(u.hash, u.text);
    if (units.size) {
      const inFile = join(SCRATCH, 'tmp', `units-${process.pid}.json`); mkdirSync(join(SCRATCH, 'tmp'), { recursive: true });
      writeFileSync(inFile, JSON.stringify({ items: [...units].map(([id, text]) => ({ id, text })) }));
      const home = join(SCRATCH, 'emb-home'); mkdirSync(home, { recursive: true });
      Object.assign(cache, driver(home, ['--in', inFile]).vectors);
      writeJson(EMB_CACHE, cache);
    }
    const vec = (h: string) => { const b = Buffer.from(cache[h] ?? '', 'base64'); return new Float32Array(b.buffer, b.byteOffset, b.byteLength / 4); };
    const dot = (a: Float32Array, b: Float32Array) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
    const perTurn: Array<{ run: string; brain: string; pairs: Array<{ a: string; b: string }> }> = [];
    for (const r of runs) for (const b of r.brains) for (const t of b.turns) {
      const us = t.textHash ? unitsOf(t.textHash, r.arm).filter((u) => u.kind === 'recall' && cache[u.hash]) : [];
      const pairs: Array<{ a: string; b: string }> = [];
      for (let i = 0; i < us.length; i++) for (let j = i + 1; j < us.length; j++) if (us[i].path !== us[j].path && dot(vec(us[i].hash), vec(us[j].hash)) >= CONTEXT_MIN) pairs.push({ a: us[i].text, b: us[j].text });
      perTurn.push({ run: r.id, brain: b.brain, pairs });
    }
    await labelPairs(perTurn.flatMap((x) => x.pairs));
    const agg = (rows: typeof perTurn) => {
      const n = rows.map((x) => x.pairs.filter((p) => isDup(p.a, p.b) === true).length);
      return { turns: rows.length, candidates: rows.reduce((s, x) => s + x.pairs.length, 0), dupPairs: n.reduce((a, b) => a + b, 0),
        perContext: rows.length ? Math.round(1000 * n.reduce((a, b) => a + b, 0) / rows.length) / 1000 : null,
        contextsWithDup: rows.length ? Math.round(1000 * n.filter((x) => x > 0).length / rows.length) / 10 : null };
    };
    for (const r of runs) {
      const rows = perTurn.filter((x) => x.run === r.id);
      const ix = (brain: string) => out.index[r.side]?.[brain];
      out.runs[r.id] = Object.fromEntries([
        ...r.brains.map((b) => [b.brain, { ...agg(rows.filter((x) => x.brain === b.brain)), index: ix(b.brain)?.dupPairsProjected ?? null, indexPer100: ix(b.brain)?.per100 ?? null }]),
        ['pooled', { ...agg(rows), index: r.brains.reduce((s, b) => s + (ix(b.brain)?.dupPairsProjected ?? 0), 0) }],
      ]);
    }
  }
  out.cost = { usd: Math.round((spent() - usd0) * 100) / 100, minutes: Math.round((Date.now() - t0) / 600) / 100 };
  writeJson(join(STORE, 'results', 'dups.json'), out);
  console.log(`dups done: $${out.cost.usd}, ${out.cost.minutes} min`);
}
