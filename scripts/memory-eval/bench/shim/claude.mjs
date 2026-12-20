#!/usr/bin/env node
// The private exam's `claude` (plan hafiza-en-iyi D11, SG3, SG4, SG6). installBin() writes an
// extensionless `claude` into a replay's bin folder that runs this file with the hook's own argv, so
// every model call any measured build makes passes here: build A's direct call and every judge call.
//
// Per call:
//   1. It reads its config from MEMORY_BENCH_SHIM_CONFIG, or from `shim-config.json` beside the first
//      `claude` on PATH (the bin folder). No config: it refuses (exit 1) and records nothing.
//   2. It refuses argv that loosens containment: --permission-mode, --dangerously-skip-permissions,
//      --allow-dangerously-skip-permissions, or a NON-empty --tools. A refusal is recorded ('refused').
//   3. It refuses when no spend booking is open (the booking file the replay writes after
//      SpendGuard.book and removes before it settles), or when this booking's recorded calls already
//      reached its limit. Recorded ('refused').
//   4. It forwards the argv UNCHANGED to the real `claude` (resolved once by the replay from the real
//      PATH, the bin folder excluded), with the hook's stdin as the prompt, from a fresh 0700 folder
//      under the real temp root (never under ~: a `~` git repo stalls `claude -p`), with an allowlisted
//      environment: PATH, HOME (the real one, only here: the owner's sign-in), TMPDIR, LANG,
//      CLAUDE_CONFIG_DIR, USER, LOGNAME (SHIM_ENV_KEYS; the Keychain sign-in lookup needs the last two). Nothing else of the hook's environment travels (no recall key, no token).
//   5. It appends one record per call to the records file (inside the bench store): the ShimRecord of
//      schema.ts plus `build`, `booking`, `promptSha`. No environment and no header is ever recorded.
//      A pending file is written before the call and removed after it, so a call the hook kills
//      (SIGKILL on its deadline) is still found by the replay and counted as a timeout.
//   stdout and the exit code are the real call's, so the hook sees exactly what `claude` answered.
//   6. Reuse (only when the config names a `reuse` folder, replay.ts --reuse): an answered call is kept
//      under its input key (sha256 of argv and prompt). A later call with the SAME input from ANOTHER
//      build in the SAME run index gets the kept stdout instead of a model call, and is recorded as
//      answered with `reused: true` and usd 0. Never across runs of one build (that would erase the
//      run-to-run spread), never a failed or timed-out answer.
//   7. Pinned answers (only when the config names a `pinned` folder, the gate): an answered call is kept
//      under its input key AND its run index. A later call with the SAME input in the SAME run index, from
//      ANY build and any later gate run, gets the kept stdout after the kept call's own wall time (a pending
//      file is held meanwhile, so a hook deadline still kills it and it counts as a timeout, as live).
//      The judge is a sampled model: on byte-identical input it answers differently run to run (1 Dec:
//      claude-d1c157bda1-8 got "none" once in 4 on one prompt sha). Pinning makes the gate's verdict a
//      function of the code and the frozen exam: a change that does not alter what the judge reads gets
//      the same answers; a change that does alters the key and is sampled fresh. Run indexes stay
//      separate, so the run-to-run spread inside one gate is kept. The same input asked again inside one
//      hook turn (the judge's retry after an unusable reply) is a separate pin (`.n<k>`): a retry gets a
//      sample of its own, as live. Never a failed or timed-out answer.
//
// Plain node, no dependencies. Nothing in src/ imports it.

import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const CONFIG_ENV = 'MEMORY_BENCH_SHIM_CONFIG';
export const CONFIG_FILE = 'shim-config.json';
/** Variables the forwarded call may receive, besides PATH and HOME which come from the config. */
/**
 * The forwarded call's whole environment, by key (mirrors MODEL_CALL_ENV_KEYS of scripts/memory-eval/lib.ts;
 * memory-bench-shim.test.ts keeps them equal). USER and LOGNAME are needed: the macOS Keychain lookup of the
 * Claude sign-in fails without them ("OAuth session expired", proven with `env -i`, W3).
 */
export const SHIM_ENV_KEYS = Object.freeze(['PATH', 'HOME', 'TMPDIR', 'LANG', 'CLAUDE_CONFIG_DIR', 'USER', 'LOGNAME']);
/** The keys the replay passes through the config (PATH and HOME come from realPath and realHome). */
export const CALL_ENV_KEYS = Object.freeze(SHIM_ENV_KEYS.filter((k) => k !== 'PATH' && k !== 'HOME'));
/** Flags recorded as the call's containment. */
export const CONTAINMENT_FLAGS = Object.freeze(['--tools', '--strict-mcp-config', '--no-session-persistence', '--setting-sources', '--settings', '--disable-slash-commands', '--mcp-config']);
const LOOSENING = Object.freeze(['--permission-mode', '--dangerously-skip-permissions', '--allow-dangerously-skip-permissions']);

const flagOf = (a) => (a.startsWith('--') ? a.split('=')[0] : a);

/** Why this argv is refused, or null. A `--tools` value must be the empty string. */
export function refusal(argv) {
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const f = flagOf(a);
    if (LOOSENING.includes(f)) return `flag ${f} loosens containment`;
    if (f === '--allowedTools' || f === '--allowed-tools') return `flag ${f} gives the call tools`;
    if (f === '--tools') {
      // The value is the next argument (or after `=`); anything but the empty string (another flag,
      // a tool name, nothing at all) is refused.
      const v = a.includes('=') ? a.slice(a.indexOf('=') + 1) : argv[i + 1];
      if (v !== '') return 'a non-empty --tools gives the call tools';
    }
  }
  return null;
}

/** The containment flags the call carried, for the record (build A's call has no strict MCP flag). */
export function containmentOf(argv) {
  const out = [];
  for (const a of argv) { const f = flagOf(a); if (CONTAINMENT_FLAGS.includes(f) && !out.includes(f)) out.push(f); }
  return out;
}

export const sha256 = (s) => createHash('sha256').update(s).digest('hex');

/** The config: the env variable first, else `shim-config.json` beside the first `claude` on PATH. */
export function findConfig(env = process.env) {
  const tryRead = (p) => { try { return { path: p, cfg: JSON.parse(readFileSync(p, 'utf-8')) }; } catch { return null; } };
  if (env[CONFIG_ENV]) return tryRead(env[CONFIG_ENV]);
  for (const d of (env.PATH ?? '').split(delimiter).filter(Boolean)) {
    if (existsSync(join(d, 'claude'))) return existsSync(join(d, CONFIG_FILE)) ? tryRead(join(d, CONFIG_FILE)) : null;
  }
  return null;
}

/** The open booking, or null: `{ id, maxUsd }` in the booking file. */
export function openBooking(cfg) {
  try {
    const b = JSON.parse(readFileSync(cfg.booking, 'utf-8'));
    if (b && typeof b.id === 'string' && b.id && Number.isFinite(b.maxUsd) && b.maxUsd > 0) return b;
  } catch { /* no booking */ }
  return null;
}

export function recordsOf(path) {
  try { return readFileSync(path, 'utf-8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; }
}

/** Usage numbers of a `claude -p --output-format json` answer (last result line). */
export function usageOf(stdout) {
  const tryObj = (s) => { try { const v = JSON.parse(s); return v && typeof v === 'object' && !Array.isArray(v) ? v : null; } catch { return null; } };
  let obj = tryObj(stdout.trim());
  if (!obj || obj.type !== 'result') {
    obj = null;
    for (const l of stdout.split('\n').reverse()) { const v = tryObj(l.trim()); if (v && v.type === 'result') { obj = v; break; } }
  }
  if (!obj) return { usd: 0, inputTokens: 0, outputTokens: 0, isError: true };
  const u = obj.usage && typeof obj.usage === 'object' ? obj.usage : {};
  const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  return {
    usd: n(obj.total_cost_usd),
    inputTokens: n(u.input_tokens) + n(u.cache_read_input_tokens) + n(u.cache_creation_input_tokens),
    outputTokens: n(u.output_tokens),
    isError: obj.is_error === true,
  };
}

function appendRecord(cfg, rec) {
  mkdirSync(dirname(cfg.records), { recursive: true, mode: 0o700 });
  appendFileSync(cfg.records, `${JSON.stringify(rec)}\n`, { mode: 0o600 });
}

/** A fresh empty 0700 call folder under the real temp root; refused under the real home. */
export function callFolder(cfg) {
  const root = cfg.tmpRoot || '/tmp';
  const d = mkdtempSync(join(root, 'memory-bench-shim-'));
  chmodSync(d, 0o700);
  const real = realpathSync(d);
  let home = resolve(cfg.realHome || '/');
  try { home = realpathSync(home); } catch { /* keep resolved */ }
  if (real === home || real.startsWith(`${home}/`)) { rmSync(d, { recursive: true, force: true }); throw new Error(`call folder ${real} is under the home folder`); }
  return d;
}

/**
 * The `~/.claude/projects/<slug>` folder Claude Code opens for a call run in `cwdReal` (its slug
 * rule: every character outside [A-Za-z0-9] becomes '-'), or null. Mirrors claudeProjectDirOf in
 * scripts/memory-eval/lib.ts (bench-cleanup.test.ts keeps them equal).
 */
export function claudeProjectDirOf(cwdReal, env) {
  const cfgDir = env?.CLAUDE_CONFIG_DIR || (env?.HOME ? join(env.HOME, '.claude') : null);
  if (!cfgDir || !cwdReal) return null;
  return join(cfgDir, 'projects', cwdReal.replace(/[^A-Za-z0-9]/g, '-'));
}

/**
 * Remove the projects folder Claude Code left for this call (plan yeniden-indirme-kok C9): only a
 * folder whose name carries `prefix` and whose real path sits inside the projects base. 15,054 of
 * these had piled up on the owner's Mac and every transcript miss probed them all.
 */
export function removeCallProjectDir(cwdReal, env, prefix) {
  const dir = claudeProjectDirOf(cwdReal, env);
  if (!dir || !dir.split('/').pop().includes(prefix)) return false;
  let baseReal; let dirReal;
  try { baseReal = realpathSync(dirname(dir)); dirReal = realpathSync(dir); } catch { return false; }
  if (!dirReal.startsWith(`${baseReal}/`) || dirname(dirReal) !== baseReal) return false;
  try { rmSync(dirReal, { recursive: true, force: true }); return true; } catch { return false; }
}

/** The forwarded call's environment: the allowlist only. */
export function callEnv(cfg) {
  const env = { PATH: cfg.realPath || '/usr/bin:/bin', HOME: cfg.realHome };
  for (const k of CALL_ENV_KEYS) if (typeof cfg.callEnv?.[k] === 'string') env[k] = cfg.callEnv[k];
  // The sign-in lookup needs the user's name: from the config, else this process, else the OS.
  if (!env.USER || !env.LOGNAME) {
    let name = env.USER || env.LOGNAME || process.env.USER || process.env.LOGNAME || '';
    if (!name) { try { name = userInfo().username; } catch { /* none */ } }
    if (name) { env.USER ||= name; env.LOGNAME ||= name; }
  }
  return env;
}

function readStdin() {
  return new Promise((res) => {
    if (process.stdin.isTTY) { res(''); return; }
    let s = '';
    process.stdin.setEncoding('utf-8');
    process.stdin.on('data', (c) => { s += c; });
    process.stdin.on('end', () => res(s));
    process.stdin.on('error', () => res(s));
  });
}

async function main() {
  const argv = process.argv.slice(2);
  const prompt = await readStdin();
  const found = findConfig();
  if (!found) {
    process.stderr.write('claude (memory bench shim): no shim config; this call is refused\n');
    process.exit(1);
  }
  const cfg = found.cfg;
  const base = { at: new Date().toISOString(), argv, prompt, build: cfg.build ?? '', promptSha: sha256(prompt), containment: containmentOf(argv) };
  const refuse = (reason, booking = null) => {
    appendRecord(cfg, { ...base, booking, usd: 0, inputTokens: 0, outputTokens: 0, ms: 0, outcome: 'refused', reason });
    process.stderr.write(`claude (memory bench shim): refused, ${reason}\n`);
    process.exit(1);
  };
  const why = refusal(argv);
  if (why) refuse(why);
  const booking = openBooking(cfg);
  if (!booking) refuse('no spend booking is open');
  const spent = recordsOf(cfg.records).filter((r) => r.booking === booking.id).reduce((a, r) => a + (Number(r.usd) || 0), 0);
  if (spent >= booking.maxUsd) refuse(`booking ${booking.id} reached its limit`, booking.id);
  if (!cfg.realClaude || !existsSync(cfg.realClaude)) refuse('the real claude binary is not configured', booking.id);

  const key = sha256(`${JSON.stringify(argv)}\u0000${prompt}`);
  // The same input asked again inside ONE hook turn (the judge's retry after an unusable reply) is its
  // own sample, as live: the pin carries how many times this booking already made this call.
  const pinKey = `${key}.n${recordsOf(cfg.records).filter((r) => r.booking === booking.id && r.outcome !== 'refused' && sha256(`${JSON.stringify(r.argv)}\u0000${r.prompt}`) === key).length}`;
  const pin = pinnedAnswer(cfg, pinKey);
  if (pin) {
    const pendingDir = cfg.pending || join(dirname(cfg.records), 'shim-pending');
    mkdirSync(pendingDir, { recursive: true, mode: 0o700 });
    const pending = join(pendingDir, `${process.pid}-${randomBytes(4).toString('hex')}.json`);
    writeFileSync(pending, JSON.stringify({ ...base, booking: booking.id }), { mode: 0o600 });
    await new Promise((r) => setTimeout(r, Math.max(0, Math.min(Number(pin.ms) || 0, 600_000))));
    process.stdout.write(pin.stdout);
    appendRecord(cfg, { ...base, booking: booking.id, usd: 0, inputTokens: 0, outputTokens: 0, ms: Number(pin.ms) || 0, outcome: 'answered', reused: true, pinned: true, reusedFrom: pin.build });
    rmSync(pending, { force: true });
    process.exit(0);
  }
  const kept = reusable(cfg, key);
  if (kept) {
    process.stdout.write(kept.stdout);
    appendRecord(cfg, { ...base, booking: booking.id, usd: 0, inputTokens: 0, outputTokens: 0, ms: 0, outcome: 'answered', reused: true, reusedFrom: kept.build });
    process.exit(0);
  }

  let cwd;
  try { cwd = callFolder(cfg); } catch (e) { refuse(String(e.message ?? e), booking.id); }
  const pendingDir = cfg.pending || join(dirname(cfg.records), 'shim-pending');
  mkdirSync(pendingDir, { recursive: true, mode: 0o700 });
  const pending = join(pendingDir, `${process.pid}-${randomBytes(4).toString('hex')}.json`);
  writeFileSync(pending, JSON.stringify({ ...base, booking: booking.id }), { mode: 0o600 });

  const t0 = Date.now();
  const child = spawn(cfg.realClaude, argv, { cwd, env: callEnv(cfg), stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '';
  let finished = false;
  const finish = (code, outcome) => {
    if (finished) return;
    finished = true;
    const u = usageOf(out);
    if (code === 0 && !u.isError && outcome === undefined) { keep(cfg, key, out); keepPinned(cfg, pinKey, out, Date.now() - t0); }
    appendRecord(cfg, {
      ...base, booking: booking.id, usd: u.usd, inputTokens: u.inputTokens, outputTokens: u.outputTokens, ms: Date.now() - t0,
      outcome: outcome ?? (code === 0 && !u.isError ? 'answered' : 'failed'),
    });
    rmSync(pending, { force: true });
    let cwdReal = null;
    try { cwdReal = realpathSync(cwd); } catch { /* already gone */ }
    rmSync(cwd, { recursive: true, force: true });
    if (cwdReal) removeCallProjectDir(cwdReal, callEnv(cfg), 'memory-bench-shim-');
  };
  for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
    process.on(sig, () => {
      try { child.kill('SIGKILL'); } catch { /* gone */ }
      finish(null, 'timeout');
      process.exit(1);
    });
  }
  child.stdout.on('data', (d) => { out += d.toString('utf-8'); process.stdout.write(d); });
  child.stderr.on('data', (d) => { process.stderr.write(d); });
  child.stdin.on('error', () => { /* a call that exits before reading */ });
  child.stdin.end(prompt);
  child.on('error', (e) => { process.stderr.write(`claude (memory bench shim): could not start the real claude: ${e.message}\n`); finish(1, 'failed'); process.exit(1); });
  child.on('close', (code) => { finish(code); process.exit(code ?? 1); });
}

/** A kept answer for this input from another build in the same run index, or null. */
export function reusable(cfg, key) {
  if (!cfg.reuse) return null;
  try {
    const k = JSON.parse(readFileSync(join(cfg.reuse, `${key}.json`), 'utf-8'));
    if (k && typeof k.stdout === 'string' && k.build !== cfg.build && k.run === cfg.run) return k;
  } catch { /* none kept */ }
  return null;
}

/** Keeps an answered call's stdout under its input key (first answer wins, written atomically). */
export function keep(cfg, key, stdout) {
  if (!cfg.reuse) return;
  try {
    mkdirSync(cfg.reuse, { recursive: true, mode: 0o700 });
    const dest = join(cfg.reuse, `${key}.json`);
    if (existsSync(dest)) return;
    const tmp = `${dest}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ build: cfg.build ?? '', run: cfg.run, stdout, at: new Date().toISOString() }), { mode: 0o600 });
    renameSync(tmp, dest);
  } catch { /* keeping is best effort */ }
}

const pinnedFile = (cfg, key) => join(cfg.pinned, `${key}.r${Number(cfg.run) || 0}.json`);

/** The pinned answer for this input in this run index (any build, any earlier gate run), or null. */
export function pinnedAnswer(cfg, key) {
  if (!cfg.pinned) return null;
  try {
    const k = JSON.parse(readFileSync(pinnedFile(cfg, key), 'utf-8'));
    if (k && typeof k.stdout === 'string' && k.run === (Number(cfg.run) || 0)) return k;
  } catch { /* none pinned */ }
  return null;
}

/** Pins an answered call's stdout and wall time under its input key and run index (first answer wins, atomic). */
export function keepPinned(cfg, key, stdout, ms) {
  if (!cfg.pinned) return;
  try {
    mkdirSync(cfg.pinned, { recursive: true, mode: 0o700 });
    const dest = pinnedFile(cfg, key);
    if (existsSync(dest)) return;
    const tmp = `${dest}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ build: cfg.build ?? '', run: Number(cfg.run) || 0, stdout, ms, at: new Date().toISOString() }), { mode: 0o600 });
    renameSync(tmp, dest);
  } catch { /* pinning is best effort: an unpinned answer is sampled again next time */ }
}

/** Pending files of killed calls (the replay turns each into a 'timeout' record). */
export function pendingCalls(dir) {
  try { return readdirSync(dir).filter((n) => n.endsWith('.json')).map((n) => { try { return JSON.parse(readFileSync(join(dir, n), 'utf-8')); } catch { return null; } }).filter(Boolean); } catch { return []; }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { process.stderr.write(`claude (memory bench shim): ${e?.stack ?? e}\n`); process.exit(1); });
}
