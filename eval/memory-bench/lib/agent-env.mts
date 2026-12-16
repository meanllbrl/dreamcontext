// The T layer's environment (plan hafiza-olcum-araclarla C1): a real `claude -p` agent answers a case on a
// work copy of a brain snapshot, with the SIDE's own hooks (session start + per-message injection), the side's
// own `dreamcontext` skill and CLI, and read-only tools scoped to the copy.
//
// Isolation (invariant): only the login comes from the real ~/.claude (the guard `claude` shim); every read or
// search is path-scoped to the copy by the allow list; Bash runs only `dreamcontext` (the per-run bin, the side's
// CLI with the copy's fake HOME and the snapshot's clock); a tool_use whose path resolves outside the copy and was
// not refused fails the case as `leak`. Pure helpers here (unit-tested); the runner is runners/agent.mts.
import { chmodSync, cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { NODE, clockShim, tsxCli } from './core.mts';

export interface AgentCopy { dir: string; proj: string; ctx: string; home: string; bin: string; hookLog: string }

/** Both spellings of a scratch path: macOS resolves /tmp to /private/tmp, and the agent may print either. */
export function spellings(p: string): string[] {
  const a = resolve(p);
  const out = new Set([a]);
  if (a.startsWith('/private/tmp/')) out.add(a.slice('/private'.length));
  else if (a.startsWith('/tmp/')) out.add('/private' + a);
  return [...out];
}

/** The allow list: Read/Grep/Glob under the copy only, Bash only `dreamcontext`. Absolute rule paths are `//abs`. */
export function allowedTools(proj: string): string {
  const rules: string[] = [];
  for (const p of spellings(proj)) for (const t of ['Read', 'Grep', 'Glob']) rules.push(`${t}(/${p}/**)`);
  rules.push('Bash(dreamcontext:*)', 'Bash(dreamcontext *)');
  return rules.join(' ');
}

/** The bench sleep's allow list: Read/Grep/Glob/Edit/Write only under the given roots (the copy and its fake HOME),
 *  Bash only `dreamcontext`, Task. Run with `--permission-mode dontAsk`, so anything else is refused, never asked. */
export function sleepAllowedTools(roots: string[]): string {
  const rules: string[] = [];
  for (const r of roots) for (const p of spellings(r)) for (const t of ['Read', 'Grep', 'Glob', 'Edit', 'Write']) rules.push(`${t}(/${p}/**)`);
  rules.push('Bash(dreamcontext:*)', 'Bash(dreamcontext *)', 'Task');
  return rules.join(' ');
}

/** The claude argv of one T case (cwd = the copy's project dir). */
export function agentArgs(proj: string, model: string, maxTurns = 12): string[] {
  return ['-p', '--model', model, '--output-format', 'stream-json', '--verbose', '--setting-sources', 'project',
    '--strict-mcp-config', '--no-session-persistence', '--max-turns', String(maxTurns),
    '--tools', 'Read,Grep,Glob,Bash', '--allowedTools', allowedTools(proj), '--permission-mode', 'dontAsk'];
}

/** The per-run bin: `dreamcontext` = the side's CLI with the copy's fake HOME, the snapshot's clock and the bench's
 *  route server; `dc-hook` = the same, teeing the hook's output into the copy's hook log (what the agent was given). */
export function writeBin(o: { bin: string; home: string; tree: string; clock: string | null; port: number; hookLog: string; guardBin: string }): void {
  mkdirSync(o.bin, { recursive: true });
  mkdirSync(o.hookLog, { recursive: true });
  const env = [
    `HOME='${o.home}'`, `DREAMCONTEXT_DASHBOARD_PORT='${o.port}'`, `DREAMCONTEXT_BRAIN_SYNC=0`, `DREAMCONTEXT_VERSION_CHECK=0`,
    `DREAMCONTEXT_AUTO_UPGRADE=0`, `DREAMCONTEXT_NO_TELEGRAM=1`, `DREAMCONTEXT_AUTO_DASHBOARD=0`, `GH_TOKEN=`, `GITHUB_TOKEN=`, `MEMORY_BENCH_CALL_TAG=`,
    `PATH='${o.guardBin}':"$PATH"`,
    ...(o.clock ? [`MEMORY_BENCH_CLOCK='${o.clock}'`, `NODE_OPTIONS='--import ${pathToFileURL(clockShim()).href}'`] : []),
  ].join(' ');
  const cli = `'${NODE}' '${tsxCli()}' '${join(o.tree, 'src', 'cli', 'index.ts')}'`;
  writeFileSync(join(o.bin, 'dreamcontext'), `#!/bin/sh\n# memory-bench T: the side's CLI on this copy (fake HOME, pinned clock).\n${env} exec ${cli} "$@"\n`);
  writeFileSync(join(o.bin, 'dc-hook'), `#!/bin/sh\n# memory-bench T: a hook of the side, its output kept for the record.\nin=$(cat)\nout=$(printf '%s' "$in" | ${env} ${cli} "$@")\ncode=$?\nprintf '%s' "$out" > '${o.hookLog}'/$(date +%s)-$$-"$2"-"$3".txt\nprintf '%s' "$out"\nexit $code\n`);
  for (const f of ['dreamcontext', 'dc-hook']) chmodSync(join(o.bin, f), 0o755);
}

/** The copy's project settings: the side's SessionStart (+ its parts) and UserPromptSubmit hooks, through dc-hook. */
export function agentSettings(bin: string, parts: boolean, hooksOff = false): Record<string, unknown> {
  if (hooksOff) return { hooks: {} };
  const h = (args: string) => ({ hooks: [{ type: 'command', command: `'${join(bin, 'dc-hook')}' hook ${args}`, timeout: 90 }] });
  return {
    hooks: {
      SessionStart: [h('session-start'), ...(parts ? [h('session-start-part 2'), h('session-start-part 3')] : [])],
      UserPromptSubmit: [h('user-prompt-submit')],
    },
  };
}

/** Lay the T case out: the copy's .claude (settings + the side's skill), its bin. The copy itself is made by the caller. */
export function prepareCopy(o: { proj: string; dir: string; home: string; tree: string; clock: string | null; port: number; guardBin: string; parts: boolean; hooksOff?: boolean }): AgentCopy {
  const bin = join(o.dir, 'bin'); const hookLog = join(o.dir, 'hook-out');
  writeBin({ bin, home: o.home, tree: o.tree, clock: o.clock, port: o.port, hookLog, guardBin: o.guardBin });
  const dotc = join(o.proj, '.claude');
  rmSync(dotc, { recursive: true, force: true });
  mkdirSync(join(dotc, 'skills'), { recursive: true });
  writeFileSync(join(dotc, 'settings.json'), JSON.stringify(agentSettings(bin, o.parts, o.hooksOff), null, 2) + '\n');
  const skill = join(o.tree, 'skill');
  if (existsSync(skill)) cpSync(skill, join(dotc, 'skills', 'dreamcontext'), { recursive: true });
  return { dir: o.dir, proj: o.proj, ctx: join(o.proj, '_dream_context'), home: o.home, bin, hookLog };
}

// ── reading the stream ─────────────────────────────────────────────────────────

export interface TurnUsage { id: string; input: number; output: number; cacheRead: number; cacheWrite: number; context: number }
export interface ToolUse { id: string; name: string; input: any; isError: boolean; resultBytes: number; denied: boolean; path: string | null; outside: boolean }
export interface AgentRecord {
  answer: string; answerLine: string | null; toolCalls: number; byTool: Record<string, number>; bash: string[]; filesRead: string[];
  bytesRead: number; turns: TurnUsage[]; tokens: number; peakContext: number; usd: number; seconds: number; numTurns: number;
  leaks: string[]; attemptsOutside: string[]; skills: string[] | null; hooksSeen: string[]; error: string | null;
}

const PATH_KEYS: Record<string, string[]> = { Read: ['file_path'], Edit: ['file_path'], Write: ['file_path'], MultiEdit: ['file_path'], NotebookEdit: ['notebook_path'], Grep: ['path'], Glob: ['path'] };

/** Where a tool_use points: its path argument (relative = under cwd). Glob's absolute pattern counts too. */
export function toolPath(name: string, input: any, cwd: string): string | null {
  for (const k of PATH_KEYS[name] ?? []) if (typeof input?.[k] === 'string' && input[k]) return isAbsolute(input[k]) ? resolve(input[k]) : resolve(cwd, input[k]);
  if (name === 'Glob' && typeof input?.pattern === 'string' && isAbsolute(input.pattern)) return resolve(input.pattern.replace(/[*?[{].*$/, '') || '/');
  return null;
}

export function inside(p: string, root: string): boolean {
  const roots = spellings(root);
  const ps = spellings(p);
  return ps.some((x) => roots.some((r) => x === r || x.startsWith(r + '/')));
}

/** A Bash command the guard allows: `dreamcontext …` alone (no chaining into another program). */
export function bashAllowed(cmd: string): boolean {
  const c = cmd.trim();
  if (!/^dreamcontext(\s|$)/.test(c)) return false;
  const rest = c.replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, '""');
  return !/[;&|`]|\$\(/.test(rest.replace(/\s2>&1\s*$/, '').replace(/\s\|\s*(head|tail|grep|sed|wc)\b[^|;&]*$/, ''));
}

/** Read-only programs Claude Code itself lets run in the working directory (no write, no network). */
const RO = new Set(['cd', 'ls', 'pwd', 'which', 'echo', 'cat', 'head', 'tail', 'grep', 'rg', 'wc', 'sed', 'find', 'sort', 'uniq', 'cut', 'tr', 'awk', 'dreamcontext', 'true', 'test', '[']);

/** A Bash command that is NOT a leak although not `dreamcontext` alone: every segment runs a read-only program (or
 *  the side's CLI), nothing substitutes a command, no `sed -i` / `find -exec|-delete` / output redirect into a file,
 *  and every absolute or home path it names lies inside `root` (the copy) or is /dev/null. */
export function bashInsideReadOnly(cmd: string, root: string): boolean {
  const c = cmd.replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, (q) => q.replace(/[;&|<>`$()]/g, ' '));
  if (/(^|\s)(\d?>{1,2})\s*(?!&|\/dev\/null)\S/.test(c.replace(/\d?>&\d/g, ''))) return false;
  // The shell expands `~` only unquoted: a quoted "~%80" in a note is text, an unquoted ~ goes home.
  if (/(^|[\s=:])~/.test(cmd.replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, '""'))) return false;
  // A command substitution is checked like any other segment: its program must be read-only too.
  for (const seg of c.replace(/\$\(|`|\)/g, ';').split(/&&|\|\||[;|\n]/)) {
    const w = seg.trim().replace(/^(\w+=\S*\s*)+/, '').split(/\s+/).filter(Boolean);
    if (!w.length) continue;
    const prog = w[0].replace(/^.*\//, '');
    if (!RO.has(prog)) return false;
    if (prog === 'cd' && w.length === 1) return false; // `cd` alone goes home, outside the copy
    if (w.some((x) => /(^|\/)\.\.(\/|$)/.test(x))) return false; // a step up may leave the copy
    if (prog === 'sed' && w.some((x) => /^-i/.test(x))) return false;
    if (prog === 'find' && w.some((x) => /^-(exec|execdir|delete|ok|fprint)/.test(x))) return false;
  }
  const paths = cmd.match(/(?:^|[\s'"=])(~\/[^\s'";|&]*|\/[^\s'";|&]+)/g) ?? [];
  // A bare '/' is prose ("a / b" in a quoted note), not a path: it names no file.
  return paths.map((p) => p.replace(/^[\s'"=]/, '')).every((p) => p === '/' || p === '/dev/null' || (!p.startsWith('~') && inside(p, root)));
}

export function parseAnswerLine(text: string): string | null {
  const m = /(?:^|\n)\s*\**ANSWER\**\s*:\s*\**\s*([\s\S]*?)\s*$/i.exec(text);
  return m ? m[1].trim().slice(0, 2000) : null;
}

/** One T session's stream-json → its record. `cwd` = the copy's project dir (the leak root). */
export function parseAgentStream(stream: string, cwd: string): AgentRecord {
  const rec: AgentRecord = { answer: '', answerLine: null, toolCalls: 0, byTool: {}, bash: [], filesRead: [], bytesRead: 0, turns: [], tokens: 0, peakContext: 0,
    usd: 0, seconds: 0, numTurns: 0, leaks: [], attemptsOutside: [], skills: null, hooksSeen: [], error: null };
  const uses = new Map<string, ToolUse>();
  const usage = new Map<string, TurnUsage>();
  for (const line of stream.split('\n')) {
    if (!line.trim()) continue;
    let j: any; try { j = JSON.parse(line); } catch { continue; }
    if (j.type === 'system' && j.subtype === 'init') { rec.skills = Array.isArray(j.skills) ? j.skills.map(String) : null; continue; }
    if (j.type === 'system' && /hook/.test(String(j.subtype ?? ''))) { rec.hooksSeen.push(String(j.hook_name ?? j.hook_event ?? j.subtype)); continue; }
    if (j.type === 'assistant' && j.message) {
      const m = j.message; const id = String(m.id ?? usage.size);
      const u = m.usage ?? {};
      const t: TurnUsage = { id, input: u.input_tokens ?? 0, output: u.output_tokens ?? 0, cacheRead: u.cache_read_input_tokens ?? 0, cacheWrite: u.cache_creation_input_tokens ?? 0, context: 0 };
      t.context = t.input + t.cacheRead + t.cacheWrite;
      const had = usage.get(id);
      if (!had || t.output >= had.output) usage.set(id, t);
      for (const c of m.content ?? []) if (c.type === 'tool_use') {
        const p = toolPath(c.name, c.input, cwd);
        uses.set(c.id, { id: c.id, name: c.name, input: c.input, isError: false, resultBytes: 0, denied: false, path: p, outside: p ? !inside(p, cwd) : false });
      }
      continue;
    }
    if (j.type === 'user' && j.message?.content && Array.isArray(j.message.content)) {
      for (const c of j.message.content) if (c.type === 'tool_result') {
        const u = uses.get(c.tool_use_id); if (!u) continue;
        const text = typeof c.content === 'string' ? c.content : Array.isArray(c.content) ? c.content.map((x: any) => x.text ?? '').join('') : '';
        u.isError = !!c.is_error; u.resultBytes = Buffer.byteLength(text);
        u.denied = u.isError && /permission|not allowed|denied|haven't granted|requires approval|refused/i.test(text);
      }
      continue;
    }
    if (j.type === 'result') {
      rec.answer = String(j.result ?? ''); rec.usd = Number(j.total_cost_usd ?? 0); rec.seconds = Math.round(Number(j.duration_ms ?? 0) / 100) / 10;
      rec.numTurns = Number(j.num_turns ?? 0); if (j.is_error) rec.error = String(j.subtype ?? 'error');
    }
  }
  for (const u of uses.values()) {
    rec.toolCalls++; rec.byTool[u.name] = (rec.byTool[u.name] ?? 0) + 1;
    if (u.name === 'Bash') {
      const cmd = String(u.input?.command ?? ''); rec.bash.push(cmd.slice(0, 300));
      if (!bashAllowed(cmd) && !bashInsideReadOnly(cmd, cwd) && !u.denied && !u.isError) rec.leaks.push(`bash:${cmd.slice(0, 120)}`);
    }
    if (u.name === 'Read' && u.path && !u.outside && !u.isError) rec.filesRead.push(u.path);
    if (!u.isError) rec.bytesRead += u.resultBytes;
    if (u.outside) { rec.attemptsOutside.push(`${u.name}:${u.path}`); if (!u.denied && !u.isError) rec.leaks.push(`${u.name}:${u.path}`); }
  }
  rec.turns = [...usage.values()];
  rec.tokens = rec.turns.reduce((a, t) => a + t.input + t.output + t.cacheRead + t.cacheWrite, 0);
  rec.peakContext = rec.turns.reduce((a, t) => Math.max(a, t.context), 0);
  rec.answerLine = parseAnswerLine(rec.answer);
  return rec;
}
