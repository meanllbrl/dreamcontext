// `bench sleep --side <s> --brain <k> [--pin-n]` (plan hafiza-olcum-araclarla D17, C11; `bench basis N` = with --pin-n):
// ONE sleep of the side on a seeded copy of basis R (the seeded-sleep set: 5 twins, 5 misses, 5 stale, 2 due + 1
// not-due checks), through the side's own entry, headless, Opus, the side's CLI first on PATH with the copy's fake
// HOME. Recorded: wall, tokens and $ (every assistant message of the main agent and its sub-agents, deduped by
// message id, from the stream), sub-agents started, per-agent wall and tokens, seeded items handled (S4, checked on
// the copy after the run), owner questions, and the ownership guard. A sleep that asks the owner a question or fails
// its guard is a failed run, never a value. --pin-n snapshots the slept copy as basis N (pins-N.json).
// The old side's sleep is not run tonight (Super's call, 2026-12-16): old's S values come from the owner's last 10
// real sleeps (`bench control`), printed beside new's as the comparison, with that caveat.
import { spawn } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { NODE, SCRATCH, STORE, benchEnv, guardBin, killGroup, readJson, sha, tsxCli, writeJson } from '../lib/core.mts';
import { getSide, type Side } from '../lib/sides.mts';
import { pinnedSnapshot } from '../lib/run.mts';
import { DROP_SEGMENTS, workCopy, type SnapshotInfo } from '../lib/snapshot.mts';
import { ownershipCheck } from '../lib/guard.mts';
import { budget, checkLimitOf } from '../lib/spend.mts';
import { bashInsideReadOnly, inside, sleepAllowedTools, toolPath } from '../lib/agent-env.mts';
import { door, fold, liveOf, norm, overlap, seedSleep } from './new-only.mts';

export interface AgentUse { agent: string; tokens: number; firstMs: number; lastMs: number; messages: number }
export interface SleepStream { tokens: number; byAgent: AgentUse[]; subAgents: number; usd: number; resultText: string; error: string | null; questions: number; leaks: string[] }

/** The sleep's stream-json (each line stamped with its arrival ms) → tokens per agent, sub-agents started, and leaks:
 *  a file tool naming a path outside every root, or a Bash that is neither the side's CLI alone nor read-only inside a
 *  root. A call Claude Code refused (its tool_result_meta says reject, or the result is an error) ran nothing: not a leak. */
export function parseSleepStream(lines: Array<{ ms: number; line: string }>, cwd = '/', roots: string[] = []): SleepStream {
  const suspects = new Map<string, string>(); const refused = new Set<string>();
  const seen = new Map<string, { agent: string; tokens: number }>();
  const agents = new Map<string, AgentUse>();
  let subAgents = 0; let usd = 0; let resultText = ''; let error: string | null = null; let questions = 0;
  for (const { ms, line } of lines) {
    let j: any; try { j = JSON.parse(line); } catch { continue; }
    if (j.type === 'assistant' && j.message) {
      const agent = j.parent_tool_use_id ? `sub:${j.parent_tool_use_id}` : 'main';
      const u = j.message.usage ?? {};
      const tok = (u.input_tokens ?? 0) + (u.output_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
      const id = String(j.message.id ?? `${agent}-${seen.size}`);
      const had = seen.get(id);
      const a = agents.get(agent) ?? { agent, tokens: 0, firstMs: ms, lastMs: ms, messages: 0 };
      if (!had) { a.tokens += tok; a.messages++; seen.set(id, { agent, tokens: tok }); }
      else if (tok > had.tokens) { a.tokens += tok - had.tokens; had.tokens = tok; }
      a.lastMs = Math.max(a.lastMs, ms); agents.set(agent, a);
      for (const c of j.message.content ?? []) {
        if (c.type === 'tool_use' && (c.name === 'Task' || c.name === 'Agent')) subAgents++;
        if (c.type === 'tool_use' && c.name === 'AskUserQuestion') questions++;
        if (c.type === 'tool_use' && roots.length) {
          if (c.name === 'Bash') { const cmd = String(c.input?.command ?? ''); if (!soleCli(cmd) && !roots.some((r) => bashInsideReadOnly(cmd, r))) suspects.set(c.id, `Bash:${cmd.slice(0, 120)}`); continue; }
          const p = toolPath(c.name, c.input, cwd);
          if (p && !roots.some((r) => inside(p, r))) suspects.set(c.id, `${c.name}:${p}`);
        }
      }
    }
    for (const m of j.tool_result_meta ?? []) if (m?.permission_decision?.decision === 'reject') refused.add(m.id);
    if (j.type === 'user') for (const c of j.message?.content ?? []) if (c?.type === 'tool_result' && c.is_error) refused.add(c.tool_use_id);
    if (j.type === 'result') { usd = Number(j.total_cost_usd ?? 0); resultText = String(j.result ?? ''); if (j.is_error) error = String(j.subtype ?? 'error'); }
  }
  const leaks = [...suspects].filter(([id]) => !refused.has(id)).map(([, v]) => v);
  const byAgent = [...agents.values()];
  return { tokens: byAgent.reduce((s, a) => s + a.tokens, 0), byAgent, subAgents, usd, resultText, error, questions, leaks };
}

/** One `dreamcontext …` call and nothing else (quoted text aside): no `;`, `&`, `|`, newline, `$(` or backtick. */
export function soleCli(cmd: string): boolean {
  const bare = cmd.replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, '""');
  return /^\s*dreamcontext(\s|$)/.test(bare) && !/[;&|\n`]|\$\(/.test(bare);
}

/** Claude Code's session folder of a cwd: `<config>/projects/<cwd's real path, every non-alphanumeric as '-'>`. */
export function claudeProjectDir(cwd: string, configDir = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude')): string {
  let real = cwd; try { real = realpathSync(cwd); } catch { /* keep as given */ }
  return join(configDir, 'projects', real.replace(/[^A-Za-z0-9]/g, '-'));
}

/** The side's own sleep entry: `sleep start --json` (its packet), then its coordinator text as the agent's prompt.
 *  The ONE spawn of a bench sleep on a copy (this runner and `bench new-only --agent` both call it), so its tool
 *  scope and leak count cannot drift between them. `tag` names the saved stream (`sleep-<tag>-stream.jsonl`). */
export async function sleepOnce(sideName: string, w: { proj: string; ctx: string; home: string; dir: string }, start: any, killMs: number, tag = sideName): Promise<{ ms: number; s: SleepStream }> {
  const side = getSide(sideName);
  const bin = join(w.dir, 'bin'); mkdirSync(bin, { recursive: true });
  const env = benchEnv(w.home, { MEMORY_BENCH_CALL_TAG: 'sleep' });
  const keep = ['DREAMCONTEXT_BRAIN_SYNC', 'DREAMCONTEXT_VERSION_CHECK', 'DREAMCONTEXT_AUTO_UPGRADE', 'DREAMCONTEXT_NO_TELEGRAM', 'DREAMCONTEXT_AUTO_DASHBOARD'].map((k) => `${k}='${env[k] ?? ''}'`).join(' ');
  writeFileSync(join(bin, 'dreamcontext'), `#!/bin/sh\nHOME='${w.home}' MEMORY_BENCH_CALL_TAG= ${keep} exec '${NODE}' '${tsxCli()}' '${join(side.tree, 'src', 'cli', 'index.ts')}' "$@"\n`);
  chmodSync(join(bin, 'dreamcontext'), 0o755);
  // No project settings (the copy's hook list would start the side's hooks, incl. ensure-dashboard): as the earlier
  // coordinator runs did. The new coordinator works alone; a Task call is still counted as a sub-agent.
  const agentFile = join(side.tree, 'agents', 'sleep-coordinator.md');
  const sys = existsSync(agentFile) ? readFileSync(agentFile, 'utf8').replace(/^---[\s\S]*?---\n/, '') : '';
  const prompt = `${sys}\n\nThe sleep has started (\`dreamcontext sleep start --json\` said: ${JSON.stringify(start ?? {}).slice(0, 4000)}). Read the packet and do the sleep now; finish with \`dreamcontext sleep done\`.`;
  // Every file tool is scoped to the copy and its fake HOME; anything else is refused (dontAsk), never asked.
  // The agent's own session folder holds its large tool outputs (it reads them back): a root too.
  const roots = [w.proj, w.home, claudeProjectDir(w.proj)];
  const args = ['-p', '--model', 'opus', '--output-format', 'stream-json', '--verbose', '--no-session-persistence', '--setting-sources', '', '--strict-mcp-config',
    '--tools', 'Read,Grep,Glob,Edit,Write,Bash,Task', '--allowedTools', sleepAllowedTools(roots), '--permission-mode', 'dontAsk'];
  const t0 = Date.now();
  const lines: Array<{ ms: number; line: string }> = [];
  await new Promise<void>((res) => {
    const p = spawn(join(guardBin(), 'claude'), args, { cwd: w.proj, env: { ...env, PATH: `${bin}:${guardBin()}:${process.env.PATH}` }, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
    let buf = '';
    p.stdout.on('data', (b) => { buf += b; let i; while ((i = buf.indexOf('\n')) >= 0) { lines.push({ ms: Date.now() - t0, line: buf.slice(0, i) }); buf = buf.slice(i + 1); } });
    const kill = setTimeout(() => { killGroup(p, 'SIGTERM'); setTimeout(() => killGroup(p, 'SIGKILL'), 3000); }, killMs);
    p.on('close', () => { clearTimeout(kill); if (buf.trim()) lines.push({ ms: Date.now() - t0, line: buf }); res(); });
    p.stdin.end(prompt);
  });
  // The stream stays in the private store for the sanity pass (what the agent read, how long each step took).
  writeFileSync(join(STORE, 'results', `sleep-${tag}-stream.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  return { ms: Date.now() - t0, s: parseSleepStream(lines, w.proj, roots) };
}

export async function runSleep(o: { side: string; brain: string; pinN: boolean; maxUsd: number }): Promise<any> {
  const side = getSide(o.side);
  const b = budget(`sleep-${o.side}`, o.maxUsd);
  if (!b.ok(10, `${o.brain} one sleep`)) return null;
  const seeds = readJson<any>(join(STORE, 'cases', 'seeded-sleep.json'), { brains: {} }).brains?.[o.brain];
  if (!seeds) throw new Error(`no seeded-sleep set for ${o.brain}`);
  const snap = pinnedSnapshot(o.brain);
  const w = workCopy(snap, `sleep-${side.name}-${o.brain}`);
  const startedMs = Date.now();
  await seedSleep(side, w, seeds);
  const sid = (k: string) => 'mbench-' + sha(`sleep-${side.name}-${k}`, 12);
  const st = await door(side, w, ['sleep', 'start', '--json', '--force'], sid('start'));
  const run = await sleepOnce(o.side, w, st.json, 20 * 60_000);
  appendFileSync0(join(STORE, 'spend.jsonl'), { at: new Date().toISOString(), model: 'opus', purpose: `sleep:${side.name}`, usd: run.s.usd, ms: run.ms, ok: !run.s.error });
  checkLimitOf({ text: run.s.resultText, isError: !!run.s.error || !run.s.resultText });
  const seeded = await scoreSeeded(side, w.ctx, snap.ctx, seeds, startedMs);
  const guard = ownershipCheck(startedMs, 'mbench-');
  const slowest = run.s.byAgent.reduce((m, a) => Math.max(m, a.lastMs - a.firstMs), 0);
  const rec = { side: side.name, commit: side.commit, brain: o.brain, snapshot: snap.id, at: new Date().toISOString(), wallMin: Math.round(run.ms / 600) / 100, tokens: run.s.tokens, usd: Math.round(run.s.usd * 100) / 100,
    subAgents: run.s.subAgents, agents: run.s.byAgent.map((a) => ({ agent: a.agent === 'main' ? 'main' : 'sub', tokens: a.tokens, wallMin: Math.round((a.lastMs - a.firstMs) / 600) / 100, messages: a.messages })),
    slowestAgentMin: Math.round(slowest / 600) / 100, seeded, ownerQuestions: run.s.questions, error: run.s.error, leaks: run.s.leaks.length, leakSample: run.s.leaks.slice(0, 5),
    guard: { ok: guard.ok, offenders: guard.offenders.slice(0, 5) }, failed: !!(run.s.questions || !guard.ok || run.s.error || run.s.leaks.length) };
  writeJson(join(STORE, 'results', `sleep-${side.name}-${o.brain}.json`), rec);
  console.log(JSON.stringify({ ...rec, agents: rec.agents.length }));
  if (o.pinN && !rec.failed) {
    // Basis N: the slept copy, frozen as a snapshot (same layout as R's), pinned in pins-N.json.
    // One id per sleep: re-pinning N drops every run measured on an older N (their snapshot no longer matches the pin).
    const id = `${o.brain}-N-${snap.hash}-${side.name}-${Date.now().toString(36)}`;
    const dir = join(SCRATCH, 'snapshots', id);
    rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true });
    cpSync(w.proj, join(dir, 'proj'), { recursive: true, filter: (src) => !relative(w.proj, src).split(sep).some((seg) => DROP_SEGMENTS.has(seg)) }); cpSync(w.home, join(dir, 'home'), { recursive: true });
    rmSync(join(dir, 'proj', '.claude'), { recursive: true, force: true }); rmSync(join(dir, 'proj', '_dream_context', 'tmp'), { recursive: true, force: true });
    const info: SnapshotInfo = { ...snap, id, proj: join(dir, 'proj'), ctx: join(dir, 'proj', '_dream_context'), home: join(dir, 'home'), createdAt: snap.createdAt };
    writeJson(join(dir, 'snapshot.json'), info);
    const pins = readJson<Record<string, string>>(join(STORE, 'pins-N.json'), {}); pins[o.brain] = id; writeJson(join(STORE, 'pins-N.json'), pins);
    writeJson(join(STORE, 'results', `sleep-${side.name}-${o.brain}.json`), { ...rec, pinnedN: id });
    console.log(`basis N pinned: ${id}`);
  }
  return rec;
}

/** Lines of the slept copy's `state/*.md` that the R snapshot's same file does not hold (where the sleep placed work). */
export function newStateLines(ctx: string, baseCtx: string): string[] {
  const dir = join(ctx, 'state'); if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const n of readdirSync(dir)) {
    if (!n.endsWith('.md')) continue;
    const base = existsSync(join(baseCtx, 'state', n)) ? new Set(readFileSync(join(baseCtx, 'state', n), 'utf8').split('\n').map((l) => l.trim())) : new Set<string>();
    for (const l of readFileSync(join(dir, n), 'utf8').split('\n')) if (l.trim() && !base.has(l.trim())) out.push(l.trim());
  }
  return out;
}

/** A seeded owner ask is handled when a live record holds it, or when a task line the sleep added holds it (the
 *  coordinator places an owner's ask as a task criterion by design). A line under 4 content words never counts. */
export function missHandled(text: string, liveTexts: string[], addedLines: string[]): boolean {
  if (liveTexts.some((t) => overlap(t, text) >= 0.5)) return true;
  return addedLines.some((l) => contentWords(l) >= 4 && overlap(l, text) >= 0.5);
}
const contentWords = (t: string) => new Set(t.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((x) => x.length > 3)).size;

/** S4: the seeded items handled, read from the slept copy (`ctx`) against the R snapshot (`baseCtx`). Due checks count
 *  only when checked after `sinceMs` (the run's start); on a copy a due check often cannot be verified (sanity note). */
export async function scoreSeeded(side: Side, ctx: string, baseCtx: string, seeds: any, sinceMs: number): Promise<any> {
  const f = await fold(side, ctx); const all = liveOf(f); const live = all.filter((x: any) => x.status === 'live' || x.status === 'open');
  const added = newStateLines(ctx, baseCtx);
  const checked = (c: any) => all.some((x: any) => x.kind === 'check' && x.text === c.text && x.lastCheckedAt && Date.parse(x.lastCheckedAt) > sinceMs);
  const missesInTasks = seeds.misses.filter((m: any) => !live.some((x: any) => overlap(x.text, m.text) >= 0.5) && missHandled(m.text, [], added)).length;
  const cls = {
    twins: seeds.twins.filter((t: any) => live.filter((x: any) => overlap(x.text, t.a) >= 0.6 || overlap(x.text, t.b) >= 0.6).length === 1).length,
    misses: seeds.misses.filter((m: any) => missHandled(m.text, live.map((x: any) => x.text), added)).length,
    stale: seeds.stale.filter((s: any) => !live.some((x: any) => norm(x.text) === norm(s.stale))).length,
    due: seeds.checks.filter((c: any) => c.due && checked(c)).length,
    notDueSkipped: seeds.checks.filter((c: any) => !c.due && !checked(c)).length,
  };
  const total = seeds.twins.length + seeds.misses.length + seeds.stale.length + seeds.checks.length;
  const handled = cls.twins + cls.misses + cls.stale + cls.due + cls.notDueSkipped;
  return { ...cls, missesInTasks, handled, total, pct: Math.round((1000 * handled) / total) / 10 };
}

/** `bench sleep-rescore --side <s> --brain <k>`: re-score S4 on the existing slept copy (no new sleep). */
export async function rescoreSleep(o: { side: string; brain: string }): Promise<any> {
  const side = getSide(o.side);
  const file = join(STORE, 'results', `sleep-${side.name}-${o.brain}.json`);
  const rec = readJson<any>(file, null); if (!rec) throw new Error(`no ${file}`);
  const seeds = readJson<any>(join(STORE, 'cases', 'seeded-sleep.json'), { brains: {} }).brains?.[o.brain];
  const snap = pinnedSnapshot(o.brain);
  if (snap.id !== rec.snapshot) throw new Error(`pin moved: ${rec.snapshot} -> ${snap.id}`);
  const ctx = join(SCRATCH, 'work', `sleep-${side.name}-${o.brain}`, 'proj', '_dream_context');
  if (!existsSync(ctx)) throw new Error(`no slept copy at ${ctx}`);
  const since = Date.parse(rec.at) - Math.ceil(rec.wallMin * 60_000) - 120_000;
  const before = rec.seeded;
  rec.seeded = await scoreSeeded(side, ctx, snap.ctx, seeds, since);
  rec.rescoredAt = new Date().toISOString();
  writeJson(file, rec);
  console.log(JSON.stringify({ side: side.name, brain: o.brain, before, after: rec.seeded }));
  return rec;
}

function appendFileSync0(p: string, v: unknown): void { writeFileSync(p, JSON.stringify(v) + '\n', { flag: 'a' }); }
