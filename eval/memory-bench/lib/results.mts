// RESULTS.md, written by `bench score`: aggregate numbers ONLY (the one result file kept in the code repo).
// No message text, no file names from the brains, no person, project or brain names: a brain is shown by its
// neutral label from <store>/brains.json (A, B). Everything holding text stays in the private store (README).
//
// Cells and the run-to-run band (plan: "gates pool agent kinds where one cell has < 20 labelled items"):
//   - a cell = one brain x one criterion, every agent kind of the run pooled (quick holds Super turns for the
//     real set; full adds child and member);
//   - a cell is POOLED (scored as the mean of two runs, its band measured between run pairs r1+r2 vs r3+r4)
//     when it has < 20 labelled items (the plan's rule) or when one item weighs more than the ±2 band
//     (< 50 items, e.g. one turn of 40 = 2.5 points). Otherwise a single run is one measurement;
//   - known-bad margins are unchanged; on a pooled cell the arm is compared with each old pair mean.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BENCH, STORE, brainKeys, brainLabel, readJson } from './core.mts';
import { HEADLINE } from './score.mts';

const BAND = 2;
const POOL_BELOW = 20;
const RESOLUTION_BELOW = 100 / BAND; // < 50 items: one item outweighs the band
const f1 = (x: unknown) => (x === null || x === undefined || Number.isNaN(x) ? '—' : typeof x === 'number' ? String(Math.round(x * 100) / 100) : String(x));
const avg = (xs: Array<number | null | undefined>) => { const v = xs.filter((x): x is number => typeof x === 'number'); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
const spread = (xs: Array<number | null>) => { const v = xs.filter((x): x is number => typeof x === 'number'); return v.length > 1 ? Math.max(...v) - Math.min(...v) : null; };
const KB_RUN: Record<string, string> = { '1': 'core-headings', '2': 'titles-only', '3': 'random', '5': 'strip-supersede', '7': 'plant-older-copy', '8': 'strip-chain' };
type H = (typeof HEADLINE)[number];

/** Labelled items behind a cell (null: criterion 1 and 4 are not item-counted here). */
function itemsOf(h: H, s: any): number | null {
  if (!s) return null;
  switch (h.n) {
    case '2': return s.c2?.turns ?? null;
    case '3': return s.c3?.neededTotal ?? null;
    case '5': case '6': case '7': return s.c5?.turns ?? null;
    case '8': return s.c8?.turns ?? null;
    default: return null;
  }
}

/** Numbers and booleans only (a row value may hold ids or slugs: those stay in the store). */
const numsOnly = (v: any) => (typeof v === 'number' || typeof v === 'boolean' ? v : v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).filter(([, x]) => typeof x === 'number' || typeof x === 'boolean')) : undefined);

export function writeResults(scores: any): void {
  const runs = scores.runs;
  const BR = brainKeys();
  const label = (b: string) => (b === 'pooled' ? 'both' : brainLabel(b));
  const plain = (side: string) => Object.entries<any>(runs).filter(([id, r]) => r.side === side && !r.arm && /-quick-plain-r\d+$/.test(id)).sort(([a], [b]) => a.localeCompare(b)).map(([, r]) => r);
  const get = (r: any, b: string, h: H) => { const s = r?.brains?.[b]; return s ? h.get(s) : null; };
  const kbRun = (arm: string) => { const ids = Object.keys(runs).filter((id) => runs[id].side === 'old' && runs[id].arm === arm).sort(); return ids.length ? runs[ids[ids.length - 1]] : null; };
  /** A cell's measurements: single runs, or the means of consecutive run pairs when the cell is pooled. */
  const cell = (side: string, b: string, h: H) => {
    const rs = plain(side); const vals = rs.map((r) => get(r, b, h));
    const n = itemsOf(h, rs[0]?.brains?.[b]);
    const why = n === null ? null : n < POOL_BELOW ? `< ${POOL_BELOW} items` : n < RESOLUTION_BELOW ? `1 item = ${f1(100 / n)} pts` : null;
    const meas: Array<number | null> = [];
    if (why) { for (let i = 0; i + 1 < vals.length; i += 2) meas.push(avg([vals[i], vals[i + 1]])); }
    else meas.push(...vals);
    return { n, why, vals, meas, value: avg(vals), band: spread(meas) };
  };
  const caught = (h: H, b: string): string => {
    const bad = get(kbRun(KB_RUN[h.n]), b, h); const olds = cell('old', b, h).meas.filter((x): x is number => typeof x === 'number');
    if (bad === null || !olds.length) return 'not run';
    if (olds.every((o) => h.caught(bad, o))) return 'caught';
    if (h.n === '2' && olds.every((o) => o < 20 && bad <= o / 4)) return 'caught (floor rule)';
    return 'missed';
  };
  const dups = readJson<any>(join(STORE, 'results', 'dups.json'), null);
  const control = readJson<any>(join(STORE, 'results', 'control.json'), null);
  const d8 = readJson<any>(join(BENCH, 'd8-weights.json'), null);
  const diff = readJson<any>(join(STORE, 'results', 'diff7668.json'), null);
  const newOnly = readJson<any>(join(STORE, 'results', 'new-only-new.json'), null);
  const probe = readJson<any>(join(STORE, 'results', 'new-only-probe.json'), null);
  const spendFile = join(STORE, 'spend.jsonl');
  const spend = existsSync(spendFile) ? readFileSync(spendFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  const brains = BR.map(label).join(' · ');
  const L: string[] = [];

  L.push('# Memory bench results', '');
  L.push(`Written by \`bench score\` at ${scores.at}. Aggregate numbers only; cases, labels, runs and every text live in the private store (see README). Sides: old = the installed 0.50.3 build (5504c9d358), base = c9b768f3d (D15), new = added by \`bench add new --tree <commit>\`. Two brains, shown as ${BR.map(label).join(' and ')}; each cell reads ${brains}. A side's value is the mean of its quick runs (${plain('old').length} old, ${plain('base').length} base).`, '');

  L.push('## The eight rows', '');
  L.push('| # | Criterion | old | base | new | known-bad on old (arm) | margin | test valid? | verdict new vs old |');
  L.push('|---|---|---|---|---|---|---|---|---|');
  for (const h of HEADLINE) {
    const val = (side: string) => (h.n === '4' ? '—' : BR.map((b) => { const c = cell(side, b, h); return f1(c.value) + (c.why ? '*' : ''); }).join(' · '));
    let kb = '—'; let valid = 'n/a';
    if (h.n === '6' && dups?.plantTwins) {
      kb = BR.map((b) => `${dups.plantTwins[b]?.found ?? '—'}/10`).join(' · ') + ' (plant-twins)';
      valid = BR.map((b) => (dups.plantTwins[b]?.caught ? 'caught' : 'missed')).join(' · ');
    } else if (h.n === '4') {
      const r = (newOnly?.rows ?? []).filter((x: any) => x.row === '4-arm');
      kb = r.length ? r.map((x: any) => `${label(x.brain)} ${x.value?.arm}%`).join(' · ') + ' (no-twin-check)' : 'needs side new (no-twin-check)';
      valid = r.length ? r.map((x: any) => (x.status === 'pass' ? 'caught' : 'missed')).join(' · ') : 'pending';
    } else if (KB_RUN[h.n]) {
      kb = BR.map((b) => f1(get(kbRun(KB_RUN[h.n]), b, h))).join(' · ') + ` (${KB_RUN[h.n]})`;
      valid = BR.map((b) => caught(h, b)).join(' · ') + (h.n === '1' ? '' : `; old band ${BR.map((b) => f1(cell('old', b, h).band)).join(' · ')}`);
    }
    let verdict = 'pending (side new not run)';
    if (plain('new').length) {
      verdict = BR.map((b) => { const nv = cell('new', b, h).value; const o = cell('old', b, h).value; if (nv === null || o === null) return '—'; const tol = h.n === '1' ? 0 : BAND; return (h.lower ? nv <= o + tol : nv >= o - tol) ? 'no worse' : 'worse'; }).join(' · ');
    }
    L.push(`| ${h.n} | ${h.name} | ${val('old')} | ${val('base')} | ${val('new')} | ${kb} | ${h.margin} | ${valid} | ${verdict} |`);
  }
  L.push('', '\\* pooled cell: scored and banded as the mean of two runs (see "Pooled cells"). Criterion 4 (learning) and the sleep rows (9-12, 14) run on side new only.', '');

  L.push('## Pooled cells', '');
  L.push(`Every cell pools the agent kinds its run holds. Plan rule: a cell with < ${POOL_BELOW} labelled items is scored as the mean of two runs. Also applied where one item outweighs the ±${BAND} band (< ${RESOLUTION_BELOW} items), since one run cannot resolve 2 points there. The band of a pooled cell is the spread of its pair means (r1+r2, r3+r4). Known-bad margins are unchanged; a pooled arm is compared with each old pair mean.`, '');
  L.push('| Criterion | brain | items | why pooled | old runs | old pair means | old band | base runs | base pair means | base band | within ±2? |');
  L.push('|---|---|---|---|---|---|---|---|---|---|---|');
  let pooledRows = 0;
  for (const h of HEADLINE.filter((x) => ['2', '3', '5', '6', '7', '8'].includes(x.n))) for (const b of [...BR, 'pooled']) {
    const o = cell('old', b, h); const s = cell('base', b, h);
    if (!o.why && !s.why) continue;
    pooledRows++;
    const bands = [o.band, s.band];
    const ok = bands.some((x) => x === null) ? 'needs 4 runs' : bands.every((x) => x! <= BAND + 1e-9) ? 'yes' : 'no';
    L.push(`| ${h.n} ${h.name.split('(')[0].trim()} | ${label(b)} | ${o.n ?? '—'} | ${o.why ?? s.why} | ${o.vals.map(f1).join('/')} | ${o.meas.map(f1).join('/')} | ${f1(o.band)} | ${s.vals.map(f1).join('/')} | ${s.meas.map(f1).join('/')} | ${f1(s.band)} | ${ok} |`);
  }
  if (!pooledRows) L.push('| — | — | — | no cell under the limits | | | | | | | |');
  L.push('', 'Clock pin: every run pins the side\'s clock to the snapshot\'s moment (a bench-side Date shim, never a product flag). Without it a per-turn sleep-cooldown line changed with wall time and split the runs into two regimes (cooldown vs sleep directive), a shift that would also bias a side run later. With the pin the session-start texts are byte-identical across runs; what still varies run to run is the product\'s own Haiku shortlist, and at quick size that noise keeps the cells marked "no" outside ±2 even on pair means.', '');

  L.push('## Control numbers (old and base, quick, both brains)', '');
  L.push('| Criterion | brain | items | old runs | old band | base runs | base band | within ±2? |');
  L.push('|---|---|---|---|---|---|---|---|');
  for (const h of HEADLINE.filter((x) => ['1', '2', '3', '5', '6', '7', '8'].includes(x.n))) for (const b of [...BR, 'pooled']) {
    const o = cell('old', b, h); const s = cell('base', b, h);
    const tol = h.n === '1' ? (BAND * 6) / 100 : BAND; // criterion 1 is on a 0-6 scale: ±2 of 100 = ±0.12
    const ok = [o.band, s.band].every((x) => x !== null && x <= tol + 1e-9) ? 'yes' : 'no';
    L.push(`| ${h.n} ${h.name.split('(')[0].trim()} | ${label(b)} | ${o.n ?? '—'} | ${o.vals.map(f1).join('/')} | ${f1(o.band)}${o.why ? '*' : ''} | ${s.vals.map(f1).join('/')} | ${f1(s.band)}${s.why ? '*' : ''} | ${ok} |`);
  }
  const extra = (k: (s: any) => any, name: string) => L.push(`| ${name} | ${BR.map((b) => plain('old').map((r) => f1(k(r.brains[b]))).join('/')).join(' · ')} | ${BR.map((b) => plain('base').map((r) => f1(k(r.brains[b]))).join('/')).join(' · ')} |`);
  L.push('', `| Beside the rows (per run, ${brains}) | old | base |`, '|---|---|---|');
  extra((s) => s?.c2?.tokPerMsg, 'tokens per message (whole injection)');
  extra((s) => s?.recallTokPerMsg, 'recall tokens per message');
  extra((s) => s?.c3?.usefulShare, 'useful share of delivered files (%)');
  extra((s) => s?.c3?.uselessPerMsg, 'useless files per message');
  extra((s) => s?.hookP50ms, 'hook p50 (ms, under 8 parallel turns)');
  extra((s) => s?.c1?.ssTokens?.super, 'session-start tokens (Super, Claude)');
  extra((s) => s?.c1?.ssTokens?.codex, 'session-start tokens (Codex)');
  extra((s) => s?.c7?.livePlacesMedian, 'live places per fact (median)');
  L.push('', 'Criterion 1 is answered from 3 Haiku samples per session-start text, cached per text (wall-clock lines normalised): an unchanged context gets the same answers, so its run-to-run band is 0 by construction.', '');

  L.push('## Known-bad arms (on old)', '');
  for (const [n, arm] of Object.entries(KB_RUN)) {
    const h = HEADLINE.find((x) => x.n === n)!;
    L.push(`- ${n} \`${arm}\`: ${BR.map((b) => { const c = cell('old', b, h); return `${label(b)} old ${c.meas.map(f1).join('/')}${c.why ? ' (pair means)' : ''} -> ${f1(get(kbRun(arm), b, h))} (${caught(h, b)})`; }).join('; ')}. Margin: ${h.margin}.`);
  }
  if (dups?.plantTwins) L.push(`- 6 \`plant-twins\`: ${BR.map((b) => `${label(b)} ${dups.plantTwins[b].found}/${dups.plantTwins[b].planted} found`).join('; ')}. Index duplicate pairs (labelled, projected): ${Object.entries<any>(dups.index ?? {}).filter(([s]) => s !== 'probe').map(([s, x]) => `${s} ${BR.map((b) => `${label(b)} ${x[b]?.dupPairsProjected ?? '—'} of ${x[b]?.candidates ?? '—'} candidates`).join(', ')}`).join('; ')}.`);
  L.push('- Criterion 2 floor rule (reported in round 0, unchanged): where old itself is under 20, a 15-point drop is impossible, so the arm counts as caught at a quarter of old or less.', '');

  if (diff?.kinds?.super) {
    const s = diff.kinds.super; const c = diff.kinds.child;
    const types = (o: any) => Object.entries<any>(o ?? {}).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k.replace(/\s*\(.*\)$/, '')} ${v}`).join(', ');
    L.push('## The 76 -> 68 replay diff (the earlier rule-layer measurement)', '');
    L.push(`- Useful share (grade 1-2): Super ${s.before.share}% -> ${s.after.share}%${c ? `, child ${c.before.share}% -> ${c.after.share}%` : ''}; files per message Super ${s.before.filesPerMessage} -> ${s.after.filesPerMessage}.`);
    L.push(`- Entered after the memory-record migration (Super): ${s.entered.n} files (${types(s.entered.byType)}); by grade ${Object.entries<any>(s.entered.byGrade).map(([g, v]) => `${g}: ${v}`).join(', ')}.`);
    L.push(`- ${s.entered.siblingTasks} of them are sibling task files of a topic the turn already had (${s.entered.siblingTasksGrade0} graded useless). Useless entries by type: ${types(s.enteredGrade0.byType)}.`);
    L.push(`- Left (Super): ${s.left.n} (${types(s.left.byType)})${c ? `; child entered ${c.entered.n}, left ${c.left.n}` : ''}.`);
    L.push('- Why: the migration turns on the memory layer (every active rule, the personal rules store included, becomes a corpus doc; the soul splits per bullet); whole-brain BM25 with no event scope then shows the judge more same-topic siblings and it keeps them (plan D5).', '');
  }

  if (d8) {
    L.push('## D8 sleep-score weights (d8-weights.json)', '');
    L.push(`Trigger ${d8.trigger}. Weights: ${Object.entries<any>(d8.weights).map(([k, v]) => `${k} ${v}`).join(', ')}. Fit on ${d8.fit?.intervals} real sleep intervals (one brain, 14 days), scaled ×${d8.fit?.scaleApplied}. Replay: ${d8.replay?.newTotal} sleeps vs today's ${d8.replay?.todayTotal}; no day above today.`, '');
  }
  if (control) {
    L.push('## Sleep control (the last 10 real sleeps per brain)', '');
    for (const b of BR) { const m = control.sleepCost?.[b]?.median ?? {}; const t = control.taskLines?.[b] ?? {}; L.push(`- ${label(b)}: median ${f1(m.tokens)} tokens, ${f1(m.wallMin)} min wall, ${f1(m.subAgents)} sub-agents, $${f1(m.costUsd)}; task changelog lines ${f1(t.perSleep)} per sleep (${f1(t.repeatingHandoff)} of ${f1(t.sessionUpdateEntries)} repeat a same-day handoff).`); }
    L.push('');
  }

  const by: Record<string, number> = {}; for (const s of spend) { const k = String(s.purpose).split(':')[0]; by[k] = (by[k] ?? 0) + Number(s.usd ?? 0); }
  L.push('## Cost and minutes', '');
  L.push(`- Quick runs: ${['old', 'base'].map((side) => plain(side).map((r, i) => `${side} r${i + 1} ${f1(r.minutes)} min`).join('; ')).join('; ')}. Budget ≤ 5 min per run when run alone (two in parallel take ~7.4 min each).`);
  L.push(`- Model spend logged by the bench (API-equivalent USD of the subscription): ${Object.entries(by).map(([k, v]) => `${k} $${f1(v)}`).join(', ')}; total $${f1(Object.values(by).reduce((a, b) => a + b, 0))} over the whole build (mining and first grading are one-time; labels are cached). A re-run of quick on a graded side costs $0.0-0.4. The product's own in-hook Haiku is not in it.`);
  if (dups?.cost) L.push(`- Duplicates (criterion 6): ${f1(dups.cost.minutes)} min, $${f1(dups.cost.usd)} (e5 vectors cached by text hash).`);
  L.push('');

  const rowLine = (r: any) => { const v = numsOnly(r.value); return `- ${r.status} · ${r.row} · ${label(r.brain)} · ${r.check}${v !== undefined && !(typeof v === 'object' && !Object.keys(v).length) ? ` = ${JSON.stringify(v)}` : ''}${typeof r.target === 'string' || typeof r.target === 'number' ? ` (target ${r.target})` : ''}`; };
  L.push('## New-only rows (criteria 4, 9-12, 14)', '');
  if (newOnly) L.push(...newOnly.rows.map(rowLine));
  else L.push('Side new not run yet: `bench add new --tree <commit> [--agent]`.');
  if (probe) L.push('', `Runner smoke on the in-progress worktree (side \`probe\`, ${probe.commit}, NOT a result):`, ...probe.rows.map(rowLine));
  L.push('');
  writeFileSync(join(BENCH, 'RESULTS.md'), L.join('\n') + '\n');
}
