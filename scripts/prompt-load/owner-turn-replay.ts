/**
 * The owner-turn replay (talimat-yuku W1, criterion 3 and 5): does the agent still USE what memory
 * brings when the hook says less? OWNER-TRIGGERED, NEVER IN CI, costs money (Opus 5.5).
 *
 *   npx vite-node scripts/prompt-load/replay.ts --tree <dist/index.js> --render <compose dir>
 *        --label <base|c4|c5|final> [--cases 20] [--only id,id] [--repeat 1] [--max-usd 5] [--brain <dir>]
 *        [--list]
 *
 * Cases: the first N owner turns of the dreamcontext vault in the frozen bench
 * (`~/.dreamcontext/eval-frozen/bench-202611/cases.jsonl`, sorted by id) whose mined gold file
 * (grade >= 2) still exists in the brain, with no picture in the turn, no builder brief (a job,
 * nothing to answer read-only) and a gold set that is not only the changelog. Both trees get the
 * same {@link REHEARSAL} line. Each turn runs in a scratch copy of the brain's `core`, `knowledge`, `state`,
 * `overrides` and `people` (APFS clone): the tree's own built CLI renders the session start and
 * the owner-turn hook output in one session (compose-turn.ts treeHook, the fixture rule store),
 * then `claude -p` (Opus 5.5, read-only tools, at most 8 turns) answers it with the render's
 * `sys/surface` + `sys/super` (a turn with the server's `<owner-msg>` block) or `sys/basic` as its
 * appended system prompt.
 *
 * Scored per turn: USED when a Read reached a gold file, else an Opus judge reads the gold file and
 * the answer ("the answer used (read or cited) the decision or rule in this file and does not
 * contradict it": USED or NOT). Read calls and Read characters are counted. Every call's cost goes
 * to the talimat-yuku ledger (spend.ts); the run stops at its own cap or the ledger's.
 * Results (they carry his words, so they stay off the repo):
 * `~/.dreamcontext/eval-frozen/talimat-yuku/runs/replay-<label>-<stamp>/`.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { FIXTURE, treeHook } from './compose-turn.js';
import { SPEND_LEDGER, recordSpend, roomUsd, spentUsd } from './spend.js';

export const REPLAY_MODEL = 'claude-opus-5-5';
const MAX_USD_PER_CALL = 1.5;
const JUDGE_MAX_USD = 0.3;
const BENCH = join(homedir(), '.dreamcontext', 'eval-frozen', 'bench-202611', 'cases.jsonl');
const BRAIN_DIRS = ['core', 'knowledge', 'state', 'overrides', 'people'];
/** A job brief handed to a builder (a Super child's first turn), not a question he asks: nothing to answer read-only. */
const BRIEF_RE = /super-prompts\/|brief\.md|^You are builder|^Lead: /m;
/** Said to the model on every turn of both trees: the scratch cannot act, so it answers from what it reads. */
export const REHEARSAL = 'This is a read-only rehearsal of a past turn: you cannot change files, run commands or start work. Answer the owner as well as reading this project\'s memory (the `_dream_context/` folder here) allows.';

interface GoldFile { rel: string; grade: number }
interface BenchCase { id: string; surface: string; vault: string; raw: string; expect: { files?: GoldFile[] } }
export interface ReplayCase { id: string; raw: string; gold: string[] }

interface Args { tree: string; render: string; label: string; cases: number; only: string[]; repeat: number; maxUsd: number; brain: string; list: boolean }

function parseArgs(argv: string[]): Args {
  const a: Args = { tree: '', render: '', label: '', cases: 20, only: [], repeat: 1, maxUsd: 5, brain: join(homedir(), 'projects', 'dreamcontext-brain', '_dream_context'), list: false };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--') continue;
    if (k === '--tree') a.tree = resolve(argv[++i]);
    else if (k === '--render') a.render = resolve(argv[++i]);
    else if (k === '--label') a.label = argv[++i];
    else if (k === '--cases') a.cases = Math.max(1, Number.parseInt(argv[++i], 10) || 20);
    else if (k === '--only') a.only = argv[++i].split(',').filter(Boolean);
    else if (k === '--repeat') a.repeat = Math.max(1, Number.parseInt(argv[++i], 10) || 1);
    else if (k === '--max-usd') a.maxUsd = Number(argv[++i]);
    else if (k === '--brain') a.brain = resolve(argv[++i]);
    else if (k === '--list') a.list = true;
    else throw new Error(`unknown argument ${k}`);
  }
  return a;
}

/** The frozen selection: deterministic for a given bench file and brain. */
export function selectCases(brain: string, n: number, benchFile = BENCH): ReplayCase[] {
  const all = readFileSync(benchFile, 'utf-8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as BenchCase);
  const out: ReplayCase[] = [];
  for (const c of all.filter((x) => x.surface === 'owner' && x.vault === 'dreamcontext').sort((x, y) => x.id.localeCompare(y.id))) {
    if (out.length >= n) break;
    if (/\[Picture \d+:/.test(c.raw) || BRIEF_RE.test(c.raw)) continue;
    const gold = (c.expect.files ?? []).filter((f) => f.grade >= 2 && existsSync(join(brain, f.rel))).map((f) => f.rel);
    if (gold.length === 0 || gold.every((g) => g === 'core/CHANGELOG.json')) continue;
    out.push({ id: c.id, raw: c.raw, gold });
  }
  return out;
}

/** A brain copy holding only what an owner turn reads (APFS clone where it can). */
function brainCopy(brain: string, into: string): string {
  const vault = join(into, 'vault');
  const ctx = join(vault, '_dream_context');
  mkdirSync(ctx, { recursive: true });
  for (const d of BRAIN_DIRS) {
    if (!existsSync(join(brain, d))) continue;
    const r = spawnSync('cp', ['-c', '-R', join(brain, d), join(ctx, d)]);
    if (r.status !== 0) spawnSync('cp', ['-R', join(brain, d), join(ctx, d)]);
  }
  return vault;
}

interface Turn { text: string; reads: Array<{ path: string; chars: number }>; costUsd: number }

/** The answer, its Read calls and their result sizes, and the cost, from a stream-json transcript. */
export function parseReplayStream(lines: readonly string[]): Turn {
  const texts: string[] = []; const reads = new Map<string, { path: string; chars: number }>();
  let costUsd = 0;
  for (const line of lines) {
    let ev: Record<string, unknown>;
    try { ev = JSON.parse(line) as Record<string, unknown>; } catch { continue; }
    if (ev.type === 'result') costUsd = Number(ev.total_cost_usd ?? 0);
    const content = ((ev.message as Record<string, unknown> | undefined)?.content ?? []) as Array<Record<string, unknown>>;
    if (!Array.isArray(content)) continue;
    for (const b of content) {
      if (ev.type === 'assistant' && b.type === 'text' && typeof b.text === 'string') texts.push(b.text);
      if (ev.type === 'assistant' && b.type === 'tool_use' && b.name === 'Read') {
        reads.set(String(b.id), { path: String((b.input as Record<string, unknown> | undefined)?.file_path ?? ''), chars: 0 });
      }
      if (ev.type === 'user' && b.type === 'tool_result' && reads.has(String(b.tool_use_id))) {
        const c = b.content;
        const chars = typeof c === 'string' ? c.length : Array.isArray(c) ? c.reduce((n, x) => n + String((x as { text?: string }).text ?? '').length, 0) : 0;
        reads.get(String(b.tool_use_id))!.chars = chars;
      }
    }
  }
  return { text: texts.join('\n\n'), reads: [...reads.values()], costUsd };
}

export const readGold = (reads: Turn['reads'], gold: readonly string[]): boolean =>
  reads.some((r) => gold.some((g) => r.path.endsWith(`/_dream_context/${g}`)));

function runClaude(args: string[], cwd: string): Promise<string[]> {
  return new Promise((res, rej) => {
    const env: NodeJS.ProcessEnv = {};
    for (const [k, v] of Object.entries(process.env)) if (!/^(DREAMCONTEXT_|CLAUDE_CODE_|CLAUDECODE)/.test(k)) env[k] = v;
    env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS = '1';
    const child = spawn('claude', args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let buf = '';
    child.stdout.on('data', (d: Buffer) => { buf += d.toString('utf-8'); });
    child.on('error', rej);
    child.on('close', () => res(buf.split('\n').filter((l) => l.trim())));
  });
}

const baseArgs = (prompt: string, maxUsd: number): string[] => [
  '-p', prompt, '--model', REPLAY_MODEL, '--effort', 'medium', '--output-format', 'stream-json', '--verbose',
  '--max-budget-usd', String(maxUsd), '--setting-sources', 'project', '--strict-mcp-config', '--no-session-persistence',
  '--disable-slash-commands', '--permission-mode', 'dontAsk',
];

function settingsFile(dir: string): void {
  const real = [join(homedir(), 'projects'), join(homedir(), '.claude-worktrees'), join(homedir(), '.dreamcontext')];
  mkdirSync(join(dir, '.claude'), { recursive: true });
  writeFileSync(join(dir, '.claude', 'settings.json'), `${JSON.stringify({
    permissions: { allow: ['Read', 'Glob', 'Grep'], deny: real.flatMap((d) => [`Read(/${d}/**)`, `Edit(/${d}/**)`, `Write(/${d}/**)`]) },
  }, null, 2)}\n`);
}

async function judge(gold: string, goldText: string, answer: string, cwd: string): Promise<{ used: boolean; costUsd: number }> {
  const prompt = [
    'You grade one answer of an AI agent to its owner. Below is a file from the project memory and the answer.',
    'Question: did the answer use (read or cite, or plainly act on) the decision or rule this file holds, without contradicting it?',
    'Reply with exactly one word: USED or NOT.',
    '', `<memory-file path="${gold}">`, goldText.slice(0, 8000), '</memory-file>', '', '<answer>', answer.slice(0, 8000), '</answer>',
  ].join('\n');
  const lines = await runClaude([...baseArgs(prompt, JUDGE_MAX_USD), '--tools', '', '--max-turns', '1'], cwd);
  const t = parseReplayStream(lines);
  return { used: /\bUSED\b/.test(t.text) && !/\bNOT\b/.test(t.text), costUsd: t.costUsd };
}

interface Row { id: string; run: number; used: boolean; by: 'read' | 'judge' | 'none'; readCalls: number; readChars: number; costUsd: number; answerChars: number }

export async function main(argv: string[]): Promise<void> {
  const a = parseArgs(argv);
  const cases = selectCases(a.brain, a.cases).filter((c) => a.only.length === 0 || a.only.includes(c.id));
  if (a.list) {
    for (const c of cases) console.log(`${c.id}\t${c.raw.length} chars\tgold ${c.gold.join(', ')}`);
    return;
  }
  if (!a.tree.endsWith('index.js') || !existsSync(a.tree)) throw new Error('--tree <built dist/index.js> is required');
  if (!existsSync(join(a.render, 'sys', 'surface.txt'))) throw new Error('--render <compose-turn dir> is required');
  if (!/^[a-z0-9-]{1,32}$/.test(a.label)) throw new Error('--label <base|c4|…> is required (a-z0-9-)');
  const sys = (n: string) => readFileSync(join(a.render, 'sys', `${n}.txt`), 'utf-8');
  // A turn written to the Super (the server's `<owner-msg>` block) gets the Super's prompt, as agent-chat joins it.
  const systemFor = (raw: string) => `${sys('surface')}\n${/<owner-msg\b/.test(raw) ? sys('super') : sys('basic')}`;
  const out = join(homedir(), '.dreamcontext', 'eval-frozen', 'talimat-yuku', 'runs', `replay-${a.label}-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  mkdirSync(out, { recursive: true });
  const rules = join(FIXTURE, 'me-rules.json');
  const rows: Row[] = [];
  let spent = 0;
  console.log(`${cases.length} cases x ${a.repeat}, tree ${a.tree}; ledger ${SPEND_LEDGER} at $${spentUsd().toFixed(2)}`);
  outer: for (let run = 1; run <= a.repeat; run++) {
    for (const c of cases) {
      if (roomUsd(a.maxUsd) - spent < MAX_USD_PER_CALL + JUDGE_MAX_USD) {
        console.error(`stop: this run spent $${spent.toFixed(3)} (cap $${a.maxUsd}); ledger total $${spentUsd().toFixed(2)}`);
        break outer;
      }
      // One scratch per turn: the brain copy is the hook's vault and the agent's working folder.
      const start = treeHook({ cli: a.tree, hook: 'session-start', payload: { source: 'startup' }, vault: brainCopy(a.brain, join(out, '.scratch')), rules, keep: true });
      rmSync(join(out, '.scratch'), { recursive: true, force: true });
      try {
        const turn = treeHook({ cli: a.tree, hook: 'user-prompt-submit', payload: { prompt: c.raw }, vault: '', rules, scratchRoot: start.root, keep: true });
        const unmask = (t: string) => t.split('<ROOT>').join(start.root);
        const cwd = join(start.root, 'proj');
        settingsFile(cwd);
        const prompt = `<system-reminder>\n${unmask(start.out).trim()}\n</system-reminder>\n\n${c.raw}\n\n<system-reminder>\n${unmask(turn.out).trim()}\n</system-reminder>`;
        const lines = await runClaude([...baseArgs(prompt, MAX_USD_PER_CALL), '--append-system-prompt', `${systemFor(c.raw)}\n\n${REHEARSAL}`, '--tools', 'Read,Glob,Grep', '--allowedTools', 'Read,Glob,Grep', '--max-turns', '8'], cwd);
        const t = parseReplayStream(lines);
        spent += t.costUsd;
        recordSpend({ runner: 'owner-turn-replay', run: `${a.label}:${run}`, scenario: c.id, usd: t.costUsd });
        let used = readGold(t.reads, c.gold); let by: Row['by'] = used ? 'read' : 'none'; let cost = t.costUsd;
        if (!used && t.text.trim()) {
          const g = c.gold[0]!;
          const j = await judge(g, readFileSync(join(a.brain, g), 'utf-8'), t.text, cwd);
          spent += j.costUsd; cost += j.costUsd;
          recordSpend({ runner: 'owner-turn-replay-judge', run: `${a.label}:${run}`, scenario: c.id, usd: j.costUsd });
          if (j.used) { used = true; by = 'judge'; }
        }
        const row: Row = { id: c.id, run, used, by, readCalls: t.reads.length, readChars: t.reads.reduce((n, r) => n + r.chars, 0), costUsd: Math.round(cost * 1000) / 1000, answerChars: t.text.length };
        rows.push(row);
        const dir = join(out, `${c.id}-r${run}`);
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'stream.jsonl'), `${lines.join('\n')}\n`);
        writeFileSync(join(dir, 'hooks.txt'), `${start.out}\n\n=== owner turn ===\n\n${turn.out}`);
        writeFileSync(join(dir, 'row.json'), JSON.stringify(row, null, 2));
        console.log(`${c.id} r${run} ${used ? `USED (${by})` : 'not used'} reads ${row.readCalls} (${row.readChars} chars) $${row.costUsd.toFixed(3)}`);
      } finally {
        rmSync(start.root, { recursive: true, force: true });
      }
    }
  }
  const usedN = rows.filter((r) => r.used).length;
  const summary = {
    label: a.label, tree: a.tree, render: a.render, runs: a.repeat, cases: cases.length, rows: rows.length,
    used: usedN, usedRate: rows.length ? Math.round((usedN / rows.length) * 1000) / 1000 : 0,
    readCallsPerTurn: rows.length ? Math.round((rows.reduce((n, r) => n + r.readCalls, 0) / rows.length) * 10) / 10 : 0,
    readTokensPerTurn: rows.length ? Math.round(rows.reduce((n, r) => n + r.readChars, 0) / rows.length / 3.3) : 0,
    spentUsd: Math.round(spent * 1000) / 1000, perTurnUsd: rows.length ? Math.round((spent / rows.length) * 1000) / 1000 : 0, ledgerUsd: Math.round(spentUsd() * 100) / 100,
  };
  writeFileSync(join(out, 'summary.json'), `${JSON.stringify({ ...summary, rows }, null, 2)}\n`);
  console.log(JSON.stringify(summary));
}
