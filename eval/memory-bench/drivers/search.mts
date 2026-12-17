// Batch BM25 over a snapshot with a side's own corpus + search (for mining: which brain passages already
// state a learnable). Runs under the bench env (fake HOME).
//   --tree <side tree> --ctx <context root> --in <json {queries: [{id, q}]}> --out <json> [--k 3]
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const arg = (k: string, d = ''): string => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const imp = (rel: string) => import(pathToFileURL(join(arg('--tree'), rel)).href);
const recall = await imp('src/lib/recall.ts');
const judged = await imp('src/lib/recall-judged.ts').catch(() => null);
const corpus: any[] = recall.buildCorpus(arg('--ctx'));
const k = Number(arg('--k', '3'));
const qs: Array<{ id: string; q: string }> = JSON.parse(readFileSync(arg('--in'), 'utf8')).queries;
// Rules live outside the old corpus (core/RULES.json and the owner's ~/.dreamcontext/me/rules.json):
// each rule's current text, ranked by word overlap, joins the neighbours (top 2).
const { homedir } = await import('node:os');
const { existsSync } = await import('node:fs');
const rules: Array<{ id: string; text: string }> = [];
for (const f of [join(arg('--ctx'), 'core', 'RULES.json'), join(homedir(), '.dreamcontext', 'me', 'rules.json')]) {
  if (!existsSync(f)) continue;
  try { const j = JSON.parse(readFileSync(f, 'utf8')); for (const r of j.rules ?? []) { const ev = [...(r.events ?? [])].reverse().find((e: any) => e?.text); if (ev && !['drop'].includes((r.events ?? []).at(-1)?.op)) rules.push({ id: r.id ?? '', text: String(ev.text) }); } } catch { /* unreadable */ }
}
const words = (t: string) => new Set(t.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 3));
const out: Record<string, Array<{ relPath: string; type: string; passage: string }>> = {};
for (const { id, q } of qs) {
  out[id] = recall.bm25Search(q, corpus, k).map((h: any) => ({
    relPath: h.doc.relPath, type: h.doc.type,
    passage: String(judged?.passageOf?.(h.doc, q, null) ?? h.doc.body ?? '').slice(0, 700),
  }));
  const qw = words(q);
  const ranked = rules.map((r) => { const w = words(r.text); let i = 0; for (const x of qw) if (w.has(x)) i++; return { r, s: i / Math.max(1, qw.size + w.size - i) }; })
    .filter((x) => x.s > 0.05).sort((a, b) => b.s - a.s).slice(0, 2);
  for (const { r } of ranked) out[id].push({ relPath: `rule:${r.id}`, type: 'rule', passage: r.text.slice(0, 700) });
}
writeFileSync(arg('--out'), JSON.stringify(out));
