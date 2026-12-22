#!/usr/bin/env node
/**
 * Old vs new per case from tmp/skill-audit/*.json: judge score, tokens read, the run's opening
 * context, output, cost. Means over reps.  node eval/skill-audit/summary.mjs [--json]
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'tmp', 'skill-audit');
const rows = existsSync(OUT) ? readdirSync(OUT).filter((f) => /-r\d+\.json$/.test(f)).map((f) => JSON.parse(readFileSync(join(OUT, f), 'utf8'))) : [];
const byCase = new Map();
for (const r of rows) {
  if (!byCase.has(r.case)) byCase.set(r.case, { file: r.file, old: [], new: [] });
  byCase.get(r.case)[r.arm].push(r);
}
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const out = [];
for (const [id, c] of [...byCase].sort()) {
  const side = (rs) => ({
    n: rs.length,
    score: mean(rs.map((r) => r.judge?.score).filter((x) => typeof x === 'number')),
    scores: rs.map((r) => r.judge?.score ?? 'x'),
    read: mean(rs.map((r) => r.readTokens)), start: mean(rs.map((r) => r.startTokens)),
    out: mean(rs.map((r) => r.outputTokens)), cost: mean(rs.map((r) => (r.cost ?? 0) + (r.judge?.cost ?? 0))),
    failed: rs.flatMap((r) => (r.judge?.behaviours ?? []).filter((b) => !b.pass).map((b) => `${b.id}: ${b.why}`)),
  });
  out.push({ case: id, file: c.file, old: side(c.old), new: side(c.new) });
}
if (process.argv.includes('--json')) { console.log(JSON.stringify(out, null, 2)); process.exit(0); }
const k = (x) => (x == null ? '-' : `${Math.round(x / 100) / 10}k`);
const s = (x) => (x == null ? '-' : Math.round(x));
console.log('case | file | score old→new | read old→new | start old→new | $ old/new');
for (const r of out) {
  console.log(`${r.case} | ${r.file} | ${r.old.scores.join(',')}→${r.new.scores.join(',')} (${s(r.old.score)}→${s(r.new.score)}) | ${k(r.old.read)}→${k(r.new.read)} | ${k(r.old.start)}→${k(r.new.start)} | ${r.old.cost?.toFixed(2) ?? '-'}/${r.new.cost?.toFixed(2) ?? '-'}`);
}
const tot = (arm, f) => out.reduce((a, r) => a + (r[arm][f] ?? 0) * r[arm].n, 0);
console.log(`\nspend so far: $${(tot('old', 'cost') + tot('new', 'cost')).toFixed(2)}`);
