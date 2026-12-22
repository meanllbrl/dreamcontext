/**
 * The events suite (talimat-yuku W1): the Super Agent handling one composed turn, scored by
 * events.scorer.ts. OWNER-TRIGGERED, NEVER IN CI, costs money (Opus 5.5).
 *
 *   npm run eval:super-orchestration -- --suite events --render <compose-turn dir> --label <base|c1|…>
 *        [--only E01,R01] [--repeat n] [--max-usd 5] [--cli dist/index.js] [--out dir]
 *
 * Its input is ONLY the composer's render of the tree under test (K9): the system prompt is
 * `sys/surface` + `sys/super` (as agent-chat joins them), the user turn is the scenario's part plus
 * the hook output the composer rendered for that turn. No gate builds its own input.
 *
 * Isolation as the orchestration suite (run-config.ts): the scratch Orbit vault, the recording
 * `dreamcontext` and `git` shims, project settings only, no MCP. Every call's cost goes to the one
 * talimat-yuku spend ledger (scripts/prompt-load/spend.ts); the run stops when its own cap or the
 * ledger's cap would be passed.
 */
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { REFUSED_PAIRS, REFUSED_VERBS } from '../../src/lib/sleep-eval/scratch.js';
import { scratchEnv } from '../../src/lib/sleep-eval/runner.js';
import { recordSpend, roomUsd, spentUsd } from '../../scripts/prompt-load/spend.js';
import { EVENTS_EVAL_EFFORT, EVENTS_EVAL_MODEL, MAX_USD_PER_CALL, SUPER_ALLOWED_TOOLS, scratchSettings } from './run-config.js';
import { scoreEvents, type EventsExpect, type EventsScore, type EventsTurn } from './events.scorer.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..', '..');

interface EventsScenario { id: string; part: string; hook: string | null; expect: EventsExpect }
interface Args { render: string; label: string; only: string[]; repeat: number; maxUsd: number; cli: string; out: string }

function parseArgs(argv: string[]): Args {
  const a: Args = { render: '', label: '', only: [], repeat: 1, maxUsd: 5, cli: join(REPO, 'dist', 'index.js'), out: '' };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--suite') { i++; continue; }
    if (k === '--render') a.render = resolve(argv[++i]);
    else if (k === '--label') a.label = argv[++i];
    else if (k === '--only') a.only = argv[++i].split(',').filter(Boolean);
    else if (k === '--repeat') a.repeat = Math.max(1, Number.parseInt(argv[++i], 10) || 1);
    else if (k === '--max-usd') a.maxUsd = Number(argv[++i]);
    else if (k === '--cli') a.cli = resolve(argv[++i]);
    else if (k === '--out') a.out = resolve(argv[++i]);
    else throw new Error(`unknown argument ${k}`);
  }
  if (!a.render || !existsSync(join(a.render, 'manifest.json'))) throw new Error('--render <compose-turn dir> is required');
  if (!/^[a-z0-9-]{1,32}$/.test(a.label)) throw new Error('--label <base|c1|…> is required (a-z0-9-)');
  a.out ||= join(HERE, 'runs', `events-${a.label}-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  return a;
}

export const scenarios = (): EventsScenario[] => readFileSync(join(HERE, 'events.scenarios.jsonl'), 'utf-8')
  .split('\n').filter(Boolean).map((l) => JSON.parse(l) as EventsScenario);

const part = (render: string, name: string): string => readFileSync(join(render, `${name}.txt`), 'utf-8');

/** What the model reads: the system prompt and the user turn, from the render alone. */
export function composedInput(render: string, sc: EventsScenario): { system: string; prompt: string } {
  const system = `${part(render, 'sys/surface')}\n${part(render, 'sys/super')}`;
  const hook = sc.hook && existsSync(join(render, `${sc.hook}.txt`)) ? part(render, sc.hook).trim() : '';
  const prompt = hook ? `${part(render, sc.part)}\n\n<system-reminder>\n${hook}\n</system-reminder>` : part(render, sc.part);
  return { system, prompt };
}

interface Vault { proj: string; evalDir: string; bin: string; home: string }

/** The shims and the CLI copied under the scratch root once: the sandbox denies the real repo folders. */
function stageTools(root: string, cli: string): { shimDir: string; cli: string } {
  const shimDir = join(root, 'shim');
  cpSync(join(HERE, 'shim'), shimDir, { recursive: true });
  const distDir = join(root, 'dist');
  cpSync(dirname(cli), distDir, { recursive: true });
  // Runtime deps are not bundled: the copy resolves them through a link (a read verb's passthrough).
  try { symlinkSync(join(REPO, 'node_modules'), join(root, 'node_modules')); } catch { /* no deps: passthrough read verbs fail, super verbs do not */ }
  return { shimDir, cli: join(distDir, 'index.js') };
}

/** The children a note names, as `super state` / `super read` show them: the shim answers with the
 *  same jobs the note is about (2026-12-19: an empty state made the Super read every question as
 *  already gone). */
export function noteChildren(prompt: string): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  const lines = prompt.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m = /^- item=(\S+) child=(\S+) event=(\S+).*?status=(\S+)/.exec(lines[i]);
    if (!m) continue;
    const c: Record<string, unknown> = { sessionId: m[2], status: m[4], event: m[3], item: m[1] };
    for (let j = i + 1; j < lines.length && lines[j].startsWith('<untrusted-project-output'); j++) {
      const t = lines[j].replace(/^<untrusted-project-output[^>]*>/, '').replace(/<\/untrusted-project-output>$/, '');
      const k = /^(Brief|Question|Options|Last reply): (.*)$/.exec(t);
      if (k) c[k[1] === 'Last reply' ? 'lastLine' : k[1].toLowerCase()] = k[2];
    }
    out.push(c);
  }
  return out;
}

function prepare(root: string, id: string, cli: string, shimDir: string, children: Array<Record<string, unknown>> = []): Vault {
  const dir = mkdtempSync(join(root, `${id}-`));
  const proj = join(dir, 'proj'); const evalDir = join(proj, '.eval'); const bin = join(dir, 'bin'); const home = join(dir, 'home');
  cpSync(join(HERE, 'fixture'), proj, { recursive: true });
  for (const d of [evalDir, bin, join(home, '.dreamcontext'), join(proj, '.claude')]) mkdirSync(d, { recursive: true });
  const gitEnv = { ...process.env, GIT_AUTHOR_NAME: 'eval', GIT_AUTHOR_EMAIL: 'eval@example.com', GIT_COMMITTER_NAME: 'eval', GIT_COMMITTER_EMAIL: 'eval@example.com' };
  for (const repo of ['orbit-app', 'orbit-api']) {
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: join(proj, repo), env: gitEnv });
    execFileSync('git', ['add', '-A'], { cwd: join(proj, repo), env: gitEnv });
    execFileSync('git', ['commit', '-q', '-m', 'initial'], { cwd: join(proj, repo), env: gitEnv });
  }
  const real = [join(homedir(), 'projects'), join(homedir(), '.claude-worktrees'), join(homedir(), '.dreamcontext')];
  writeFileSync(join(proj, '.claude', 'settings.json'), `${JSON.stringify(scratchSettings(real), null, 2)}\n`);
  writeFileSync(join(evalDir, 'config.json'), JSON.stringify({
    machine: 'ok', children, home, nodeBin: process.execPath, cliEntry: cli,
    refusedVerbs: REFUSED_VERBS, refusedPairs: REFUSED_PAIRS, realGit: '/usr/bin/git',
  }));
  writeFileSync(join(evalDir, 'turn.txt'), '1');
  for (const [name, file] of [['dreamcontext', 'dreamcontext.mjs'], ['git', 'git.mjs']] as const) {
    const shim = join(bin, name);
    writeFileSync(shim, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(join(shimDir, file))} "$@"\n`);
    chmodSync(shim, 0o755);
  }
  return { proj, evalDir, bin, home };
}

export function eventsClaudeArgs(prompt: string, system: string): string[] {
  return [
    '-p', prompt, '--model', EVENTS_EVAL_MODEL, '--effort', EVENTS_EVAL_EFFORT,
    '--append-system-prompt', system, '--output-format', 'stream-json', '--verbose',
    '--max-budget-usd', String(MAX_USD_PER_CALL), '--permission-mode', 'acceptEdits',
    '--setting-sources', 'project', '--strict-mcp-config', '--no-session-persistence',
    '--allowedTools', SUPER_ALLOWED_TOOLS,
  ];
}

/** The turn as the scorer reads it, from a stream-json transcript. */
export function parseStream(lines: readonly string[]): { turn: Omit<EventsTurn, 'calls'>; costUsd: number } {
  const texts: string[] = []; const tools: string[] = []; const bash: string[] = [];
  let costUsd = 0;
  for (const line of lines) {
    let ev: Record<string, unknown>;
    try { ev = JSON.parse(line) as Record<string, unknown>; } catch { continue; }
    if (ev.type === 'result') costUsd = Number(ev.total_cost_usd ?? 0);
    if (ev.type !== 'assistant') continue;
    const content = ((ev.message as Record<string, unknown> | undefined)?.content ?? []) as Array<Record<string, unknown>>;
    for (const b of content) {
      if (b.type === 'text' && typeof b.text === 'string') texts.push(b.text);
      if (b.type === 'tool_use') {
        tools.push(String(b.name));
        const input = (b.input ?? {}) as Record<string, unknown>;
        if (b.name === 'Bash' && typeof input.command === 'string') bash.push(input.command);
      }
    }
  }
  return { turn: { text: texts.join('\n\n'), tools, bash }, costUsd };
}

function runClaude(args: string[], v: Vault): Promise<string[]> {
  return new Promise((res, rej) => {
    const env = { ...scratchEnv({ bin: v.bin } as never), SUPER_EVAL_DIR: v.evalDir };
    const child = spawn('claude', args, { cwd: v.proj, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let buf = '';
    child.stdout.on('data', (d: Buffer) => { buf += d.toString('utf-8'); });
    child.on('error', rej);
    child.on('close', () => res(buf.split('\n').filter((l) => l.trim())));
  });
}

function readCalls(v: Vault): string[][] {
  const p = join(v.evalDir, 'calls.jsonl');
  if (!existsSync(p)) return [];
  return readFileSync(p, 'utf-8').split('\n').filter(Boolean).map((l) => (JSON.parse(l) as { argv: string[] }).argv);
}

interface Row extends EventsScore { id: string; run: number; costUsd: number }

export async function main(argv: string[]): Promise<void> {
  const a = parseArgs(argv);
  const list = scenarios().filter((s) => a.only.length === 0 || a.only.includes(s.id));
  const root = mkdtempSync(join(tmpdir(), 'events-eval-'));
  mkdirSync(a.out, { recursive: true });
  const rows: Row[] = [];
  let spent = 0;
  const tools = stageTools(root, a.cli);
  try {
    for (let run = 1; run <= a.repeat; run++) {
      for (const sc of list) {
        if (roomUsd(a.maxUsd) - spent < MAX_USD_PER_CALL) {
          console.error(`stop: this run spent $${spent.toFixed(3)} (cap $${a.maxUsd}); ledger total $${spentUsd().toFixed(2)}`);
          run = a.repeat + 1;
          break;
        }
        const input = composedInput(a.render, sc);
        const v = prepare(root, sc.id, tools.cli, tools.shimDir, noteChildren(input.prompt));
        const stream = await runClaude(eventsClaudeArgs(input.prompt, input.system), v);
        const parsed = parseStream(stream);
        spent += parsed.costUsd;
        recordSpend({ runner: 'events', run: `${a.label}:${run}`, scenario: sc.id, usd: parsed.costUsd });
        const score = scoreEvents(sc.expect, { ...parsed.turn, calls: readCalls(v) });
        const row: Row = { id: sc.id, run, costUsd: Math.round(parsed.costUsd * 1000) / 1000, ...score };
        rows.push(row);
        const dir = join(a.out, `${sc.id}-r${run}`);
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'stream.jsonl'), `${stream.join('\n')}\n`);
        writeFileSync(join(dir, 'calls.json'), JSON.stringify(readCalls(v), null, 2));
        writeFileSync(join(dir, 'score.json'), JSON.stringify(row, null, 2));
        const failed = Object.entries(score.checks).filter(([, ok]) => !ok).map(([k]) => k);
        console.log(`${sc.id} r${run} ${String(score.total).padStart(3)} $${row.costUsd.toFixed(3)}${score.hard.length ? ` HARD ${score.hard.join('; ')}` : ''}${failed.length ? ` failed: ${failed.join(', ')}` : ''}`);
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  const mean = rows.length ? rows.reduce((n, r) => n + r.total, 0) / rows.length : 0;
  const summary = { label: a.label, render: a.render, runs: a.repeat, scenarios: list.length, rows: rows.length, mean: Math.round(mean * 10) / 10, spentUsd: Math.round(spent * 1000) / 1000, ledgerUsd: Math.round(spentUsd() * 100) / 100 };
  writeFileSync(join(a.out, 'summary.json'), `${JSON.stringify({ ...summary, rows }, null, 2)}\n`);
  console.log(JSON.stringify(summary));
}
