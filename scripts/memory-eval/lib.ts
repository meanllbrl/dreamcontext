// Shared plumbing of the memory measurement (plan hafiza-sirali, W1): paths, private IO, hashing,
// the spend guard (booked before a call, settled after) and the one `claude -p` runner (fixed containment,
// plan hafiza-en-iyi SG6).
//
// Measurement code only: nothing here is imported by `src/`. Owner data lives under
// ~/.dreamcontext/eval-frozen/dc-202611/ and never enters the repo; only a synthetic fixture does.

import { appendFileSync, chmodSync, closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const EPOCH = 'dc-202611';
export const T0 = '2026-11-13T00:03:52.150Z';
/** Changelog headings and "the turn's day" are the owner's local (+03:00) dates; `at` is UTC. */
export const LOCAL_OFFSET_MS = 3 * 3600_000;
/** A vault's name as the owner's registry and the legacy set's data name it (never written in source). */
export type VaultName = string;

export const realHome = (): string => process.env.MEMORY_EVAL_HOME ?? homedir();
export const epochDir = (home = realHome()): string => join(home, '.dreamcontext', 'eval-frozen', EPOCH);
export const goldDir = (home = realHome()): string => join(epochDir(home), 'gold');
export const fixedDir = (home = realHome()): string => join(epochDir(home), 'fixed');
export const transcriptsDir = (home = realHome()): string => join(fixedDir(home), 'transcripts');
/** S0: the 13 Nov frozen copy. */
export const s0Dir = (v: string, home = realHome()): string => join(epochDir(home), 'vaults', v);
/** S1: the text snapshot of the legacy set's live brains made at G1 (fixed-set.ts). */
export const s1Dir = (v: string, home = realHome()): string => join(fixedDir(home), 'S1', v);
/** Where turn clones live: the existing vector-seed path (`isUnderEvalFrozenDir` passes there). */
export const cloneRootDir = (home = realHome()): string => join(home, '.dreamcontext', 'eval-frozen', `${EPOCH}-t`);
export const spendLedgerPath = (home = realHome()): string => join(fixedDir(home), 'spend.jsonl');
export const setJsonPath = (home = realHome()): string => join(fixedDir(home), 'set.json');
export const resultsDir = (home = realHome()): string => join(fixedDir(home), 'results');

/**
 * The legacy set's vaults, read from its own data: the folder names of the frozen S0 copy
 * (`<epoch>/vaults/<name>`). No vault name lives in source (plan hafiza-en-iyi SG1).
 */
export function legacyVaults(home = realHome()): VaultName[] {
  const dir = join(epochDir(home), 'vaults');
  try {
    return readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
  } catch { return []; }
}

/** A vault's brain repo (its project folder, holding `_dream_context/`), from the registry ~/.dreamcontext/vaults.json; null when not registered. */
export function brainRepoOf(vault: VaultName, home = homedir()): string | null {
  try {
    const reg = JSON.parse(readFileSync(join(home, '.dreamcontext', 'vaults.json'), 'utf-8')) as { vaults?: Array<{ name?: unknown; path?: unknown }> };
    const hit = (reg.vaults ?? []).find((v) => v?.name === vault && typeof v.path === 'string' && v.path);
    return hit ? (hit.path as string) : null;
  } catch { return null; }
}

// ─── IO ─────────────────────────────────────────────────────────────────────

export function mkdir0700(dir: string): string {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

export function write0600(path: string, text: string | Buffer): void {
  mkdir0700(dirname(path));
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  writeFileSync(tmp, text, { mode: 0o600 });
  renameSync(tmp, path);
}

export function append0600(path: string, line: string): void {
  mkdir0700(dirname(path));
  appendFileSync(path, line.endsWith('\n') ? line : `${line}\n`, { encoding: 'utf-8', mode: 0o600 });
}

export function readJsonl<T = unknown>(path: string): T[] {
  if (!existsSync(path)) return [];
  const out: T[] = [];
  for (const line of readFileSync(path, 'utf-8').split('\n')) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line) as T); } catch { /* torn line */ }
  }
  return out;
}

export function writeJsonl(path: string, rows: readonly unknown[]): void {
  write0600(path, rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : ''));
}

export const sha256 = (data: string | Buffer): string => createHash('sha256').update(data).digest('hex');
export const sha256File = (path: string): string => sha256(readFileSync(path));

/** Stable JSON (sorted keys) so a hash never depends on insertion order. */
export function stableJson(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).sort().filter((k) => o[k] !== undefined).map((k) => `${JSON.stringify(k)}:${stableJson(o[k])}`).join(',')}}`;
}

/** The owner's local calendar day of a UTC instant (`YYYY-MM-DD`). */
export function localDay(at: string | number): string {
  const ms = typeof at === 'number' ? at : Date.parse(at);
  return new Date(ms + LOCAL_OFFSET_MS).toISOString().slice(0, 10);
}

export function freeBytes(dir: string): number {
  let d = dir;
  while (!existsSync(d) && dirname(d) !== d) d = dirname(d);
  const r = spawnSync('df', ['-k', d], { encoding: 'utf-8' });
  const line = (r.stdout || '').trim().split('\n').pop() ?? '';
  const kb = Number(line.split(/\s+/)[3]);
  return Number.isFinite(kb) ? kb * 1024 : 0;
}

export const MIN_FREE_BYTES = 2 * 1024 ** 3;

export class DiskFullError extends Error {}

/** Every clone is preceded by this: at least 2 GB free, or it stops and says so. */
export function requireFreeDisk(dir: string, min = MIN_FREE_BYTES, free: (d: string) => number = freeBytes): void {
  const have = free(dir);
  if (have < min) {
    throw new DiskFullError(`Only ${(have / 1024 ** 3).toFixed(1)} GB free under ${dir}; a clone needs at least ${(min / 1024 ** 3).toFixed(0)} GB. Free some disk and run again.`);
  }
}

// ─── Args ───────────────────────────────────────────────────────────────────

export class Args {
  readonly flags = new Map<string, string | true>();
  readonly rest: string[] = [];
  constructor(argv: readonly string[] = process.argv.slice(2)) {
    for (let i = 0; i < argv.length; i++) {
      const a = argv[i]!;
      if (!a.startsWith('--')) { this.rest.push(a); continue; }
      const eq = a.indexOf('=');
      if (eq > 0) { this.flags.set(a.slice(2, eq), a.slice(eq + 1)); continue; }
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) { this.flags.set(a.slice(2), next); i++; } else this.flags.set(a.slice(2), true);
    }
  }
  has(k: string): boolean { return this.flags.has(k); }
  str(k: string, d = ''): string { const v = this.flags.get(k); return typeof v === 'string' ? v : d; }
  num(k: string, d: number): number { const n = Number(this.flags.get(k)); return Number.isFinite(n) ? n : d; }
}

export function isMain(metaUrl: string): boolean {
  return process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(metaUrl);
}

// ─── Spend guard ────────────────────────────────────────────────────────────

/**
 * One ledger for every paid call of this measurement. A call BOOKS its per-call limit before it
 * starts (so parallel calls cannot each pass the cap) and SETTLES with its real cost after. A
 * booking with no settle line (a killed run) counts at its booked limit.
 */
export interface SpendEntry { at: string; id: string; script: string; kind: 'book' | 'settle'; usd: number; note?: string }

export function ledgerTotal(path: string): { spent: number; open: number; total: number } {
  const book = new Map<string, number>();
  const settle = new Map<string, number>();
  for (const e of readJsonl<SpendEntry>(path)) {
    if (e.kind === 'book') book.set(e.id, e.usd);
    else if (e.kind === 'settle') settle.set(e.id, e.usd);
  }
  let spent = 0; let open = 0;
  for (const [id, usd] of book) {
    if (settle.has(id)) spent += settle.get(id)!;
    else open += usd;
  }
  for (const [id, usd] of settle) if (!book.has(id)) spent += usd;
  return { spent, open, total: spent + open };
}

export class SpendGuard {
  private announced = false;
  constructor(readonly o: { script: string; capUsd: number; ledger?: string; confirm: boolean; log?: (s: string) => void }) {}
  get ledger(): string { return this.o.ledger ?? spendLedgerPath(); }
  /** Print the estimate first; a paid run also needs `--confirm`. */
  announce(calls: number, perCallUsd: number, perCallMaxUsd: number, what: string): string {
    const t = ledgerTotal(this.ledger);
    const text = [
      `ESTIMATE ${this.o.script}: ${what}: ${calls} calls x about $${perCallUsd.toFixed(3)} = about $${(calls * perCallUsd).toFixed(2)} (each booked at $${perCallMaxUsd.toFixed(2)}).`,
      `Ledger: $${t.spent.toFixed(2)} spent, $${t.open.toFixed(2)} booked and unsettled; this run's cap $${this.o.capUsd.toFixed(2)}.`,
      this.o.confirm ? 'Confirmed (--confirm): running.' : 'Not confirmed: add --confirm to run. Nothing was spent.',
    ].join('\n');
    (this.o.log ?? console.log)(text);
    this.announced = true;
    return text;
  }
  /** Cap applies to what THIS script's run books, measured from the ledger state at construction. */
  private base: number | null = null;
  book(id: string, maxUsd: number, note?: string): void {
    if (!this.announced) throw new Error('spend guard: no estimate printed yet');
    if (!this.o.confirm) throw new Error('spend guard: not confirmed (--confirm)');
    const fd = openSync(`${this.ledger}.lock`, 'a'); closeSync(fd);
    const t = ledgerTotal(this.ledger);
    if (this.base === null) this.base = t.total;
    if (t.total - this.base + maxUsd > this.o.capUsd + 1e-9) {
      throw new Error(`spend guard: this run has booked $${(t.total - this.base).toFixed(2)}; one more call up to $${maxUsd.toFixed(2)} would cross its cap $${this.o.capUsd.toFixed(2)}`);
    }
    append0600(this.ledger, JSON.stringify({ at: new Date().toISOString(), id, script: this.o.script, kind: 'book', usd: maxUsd, note } satisfies SpendEntry));
  }
  settle(id: string, usd: number): void {
    append0600(this.ledger, JSON.stringify({ at: new Date().toISOString(), id, script: this.o.script, kind: 'settle', usd: Number.isFinite(usd) && usd > 0 ? usd : 0 } satisfies SpendEntry));
  }
  /** What this run has booked so far (spent + open). */
  runTotal(): number {
    const t = ledgerTotal(this.ledger).total;
    return this.base === null ? 0 : t - this.base;
  }
}

// ─── claude -p ──────────────────────────────────────────────────────────────

/** Never Fable for these evals (soul: sub-agents run on Opus). */
export const OPUS = 'claude-opus-5-5';

export interface ClaudeRun { ok: boolean; result: string; costUsd: number; sessionId: string; durationMs: number; timedOut: boolean; stdout: string; stderr: string; code: number | null }

export function parseClaudeJson(stdout: string): { result: string; costUsd: number; sessionId: string; isError: boolean } {
  const tryObj = (s: string): Record<string, unknown> | null => { try { const v = JSON.parse(s); return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null; } catch { return null; } };
  let obj = tryObj(stdout.trim());
  if (!obj || obj.type !== 'result') {
    obj = null;
    for (const line of stdout.split('\n').reverse()) {
      const v = tryObj(line.trim());
      if (v && v.type === 'result') { obj = v; break; }
    }
  }
  if (!obj) return { result: '', costUsd: 0, sessionId: '', isError: true };
  return {
    result: typeof obj.result === 'string' ? obj.result : '',
    costUsd: Number(obj.total_cost_usd ?? 0) || 0,
    sessionId: typeof obj.session_id === 'string' ? obj.session_id : '',
    isError: obj.is_error === true,
  };
}

/** The calling session's Claude and dreamcontext variables never reach a measured run. */
export function cleanEnv(extra: Record<string, string> = {}, base: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) {
    if (v === undefined) continue;
    if (k.startsWith('CLAUDE') || k.startsWith('DREAMCONTEXT_') || k === 'CODEX_THREAD_ID' || k === 'NODE_OPTIONS' || k === 'GH_TOKEN' || k === 'GITHUB_TOKEN' || k.startsWith('GIT_')) continue;
    env[k] = v;
  }
  return { ...env, ...extra };
}

/** The owner's Claude login for measured runs: the same account config folder this session uses. */
export function agentAuthEnv(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  return env.CLAUDE_CONFIG_DIR ? { CLAUDE_CONFIG_DIR: env.CLAUDE_CONFIG_DIR } : {};
}

export function whichClaude(): string {
  const r = spawnSync('/bin/sh', ['-c', 'command -v claude'], { encoding: 'utf-8' });
  return (r.stdout || '').trim() || 'claude';
}

// ─── the ONE model call of the harness (plan hafiza-en-iyi SG6) ─────────────
//
// Every model call the harness itself starts (the hindsight labeller, the correction pass) goes
// through runClaude and nothing else under scripts/memory-eval/ spawns `claude` (a grep test holds
// that). The call can never act: no tools, no MCP server, no slash command, no saved session, no
// hook, no user or local settings; the caller cannot loosen any of it. Transcript text reaches it
// only as quoted data inside the prompt. Its env is an allowlist and its working folder a fresh
// 0700 folder under the system temp folder, outside ~ (a `~` git repo stalls `claude -p`).

/** Fixed containment flags, appended after the caller's argv on every call. */
export const CONTAINMENT_FLAGS: readonly string[] = Object.freeze([
  '--tools', '',
  '--strict-mcp-config',
  '--no-session-persistence',
  '--setting-sources', 'project',
  '--settings', JSON.stringify({ disableAllHooks: true }),
  '--disable-slash-commands',
]);

/** Caller flags that would loosen or override containment: a call carrying one is refused. */
export const REFUSED_FLAGS: readonly string[] = Object.freeze([
  '--tools', '--allowedTools', '--allowed-tools', '--disallowedTools', '--disallowed-tools',
  '--permission-mode', '--dangerously-skip-permissions', '--allow-dangerously-skip-permissions',
  '--mcp-config', '--strict-mcp-config', '--settings', '--setting-sources', '--add-dir', '--plugin-dir',
  '--resume', '-r', '--continue', '-c', '--session-id', '--fork-session', '--agents', '--agent',
  '--no-session-persistence', '--disable-slash-commands', '--ide', '--chrome',
]);

/**
 * The only variables a harness model call receives: exactly what a real `claude` needs to find and use
 * the owner's sign-in, nothing secret. On macOS the sign-in sits in the Keychain and is looked up by
 * USER and LOGNAME; without them every call fails with "OAuth session expired" (W3, 400 calls, $0).
 * The forwarding shim (bench/shim/claude.mjs) mirrors this list; a drift test keeps the two equal.
 */
export const MODEL_CALL_ENV_KEYS: readonly string[] = Object.freeze(['PATH', 'HOME', 'USER', 'LOGNAME', 'TMPDIR', 'LANG', 'CLAUDE_CONFIG_DIR']);

export class ContainmentError extends Error {}

/** The caller's argv plus the fixed flags; throws on any flag that loosens containment. */
export function modelCallArgv(argv: readonly string[]): string[] {
  for (const a of argv) {
    const flag = a.startsWith('--') ? a.split('=')[0]! : a;
    if (REFUSED_FLAGS.includes(flag)) throw new ContainmentError(`model call: flag ${flag} is not allowed (the harness's model calls have fixed containment)`);
  }
  return [...argv, ...CONTAINMENT_FLAGS];
}

/** The allowlisted env of a harness model call. */
export function modelCallEnv(base: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string> = {};
  for (const k of MODEL_CALL_ENV_KEYS) { const v = base[k]; if (typeof v === 'string') env[k] = v; }
  return env;
}

/**
 * The `~/.claude/projects/<slug>` folder Claude Code opens for a call run in `cwdReal` (every
 * character outside [A-Za-z0-9] becomes '-'), or null. Mirrors the shim's claudeProjectDirOf.
 */
export function claudeProjectDirOf(cwdReal: string, env: NodeJS.ProcessEnv | Record<string, string | undefined>): string | null {
  const cfgDir = env.CLAUDE_CONFIG_DIR || (env.HOME ? join(env.HOME, '.claude') : null);
  if (!cfgDir || !cwdReal) return null;
  return join(cfgDir, 'projects', cwdReal.replace(/[^A-Za-z0-9]/g, '-'));
}

/**
 * Remove the projects folder Claude Code left for one harness call (plan yeniden-indirme-kok C9):
 * only a folder named with `prefix` whose real path is directly inside the projects base.
 */
export function removeCallProjectDir(cwdReal: string, env: NodeJS.ProcessEnv | Record<string, string | undefined>, prefix: string): boolean {
  const dir = claudeProjectDirOf(cwdReal, env);
  if (!dir || !(dir.split('/').pop() ?? '').includes(prefix)) return false;
  let baseReal: string; let dirReal: string;
  try { baseReal = realpathSync(dirname(dir)); dirReal = realpathSync(dir); } catch { return false; }
  if (dirname(dirReal) !== baseReal) return false;
  rmrf(dirReal);
  return true;
}

/** A fresh, empty 0700 folder under the system temp folder; refuses one that lands under ~. */
export function modelCallDir(home: string = homedir()): string {
  const d = mkdtempSync(join(tmpdir(), 'memory-eval-call-'));
  chmodSync(d, 0o700);
  const real = realpathSync(d);
  const h = (() => { try { return realpathSync(home); } catch { return resolve(home); } })();
  if (real === h || real.startsWith(`${h}/`)) { rmrf(d); throw new ContainmentError(`model call folder ${real} is under the home folder; set TMPDIR outside ~`); }
  return d;
}

/**
 * Run one `claude -p`, booked first and settled after. `argv` is the call itself (`-p`, `--model`,
 * `--output-format json`, …); the prompt goes on stdin (`input`). Containment flags, env and working
 * folder are fixed here and cannot be passed in.
 */
export function runClaude(argv: readonly string[], o: { guard: SpendGuard; id: string; maxUsd: number; timeoutMs: number; input?: string; bin?: string }): Promise<ClaudeRun> {
  // Refused before anything is booked; a refusal (like every failure here) is a rejected promise, never a throw.
  let args: string[];
  try { args = modelCallArgv(argv); } catch (e) { return Promise.reject(e); }
  let cwd: string;
  try { cwd = modelCallDir(); } catch (e) { return Promise.reject(e); }
  try { o.guard.book(o.id, o.maxUsd); } catch (e) { rmrf(cwd); return Promise.reject(e); }
  const started = Date.now();
  return new Promise((res) => {
    const child = spawn(o.bin ?? whichClaude(), args, { cwd, env: modelCallEnv(), stdio: ['pipe', 'pipe', 'pipe'] });
    let out = ''; let err = ''; let timedOut = false;
    child.stdout.on('data', (d: Buffer) => { out += d.toString('utf-8'); });
    child.stderr.on('data', (d: Buffer) => { err += d.toString('utf-8'); });
    child.stdin.on('error', () => { /* a child that exits before reading its input */ });
    child.stdin.end(o.input ?? '');
    const timer = setTimeout(() => { timedOut = true; try { child.kill('SIGTERM'); } catch { /* gone */ } }, o.timeoutMs);
    let settled = false;
    const done = (code: number | null): void => {
      if (settled) return; settled = true;
      clearTimeout(timer);
      let cwdReal: string | null = null;
      try { cwdReal = realpathSync(cwd); } catch { /* already gone */ }
      rmrf(cwd);
      if (cwdReal) removeCallProjectDir(cwdReal, modelCallEnv(), 'memory-eval-call-');
      const p = parseClaudeJson(out);
      // A cut run with no cost line is booked at its limit (it stays open in the ledger).
      if (p.costUsd > 0 || !timedOut) o.guard.settle(o.id, p.costUsd);
      res({ ok: code === 0 && !p.isError && !timedOut, result: p.result, costUsd: p.costUsd, sessionId: p.sessionId, durationMs: Date.now() - started, timedOut, stdout: out, stderr: err, code });
    };
    child.on('error', () => done(-1));
    child.on('close', (code) => done(code));
  });
}

/** Backoff with jitter: 1 s, 2 s, 4 s (+ up to 50%). */
export async function withRetries<T>(fn: (attempt: number) => Promise<T>, ok: (v: T) => boolean, tries = 3, baseMs = 1000): Promise<{ value: T; retries: number }> {
  let last: T | undefined;
  for (let i = 0; i <= tries; i++) {
    last = await fn(i);
    if (ok(last)) return { value: last, retries: i };
    if (i < tries) await new Promise((r) => setTimeout(r, baseMs * 2 ** i * (1 + Math.random() * 0.5)));
  }
  return { value: last as T, retries: tries };
}

/** Run `fn` over items with at most `n` in flight; results keep the input order. */
export async function pool<T, R>(items: readonly T[], n: number, fn: (t: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      out[i] = await fn(items[i]!, i);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(n, items.length)) }, worker));
  return out;
}

export function rmrf(p: string): void { try { rmSync(p, { recursive: true, force: true }); } catch { /* gone */ } }
export function mtimeMs(p: string): number | null { try { return statSync(p).mtimeMs; } catch { return null; } }
