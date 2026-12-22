// RESULTS.md, written by `bench score`: aggregate numbers ONLY (the one result file kept in the code repo).
// No message text, no file names from the brains, no person, project or brain names: a brain is shown by its
// neutral label from <store>/brains.json (A, B). Everything holding text stays in the private store (README).
//
// Cells (one brain x one criterion, every agent kind of the run pooled):
//   - suite per cell: quick for the stable rows (C1, C6, C7 on brain A), full for C2, C3, C5, C7 on brain B, C8
//     (full = every set as the three agent kinds: more items per cell);
//   - a side's value = the mean of its runs of that suite (tags r1..r4, a run that lacks the set is skipped);
//   - band = the spread of the two half-means (r1..r⌊n/2⌋ vs the rest; with 2 runs |r1 - r2|);
//   - resolved when band <= tolerance (±2 points; C1 ±0.12 on its 0-6 scale; C6 ±0.02 pairs per context);
//     a cell still over it after 4 runs is "not resolvable" and not scored;
//   - verdict new vs old (both resolved): better / same (within the tolerance) / worse;
//   - known-bad: the arm's value on old in the cell's suite against old's mean, margins as stated (never loosened).
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BENCH, STORE, brainKeys, brainLabel, readJson } from './core.mts';
import { HEADLINE } from './score.mts';

type H = (typeof HEADLINE)[number];
type Suite = 'quick' | 'full';
const MAX_RUNS = 4;
const f1 = (x: unknown) => (x === null || x === undefined || Number.isNaN(x) ? '—' : typeof x === 'number' ? String(Math.round(x * 100) / 100) : String(x));
const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const KB_ARM: Record<string, string> = { '1': 'core-blank', '2': 'titles-only', '3': 'random', '5': 'strip-supersede', '7': 'plant-older-copy', '8': 'strip-chain' };
const tolOf = (n: string) => (n === '1' ? 0.12 : n === '6' ? 0.02 : 2);

/** Numbers and booleans only (a row value may hold ids or slugs: those stay in the store). */
const numsOnly = (v: any) => (typeof v === 'number' || typeof v === 'boolean' ? v : v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).filter(([, x]) => typeof x === 'number' || typeof x === 'boolean')) : undefined);

/** Labelled items behind a cell; null for criterion 1 (6 questions x 4 surfaces) and when the run lacks the set. */
function itemsOf(h: H, s: any): number | null {
  if (!s) return null;
  switch (h.n) {
    case '2': return s.c2?.turns || null;
    case '3': return s.c3?.neededTotal || null;
    case '5': case '6': case '7': return s.c5?.turns || null;
    case '8': return s.c8?.turns || null;
    default: return null;
  }
}

export function writeResults(scores: any): void {
  const runs = scores.runs;
  const BR = brainKeys();
  const A = BR[0];
  const label = (b: string) => (b === 'pooled' ? 'both' : brainLabel(b));
  const suiteOf = (h: H, b: string): Suite => (['1', '6'].includes(h.n) || (h.n === '7' && b === A) ? 'quick' : 'full');
  const plain = (side: string, suite: Suite) => Object.entries<any>(runs).filter(([id, r]) => r.side === side && !r.arm && new RegExp(`-${suite}-plain-r\\d+$`).test(id)).sort(([a], [b]) => a.localeCompare(b)).map(([, r]) => r);
  const get = (r: any, b: string, h: H): number | null => {
    const s = r?.brains?.[b]; if (!s) return null;
    if (h.n === '1') return Object.keys(s.c1?.perSurface ?? {}).length || b === 'pooled' ? h.get(s) : null;
    if (itemsOf(h, s) === null) return null;
    return h.get(s);
  };
  const cell = (side: string, b: string, h: H, suite: Suite = suiteOf(h, b)) => {
    const rs = plain(side, suite).filter((r) => typeof get(r, b, h) === 'number').slice(0, MAX_RUNS);
    const vals = rs.map((r) => get(r, b, h) as number);
    const half = Math.floor(vals.length / 2);
    const band = vals.length >= 2 ? Math.abs((avg(vals.slice(0, half)) ?? 0) - (avg(vals.slice(half)) ?? 0)) : null;
    const resolved = band !== null && band <= tolOf(h.n) + 1e-9;
    const status = !vals.length ? 'not run' : resolved ? 'ok' : vals.length >= MAX_RUNS ? 'not resolvable' : `unresolved after ${vals.length} runs`;
    return { suite, n: itemsOf(h, rs[0]?.brains?.[b]), vals, value: avg(vals), band, resolved, status };
  };
  const armRuns = (arm: string, suite: Suite) => Object.entries<any>(runs).filter(([id, r]) => r.side === 'old' && r.arm === arm && id.startsWith(`old-${suite}-`)).map(([, r]) => r);
  const armValue = (h: H, b: string) => avg(armRuns(KB_ARM[h.n], suiteOf(h, b)).map((r) => get(r, b, h)).filter((x): x is number => typeof x === 'number'));
  const caught = (h: H, b: string): string => {
    const bad = armValue(h, b); const old = cell('old', b, h).value;
    if (bad === null || old === null) return 'not run';
    if (h.caught(bad, old)) return 'caught';
    if (h.n === '2' && old < 20 && bad <= old / 4) return 'caught (floor rule)';
    return 'blind';
  };
  const dups = readJson<any>(join(STORE, 'results', 'dups.json'), null);
  const control = readJson<any>(join(STORE, 'results', 'control.json'), null);
  const d8 = readJson<any>(join(BENCH, 'd8-weights.json'), null);
  const diff = readJson<any>(join(STORE, 'results', 'diff7668.json'), null);
  const newOnly = readJson<any>(join(STORE, 'results', 'new-only-new.json'), null);
  const spendFile = join(STORE, 'spend.jsonl');
  const spend = existsSync(spendFile) ? readFileSync(spendFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  const usdOf = (id: string) => spend.filter((s) => s.run === id).reduce((a, s) => a + Number(s.usd ?? 0), 0);
  const brains = BR.map(label).join(' · ');
  const sideCommit = (side: string): string | null => readJson<any>(join(BENCH, 'sides.json'), {})?.[side]?.commit ?? null;
  const L: string[] = [];

  L.push('# Memory bench results', '');
  L.push(`Written by \`bench score\` at ${scores.at}. Aggregate numbers only; cases, labels, runs and every text live in the private store (see README). Sides: old = the installed 0.50.3 build (5504c9d358), base = c9b768f3d (D15), new = ${String(sideCommit('new') ?? '—').slice(0, 10)} (\`bench add new --tree <commit>\`). Two brains, shown as ${BR.map(label).join(' and ')}; each cell reads ${brains}.`, '');
  L.push('Every cell pools the agent kinds of its runs. Suite: quick for C1, C6 and C7 on brain A; full (every set as the three agent kinds) for C2, C3, C5, C7 on brain B and C8. A value is the mean of up to 4 runs; band = the spread of the two half-means; a cell over its tolerance (±2 points; C1 ±0.12 on 0-6; C6 ±0.02 pairs per context) after 4 runs is "not resolvable" and gets no verdict. Base was measured on quick only (q), with one C1 sample set.', '');

  L.push('## The eight rows', '');
  L.push('| # | Criterion | suite | old | base | new | band old / new | known-bad on old (arm) | margin | test valid? | verdict new vs old |');
  L.push('|---|---|---|---|---|---|---|---|---|---|---|');
  for (const h of HEADLINE) {
    if (h.n === '4') {
      const rows = (newOnly?.rows ?? []) as any[];
      const v = (row: string, b: string) => rows.find((x) => x.row === row && x.brain === b);
      const nv = BR.map((b) => f1(v('4a', b)?.value)).join(' · ');
      const arm = BR.map((b) => { const r = v('4-arm', b); return r ? `${r.value?.door}→${r.value?.arm}%` : '—'; }).join(' · ');
      const valid = BR.map((b) => (v('4-arm', b)?.status === 'pass' ? 'caught' : v('4-arm', b) ? 'blind' : 'not run')).join(' · ');
      const verdict = BR.map((b) => (v('4a', b) ? (v('4a', b).status === 'pass' ? 'meets ≥ 80%' : 'below 80%') : '—')).join(' · ');
      L.push(`| 4 | ${h.name} | new-only | n/a | n/a | ${nv} | — | ${arm} (no-twin-check, twins door→arm) | ${h.margin} | ${valid} | ${verdict} (old has no write door) |`);
      continue;
    }
    const suite = BR.map((b) => suiteOf(h, b)).join(' · ');
    const show = (side: string) => BR.map((b) => { const c = cell(side, b, h); return c.status === 'ok' ? f1(c.value) : `(${f1(c.value)})`; }).join(' · ');
    const base = BR.map((b) => f1(cell('base', b, h, 'quick').value) + (suiteOf(h, b) === 'full' ? 'q' : '')).join(' · ');
    const bands = BR.map((b) => `${f1(cell('old', b, h).band)}/${f1(cell('new', b, h).band)}`).join(' · ');
    let kb = '—'; let valid = 'n/a';
    if (h.n === '6' && dups?.plantTwins) {
      kb = BR.map((b) => `${dups.plantTwins[b]?.found ?? '—'}/10`).join(' · ') + ' (plant-twins)';
      valid = BR.map((b) => (dups.plantTwins[b]?.caught ? 'caught' : 'blind')).join(' · ');
    } else if (KB_ARM[h.n]) {
      kb = BR.map((b) => f1(armValue(h, b))).join(' · ') + ` (${KB_ARM[h.n]})`;
      valid = BR.map((b) => caught(h, b)).join(' · ');
    }
    const verdict = BR.map((b) => {
      const o = cell('old', b, h); const nw = cell('new', b, h);
      if (!nw.vals.length) return 'pending';
      if (o.status !== 'ok' || nw.status !== 'ok') return `not resolvable (band ${f1(Math.max(o.band ?? 0, nw.band ?? 0))})`;
      const d = (nw.value as number) - (o.value as number);
      if (Math.abs(d) <= tolOf(h.n)) return 'same';
      return (h.lower ? d < 0 : d > 0) ? 'better' : 'worse';
    }).join(' · ');
    L.push(`| ${h.n} | ${h.name} | ${suite} | ${show('old')} | ${base} | ${show('new')} | ${bands} | ${kb} | ${h.margin} | ${valid} | ${verdict} |`);
  }
  L.push('', 'A value in brackets is a cell over its tolerance (shown, not scored). q = base on quick, not the cell\'s suite. Known-bad: the arm\'s value on old in the cell\'s suite against old\'s mean; "blind" = the arm cannot be told from old by the stated margin.', '');

  L.push('## Cells (items, runs, band)', '');
  L.push('| # | brain | suite | items | old runs | old band | new runs | new band | old | new |');
  L.push('|---|---|---|---|---|---|---|---|---|---|');
  for (const h of HEADLINE.filter((x) => x.n !== '4')) for (const b of BR) {
    const o = cell('old', b, h); const nw = cell('new', b, h);
    L.push(`| ${h.n} | ${label(b)} | ${o.suite} | ${o.n ?? nw.n ?? (h.n === '1' ? '6 q x 4 surfaces' : '—')} | ${o.vals.map(f1).join('/')} | ${f1(o.band)} | ${nw.vals.map(f1).join('/')} | ${f1(nw.band)} | ${o.status} | ${nw.status} |`);
  }
  L.push('', 'C1 runs carry their own Haiku samples (sample sets 1-4, 3 samples per text each): the session-start text is byte-identical across runs (pinned clock), so the C1 band is the answerer\'s own noise.', '');

  // Beside the rows: means over the complete quick runs (real + negative + lineage + session start) per side.
  const complete = (side: string) => plain(side, 'quick').filter((r) => r.brains?.[A]?.c2?.turns && r.brains?.[A]?.c8?.turns);
  const besides: Array<[string, (s: any) => number | null]> = [
    ['tokens per message (whole injection)', (s) => s?.c2?.tokPerMsg ?? null],
    ['recall tokens per message', (s) => s?.recallTokPerMsg ?? null],
    ['useful share of delivered files (%)', (s) => s?.c3?.usefulShare ?? null],
    ['useless files per message', (s) => s?.c3?.uselessPerMsg ?? null],
    ['session-start tokens (Super, Claude)', (s) => s?.c1?.ssTokens?.super ?? null],
    ['session-start tokens (Codex)', (s) => s?.c1?.ssTokens?.codex ?? null],
    ['hook p50 (ms, 8 parallel turns per brain)', (s) => s?.hookP50ms ?? null],
  ];
  L.push(`## Beside the rows (quick, mean of the complete runs, ${brains})`, '');
  L.push('| measure | old | base | new |', '|---|---|---|---|');
  for (const [name, k] of besides) L.push(`| ${name} | ${['old', 'base', 'new'].map((side) => BR.map((b) => f1(avg(complete(side).map((r) => k(r.brains[b])).filter((x): x is number => typeof x === 'number')))).join(' · ')).join(' | ')} |`);
  L.push('');

  L.push('## Both brains pooled (information; not a verdict cell)', '');
  L.push('| # | suite | old runs | old band | new runs | new band |');
  L.push('|---|---|---|---|---|---|');
  for (const h of HEADLINE.filter((x) => ['2', '3', '5', '7', '8'].includes(x.n))) {
    const o = cell('old', 'pooled', h, 'full'); const nw = cell('new', 'pooled', h, 'full');
    L.push(`| ${h.n} | full | ${o.vals.map(f1).join('/')} | ${f1(o.band)} | ${nw.vals.map(f1).join('/')} | ${f1(nw.band)} |`);
  }
  L.push('');

  L.push('## Known-bad arms (on old)', '');
  for (const h of HEADLINE.filter((x) => KB_ARM[x.n])) {
    L.push(`- ${h.n} \`${KB_ARM[h.n]}\` (${BR.map((b) => suiteOf(h, b)).join(' · ')}): ${BR.map((b) => `${label(b)} old ${f1(cell('old', b, h).value)} -> ${f1(armValue(h, b))} (${caught(h, b)})`).join('; ')}. Margin: ${h.margin}.`);
  }
  if (dups?.plantTwins) L.push(`- 6 \`plant-twins\`: ${BR.map((b) => `${label(b)} ${dups.plantTwins[b].found}/${dups.plantTwins[b].planted} found`).join('; ')}. Index duplicate pairs (labelled, projected): ${Object.entries<any>(dups.index ?? {}).filter(([s]) => s !== 'probe').map(([s, x]) => `${s} ${BR.map((b) => `${label(b)} ${x[b]?.dupPairsProjected ?? '—'} of ${x[b]?.candidates ?? '—'}`).join(', ')}`).join('; ')}.`);
  L.push('- Recipes (bench side only, never a product flag) are in <store>/cases/known-bad.json; core-blank, strip-supersede and strip-chain were made stronger in round 3. The C2 floor rule (round 0, unchanged): where old itself is under 20, a 15-point drop is impossible, so the arm counts as caught at a quarter of old or less.', '');

  L.push('## Cost and minutes per suite run (criterion 16: quick ≤ 5 min and ≤ $3; full ≤ 30 min and ≤ $15)', '');
  L.push('| run | sets | minutes | bench $ | within? |');
  L.push('|---|---|---|---|---|');
  for (const [id, r] of Object.entries<any>(runs).filter(([i, r]) => !r.arm && /^(old|new)-(quick|full)-plain-r\d+$/.test(i)).sort(([a], [b]) => a.localeCompare(b))) {
    // Old's quick runs were graded before round 3 tagged spend per run: their $ would show the C1 re-answer only.
    const usd = id.startsWith('old-quick-') ? 0 : usdOf(id);
    const s = r.brains?.[A];
    const parts = [s?.c2?.turns ? 'real' : null, s?.c5?.turns ? 'negative' : null, s?.c8?.turns ? 'lineage' : null].filter(Boolean).join(',') || 'session start';
    const complete = parts === 'real,negative,lineage';
    const ok = !complete ? 'partial run' : !usd ? 'minutes ' + (r.minutes <= (/-full-/.test(id) ? 30 : 5) ? 'yes' : 'no') : (/-full-/.test(id) ? r.minutes <= 30 && usd <= 15 : r.minutes <= 5 && usd <= 3) ? 'yes' : 'no';
    L.push(`| ${id} | ${parts} | ${f1(r.minutes)} | ${usd ? f1(usd) : '— (graded before spend tags)'} | ${ok} |`);
  }
  const by: Record<string, number> = {}; for (const s of spend) { const k = String(s.purpose).split(':')[0]; by[k] = (by[k] ?? 0) + Number(s.usd ?? 0); }
  L.push('', `Bench $ = the bench's own model calls for that run (zero-tool answers + grading; API-equivalent USD of the subscription); the product's own in-hook Haiku is not in it. A full run is made one brain at a time (two calls; minutes add up). Total bench spend over the whole build: ${Object.entries(by).map(([k, v]) => `${k} $${f1(v)}`).join(', ')}; $${f1(Object.values(by).reduce((a, b) => a + b, 0))}.`, '');

  const rowLine = (r: any) => { const v = numsOnly(r.value); return `- ${r.status} · ${r.row} · ${label(r.brain)} · ${r.check}${v !== undefined && !(typeof v === 'object' && !Object.keys(v).length) ? ` = ${JSON.stringify(v)}` : ''}${typeof r.target === 'string' || typeof r.target === 'number' ? ` (target ${r.target})` : ''}`; };
  L.push('## New-only rows (criteria 4, 9-12, 14) on side new', '');
  if (newOnly) L.push(...newOnly.rows.map(rowLine), '', 'Row 9 coordinator run and row 14 need `--agent` (real Opus sleeps on the copies); not run in round 3.');
  else L.push('Side new not run yet.');
  L.push('');

  if (diff?.kinds?.super) {
    const s = diff.kinds.super; const c = diff.kinds.child;
    const types = (o: any) => Object.entries<any>(o ?? {}).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k.replace(/\s*\(.*\)$/, '')} ${v}`).join(', ');
    L.push('## The 76 -> 68 replay diff (the earlier rule-layer measurement)', '');
    L.push(`- Useful share (grade 1-2): Super ${s.before.share}% -> ${s.after.share}%${c ? `, child ${c.before.share}% -> ${c.after.share}%` : ''}; files per message Super ${s.before.filesPerMessage} -> ${s.after.filesPerMessage}.`);
    L.push(`- Entered after the memory-record migration (Super): ${s.entered.n} files (${types(s.entered.byType)}); by grade ${Object.entries<any>(s.entered.byGrade).map(([g, v]) => `${g}: ${v}`).join(', ')}.`);
    L.push(`- ${s.entered.siblingTasks} of them are sibling task files of a topic the turn already had (${s.entered.siblingTasksGrade0} graded useless). Useless entries by type: ${types(s.enteredGrade0.byType)}.`);
    L.push(`- Left (Super): ${s.left.n} (${types(s.left.byType)})${c ? `; child entered ${c.entered.n}, left ${c.left.n}` : ''}.`, '');
  }
  if (d8) {
    L.push('## D8 sleep-score weights (d8-weights.json)', '');
    L.push(`Trigger ${d8.trigger}. Weights: ${Object.entries<any>(d8.weights).map(([k, v]) => `${k} ${v}`).join(', ')}. Fit on ${d8.fit?.intervals} real sleep intervals (one brain, 14 days), scaled ×${d8.fit?.scaleApplied}. Replay: ${d8.replay?.newTotal} sleeps vs today's ${d8.replay?.todayTotal}; no day above today.`, '');
  }
  if (control) {
    L.push('## Sleep control (the last 10 real sleeps per brain)', '');
    for (const b of BR) { const m = control.sleepCost?.[b]?.median ?? {}; const t = control.taskLines?.[b] ?? {}; L.push(`- ${label(b)}: median ${f1(m.tokens)} tokens, ${f1(m.wallMin)} min wall, ${f1(m.subAgents)} sub-agents; task changelog lines ${f1(t.perSleep)} per sleep.`); }
    L.push('');
  }
  L.push('Clock pin: every run pins the side\'s clock to the snapshot\'s moment (a bench-side Date shim, never a product flag), so time-dependent product text reads the same on every run.', '');
  writeFileSync(join(BENCH, 'RESULTS.md'), L.join('\n') + '\n');
}
