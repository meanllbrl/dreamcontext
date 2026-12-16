// Shared plumbing of the memory replay bench: paths, the isolated environment, the model call, the
// labels cache, hashing. Nothing here writes outside the scratch root and the private store (STORE).
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const BENCH = dirname(dirname(fileURLToPath(import.meta.url)));
export const REPO = dirname(dirname(BENCH));
export const SCRATCH = process.env.MEMORY_BENCH_SCRATCH ?? join(process.env.TMPDIR && process.env.TMPDIR.startsWith('/tmp') ? process.env.TMPDIR : '/tmp', 'memory-bench');
export const REAL_HOME = process.env.MEMORY_BENCH_REAL_HOME ?? homedir();
export const NODE = process.execPath;

/**
 * The private store: everything that holds the owner's text or brain excerpts (cases, labels, runs, caches,
 * results, spend, pins, the brain registry) lives here, on this Mac, never in the code repo (SG1).
 * Default ~/.dreamcontext/memory-bench (0700); MEMORY_BENCH_STORE overrides.
 */
export const STORE = process.env.MEMORY_BENCH_STORE ?? join(REAL_HOME, '.dreamcontext', 'memory-bench');
mkdirSync(STORE, { recursive: true, mode: 0o700 });
try { chmodSync(STORE, 0o700); } catch { /* not ours to chmod */ }
// Whatever a command wrote into the store is owner-only when the process ends (files 0600, dirs 0700).
process.on('exit', () => { spawnSync('chmod', ['-R', 'go-rwx', STORE]); });

/**
 * The brains under test, from <store>/brains.json (never from the repo): key -> { project (the real brain,
 * read-only, always), label (the neutral name RESULTS.md prints), olcum (the earlier measurement folder for the
 * frozen real cases, read-only), member (the AI Team member a member-kind turn plays), docRuns (the brain
 * whose olcum holds the earlier measurement's 76 -> 68 runs) }.
 */
export interface BrainConf { project: string; label: string; olcum?: string; member?: string; docRuns?: boolean }
export const BRAINS: Record<string, BrainConf> = (() => {
  try { return JSON.parse(readFileSync(join(STORE, 'brains.json'), 'utf8')); } catch { return {}; }
})();
export const brainKeys = (): string[] => Object.keys(BRAINS);
export const brainLabel = (k: string): string => BRAINS[k]?.label ?? k;
/** the earlier measurement folder per brain (cases, judge caches). Read-only. */
export const OLCUM: Record<string, string> = Object.fromEntries(Object.entries(BRAINS).filter(([, b]) => b.olcum).map(([k, b]) => [k, b.olcum!]));
export const defaultBrains = (): string => brainKeys().join(',');

export function tsxCli(): string {
  if (process.env.MEMORY_BENCH_TSX && existsSync(process.env.MEMORY_BENCH_TSX)) return process.env.MEMORY_BENCH_TSX;
  const local = join(REPO, 'node_modules', 'tsx', 'dist', 'cli.mjs');
  if (existsSync(local)) return local;
  const npx = join(REAL_HOME, '.npm', '_npx');
  for (const d of existsSync(npx) ? readdirSync(npx) : []) {
    const p = join(npx, d, 'node_modules', 'tsx', 'dist', 'cli.mjs');
    if (existsSync(p)) return p;
  }
  throw new Error('tsx not found: set MEMORY_BENCH_TSX to a tsx dist/cli.mjs');
}

export const sha = (s: string | Buffer, n = 16): string => createHash('sha256').update(s).digest('hex').slice(0, n);
export const readJson = <T = any>(p: string, d: T): T => { try { return JSON.parse(readFileSync(p, 'utf8')) as T; } catch { return d; } };
export const writeJson = (p: string, v: unknown): void => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, JSON.stringify(v, null, 2) + '\n'); };
export const arg = (k: string, d = ''): string => { const i = process.argv.indexOf(k); return i > 0 && i + 1 < process.argv.length ? process.argv[i + 1] : d; };
export const flag = (k: string): boolean => process.argv.includes(k);
export const pct = (a: number, b: number): number | null => (b ? Math.round((1000 * a) / b) / 10 : null);
export const mean = (xs: number[]): number | null => (xs.length ? Math.round((100 * xs.reduce((a, b) => a + b, 0)) / xs.length) / 100 : null);
export const median = (xs: number[]): number | null => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

// ── the isolated environment ────────────────────────────────────────────────

/**
 * The env of any dreamcontext process the bench starts: no marker of the calling session, a fake HOME,
 * no brain sync, no update, no version check, no telegram, no GitHub token, and a PATH whose first entry
 * is the bench's guard bin (a `claude` that signs in with the real HOME, and `gh`/`curl` that refuse).
 */
export function benchEnv(home: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^(CLAUDE|DREAMCONTEXT_|CODEX_|ANTIGRAVITY_|GIT_|NODE_OPTIONS|GH_|GITHUB_|OPENAI|ANTHROPIC|VOYAGE)/.test(k) && k !== 'CLAUDE_CONFIG_DIR') continue;
    env[k] = v;
  }
  Object.assign(env, {
    HOME: home,
    PATH: `${guardBin()}:${process.env.PATH ?? ''}`,
    DREAMCONTEXT_BRAIN_SYNC: '0', DREAMCONTEXT_VERSION_CHECK: '0', DREAMCONTEXT_AUTO_UPGRADE: '0',
    DREAMCONTEXT_NO_TELEGRAM: '1', GH_TOKEN: '', GITHUB_TOKEN: '',
    MEMORY_BENCH_REAL_HOME: REAL_HOME,
  }, extra);
  // A run's work copy pins the side's clock to the snapshot's moment (<work>/clock, written by runSuite):
  // time-dependent product text (the post-sleep cooldown line, recency) then reads the same on every run,
  // whenever it runs. Bench-side only (a Date shim preloaded into the side's node processes).
  const clock = join(dirname(home), 'clock');
  if (!('MEMORY_BENCH_CLOCK' in extra) && existsSync(clock)) {
    env.MEMORY_BENCH_CLOCK = readFileSync(clock, 'utf8').trim();
    env.NODE_OPTIONS = `--import ${pathToFileURL(clockShim()).href}`;
  }
  return env;
}

/** The Date shim: `new Date()` / `Date.now()` = MEMORY_BENCH_CLOCK + this process's own elapsed time. */
export function clockShim(): string {
  const f = join(SCRATCH, 'bin', 'clock.mjs');
  if (existsSync(f)) return f;
  mkdirSync(dirname(f), { recursive: true });
  writeFileSync(f, `// memory-bench: pins this process's clock (MEMORY_BENCH_CLOCK + elapsed). Never a product flag.
const T = Date.parse(process.env.MEMORY_BENCH_CLOCK ?? '');
if (!Number.isNaN(T)) {
  const R = Date; const off = T - R.now();
  function D(...a) { if (!new.target) return new R(R.now() + off).toString(); return a.length ? new R(...a) : new R(R.now() + off); }
  D.prototype = R.prototype; Object.setPrototypeOf(D, R);
  D.now = () => R.now() + off; D.parse = R.parse; D.UTC = R.UTC;
  globalThis.Date = D;
}
`);
  return f;
}

/** The guard bin: `claude` keeps the owner's login (macOS keychain needs the real HOME); the rest refuse. */
export function guardBin(): string {
  const bin = join(SCRATCH, 'bin');
  const claude = join(bin, 'claude');
  if (existsSync(claude) && readFileSync(claude, 'utf8').includes('MEMORY_BENCH_CALL_LOG')) return bin;
  mkdirSync(bin, { recursive: true });
  const found = spawnSync('/bin/sh', ['-c', 'command -v claude'], { encoding: 'utf8', env: { ...process.env, PATH: process.env.PATH } }).stdout.trim();
  // An older shim of ours may be first on PATH: never point the shim at itself.
  const realClaude = found && found !== claude ? found : join(REAL_HOME, '.local', 'bin', 'claude');
  // Every exec is logged ({start, end, ms, tag, model}) to the call log: the latency phase reads the in-hook
  // model call's share, and the spend cap prices the product's own calls (untagged = in-hook).
  writeFileSync(claude, `#!/bin/sh
# memory-bench: the model call signs in with the real HOME (keychain); nothing else of the bench does.
unset NODE_OPTIONS MEMORY_BENCH_CLOCK
log="\${MEMORY_BENCH_CALL_LOG:-${join(STORE, 'model-calls.jsonl')}}"
now() { perl -MTime::HiRes=time -e 'printf "%d", time*1000'; }
t0=$(now)
HOME='${REAL_HOME}' '${realClaude}' "$@"
code=$?
t1=$(now)
m=$(printf '%s ' "$@" | sed -n 's/.*--model \\([a-z0-9.-]*\\).*/\\1/p')
printf '{"start":%s,"end":%s,"ms":%s,"tag":"%s","model":"%s","code":%s}\\n' "$t0" "$t1" "$((t1-t0))" "\${MEMORY_BENCH_CALL_TAG:-}" "$m" "$code" >> "$log" 2>/dev/null
exit $code
`);
  for (const refuse of ['gh', 'curl', 'codex']) {
    writeFileSync(join(bin, refuse), `#!/bin/sh\necho "memory-bench: ${refuse} is refused inside the bench" >&2\nexit 97\n`);
  }
  // git: reads pass (the brain copy has none anyway), anything that talks to a remote is refused.
  const realGit = spawnSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim() || '/usr/bin/git';
  writeFileSync(join(bin, 'git'), `#!/bin/sh\ncase "$1" in push|fetch|pull|clone|remote|ls-remote) echo "memory-bench: git $1 refused" >&2; exit 97;; esac\nexec '${realGit}' "$@"\n`);
  for (const f of readdirSync(bin)) chmodSync(join(bin, f), 0o755);
  return bin;
}

// ── model calls (the owner's subscription through the local claude CLI) ─────

export interface ModelAnswer { text: string; usd: number; ms: number; ok: boolean }
const SPEND = join(STORE, 'spend.jsonl');
let spentThisProcess = 0;
export const spent = (): number => spentThisProcess;
/** The run a model call is spent for (`grade --run <id>`, a run's zero-tool answers): RESULTS sums spend per suite run. */
let spendTag = '';
export const setSpendTag = (t: string): void => { spendTag = t; };

/** Signal a child spawned `detached` AND everything it started: the guard shim runs claude as its own child, so a
 *  signal to the shim alone would orphan claude (still billing, still holding the pipe the runner waits on). */
export function killGroup(p: { pid?: number; kill: (s: NodeJS.Signals) => boolean }, sig: NodeJS.Signals): void {
  try { if (p.pid) { process.kill(-p.pid, sig); return; } } catch { /* group gone or not a leader */ }
  try { p.kill(sig); } catch { /* already gone */ }
}

/** One `claude -p` call, no tools, no hooks, no MCP, no session file; cwd an empty private folder. */
export function askModel(model: 'haiku' | 'sonnet', prompt: string, purpose: string): Promise<ModelAnswer> {
  const cwd = join(SCRATCH, 'model-cwd');
  mkdirSync(cwd, { recursive: true, mode: 0o700 });
  const args = ['-p', '--model', model, '--output-format', 'json', '--settings', JSON.stringify({ disableAllHooks: true }),
    '--setting-sources', '', '--strict-mcp-config', '--no-session-persistence', '--tools', ''];
  return new Promise((done) => {
    const t0 = Date.now();
    const env = benchEnv(join(SCRATCH, 'model-home'), { MEMORY_BENCH_CALL_TAG: 'bench' });
    const p = spawn(join(guardBin(), 'claude'), args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
    let out = ''; let err = '';
    p.stdout.on('data', (b) => { out += b; });
    p.stderr.on('data', (b) => { err += b; });
    const kill = setTimeout(() => killGroup(p, 'SIGKILL'), 240_000);
    p.on('close', () => {
      clearTimeout(kill);
      let text = ''; let usd = 0; let ok = false;
      try { const j = JSON.parse(out.trim().split('\n').pop() ?? ''); text = j.result ?? ''; usd = Number(j.total_cost_usd ?? 0); ok = !j.is_error && !!text; } catch { text = (err || out).slice(0, 300); }
      spentThisProcess += usd;
      appendFileSync(SPEND, JSON.stringify({ at: new Date().toISOString(), model, purpose, usd, ms: Date.now() - t0, ok, ...(spendTag ? { run: spendTag } : {}) }) + '\n');
      done({ text, usd, ms: Date.now() - t0, ok });
    });
    p.stdin.end(prompt);
  });
}

/** The last balanced JSON object/array in a model answer (it may correct itself and answer twice). */
export function lastJson(text: string): any {
  const blocks: string[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== '{' && text[i] !== '[') continue;
    let depth = 0; let inStr = false; let esc = false;
    for (let j = i; j < text.length; j++) {
      const ch = text[j];
      if (inStr) { if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === '"') inStr = false; continue; }
      if (ch === '"') inStr = true;
      else if (ch === '{' || ch === '[') depth++;
      else if (ch === '}' || ch === ']') { if (--depth === 0) { blocks.push(text.slice(i, j + 1)); i = j; break; } }
    }
  }
  for (const b of blocks.reverse()) { try { return JSON.parse(b); } catch { /* next */ } }
  return undefined;
}

export async function askJson(model: 'haiku' | 'sonnet', prompt: string, purpose: string, tries = 3): Promise<any> {
  let last = '';
  for (let i = 0; i < tries; i++) {
    const a = await askModel(model, i ? `${prompt}\n\nReply with the JSON only, no prose before or after it.` : prompt, purpose);
    last = a.text;
    if (a.ok) { const j = lastJson(a.text); if (j !== undefined) return j; }
    if (/Not logged in|usage limit|rate limit/i.test(a.text)) { const { UsageLimit } = await import('./spend.mts'); throw new UsageLimit(`model unavailable: ${a.text.slice(0, 160)}`); }
  }
  throw new Error(`${purpose}: no JSON after ${tries} tries; last answer: ${last.slice(0, 300)}`);
}

/** Run async jobs with a concurrency cap; results in input order. */
export async function pool<T, R>(items: T[], n: number, fn: (x: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); }
  }));
  return out;
}

// ── labels: (question, text-hash) → label, append-only, cached forever ───────

export const LABELS = join(STORE, 'labels.jsonl');
export interface Label { q: string; unit: string; hash: string; kind: string; label: unknown; by: string; at: string }
let labelCache: Map<string, Label> | null = null;
const lkey = (kind: string, q: string, hash: string) => `${kind}\u0000${q}\u0000${hash}`;
export function labels(): Map<string, Label> {
  if (labelCache) return labelCache;
  labelCache = new Map();
  if (existsSync(LABELS)) for (const l of readFileSync(LABELS, 'utf8').split('\n')) {
    if (!l.trim()) continue;
    try { const r = JSON.parse(l) as Label; labelCache.set(lkey(r.kind, r.q, r.hash), r); } catch { /* skip */ }
  }
  return labelCache;
}
export function getLabel(kind: string, q: string, hash: string): Label | undefined { return labels().get(lkey(kind, q, hash)); }
export function putLabel(l: Omit<Label, 'at'>): void {
  const k = lkey(l.kind, l.q, l.hash);
  if (labels().has(k)) return; // append-only: the first label stands
  const full = { ...l, at: new Date().toISOString() };
  labels().set(k, full);
  appendFileSync(LABELS, JSON.stringify(full) + '\n');
}

export const quote = (v: unknown): string => JSON.stringify(v).replace(/</g, '\\u003c');
export const tmpRoot = (): string => tmpdir();
