// Agent recall measurement: today's `memory recall` (BM25, hybrid local e5, hybrid cloud-index) against the
// per-message pipeline (BM25 + dense candidate union, e5 passage, one Haiku judge) applied to the AGENT's
// own query, with the turn prompt and with the search prompt.
//
// Gold: real agent `dreamcontext memory recall "<q>"` calls mined from Claude Code transcripts, and the brain
// files the agent opened right after (until the owner's next message or 15 tool calls), one case per query
// text, split train/sealed by sha1(query)[0] < 128. Bias: the agent opened what TODAY's recall showed it,
// so the gold leans toward today's ranking.
//
//   npx tsx scripts/memory-eval/agent-recall.ts run --gold <gold.jsonl> --split train|sealed --arms a,b,... [--out dir] [--cap 7]
//   npx tsx scripts/memory-eval/agent-recall.ts score --out dir --split train|sealed
//
// Arms: bm25, hybrid-local, hybrid-cloud, judge-turn-local, judge-search-local, judge-search-cloud.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { bm25Search, docKey, type CorpusDoc, type CorpusType } from '../../src/lib/recall.js';
import { buildCorpusCached } from '../../src/lib/recall-corpus-cache.js';
import { aliasGroups, loadProjectVocabulary } from '../../src/lib/taxonomy.js';
import { hybridVaultSearch } from '../../src/cli/commands/memory.js';
import { judgedRecall, judgeShortlist } from '../../src/lib/recall-judged.js';
import { JUDGE_TIMEOUT_MS, callDir } from '../../src/lib/recall-judge.js';
import { whenLinesLookup } from '../../src/lib/when-lines.js';

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const ROOT = process.env.BRAIN_ROOT ?? join(process.env.HOME!, 'projects', 'dreamcontext-brain', '_dream_context');

const readJsonl = (p: string): Any[] => existsSync(p) ? readFileSync(p, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];

async function mapLimit<T>(xs: T[], n: number, f: (x: T) => Promise<void>): Promise<void> {
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < xs.length) await f(xs[i++]!); }));
}

/** A hit matches a gold file by path, or a task hit covers a gold file in that task's assets folder. */
function matches(hitRel: string, gold: string): boolean {
  if (hitRel === gold) return true;
  const m = /^state\/([^/]+)\.md$/.exec(hitRel);
  return !!m && gold.startsWith(`state/assets/${m[1]}/`);
}

function typesOf(t: string | null): CorpusType[] | undefined {
  if (!t) return undefined;
  const xs = t.split(',').map((s) => s.trim()).filter((s) => s && s !== 'media') as CorpusType[];
  return xs.length ? xs : undefined;
}

async function main(): Promise<void> {
  const [cmd, ...argv] = process.argv.slice(2);
  const arg = (k: string, d: string): string => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1]! : d; };
  const out = arg('--out', join(process.env.TMPDIR ?? '/tmp', 'hafiza-ajan-recall', 'runs'));
  const split = arg('--split', 'train');
  mkdirSync(out, { recursive: true, mode: 0o700 });

  if (cmd === 'run') {
    const gold = readJsonl(arg('--gold', '')).filter((g) => g.split === split);
    const arms = arg('--arms', 'bm25,hybrid-local,hybrid-cloud').split(',');
    const cap = Number(arg('--cap', '7'));
    const ledger = join(out, 'spend.jsonl');
    let spent = readJsonl(ledger).reduce((s, l) => s + l.usd, 0);
    const vaults = new Map<string, Any>();
    const vaultOf = (root: string): Any => {
      let v = vaults.get(root);
      if (!v) {
        const full = buildCorpusCached(root);
        v = { full, corpusKeys: new Map(full.map((d) => [d.relPath, d])), vocab: aliasGroups(loadProjectVocabulary(root)), when: whenLinesLookup(root) };
        vaults.set(root, v);
      }
      return v;
    };
    for (const arm of arms) {
      const file = join(out, `${split}.${arm}.jsonl`);
      const done = new Set(readJsonl(file).map((l) => `${l.vault}|${l.q}`));
      const todo = gold.filter((g) => !done.has(`${g.vault ?? "dreamcontext"}|${g.q}`));
      const judge = arm.startsWith('judge-');
      console.log(`[${arm}] ${todo.length} queries (${done.size} stored), spent so far $${spent.toFixed(3)}`);
      await mapLimit(todo, judge ? Number(arg('--parallel', '2')) : 1, async (g) => {
        if (spent >= cap) return;
        const R: string = g.root ?? ROOT;
        const { full, corpusKeys, vocab, when } = vaultOf(R);
        const types = typesOf(g.types);
        const corpus: CorpusDoc[] = types ? full.filter((d) => types.includes(d.type)) : full;
        const t0 = Date.now();
        let ranked: string[] = [];
        const extra: Record<string, unknown> = {};
        if (arm === 'bm25') {
          ranked = bm25Search(g.q, corpus, 10, { collapseFamilies: true, aliasGroups: vocab }).map((h) => h.doc.relPath);
        } else if (arm === 'hybrid-local' || arm === 'hybrid-cloud') {
          const r = await hybridVaultSearch(R, g.q, 10, types, undefined, arm === 'hybrid-local' ? 'local' : 'cloud-index');
          ranked = r.hits.map((h) => h.doc.relPath);
          extra.timing = r.timing;
        } else if (judge) {
          const tier = arm.endsWith('-cloud') ? 'cloud-index' : 'local';
          const exclude = types ? (d: CorpusDoc): boolean => !types.includes(d.type) : undefined;
          const sl = await judgeShortlist(g.q, null, full, R, { tier, withPatterns: true, ...(exclude ? { exclude } : {}) });
          const r = await judgedRecall(g.q, null, full, R, {
            tier, withPatterns: true, shortlist: sl, forceJudge: true, deliverMin: 0.5,
            search: arm.startsWith('judge-search'), whenLines: when,
            deadlineAt: Date.now() + JUDGE_TIMEOUT_MS, judge: { cwd: callDir('dreamcontext-eval-judge-calls') },
          });
          spent += r.usd;
          appendFileSync(ledger, JSON.stringify({ arm, q: g.q, usd: r.usd }) + '\n');
          const byKey = new Map(sl.docs);
          ranked = r.hits.map((h) => h.doc.relPath);
          extra.levels = r.hits.map((h) => h.level);
          extra.outcome = r.outcome;
          extra.usd = r.usd;
          extra.searchMs = r.searchMs;
          extra.judgeMs = r.judgeMs;
          extra.channel = r.channel;
          extra.shortlist = sl.keys.map((k) => byKey.get(k)?.relPath).filter(Boolean);
        }
        const ms = Date.now() - t0;
        const goldIn = (g.gold as string[]).filter((p) => corpusKeys.has(p) || /^state\/assets\//.test(p));
        appendFileSync(file, JSON.stringify({ vault: g.vault ?? "dreamcontext", q: g.q, gold: goldIn, ranked, ms, ...extra }) + '\n');
      });
    }
    console.log(`spent $${spent.toFixed(3)}`);
    return;
  }

  if (cmd === 'score') {
    const arms = arg('--arms', 'bm25,hybrid-local,hybrid-cloud,judge-turn-local,judge-search-local,judge-search-cloud').split(',');
    const rows: Any[] = [];
    // A judge arm is scored twice: as the judge answered, and as the product answers, where a judge
    // that did not pick (failed, timed out, or picked nothing at level 1+) prints the ranked list of
    // the same tier (`memory recall --judge` falls back to the plain search).
    const scored: Array<{ arm: string; rs: Any[]; fallbacks?: number }> = [];
    for (const arm of arms) {
      const rs = readJsonl(join(out, `${split}.${arm}.jsonl`)).filter((r) => r.gold.length > 0);
      if (!rs.length) continue;
      scored.push({ arm, rs });
      if (!arm.startsWith('judge')) continue;
      const plain = new Map(readJsonl(join(out, `${split}.hybrid-${arm.endsWith('-cloud') ? 'cloud' : 'local'}.jsonl`)).map((r) => [r.q, r]));
      const noPick = (r: Any): boolean => r.outcome !== 'picked' || !(r.levels ?? []).some((l: number) => l >= 1);
      const eff = rs.map((r) => (noPick(r) && plain.has(r.q) ? { ...plain.get(r.q), ms: r.ms + plain.get(r.q).ms, usd: r.usd } : r));
      scored.push({ arm: `${arm} (product)`, rs: eff, fallbacks: rs.filter(noPick).length });
    }
    for (const { arm, rs, fallbacks } of scored) {
      const pct = (a: number, b: number): string => b ? `${(100 * a / b).toFixed(1)}%` : '-';
      const hit = (list: string[], gold: string[]): number => list.filter((p) => gold.some((g) => matches(p, g))).length;
      const found = (k: number, lvl?: number) => rs.filter((r) => hit(sel(r, k, lvl), r.gold) > 0).length;
      const sel = (r: Any, k: number, lvl?: number): string[] => {
        const list: string[] = r.ranked;
        if (lvl === undefined || !r.levels) return list.slice(0, k);
        return list.filter((_, i) => r.levels[i] >= lvl).slice(0, k);
      };
      const prec = (k: number, lvl?: number) => {
        let h = 0; let n = 0;
        for (const r of rs) { const l = sel(r, k, lvl); n += l.length; h += hit(l, r.gold); }
        return { h, n };
      };
      const ms = rs.map((r) => r.ms).sort((a, b) => a - b);
      const q = (p: number) => ms[Math.min(ms.length - 1, Math.floor(p * ms.length))];
      const usd = rs.reduce((s, r) => s + (r.usd ?? 0), 0);
      const p5 = prec(5); const p1 = prec(5, 1); const pAll = prec(99, 1);
      const sl = rs.some((r) => r.shortlist) ? rs.filter((r) => hit(r.shortlist ?? [], r.gold) > 0).length : null;
      const avgN = (lvl?: number) => (rs.reduce((s, r) => s + sel(r, 99, lvl).length, 0) / rs.length).toFixed(1);
      rows.push({
        arm, n: rs.length, ...(fallbacks !== undefined ? { fallbacks } : {}),
        'found@1': pct(found(1), rs.length), 'found@5': pct(found(5), rs.length),
        'prec@5': pct(p5.h, p5.n),
        ...(rs.some((r) => r.levels) ? { 'found(>=1)': pct(found(99, 1), rs.length), 'prec(>=1)': pct(pAll.h, pAll.n), 'shown(>=1)': avgN(1), 'shown(all)': avgN() } : {}),
        ...(sl !== null ? { 'in shortlist': pct(sl, rs.length) } : {}),
        'p50 ms': q(0.5), 'p90 ms': q(0.9), usd: usd.toFixed(3), 'usd/q': (usd / rs.length).toFixed(4),
      });
      void p1;
    }
    console.table(rows);
    return;
  }
  throw new Error('run | score');
}

main().catch((e) => { console.error(e); process.exit(1); });
