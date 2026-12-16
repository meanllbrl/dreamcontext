// Extra rows for the old/new table (owner, 15 Dec): latency, cost, complexity.
// Reads only existing bench runs + git; never starts a run. Prints a markdown table.
// Usage: node extra-rows.mjs <worktree> <oldCommit> <baseCommit>
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';

const [wt, OLD, BASE] = process.argv.slice(2);
const store = process.env.MEMORY_BENCH_STORE || join(homedir(), '.dreamcontext', 'memory-bench');
const runsDir = join(store, 'runs');
const NOT = 'ölçülmedi';

const pct = (xs, p) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * (s.length - 1) + 0.5))]; };
const mean = (xs) => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
const r0 = (x) => x == null ? NOT : String(Math.round(x));

// Plain runs per side; prefer the suite both old and new ran (full), else quick.
const files = readdirSync(runsDir).filter((f) => /-plain-r\d+\.json$/.test(f));
const runsOf = (side, suite) => files.filter((f) => f.startsWith(`${side}-${suite}-plain-`)).map((f) => JSON.parse(readFileSync(join(runsDir, f), 'utf8')));
let suite = process.argv[6] || 'full';
const sides = ['old', 'base', 'new'];
// Brain keys and labels come from <store>/brains.json (never named in the repo), ordered by label.
const brainsCfg = JSON.parse(readFileSync(join(store, 'brains.json'), 'utf8'));
const brains = Object.keys(brainsCfg).sort((a, b) => String(brainsCfg[a].label).localeCompare(String(brainsCfg[b].label)));

function lat(side, brain) {
  const runs = runsOf(side, suite);
  if (!runs.length) return null;
  const ms = [], ss = [], tok = [], ssTok = [], ssCodex = [], shortlist = [], turnsN = [];
  for (const r of runs) {
    const b = r.brains.find((x) => x.brain === brain); if (!b) continue;
    for (const t of b.turns) { if (t.exit === 0 && typeof t.ms === 'number') ms.push(t.ms); if (t.parsed?.tokens) tok.push(t.parsed.tokens); }
    for (const s of b.sessionStart || []) { if (s.surface === 'super') { ss.push(s.ms); ssTok.push(s.tokens); } if (s.surface === 'codex') ssCodex.push(s.tokens); }
    if (b.routeStats) { shortlist.push(b.routeStats.shortlist); turnsN.push(b.turns.length); }
  }
  return { n: runs.length, p50: pct(ms, 0.5), p95: pct(ms, 0.95), ssMs: pct(ss, 0.5), tok: mean(tok), ssTok: pct(ssTok, 0.5),
    haikuPerMsg: turnsN.length ? shortlist.reduce((a, b) => a + b, 0) / turnsN.reduce((a, b) => a + b, 0) : null };
}

// Instruction texts: the memory and sleep texts the plan's static criterion names.
const TEXT_GLOBS = (paths) => paths.filter((p) => p === 'skill/SKILL.md' || p === 'skill-agent-core/SKILL.md' || /^agents\/sleep-[^/]+\.md$/.test(p) || /^skill\/references\/sleep[^/]*\.md$/.test(p));
function texts(commit) {
  const all = execFileSync('git', ['-C', wt, 'ls-tree', '-r', '--name-only', commit, '--', 'skill/SKILL.md', 'skill-agent-core', 'agents', 'skill/references'], { encoding: 'utf8' }).trim().split('\n');
  let chars = 0, lines = 0; const used = TEXT_GLOBS(all);
  for (const p of used) { const s = execFileSync('git', ['-C', wt, 'show', `${commit}:${p}`], { encoding: 'utf8', maxBuffer: 64e6 }); chars += s.length; lines += s.split('\n').length; }
  return { tok: Math.ceil(chars / 4), lines, files: used.length };
}
const shortstat = (a, b) => execFileSync('git', ['-C', wt, 'diff', '--shortstat', a, b, '--', 'src', 'dashboard/src'], { encoding: 'utf8' }).trim();

const L = Object.fromEntries(sides.map((s) => [s, Object.fromEntries(brains.map((b) => [b, lat(s, b)]))]));
const cell = (side, key, f = r0) => brains.map((b) => (L[side][b] ? f(L[side][b][key]) : NOT)).join(' · ');
const row = (name, key, f) => `| ${name} | ${cell('old', key, f)} | ${cell('base', key, f)} | ${cell('new', key, f)} |`;

const head = process.argv[5] || 'HEAD';
const tOld = texts(OLD), tBase = texts(BASE), tNew = texts(head);
const out = [];
out.push(`Suite: ${suite} (runs per side: ${sides.map((s) => `${s} ${L[s][brains[0]]?.n ?? 0}`).join(', ')}). Each cell reads A · B. Hook times are measured with 8 turns in parallel, so they are higher than one turn alone; compare old and new, not the absolute value.`);
out.push('');
out.push('| Beside the eight rows | old | base | new |');
out.push('|---|---|---|---|');
out.push('| **Latency** | | | |');
out.push(row('hook p50 per message (ms)', 'p50'));
out.push(row('hook p95 per message (ms)', 'p95'));
out.push(row('session start (ms, Super, Claude)', 'ssMs'));
out.push('| **Cost** | | | |');
out.push(row('injection tokens per message', 'tok'));
out.push(row('session-start tokens (Super, Claude)', 'ssTok'));
out.push(row('in-hook Haiku calls per message', 'haikuPerMsg', (x) => (x == null ? NOT : x.toFixed(2))));
out.push(`| in-hook Haiku USD per message | ${NOT} · ${NOT} | ${NOT} · ${NOT} | ${NOT} · ${NOT} |`);
out.push('| **Complexity** | | | |');
out.push(`| memory + sleep instruction texts (tokens, chars/4) | ${tOld.tok} (${tOld.files} files) | ${tBase.tok} (${tBase.files} files) | ${tNew.tok} (${tNew.files} files) |`);
out.push(`| memory + sleep instruction texts (lines) | ${tOld.lines} | ${tBase.lines} | ${tNew.lines} |`);
out.push(`| changed code lines vs old (src + dashboard/src) | 0 | ${shortstat(OLD, BASE)} | ${shortstat(OLD, head)} |`);
console.log(out.join('\n'));
