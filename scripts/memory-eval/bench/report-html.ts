// The owner's report (plan hafiza-en-iyi C10): fills the Turkish skeleton `rapor.html` (dc- kit, fixed
// layout) with the numbers and writes the private appendix `ek.html` beside it.
//
//   vite-node --script scripts/memory-eval/bench/report-html.ts --dir <the report folder> --input <report.json>
//
// The folder holds the skeleton; the first fill keeps it as `rapor.iskelet.html` and every later fill
// starts from that copy, so a re-run never fills an already filled page. The folder is given on the
// command line: no owner path lives in this file.
//
// Exports (stable):
//   REPORT_ROWS                  the kind behind each row of `tur-tablosu`, in the skeleton's order
//   fillReport(skeleton, input)  the filled rapor.html (string); throws ReportWordError when an inserted
//                                text holds an implementation word, ReportShapeError when an id is missing
//   renderAppendix(skeleton, input)   ek.html (string)
//   tripleOf(a, b, c, kind, metric)   one table row's numbers from three builds' MeanRows
//   writeReport(dir, input)      both files
//
// Rules of the text (C10): Turkish, no implementation words, no em dash, no real file name in rapor.html
// (the appendix may name files: it is not for sharing).

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Args, isMain, write0600 } from '../lib.js';
import { cloneFile } from './preserve.js';
import type { KindName } from './schema.js';
import type { MeanRow, Metric } from './compare.js';

export class ReportWordError extends Error {}
export class ReportShapeError extends Error {}

/** `tur-tablosu` rows after the header, in order: the kind and the metric its numbers are. */
export const REPORT_ROWS: ReadonlyArray<{ kind: KindName; metric: Metric }> = Object.freeze([
  { kind: 'agenda', metric: 'mustArrive' },
  { kind: 'quote', metric: 'mustArrive' },
  { kind: 'card', metric: 'mustArrive' },
  { kind: 'short', metric: 'mustArrive' },
  { kind: 'entity', metric: 'mustArrive' },
  { kind: 'skill', metric: 'skillNamed' },
  { kind: 'long-session', metric: 'mustArrive' },
  { kind: 'member', metric: 'mustArrive' },
  { kind: 'tr-ascii', metric: 'mustArrive' },
  { kind: 'peer', metric: 'mustArrive' },
  { kind: 'rule', metric: 'ruleArrived' },
  { kind: 'silence', metric: 'silenceFiles' },
  { kind: 'codex', metric: 'mustArrive' },
]);

/** A row's three numbers: 12 Kasım (A), kurulu (B), bu gece (C); null = not measured. */
export interface Triple { a: number | null; b: number | null; c: number | null }

export interface ReportRow { cases: number; lowSample: boolean; values: Triple }

export interface ReportInput {
  headline: { sentence: string };
  overall: { mustArrive: Triple; precision: Triple; skillNamed: Triple };
  /** Keyed by REPORT_ROWS kinds; a missing kind prints "ölçülmedi". */
  kinds: Partial<Record<KindName, ReportRow>>;
  /** `olaylar`, the "Bu gece" cell of each incident row, in order. */
  incidents: string[];
  /** `adimlar`, the "Sonuç" cell of each step row, in order. */
  steps: string[];
  kunye: { cases: number; vaults: number; spendUsd: number; capUsd: number; weak: string[] };
  appendix: {
    incidents: Array<{ title: string; expected: string[]; a: string[]; b: string[]; c: string[] }>;
    suggestions: Array<{ brain: string; text: string }>;
    /** Where the store keeps the transcripts (they outlive their 30-day expiry there). */
    storePath: string;
    notes?: string[];
  };
}

/** Words the owner's page never shows (C10): the machinery's names. */
export const IMPLEMENTATION_WORDS = /\b(hook|hooks|judge|recall|bm25|commit|hash|receipt|token|tokens|prompt|json|cli|dist|shim|replay|embedding|embeddings|tier|haiku|stdout|stderr|vault|kappa|regex|parser|baseline)\b/i;

const EM_DASH = /—/;

/** A text that goes into rapor.html: escaped, checked for implementation words and em dashes. */
export function say(text: string, where: string): string {
  if (EM_DASH.test(text)) throw new ReportWordError(`${where}: an em dash in the report text`);
  const m = IMPLEMENTATION_WORDS.exec(text);
  if (m) throw new ReportWordError(`${where}: the word "${m[1]}" is an implementation word (the report says what it means instead)`);
  return esc(text);
}

export const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** A share as the report writes it: `%52`; files per message as `0,4 dosya`; not measured as `ölçülmedi`. */
export function show(x: number | null, metric: Metric = 'mustArrive'): string {
  if (x === null || !Number.isFinite(x)) return 'ölçülmedi';
  if (metric === 'silenceFiles') return `${x.toFixed(1).replace('.', ',')} dosya`;
  return `%${Math.round(x * 100)}`;
}

const triple = (t: Triple, metric: Metric = 'mustArrive'): string => `${show(t.a, metric)} · ${show(t.b, metric)} · ${show(t.c, metric)}`;

/** One table row's numbers from the three builds' means. */
export function tripleOf(a: ReadonlyMap<KindName, MeanRow> | null, b: ReadonlyMap<KindName, MeanRow> | null, c: ReadonlyMap<KindName, MeanRow> | null, kind: KindName, metric: Metric): ReportRow | null {
  const pick = (m: ReadonlyMap<KindName, MeanRow> | null): number | null => m?.get(kind)?.values[metric] ?? null;
  const ref = c?.get(kind) ?? b?.get(kind) ?? a?.get(kind);
  if (!ref) return null;
  return { cases: ref.cases, lowSample: ref.lowSample, values: { a: pick(a), b: pick(b), c: pick(c) } };
}

/** Replaces the inner HTML of the one element with this id. */
function setInner(html: string, id: string, inner: string): string {
  const re = new RegExp(`(<([a-z0-9]+)\\b[^>]*\\bid="${id}"[^>]*>)([\\s\\S]*?)(</\\2>)`);
  if (!re.test(html)) throw new ReportShapeError(`the skeleton has no element with id="${id}"`);
  return html.replace(re, (_all, open: string, _tag: string, _old: string, close: string) => `${open}${inner}${close}`);
}

/** The block of the element with this id (a table or a dl), its inner HTML replaced by `fn`. */
function editBlock(html: string, id: string, tag: string, fn: (inner: string) => string): string {
  const re = new RegExp(`(<${tag}\\b[^>]*\\bid="${id}"[^>]*>)([\\s\\S]*?)(</${tag}>)`);
  const m = re.exec(html);
  if (!m) throw new ReportShapeError(`the skeleton has no <${tag} id="${id}">`);
  return html.slice(0, m.index) + m[1] + fn(m[2]!) + m[3] + html.slice(m.index + m[0].length);
}

/** Rows of a table body: `<tr>…</tr>` spans, the header row first. */
function editRows(inner: string, fn: (row: string, i: number) => string): string {
  let i = -1;
  return inner.replace(/<tr>([\s\S]*?)<\/tr>/g, (all, body: string) => { i++; return i === 0 ? all : `<tr>${fn(body, i - 1)}</tr>`; });
}

/** Sets the n-th `<td>` of a row body. */
function setCell(row: string, n: number, inner: string): string {
  let k = -1;
  return row.replace(/<td>([\s\S]*?)<\/td>/g, (all) => { k++; return k === n ? `<td>${inner}</td>` : all; });
}

export function fillReport(skeleton: string, input: ReportInput): string {
  let html = skeleton;
  // The draft notice goes: the page now holds measured numbers.
  html = html.replace(/\s*<div class="dc-callout dc-callout--warn">[\s\S]*?<\/div>\n?/, '\n');
  html = setInner(html, 'sonuc-cumlesi', say(input.headline.sentence, 'sonuç cümlesi'));
  html = setInner(html, 's-gelen', esc(triple(input.overall.mustArrive)));
  html = setInner(html, 's-ilgili', esc(triple(input.overall.precision)));
  html = setInner(html, 's-skill', esc(triple(input.overall.skillNamed)));

  html = editBlock(html, 'tur-tablosu', 'table', (inner) => editRows(inner, (row, i) => {
    const spec = REPORT_ROWS[i];
    if (!spec) return row;
    const r = input.kinds[spec.kind];
    let out = row;
    const casesText = r ? `${r.cases}${r.lowSample ? ' (az örnek)' : ''}${spec.kind === 'codex' ? ', Antigravity ölçülmedi' : ''}` : (spec.kind === 'codex' ? 'ölçülmedi (Antigravity de)' : 'ölçülmedi');
    out = setCell(out, 1, esc(casesText));
    out = setCell(out, 2, esc(show(r?.values.a ?? null, spec.metric)));
    out = setCell(out, 3, esc(show(r?.values.b ?? null, spec.metric)));
    out = setCell(out, 4, esc(show(r?.values.c ?? null, spec.metric)));
    return out;
  }));

  html = editBlock(html, 'olaylar', 'table', (inner) => editRows(inner, (row, i) => setCell(row, 2, say(input.incidents[i] ?? 'ölçülmedi', `olay ${i + 1}`))));
  html = editBlock(html, 'adimlar', 'table', (inner) => editRows(inner, (row, i) => setCell(row, 2, say(input.steps[i] ?? 'bu çalışmada denenmedi', `adım ${i + 1}`))));

  const k = input.kunye;
  const dd = [
    say(String(k.cases), 'künye'),
    say(`${k.vaults} proje (7 projenin oturumları tarandı)`, 'künye'),
    null,
    say(`${k.spendUsd.toFixed(2).replace('.', ',')} dolar karşılığı (tavan ${k.capUsd} dolar, senin Claude hesabından)`, 'künye'),
    say(k.weak.length ? k.weak.join(', ') : 'yok', 'künye'),
  ];
  html = editBlock(html, 'kunye', 'dl', (inner) => {
    let n = -1;
    return inner.replace(/<dd>([\s\S]*?)<\/dd>/g, (all) => { n++; const v = dd[n]; return v === null || v === undefined ? all : `<dd>${v}</dd>`; });
  });
  if (/Ölçülecek/.test(html)) throw new ReportShapeError('a "Ölçülecek" placeholder is left in the report: the skeleton changed shape');
  if (EM_DASH.test(html)) throw new ReportWordError('an em dash in the filled report');
  return html;
}

const list = (xs: readonly string[]): string => (xs.length ? xs.map(esc).join('<br>') : 'hiçbiri');
const noDash = (s: string): string => s.replace(/—/g, '-');

/** The private appendix: the incident cases one by one, what each build delivered, content suggestions, the store note. */
export function renderAppendix(skeleton: string, input: ReportInput): string {
  const head = /<head>[\s\S]*?<\/head>/.exec(skeleton)?.[0].replace(/<title>[\s\S]*?<\/title>/, '<title>Hafıza sınavı · ek (paylaşma)</title>') ?? '<head><meta charset="utf-8"><title>Hafıza sınavı · ek</title></head>';
  const ap = input.appendix;
  const rows = ap.incidents.map((x) => `    <tr><td>${esc(x.title)}</td><td>${list(x.expected)}</td><td>${list(x.a)}</td><td>${list(x.b)}</td><td>${list(x.c)}</td></tr>`).join('\n');
  const sug = ap.suggestions.map((s) => `    <tr><td>${esc(s.brain)}</td><td>${esc(s.text)}</td></tr>`).join('\n');
  const notes = (ap.notes ?? []).map((n) => `  <p class="dc-p">${esc(n)}</p>`).join('\n');
  return noDash(`<!doctype html>
<html lang="tr">
${head}
<body>
<div class="dc-doc">

<h1 class="dc-h1">Hafıza sınavı · ek</h1>
<div class="dc-callout dc-callout--warn"><span class="dc-strong">Paylaşma:</span> bu sayfa senin mesajlarından gelen olayları ve dosya adlarını içerir.</div>

<section class="blok">
  <h2 class="dc-h2">Olaylar tek tek</h2>
  <div class="dc-table-wrap">
  <table class="dc-table">
    <tr><th>Olay</th><th>Gelmesi gereken</th><th>12 Kasım</th><th>Kurulu</th><th>Bu gece</th></tr>
${rows}
  </table>
  </div>
</section>

<section class="blok">
  <h2 class="dc-h2">Beyinler için içerik önerileri</h2>
  <p class="dc-muted">Hafıza gelmediyse ama sebebi beyinde eksik bilgiyse, düzeltme koda değil beyne ait.</p>
  <table class="dc-table">
    <tr><th>Beyin</th><th>Öneri</th></tr>
${sug}
  </table>
</section>

<section class="blok">
  <h2 class="dc-h2">Kopyalar nerede</h2>
  <p class="dc-p">Sınav için oturum kayıtlarının kopyaları ${esc(ap.storePath)} altında duruyor. Claude kayıtları 30 gün sonra siler; buradaki kopyalar silinmez, sen silene kadar kalır.</p>
${notes}
</section>

</div>
</body>
</html>
`);
}

export function writeReport(dir: string, input: ReportInput): { report: string; appendix: string } {
  const page = join(dir, 'rapor.html');
  const keep = join(dir, 'rapor.iskelet.html');
  if (!existsSync(keep)) {
    if (!existsSync(page)) throw new ReportShapeError(`${page} does not exist: the skeleton is missing`);
    cloneFile(page, keep); // APFS clone, never a byte copy (W1)
  }
  const skeleton = readFileSync(keep, 'utf-8');
  const filled = fillReport(skeleton, input);
  const appendix = renderAppendix(skeleton, input);
  write0600(page, filled);
  write0600(join(dir, 'ek.html'), appendix);
  return { report: page, appendix: join(dir, 'ek.html') };
}

async function main(): Promise<void> {
  const a = new Args();
  const dir = a.str('dir');
  const inputPath = a.str('input');
  if (!dir || !inputPath) { console.error('usage: report-html.ts --dir <report folder> --input <report.json>'); process.exit(2); }
  const input = JSON.parse(readFileSync(inputPath, 'utf-8')) as ReportInput;
  const r = writeReport(dir, input);
  console.log(`report: ${r.report}\nappendix: ${r.appendix}`);
}

if (isMain(import.meta.url)) main().catch((e) => { console.error(e instanceof Error ? e.stack : e); process.exit(1); });
