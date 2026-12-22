// Criterion 6's instrument: e5 vectors (the product's own `embedPassages`, multilingual-e5-small) and
// near-twin candidate pairs. Runs under the bench env (fake HOME whose ~/.dreamcontext/models is a read-only
// symlink to the owner's downloaded model; nothing is written there).
//
//   --embed-tree <side tree>   whose embedder measures (fixed: the `old` side, so every side is measured alike)
//   --corpus-tree <side tree>  index mode: whose buildCorpus is "the index" over --ctx
//   --ctx <context root>       index mode
//   --in <json>                texts mode: { items: [{ id, text }] } (a turn's delivered units)
//   --out <json>               writes { docs?: [...], vectors: { id: base64 } , pairs?: [...] }
//   --min <cosine>             index mode: candidate floor (default 0.95); a pair's score is the max of the
//                              chunk-centroid view and the head view
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const arg = (k: string, d = ''): string => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const imp = (tree: string, rel: string) => import(pathToFileURL(join(tree, rel)).href);
const emb = await imp(arg('--embed-tree'), 'src/lib/embeddings/embedder.ts');

/** The memory-bearing corpus types (tasks, changelog, skills, apps, media and boards are not memories). */
const MEMORY_TYPES = new Set(['knowledge', 'feature', 'memory', 'core', 'objective', 'insight', 'thesis']);

async function vectors(texts: string[]): Promise<Float32Array[]> {
  const v = await emb.embedPassages(texts);
  if (!v) throw new Error('e5 model unavailable in the bench HOME (models symlink missing?)');
  return v;
}
const b64 = (v: Float32Array) => Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString('base64');
const dot = (a: Float32Array, b: Float32Array) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };

const out: any = {};
if (arg('--ctx')) {
  const recall = await imp(arg('--corpus-tree'), 'src/lib/recall.ts');
  const corpus: any[] = recall.buildCorpus(arg('--ctx'));
  const docs = corpus.filter((d) => MEMORY_TYPES.has(d.type) && (d.body ?? '').trim().length > 40)
    .map((d) => ({ key: recall.docKey(d), type: d.type, relPath: d.relPath, title: d.title ?? '', text: `${d.title ?? ''}\n${d.description ?? ''}\n${d.body ?? ''}` }));
  // Chunk vectors are cached by text hash (--cache, read-only here; the caller merges `fresh`).
  const cache: Record<string, string> = arg('--cache') ? (() => { try { return JSON.parse(readFileSync(arg('--cache'), 'utf8')); } catch { return {}; } })() : {};
  // A doc's vector = the normalised mean of its chunk vectors (~300-word windows, at most 12): order-free,
  // so a reworded or reordered copy of a long doc lands on its original (e5 alone reads only the head).
  const chunksOf = (t: string): string[] => {
    const w = t.split(/\s+/).filter(Boolean); const out: string[] = [];
    for (let i = 0; i < w.length && out.length < 12; i += 300) out.push(w.slice(i, i + 300).join(' '));
    return out.length ? out : [t];
  };
  const H = (t: string) => createHash('sha256').update(t).digest('hex').slice(0, 20);
  const docChunks = docs.map((d) => chunksOf(d.text).map((c) => ({ h: H(c), c })));
  // The head view too (the whole text, which e5 reads to its window): a short doc's twin shows there.
  const heads = docs.map((d) => ({ h: H('head\n' + d.text), c: d.text }));
  const textOf = new Map([...docChunks.flat(), ...heads].map((x) => [x.h, x.c]));
  const miss = [...textOf.keys()].filter((h) => !cache[h]);
  const fv = miss.length ? await vectors(miss.map((h) => textOf.get(h)!)) : [];
  out.fresh = Object.fromEntries(miss.map((h, i) => [h, b64(fv[i])]));
  const all = { ...cache, ...out.fresh };
  const vecOf = (h: string) => { const b = Buffer.from(all[h], 'base64'); return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); };
  const v = docChunks.map((cs) => {
    const m = new Float32Array(384); for (const x of cs) { const y = vecOf(x.h); for (let i = 0; i < m.length; i++) m[i] += y[i]; }
    const n = Math.sqrt(m.reduce((s, x) => s + x * x, 0)) || 1; for (let i = 0; i < m.length; i++) m[i] /= n; return m;
  });
  const hv = heads.map((x) => vecOf(x.h));
  const min = Number(arg('--min', '0.95'));
  const pairs: Array<{ a: number; b: number; cos: number }> = [];
  for (let i = 0; i < docs.length; i++) for (let j = i + 1; j < docs.length; j++) {
    // A record doc and the file it was built from are one memory, not a pair.
    if (docs[i].relPath === docs[j].relPath) continue;
    const c = Math.max(dot(v[i], v[j]), dot(hv[i], hv[j])); if (c >= min) pairs.push({ a: i, b: j, cos: Math.round(c * 10000) / 10000 });
  }
  pairs.sort((x, y) => y.cos - x.cos);
  out.docs = docs.map((d) => ({ key: d.key, type: d.type, relPath: d.relPath, title: d.title, excerpt: d.text.slice(0, 900) }));
  out.pairs = pairs;
  out.total = corpus.length;
} else {
  const items: Array<{ id: string; text: string }> = JSON.parse(readFileSync(arg('--in'), 'utf8')).items;
  const v = await vectors(items.map((x) => x.text));
  out.vectors = Object.fromEntries(items.map((x, i) => [x.id, b64(v[i])]));
}
writeFileSync(arg('--out'), JSON.stringify(out));
