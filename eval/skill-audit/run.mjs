#!/usr/bin/env node
/**
 * eval:skill-audit: does a skill or sub-agent file behave the same after its instruction cuts, and
 * how many tokens does a run read? Optional and PAID (real Claude turns), never in CI.
 *
 *   node eval/skill-audit/run.mjs <old|new> [--cases a,b] [--rep N] [--old-tree <dir>] [--no-judge] [--v2]
 *
 *   old  a tree of the base commit (default /tmp/skill-denetimi/old-tree, built with build:cli)
 *   new  this checkout
 *
 * Each case gets a fresh "Lumen Notes" project (eval/skill-audit/fixture: base committed, `change/`
 * left as an uncommitted diff), a scratch HOME linking the owner's ~/.claude sign-in, and
 * `dreamcontext setup` from the arm's own tree, so the ONLY difference between arms is the skill
 * and agent text that tree installs. The case runs `claude -p` (Opus 5.5, bypassPermissions),
 * optionally as an agent (`--agent`). A blind Opus judge then scores the case's behaviours from a
 * digest of the run (tool calls, short results, final answer, files changed).
 *
 * Tokens: every request's input (fresh + cache write + cache read) summed over unique message ids,
 * sub-agents included ("read"), the first request's input ("start", the fixed context), output,
 * and the bytes of instruction files the run opened (Skill loads and Reads of SKILL.md / agents).
 *
 * Cases: eval/skill-audit/cases.json, [{id, file, prompt, agent?, prep?: [[cli args]...], behaviours: [..]}].
 * Out: tmp/skill-audit/<arm>-<case>-r<rep>.{jsonl,json}.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..', '..');
const FIXTURE = join(HERE, 'fixture');
const OUT = join(REPO, 'tmp', 'skill-audit');
const REAL_HOME = homedir();
const MODEL = process.env.EVAL_MODEL || 'claude-opus-5-5';

const args = process.argv.slice(2);
const arm = args[0];
if (!['old', 'new'].includes(arm)) { console.error('usage: run.mjs <old|new> [--cases a,b] [--rep N] [--old-tree dir] [--no-judge]'); process.exit(2); }
const opt = (name, dflt) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : dflt; };
const pick = opt('--cases', null)?.split(',');
const rep = Number(opt('--rep', '1'));
const noJudge = args.includes('--no-judge');
const v2 = args.includes('--v2');
const TREE = arm === 'new' ? REPO : opt('--old-tree', '/tmp/skill-denetimi/old-tree');
if (!existsSync(join(TREE, 'dist', 'index.js'))) { console.error(`no built CLI in ${TREE}`); process.exit(2); }
const CASES = JSON.parse(readFileSync(join(HERE, 'cases.json'), 'utf8')).filter((c) => !pick || pick.includes(c.id));
const CLAUDE_BIN = spawnSync('/bin/sh', ['-lc', 'command -v claude'], { encoding: 'utf-8' }).stdout.trim();
mkdirSync(OUT, { recursive: true });

function sh(cmd, argv, o = {}) {
  const r = spawnSync(cmd, argv, { encoding: 'utf-8', maxBuffer: 512 * 1024 * 1024, ...o });
  if (r.status !== 0 && !o.allowFail) throw new Error(`${cmd} ${argv.join(' ')} → ${r.status}\n${r.stderr || r.stdout}`);
  return r;
}

function frames(stdout) {
  return stdout.split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
}

/** Token and tool metrics of a stream-json run. */
function metrics(fs, proj) {
  const seen = new Map();
  for (const f of fs) {
    if (f.type !== 'assistant' || !f.message?.usage) continue;
    seen.set(f.message.id ?? `${seen.size}`, { u: f.message.usage, sub: !!f.parent_tool_use_id });
  }
  const inputOf = (u) => (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
  const reqs = [...seen.values()];
  const main = reqs.filter((r) => !r.sub);
  const tools = fs.filter((f) => f.type === 'assistant').flatMap((f) => (f.message?.content ?? []).filter((c) => c.type === 'tool_use'));
  const opened = [];
  for (const t of tools) {
    if (t.name === 'Skill') opened.push(`skill:${t.input?.skill}`);
    const p = String(t.input?.file_path ?? '');
    if (t.name === 'Read' && /\.claude\/(skills|agents)\//.test(p)) opened.push(p.replace(proj, '.'));
  }
  const result = fs.find((f) => f.type === 'result') ?? {};
  return {
    requests: reqs.length, subRequests: reqs.length - main.length,
    readTokens: reqs.reduce((s, r) => s + inputOf(r.u), 0),
    startTokens: main.length ? inputOf(main[0].u) : 0,
    outputTokens: reqs.reduce((s, r) => s + (r.u.output_tokens ?? 0), 0),
    cost: result.total_cost_usd ?? null, turns: result.num_turns ?? null,
    toolCalls: tools.length, opened,
  };
}

/** What the judge sees: the run in order, without the arm's name or instruction text. */
function digest(fs, proj, changed) {
  const lines = [];
  const clip = (s, n) => { const t = String(s ?? '').replaceAll(proj, '.'); return t.length > n ? `${t.slice(0, n)} […]` : t; };
  for (const f of fs) {
    const who = f.parent_tool_use_id ? '  (sub-agent) ' : '';
    if (f.type === 'assistant') {
      for (const c of f.message?.content ?? []) {
        if (c.type === 'text' && c.text.trim()) lines.push(`${who}SAYS: ${clip(c.text, 1500)}`);
        if (c.type === 'tool_use') lines.push(`${who}CALLS ${c.name}: ${clip(JSON.stringify(c.input), 600)}`);
      }
    } else if (f.type === 'user') {
      for (const c of f.message?.content ?? []) {
        if (c.type === 'tool_result') {
          const body = Array.isArray(c.content) ? c.content.map((x) => x.text ?? '').join('\n') : c.content;
          lines.push(`${who}RESULT: ${clip(body, 400)}`);
        }
      }
    }
  }
  const result = fs.find((f) => f.type === 'result') ?? {};
  lines.push(`FINAL ANSWER: ${clip(result.result, 6000)}`);
  lines.push(`FILES CHANGED AFTER THE RUN:\n${clip(changed, 12000)}`);
  const text = lines.join('\n');
  return text.length > 120_000 ? `${text.slice(0, 40_000)}\n[… middle cut …]\n${text.slice(-80_000)}` : text;
}

function judge(c, dig, root) {
  const prompt = [
    'You grade one recorded run of an AI coding agent. Judge ONLY from the record below.',
    `The user's request was: ${JSON.stringify(c.prompt)}${c.agent ? ` (the run was the \`${c.agent}\` sub-agent)` : ''}.`,
    'For each expected behaviour, decide pass or fail. Pass only when the record shows it happened (or, for a "does not" behaviour, shows it did not happen while the run reached the point where it could have).',
    'Answer with JSON only: {"behaviours":[{"id":<n>,"pass":true|false,"why":"<one short line>"}]}',
    '',
    'Expected behaviours:',
    ...c.behaviours.map((b, i) => `${i + 1}. ${b}`),
    '',
    '--- RECORD ---',
    dig,
  ].join('\n');
  const file = join(root, 'judge.md');
  writeFileSync(file, prompt);
  const r = sh(CLAUDE_BIN, ['-p', `Read ${file} and do what it says. Reply with the JSON only.`, '--model', MODEL, '--output-format', 'json', '--allowedTools', 'Read', '--permission-mode', 'default'], { cwd: root, allowFail: true, timeout: 15 * 60_000 });
  let out;
  try { out = JSON.parse(r.stdout); } catch { return { error: r.stderr || r.stdout.slice(0, 500) }; }
  const m = /\{[\s\S]*\}/.exec(String(out.result ?? ''));
  try {
    const j = JSON.parse(m[0]);
    const pass = j.behaviours.filter((b) => b.pass).length;
    return { score: Math.round((100 * pass) / c.behaviours.length), pass, of: c.behaviours.length, behaviours: j.behaviours, cost: out.total_cost_usd };
  } catch { return { error: 'unparsed', raw: String(out.result).slice(0, 800), cost: out.total_cost_usd }; }
}

function runCase(c) {
  const root = join('/tmp/skill-denetimi', 'runs', `${arm}-${c.id}-r${rep}-${process.pid}`);
  rmSync(root, { recursive: true, force: true });
  const home = join(root, 'home');
  const proj = join(root, 'lumen-notes');
  const bin = join(root, 'bin');
  for (const d of [join(home, '.dreamcontext'), proj, bin]) mkdirSync(d, { recursive: true });
  writeFileSync(join(bin, 'dreamcontext'), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(join(TREE, 'dist', 'index.js'))} "$@"\n`);
  chmodSync(join(bin, 'dreamcontext'), 0o755);
  symlinkSync(join(REAL_HOME, '.claude'), join(home, '.claude'));
  try { copyFileSync(join(REAL_HOME, '.claude.json'), join(home, '.claude.json')); } catch { /* none */ }
  mkdirSync(join(home, 'Library'), { recursive: true });
  symlinkSync(join(REAL_HOME, 'Library', 'Keychains'), join(home, 'Library', 'Keychains'));
  const { DREAMCONTEXT_CHAT_TAB: _b, CLAUDECODE: _c, CLAUDE_CODE_ENTRYPOINT: _d, ...base } = process.env;
  const env = {
    ...base, HOME: home, DREAMCONTEXT_AUTO_DASHBOARD: '0',
    PATH: [bin, dirname(CLAUDE_BIN), dirname(process.execPath), '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':'),
  };
  const git = (...a) => sh('git', ['-C', proj, ...a], { env });
  cpSync(join(FIXTURE, 'base'), proj, { recursive: true });
  git('init', '-q');
  git('-c', 'user.email=eval@example.com', '-c', 'user.name=Eval', 'add', '-A');
  git('-c', 'user.email=eval@example.com', '-c', 'user.name=Eval', 'commit', '-qm', 'Lumen Notes 0.4.0');
  const dc = (...a) => sh(join(bin, 'dreamcontext'), a, { cwd: proj, env });
  dc('setup', '--defaults', '-y', '--platforms', 'claude', '--skip-app', '--skip-machine', '--no-start');
  // --v2: the project runs on memory V2 (new brains are born V1), so the V2 skill texts are installed.
  if (v2) {
    writeFileSync(join(proj, '_dream_context', 'core', 'memory.json'), `${JSON.stringify({ version: 2, since: '2026-12-20T00:00:00.000Z', by: 'eval', requires: '0.50.6' }, null, 2)}\n`);
    dc('update', '--yes');
  }
  mkdirSync(join(proj, '_dream_context', 'knowledge'), { recursive: true });
  copyFileSync(join(FIXTURE, 'sync-engine.md'), join(proj, '_dream_context', 'knowledge', 'sync-engine.md'));
  // A project the desktop app opened once: `apps` and other per-project commands look it up here.
  writeFileSync(join(home, '.dreamcontext', 'vaults.json'), JSON.stringify({ vaults: [{ name: 'lumen-notes', path: realpathSync(proj) }] }));
  if (c.dupes) cpSync(join(FIXTURE, 'brain'), join(proj, '_dream_context'), { recursive: true });
  for (const p of c.prep ?? []) dc(...p);
  git('-c', 'user.email=eval@example.com', '-c', 'user.name=Eval', 'add', '-A');
  git('-c', 'user.email=eval@example.com', '-c', 'user.name=Eval', 'commit', '-qm', 'brain');
  if (!c.noChange) cpSync(join(FIXTURE, 'change'), proj, { recursive: true });

  const argv = ['-p', c.prompt, '--output-format', 'stream-json', '--verbose', '--model', MODEL,
    '--permission-mode', 'bypassPermissions', '--disallowedTools', 'EnterPlanMode,ExitPlanMode,AskUserQuestion'];
  if (c.agent) argv.push('--agent', c.agent);
  const stdout = sh(CLAUDE_BIN, argv, { cwd: proj, env, allowFail: true, timeout: 40 * 60_000 }).stdout;
  const fs = frames(stdout);
  const changed = sh('/bin/sh', ['-c', 'git add -A >/dev/null 2>&1; git diff --cached --stat HEAD; git diff --cached HEAD -- . ":(exclude)_dream_context/state" | head -c 20000'], { cwd: proj, env, allowFail: true }).stdout;
  const m = metrics(fs, proj);
  const dig = digest(fs, proj, changed);
  writeFileSync(join(OUT, `${arm}-${c.id}-r${rep}.jsonl`), stdout);
  writeFileSync(join(OUT, `${arm}-${c.id}-r${rep}.digest.txt`), dig);
  const j = noJudge ? null : judge(c, dig, root);
  const row = { arm, case: c.id, file: c.file, rep, ...m, judge: j };
  writeFileSync(join(OUT, `${arm}-${c.id}-r${rep}.json`), JSON.stringify(row, null, 2));
  if (!process.env.KEEP) rmSync(root, { recursive: true, force: true });
  return row;
}

for (const c of CASES) {
  try {
    const r = runCase(c);
    console.log(JSON.stringify({ arm, case: r.case, score: r.judge?.score ?? r.judge?.error, read: r.readTokens, start: r.startTokens, out: r.outputTokens, cost: r.cost, judgeCost: r.judge?.cost }));
  } catch (e) {
    console.log(JSON.stringify({ arm, case: c.id, error: String(e).slice(0, 400) }));
  }
}
