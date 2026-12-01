// Numbers for one measured build: delivery over the fixed set (the behaviour runner stays on its branch, plan hafiza-en-iyi D2).
//
//   npx tsx scripts/memory-eval/report.ts --delivery <results dir> [--labels <labels.jsonl>] [--out BASELINE.md] [--title "..."]
//
// Measures (plan hafiza-sirali, acceptance criteria preamble):
//   must-in-hand = reachable gold must files that reached the block / reachable must files
//   precision    = delivered files with gold grade >= 1 / delivered labelled files, beside the unlabelled share
//   noise        = delivered files per nothing-fits turn
// each per must-file label (`exact`, `edited-after`, `commit-version`), plus block chars, `Why:` lines
// that are a template comment, the hook's p50/p90 ms and the sleep-line audit recomputed from the
// stored blocks. The set's hash must match the run's: a run on another set refuses to report.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Args, isMain, readJsonl, write0600 } from './lib.js';
import { readSet, verifySet, type CaseExtract, type FixedSet } from './fixed-set.js';
import { sleepLinesIn, type DeliveryRow } from './delivery.js';

export const LABELS = ['exact', 'edited-after', 'commit-version'] as const;

export interface Ratio { hit: number; of: number }
export const ratio = (r: Ratio): string => (r.of ? `${((100 * r.hit) / r.of).toFixed(1)}% (${r.hit}/${r.of})` : 'n/a (0)');
const add = (m: Record<string, Ratio>, k: string, hit: boolean): void => { const r = (m[k] ??= { hit: 0, of: 0 }); r.of++; if (hit) r.hit++; };

export function quantile(xs: readonly number[], q: number): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))]!;
}

/** A `Why:` line that is a task template comment or the template's own prompt text, not the file's words. */
export const TEMPLATE_WHY = /<!--|What problem does this solve|Be concrete — name the user/;

/** Reachable must keys of a case: own-vault keys whose turn-time file exists. */
export function reachableMust(e: CaseExtract): Array<[string, string]> {
  return Object.entries(e.must).filter(([k, m]) => !k.includes('::') && m.label !== 'missing' && m.rel !== null).map(([k, m]) => [k, m.label]);
}

export interface DeliveryNumbers {
  cases: number; problems: string[];
  mustInHand: Ratio; mustByLabel: Record<string, Ratio>; mustByType: Record<string, Ratio>;
  precision: Ratio; unlabelled: Ratio; precisionByLabel: Record<string, Ratio>;
  noise: { turns: number; files: number; perTurn: number };
  entries: { perTurn: number; full: number; line: number };
  blockChars: { mean: number; p50: number; p90: number; max: number };
  whyLines: number; templateWhy: number; excerptLines: number;
  hookMs: { p50: number; p90: number }; corpusMs: { p50: number; p90: number };
  sleepLines: Array<{ id: string; where: 'prompt' | 'start'; line: string }>;
  missedMust: Array<{ id: string; key: string; label: string }>;
}

export function deliveryNumbers(set: FixedSet, rows: readonly DeliveryRow[], blocks: (id: string) => { prompt: string | null; start: string | null }, extra: ReadonlyMap<string, number> = new Map()): DeliveryNumbers {
  const mustByLabel: Record<string, Ratio> = {};
  const mustByType: Record<string, Ratio> = {};
  const precisionByLabel: Record<string, Ratio> = {};
  const mustInHand: Ratio = { hit: 0, of: 0 };
  const precision: Ratio = { hit: 0, of: 0 };
  const unlabelled: Ratio = { hit: 0, of: 0 };
  const noise = { turns: 0, files: 0, perTurn: 0 };
  let entries = 0, full = 0, whyLines = 0, templateWhy = 0, excerptLines = 0;
  const chars: number[] = [];
  const ms: number[] = [];
  const corpus: number[] = [];
  const sleep: DeliveryNumbers['sleepLines'] = [];
  const missed: DeliveryNumbers['missedMust'] = [];
  for (const r of rows) {
    const e = set.cases[r.id]?.extract;
    if (!e) throw new Error(`${r.id} is not in the set`);
    const got = new Set(r.delivered.map((f) => f.key));
    for (const [k, label] of reachableMust(e)) {
      const hit = got.has(k);
      mustInHand.of++; if (hit) mustInHand.hit++;
      add(mustByLabel, label, hit);
      add(mustByType, k.split('/')[0]!, hit);
      if (!hit) missed.push({ id: r.id, key: k, label });
    }
    for (const f of r.delivered) {
      const grade = e.labelled[f.key] ?? extra.get(`${r.id}\u0000${f.key}`);
      unlabelled.of++;
      if (grade === undefined) { unlabelled.hit++; continue; }
      precision.of++; if (grade >= 1) precision.hit++;
      add(precisionByLabel, e.label ?? 'none', grade >= 1);
    }
    if (e.nothingFits) { noise.turns++; noise.files += r.delivered.length; }
    entries += r.delivered.length;
    full += r.delivered.filter((f) => f.full).length;
    whyLines += r.whyLines.length;
    templateWhy += r.whyLines.filter((l) => TEMPLATE_WHY.test(l)).length;
    excerptLines += r.excerptLines;
    chars.push(r.blockChars);
    ms.push(r.hookMs);
    const cm = (r.timing as { corpusMs?: unknown } | null)?.corpusMs; if (typeof cm === 'number') corpus.push(cm);
    const b = blocks(r.id);
    for (const line of sleepLinesIn(b.prompt ?? '')) sleep.push({ id: r.id, where: 'prompt', line });
    for (const line of sleepLinesIn(b.start ?? '')) sleep.push({ id: r.id, where: 'start', line });
  }
  noise.perTurn = noise.turns ? noise.files / noise.turns : 0;
  return {
    cases: rows.length, problems: rows.filter((r) => r.problem).map((r) => `${r.id}: ${r.problem}`),
    mustInHand, mustByLabel, mustByType, precision, unlabelled, precisionByLabel, noise,
    entries: { perTurn: rows.length ? entries / rows.length : 0, full, line: entries - full },
    blockChars: { mean: chars.length ? Math.round(chars.reduce((a, b) => a + b, 0) / chars.length) : 0, p50: quantile(chars, 0.5), p90: quantile(chars, 0.9), max: Math.max(0, ...chars) },
    whyLines, templateWhy, excerptLines, hookMs: { p50: quantile(ms, 0.5), p90: quantile(ms, 0.9) }, corpusMs: { p50: quantile(corpus, 0.5), p90: quantile(corpus, 0.9) },
    sleepLines: sleep, missedMust: missed,
  };
}

// ─── markdown ───────────────────────────────────────────────────────────────

const table = (head: string[], rows: string[][]): string[] => [
  `| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.join(' | ')} |`),
];

export function deliveryMarkdown(d: DeliveryNumbers): string[] {
  return [
    `Cases replayed: ${d.cases}; problems: ${d.problems.length}${d.problems.length ? ` (${d.problems.join('; ')})` : ''}.`,
    '',
    ...table(['measure', 'all', ...LABELS], [
      ['must-in-hand (block)', ratio(d.mustInHand), ...LABELS.map((l) => ratio(d.mustByLabel[l] ?? { hit: 0, of: 0 }))],
      ['precision (case label)', ratio(d.precision), ...LABELS.map((l) => ratio(d.precisionByLabel[l] ?? { hit: 0, of: 0 }))],
    ]),
    '',
    `must-in-hand by type: ${Object.entries(d.mustByType).map(([t, r]) => `${t} ${ratio(r)}`).join(', ')}.`,
    `Unlabelled delivered files: ${ratio(d.unlabelled)}${d.unlabelled.of && d.unlabelled.hit / d.unlabelled.of > 0.2 ? ' (over 20%: pooled labels come before a precision comparison)' : ''}.`,
    `Noise: ${d.noise.files} files over ${d.noise.turns} nothing-fits turns = ${d.noise.perTurn.toFixed(2)} per turn.`,
    `Entries per turn ${d.entries.perTurn.toFixed(2)} (full ${d.entries.full}, one-line ${d.entries.line}).`,
    `Block chars: mean ${d.blockChars.mean}, p50 ${d.blockChars.p50}, p90 ${d.blockChars.p90}, max ${d.blockChars.max} (no peer section: the fake HOME has no vault registry).`,
    `Why lines: ${d.whyLines}, of them a template comment: ${d.templateWhy}; excerpt (>) lines: ${d.excerptLines}.`,
    `Hook ms (the measured turn, parent's clock): p50 ${d.hookMs.p50}, p90 ${d.hookMs.p90}; of it the corpus build p50 ${d.corpusMs.p50}, p90 ${d.corpusMs.p90} (prior prompts replay without recall, so the corpus cache is cold at the measured turn; a live session has it warm).`,
    `Sleep lines in replayed blocks and SessionStart texts (recall entries excluded): ${d.sleepLines.length}${d.sleepLines.length ? `: ${d.sleepLines.map((s) => `${s.id} ${s.where} "${s.line.trim().slice(0, 80)}"`).join('; ')}` : ''}.`,
  ];
}

function readBlocks(dir: string): (id: string) => { prompt: string | null; start: string | null } {
  const rd = (p: string): string | null => (existsSync(p) ? readFileSync(p, 'utf-8') : null);
  return (id) => ({ prompt: rd(join(dir, 'blocks', `${id}.prompt.txt`)), start: rd(join(dir, 'blocks', `${id}.start.txt`)) });
}

async function main(): Promise<void> {
  const a = new Args();
  const set = readSet();
  verifySet(set);
  const out: string[] = [`# ${a.str('title', 'Memory measurement')}`, ''];
  if (a.has('delivery')) {
    const dir = a.str('delivery');
    const meta = JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf-8')) as { set: string; build: { commit: string; distSha: string }; half: string; shape: string; seconds: number };
    if (meta.set !== set.sha) throw new Error(`${dir} ran on set ${meta.set.slice(0, 12)}, the set is ${set.sha.slice(0, 12)}: refusing to compare.`);
    // --labels <jsonl>: hindsight labels for delivered files the gold never labelled.
    const extra = new Map(a.has('labels') ? readJsonl<{ caseId: string; key: string; label: number }>(a.str('labels')).map((l) => [`${l.caseId}\u0000${l.key}`, l.label] as const) : []);
    const d = deliveryNumbers(set, readJsonl<DeliveryRow>(join(dir, 'rows.jsonl')), readBlocks(dir), extra);
    if (extra.size) out.push(`(precision includes ${extra.size} pooled labels)`, '');
    out.push(`## Delivery (${meta.half}, ${meta.shape}, build ${meta.build.commit.slice(0, 9)}, dist ${meta.build.distSha}, ${meta.seconds} s, set ${set.sha.slice(0, 12)})`, '', ...deliveryMarkdown(d), '');
    if (a.has('missed')) out.push('Missed must files:', ...d.missedMust.map((m) => `- ${m.id} ${m.key} (${m.label})`), '');
  }
  const text = out.join('\n');
  if (a.has('out')) { write0600(a.str('out'), text); console.log(`wrote ${a.str('out')}`); }
  console.log(text);
}

if (isMain(import.meta.url)) main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
