#!/usr/bin/env node
/**
 * The learn exam on the REAL judge (plan kural-oneri-kok, AC-A1 A3 A5 A5b): every case runs `runs`
 * times through `learnJudged` in its own scratch vault, the judge being the build's own `judgeRule`
 * (Haiku through `claude -p`). The same script scores a before build and an after build, so both read
 * one cases file. It is written against the public signatures only (`learn`, `learnJudged`,
 * `judgeRule`), which a dev `30d20475a` build also has.
 *
 *   node scripts/verify/learn-exam.mjs --bundle <exam-entry.mjs> --cases <cases.json> [--runs 3]
 *     [--concurrency 4] [--only <set,set>] --out <results.jsonl> --label before|after
 *
 * The bundle is an esbuild ESM bundle of an entry that re-exports `learn`, `learnJudged` (from
 * src/cli/commands/learn.ts) and `judgeRule` (src/lib/learn-judge.ts). A cases file holding his real
 * words stays local (synthetic-fixtures-for-published-artifacts); this script carries none.
 *
 * Case: { set, id, words[], text, scope, flags?: "new", store: [{ sym, scope, text }], expect }
 * expect: none | new | join:<sym> | refine:<sym>. Outcome per run: the same vocabulary, plus the
 * judge's verdict ("no verdict" runs are counted apart, as the plan says).
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, appendFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const args = process.argv.slice(2);
const opt = (name, dflt) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : dflt; };
const bundle = opt('bundle');
const casesFile = opt('cases');
const out = opt('out');
const label = opt('label', 'run');
const runs = Number(opt('runs', '3'));
const concurrency = Number(opt('concurrency', '4'));
const only = opt('only') ? new Set(opt('only').split(',')) : null;
if (!bundle || !casesFile || !out) {
  console.error('usage: learn-exam.mjs --bundle <entry.mjs> --cases <cases.json> --out <results.jsonl> [--runs 3] [--label after]');
  process.exit(2);
}
const { learn, learnJudged, judgeRule } = await import(pathToFileURL(resolve(bundle)).href);
const cases = JSON.parse(readFileSync(casesFile, 'utf-8')).cases.filter((c) => !only || only.has(c.set));

const AGENT = { CLAUDE_CODE_SESSION_ID: 'sess-exam', DREAMCONTEXT_TAB_SESSION: 'tab-exam' };
const NOW = new Date();

async function once(c, n) {
  const tmp = mkdtempSync(join(tmpdir(), 'dc-learn-exam-'));
  try {
    const home = join(tmp, 'home');
    const project = join(tmp, 'vault');
    const root = join(project, '_dream_context');
    for (const d of ['core', 'knowledge/patterns', 'state']) mkdirSync(join(root, d), { recursive: true });
    mkdirSync(home, { recursive: true });
    const ctx = (env, turns) => ({ contextRoot: root, home, env, now: NOW, turns, gitEmail: 'exam@example.test' });
    // The store before: his own shell writes each rule active.
    const sym = new Map();
    for (const s of c.store ?? []) {
      const r = learn(s.text, { scope: s.scope, quote: [s.text] }, ctx({}, []));
      if (r.code !== 0) throw new Error(`seed ${c.id}/${s.sym}: ${r.lines.join(' | ')}`);
      sym.set(r.id, s.sym);
    }
    const turn = { at: new Date(NOW.getTime() - 60_000).toISOString(), turn: 't-exam', vault: project, surface: 'super', via: 'composer', keys: ['tab-exam', 'sess-exam'], session: 's-exam', own: c.words.join(' ') };
    let verdict = null;
    let cause = '';
    const judge = async (input) => { const o = await judgeRule(input); verdict = o.verdict; cause = o.cause ?? ''; return o; };
    const flags = { scope: c.scope, quote: c.words, ...(c.flags === 'new' ? { new: true } : {}) };
    const r = await learnJudged(c.text, flags, ctx(AGENT, [turn]), judge);
    let outcome;
    if (r.code === 0) outcome = sym.has(r.id) ? `join:${sym.get(r.id)}` : 'new';
    else {
      const m = /learn edit ([a-z2-7]{10})/.exec(r.lines.join('\n'));
      outcome = m ? `refine:${sym.get(m[1]) ?? '?'}` : 'none';
    }
    const v = verdict ? `${verdict.kind}${verdict.id ? `:${sym.get(verdict.id) ?? verdict.id}` : ''}${verdict.sure ? '' : '?'}` : `no verdict${cause ? ` (${cause})` : ''}`;
    return { label, set: c.set, id: c.id, run: n, expect: c.expect, outcome, status: r.code === 0 ? r.status : '', verdict: v, pass: outcome === c.expect, judged: !!verdict, line: r.lines[0]?.slice(0, 160) ?? '' };
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}

writeFileSync(out, '');
const jobs = cases.flatMap((c) => Array.from({ length: runs }, (_, i) => [c, i + 1]));
let next = 0;
const results = [];
async function worker() {
  while (next < jobs.length) {
    const [c, n] = jobs[next++];
    let row;
    try { row = await once(c, n); } catch (e) { row = { label, set: c.set, id: c.id, run: n, expect: c.expect, outcome: 'error', verdict: '', pass: false, judged: false, line: String(e.message ?? e).slice(0, 160) }; }
    results.push(row);
    appendFileSync(out, `${JSON.stringify(row)}\n`);
    process.stderr.write(`${row.pass ? '.' : 'x'}`);
  }
}
await Promise.all(Array.from({ length: Math.max(1, concurrency) }, worker));
process.stderr.write('\n');

// Per set: runs that got a verdict, passes among them, outcomes and verdict kinds.
const sets = [...new Set(results.map((r) => r.set))];
for (const s of sets) {
  const rows = results.filter((r) => r.set === s);
  const judged = rows.filter((r) => r.judged);
  const tally = (k) => Object.entries(judged.reduce((a, r) => ({ ...a, [r[k]]: (a[r[k]] ?? 0) + 1 }), {})).map(([x, n]) => `${x} ${n}`).join(', ');
  console.log(`${label} ${s}: pass ${judged.filter((r) => r.pass).length}/${judged.length} (no verdict ${rows.length - judged.length}) · outcomes: ${tally('outcome')} · verdicts: ${tally('verdict')}`);
}
