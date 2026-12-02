/**
 * The private exam's `claude` shim (plan hafiza-en-iyi D11, SG3, SG4, criterion 11): it forwards the
 * hook's argv unchanged to the real binary from a fresh 0700 folder under the temp root (never under
 * the home folder), with an allowlisted env; refuses a call with no open booking, past its booking's
 * limit, or with argv that loosens containment; records prompt, cost, tokens and duration, and never
 * an environment value (the recall key does not leak). A fake `claude` stands in; no model is called.
 */
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { installBin } from '../../scripts/memory-eval/bench/hook-env.js';
import { MODEL_CALL_ENV_KEYS } from '../../scripts/memory-eval/lib.js';
import { SHIM_CALL_ENV_KEYS } from '../../scripts/memory-eval/bench/replay.js';
import { CALL_ENV_KEYS, SHIM_ENV_KEYS, callEnv } from '../../scripts/memory-eval/bench/shim/claude.mjs';

const ROOT = join(__dirname, '..', '..');
const SHIM = join(ROOT, 'scripts', 'memory-eval', 'bench', 'shim', 'claude.mjs');
const SECRET = 'sk-or-v1-acme-test-0000SECRET';

let dir: string;
let fakeHome: string;
let out: string;
let fake: string;
let cfgPath: string;
let records: string;
let booking: string;

function writeFake(o: { sleepMs?: number } = {}): void {
  // Records what it was given, answers like `claude -p --output-format json`.
  writeFileSync(fake, `#!${process.execPath}
const fs = require('fs');
let input = '';
process.stdin.on('data', (c) => { input += c; });
process.stdin.on('end', () => {
  const st = fs.statSync(process.cwd());
  fs.writeFileSync(${JSON.stringify(out)}, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), mode: st.mode & 0o777, entries: fs.readdirSync(process.cwd()), env: process.env, input }));
  setTimeout(() => {
    process.stdout.write(JSON.stringify({ type: 'result', result: '{"picks":{}}', total_cost_usd: 0.0021, usage: { input_tokens: 100, cache_read_input_tokens: 20, cache_creation_input_tokens: 5, output_tokens: 7 }, is_error: false }) + '\\n');
  }, ${o.sleepMs ?? 0});
});
`);
  chmodSync(fake, 0o755);
}

function writeConfig(extra: Record<string, unknown> = {}): void {
  writeFileSync(cfgPath, JSON.stringify({
    realClaude: fake, realHome: fakeHome, realPath: `${join(process.execPath, '..')}:/usr/bin:/bin`, tmpRoot: realpathSync(tmpdir()),
    callEnv: { LANG: 'en_US.UTF-8', CLAUDE_CONFIG_DIR: join(fakeHome, '.claude-acme'), USER: 'kerem', LOGNAME: 'kerem' },
    records, pending: join(dir, 'pending'), booking, build: 'tree-acme01', ...extra,
  }));
}

const openBooking = (maxUsd = 0.05, id = 'acme-case:t:1'): void => writeFileSync(booking, JSON.stringify({ id, maxUsd }));

function runShim(argv: string[], input = 'pick the files for: how does the checkout work'): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync(process.execPath, [SHIM, ...argv], {
    input, encoding: 'utf-8', timeout: 20_000,
    env: { PATH: '/usr/bin:/bin', MEMORY_BENCH_SHIM_CONFIG: cfgPath, DREAMCONTEXT_RECALL_OPENROUTER_KEY: SECRET, OPENROUTER_API_KEY: SECRET, ANTHROPIC_API_KEY: SECRET, HOME: join(dir, 'scratch-home') },
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

const readRecords = (): Array<Record<string, unknown>> => (existsSync(records) ? readFileSync(records, 'utf-8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

const JUDGE_ARGV = ['-p', '--model', 'claude-haiku-5-5', '--output-format', 'json', '--settings', '{"disableAllHooks":true}', '--setting-sources', 'project', '--strict-mcp-config', '--no-session-persistence', '--tools', ''];

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'memory-bench-shim-test-')));
  fakeHome = join(dir, 'home-kerem');
  mkdirSync(fakeHome);
  out = join(dir, 'fake-out.json');
  fake = join(dir, 'real-claude');
  cfgPath = join(dir, 'shim-config.json');
  records = join(dir, 'store', 'shim-records.jsonl');
  booking = join(dir, 'booking.json');
  writeFake();
  writeConfig();
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('reuse (--reuse)', () => {
  it('serves an identical call from ANOTHER build in the SAME run index, never the same build or another run', () => {
    const reuse = join(dir, 'store', 'reuse');
    openBooking();
    writeConfig({ reuse, run: 0, build: 'tree-acme01' });
    const first = runShim(JUDGE_ARGV);
    expect(first.status).toBe(0);
    expect(existsSync(out)).toBe(true);
    rmSync(out);
    // Another build, same run, same input: no model call, the same stdout, recorded as reused.
    writeConfig({ reuse, run: 0, build: 'tree-acme02' });
    const second = runShim(JUDGE_ARGV);
    expect(second.status).toBe(0);
    expect(second.stdout).toBe(first.stdout);
    expect(existsSync(out)).toBe(false);
    const recs = readRecords();
    expect(recs[1]).toMatchObject({ outcome: 'answered', reused: true, reusedFrom: 'tree-acme01', usd: 0 });
    // A different input is a real call.
    runShim(JUDGE_ARGV, 'pick the files for: how do refunds work');
    expect(existsSync(out)).toBe(true);
    rmSync(out);
    // The same build again (its own second run would lose its spread): a real call.
    writeConfig({ reuse, run: 0, build: 'tree-acme01' });
    runShim(JUDGE_ARGV);
    expect(existsSync(out)).toBe(true);
    rmSync(out);
    // Another build in another run index: a real call.
    writeConfig({ reuse, run: 1, build: 'tree-acme03' });
    runShim(JUDGE_ARGV);
    expect(existsSync(out)).toBe(true);
    expect(readRecords().filter((r) => r.reused)).toHaveLength(1);
  });

  it('without a reuse folder nothing is kept and every call is real', () => {
    openBooking();
    runShim(JUDGE_ARGV);
    rmSync(out);
    writeConfig({ build: 'tree-acme02' });
    runShim(JUDGE_ARGV);
    expect(existsSync(out)).toBe(true);
    expect(readRecords().some((r) => r.reused)).toBe(false);
  });
});

describe('pinned answers (the gate)', () => {
  it('serves an identical input in the same run index to ANY build, the same one included, never another run index', () => {
    const pinned = join(dir, 'store', 'pinned');
    openBooking();
    writeConfig({ pinned, run: 0, build: 'tree-acme01' });
    const first = runShim(JUDGE_ARGV);
    expect(first.status).toBe(0);
    expect(existsSync(out)).toBe(true);
    rmSync(out);
    // The same build again in a later gate run (a new hook turn, a new booking): the pinned answer, no model call.
    openBooking(0.05, 'acme-case:t:2');
    const again = runShim(JUDGE_ARGV);
    expect(again.status).toBe(0);
    expect(again.stdout).toBe(first.stdout);
    expect(existsSync(out)).toBe(false);
    // Another build, same run index: pinned too.
    openBooking(0.05, 'acme-case:t:3');
    writeConfig({ pinned, run: 0, build: 'tree-acme02' });
    expect(runShim(JUDGE_ARGV).stdout).toBe(first.stdout);
    expect(existsSync(out)).toBe(false);
    // Another run index keeps its own sample: a real call.
    openBooking(0.05, 'acme-case:t:4');
    writeConfig({ pinned, run: 1, build: 'tree-acme01' });
    runShim(JUDGE_ARGV);
    expect(existsSync(out)).toBe(true);
    rmSync(out);
    // A changed input is a real call.
    writeConfig({ pinned, run: 0, build: 'tree-acme01' });
    runShim(JUDGE_ARGV, 'pick the files for: how do refunds work');
    expect(existsSync(out)).toBe(true);
    const recs = readRecords();
    expect(recs.filter((r) => r.pinned)).toHaveLength(2);
    expect(recs[1]).toMatchObject({ outcome: 'answered', reused: true, pinned: true, usd: 0 });
  });

  it("waits the pinned call's own wall time, so a hook deadline still meets it as live", () => {
    const pinned = join(dir, 'store', 'pinned');
    writeFake({ sleepMs: 400 });
    openBooking();
    writeConfig({ pinned, run: 0 });
    runShim(JUDGE_ARGV);
    rmSync(out);
    openBooking(0.05, 'acme-case:t:2');
    const t0 = Date.now();
    const r = runShim(JUDGE_ARGV);
    expect(r.status).toBe(0);
    expect(existsSync(out)).toBe(false);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(350);
    const last = readRecords().at(-1)!;
    expect(last.pinned).toBe(true);
    expect(Number(last.ms)).toBeGreaterThanOrEqual(350);
    expect(existsSync(join(dir, 'pending')) ? readdirSync(join(dir, 'pending')) : []).toEqual([]);
  });

  it("the judge's retry inside one hook turn (same input, same booking) is its own sample, pinned as such", () => {
    const pinned = join(dir, 'store', 'pinned');
    openBooking();
    writeConfig({ pinned, run: 0 });
    runShim(JUDGE_ARGV);
    rmSync(out);
    // The retry in the same turn: a real call, never the first reply back.
    runShim(JUDGE_ARGV);
    expect(existsSync(out)).toBe(true);
    rmSync(out);
    expect(readRecords().some((r) => r.pinned)).toBe(false);
    // A later gate's turn meets both tries pinned, in order.
    openBooking(0.05, 'acme-case:t:2');
    runShim(JUDGE_ARGV);
    runShim(JUDGE_ARGV);
    expect(existsSync(out)).toBe(false);
    expect(readRecords().filter((r) => r.pinned)).toHaveLength(2);
    expect(readdirSync(pinned).filter((n) => n.endsWith('.json')).sort().map((n) => n.replace(/^[0-9a-f]+/, ''))).toEqual(['.n0.r0.json', '.n1.r0.json']);
  });

  it('never pins a failed answer', () => {
    const pinned = join(dir, 'store', 'pinned');
    writeFileSync(fake, `#!${process.execPath}\nprocess.stdin.resume();process.stdin.on('end',()=>{process.stdout.write(JSON.stringify({type:'result',result:'',is_error:true,total_cost_usd:0})+'\\n');});\n`);
    chmodSync(fake, 0o755);
    openBooking();
    writeConfig({ pinned, run: 0 });
    runShim(JUDGE_ARGV);
    expect(existsSync(pinned) ? readdirSync(pinned) : []).toEqual([]);
  });
});

describe('forwarding', () => {
  it('forwards argv unchanged with the prompt on stdin, from a fresh 0700 temp folder outside the home folder, and passes the answer through', () => {
    openBooking();
    const r = runShim(JUDGE_ARGV);
    expect(r.status, r.stderr).toBe(0);
    const got = JSON.parse(readFileSync(out, 'utf-8')) as { argv: string[]; cwd: string; mode: number; entries: string[]; env: Record<string, string>; input: string };
    expect(got.argv).toEqual(JUDGE_ARGV);
    expect(got.input).toBe('pick the files for: how does the checkout work');
    expect(got.cwd.startsWith(realpathSync(tmpdir()))).toBe(true);
    expect(got.cwd.startsWith(fakeHome)).toBe(false);
    expect(got.mode).toBe(0o700);
    expect(got.entries).toEqual([]);
    expect(existsSync(got.cwd)).toBe(false);
    expect(JSON.parse(r.stdout.trim()).total_cost_usd).toBeCloseTo(0.0021);
  });

  it('the forwarded call gets the allowlisted env only, HOME the real home', () => {
    openBooking();
    runShim(JUDGE_ARGV);
    const got = JSON.parse(readFileSync(out, 'utf-8')) as { env: Record<string, string> };
    const keys = Object.keys(got.env).filter((k) => !['PWD', 'SHLVL', '_', 'OLDPWD', '__CF_USER_TEXT_ENCODING'].includes(k));
    expect(keys.every((k) => (SHIM_ENV_KEYS as readonly string[]).includes(k)), keys.join(',')).toBe(true);
    // The Keychain sign-in lookup needs the user's name (W3: without it, "OAuth session expired").
    expect(got.env.USER).toBe('kerem');
    expect(got.env.LOGNAME).toBe('kerem');
    expect(got.env.HOME).toBe(fakeHome);
    expect(got.env.CLAUDE_CONFIG_DIR).toBe(join(fakeHome, '.claude-acme'));
  });

  it('records prompt, cost, tokens, duration and containment, and no environment', () => {
    openBooking();
    runShim(JUDGE_ARGV);
    const [rec] = readRecords();
    expect(rec).toMatchObject({
      argv: JUDGE_ARGV, prompt: 'pick the files for: how does the checkout work', usd: 0.0021, inputTokens: 125, outputTokens: 7,
      outcome: 'answered', build: 'tree-acme01', booking: 'acme-case:t:1',
    });
    expect(rec!.containment).toEqual(expect.arrayContaining(['--tools', '--strict-mcp-config', '--no-session-persistence', '--settings', '--setting-sources']));
    expect(typeof rec!.ms).toBe('number');
    expect(rec!.promptSha).toMatch(/^[0-9a-f]{64}$/);
    expect(Object.keys(rec!)).not.toContain('env');
    expect(readdirSync(join(dir, 'pending'))).toEqual([]);
  });

  it('a call without a strict MCP flag (build A) is forwarded and its containment recorded as it was', () => {
    openBooking();
    const argv = ['-p', 'pick files', '--model', 'claude-haiku-5-5', '--output-format', 'json'];
    expect(runShim(argv).status).toBe(0);
    expect(JSON.parse(readFileSync(out, 'utf-8')).argv).toEqual(argv);
    expect(readRecords()[0]!.containment).toEqual([]);
  });
});

describe('the forward env list (drift)', () => {
  it('SHIM_ENV_KEYS equals lib.ts MODEL_CALL_ENV_KEYS, and replay passes exactly the non-PATH/HOME keys', () => {
    expect([...SHIM_ENV_KEYS].sort()).toEqual([...MODEL_CALL_ENV_KEYS].sort());
    expect([...SHIM_ENV_KEYS]).toEqual(expect.arrayContaining(['USER', 'LOGNAME']));
    expect([...SHIM_CALL_ENV_KEYS].sort()).toEqual([...CALL_ENV_KEYS].sort());
    expect(SHIM_CALL_ENV_KEYS).not.toContain('PATH');
    expect(SHIM_CALL_ENV_KEYS).not.toContain('HOME');
  });

  it('a config without the user name still gives the call USER and LOGNAME', () => {
    const env = callEnv({ realPath: '/usr/bin', realHome: '/tmp/acme-home', callEnv: {} }) as Record<string, string>;
    expect(env.USER).toBeTruthy();
    expect(env.LOGNAME).toBeTruthy();
  });
});

describe('refusals (SG3)', () => {
  it('refuses when no booking is open: the real claude is never started', () => {
    const r = runShim(JUDGE_ARGV);
    expect(r.status).toBe(1);
    expect(existsSync(out)).toBe(false);
    expect(readRecords()).toMatchObject([{ outcome: 'refused', reason: 'no spend booking is open', usd: 0 }]);
    // The judge's failure classifier must not read this as a lasting failure (no "not found", "rate limit").
    expect(r.stderr).not.toMatch(/not found|not signed in|rate.?limit|usage limit|could not start/i);
  });

  it('refuses when the booking already reached its limit', () => {
    openBooking(0.002);
    mkdirSync(join(dir, 'store'), { recursive: true });
    writeFileSync(records, `${JSON.stringify({ booking: 'acme-case:t:1', usd: 0.0021, outcome: 'answered' })}\n`);
    expect(runShim(JUDGE_ARGV).status).toBe(1);
    expect(existsSync(out)).toBe(false);
    expect(readRecords().at(-1)).toMatchObject({ outcome: 'refused' });
  });

  it('refuses argv that loosens containment', () => {
    openBooking();
    for (const extra of [['--permission-mode', 'bypassPermissions'], ['--permission-mode=acceptEdits'], ['--dangerously-skip-permissions'], ['--allow-dangerously-skip-permissions'], ['--tools', 'Bash'], ['--tools=Read'], ['--allowedTools', 'Bash']]) {
      const argv = ['-p', '--model', 'claude-haiku-5-5', ...extra];
      const r = runShim(argv);
      expect(r.status, extra.join(' ')).toBe(1);
      expect(existsSync(out), extra.join(' ')).toBe(false);
    }
    expect(readRecords().every((x) => x.outcome === 'refused')).toBe(true);
  });

  it('refuses with no config at all', () => {
    const r = spawnSync(process.execPath, [SHIM, '-p'], { input: 'x', encoding: 'utf-8', env: { PATH: '/usr/bin:/bin' } });
    expect(r.status).toBe(1);
    expect(existsSync(out)).toBe(false);
  });
});

describe('secrets (SG4)', () => {
  it('the recall key and API keys in the hook env never reach the call or the records', () => {
    openBooking();
    runShim(JUDGE_ARGV);
    expect(readFileSync(out, 'utf-8')).not.toContain(SECRET);
    expect(readFileSync(records, 'utf-8')).not.toContain(SECRET);
    expect(readFileSync(cfgPath, 'utf-8')).not.toContain(SECRET);
  });
});

describe('as installed by installBin', () => {
  it('finds its config beside the `claude` on PATH and forwards through the extensionless wrapper', () => {
    const bin = join(dir, 'bin');
    installBin(bin, { claude: SHIM, npmRecorder: true });
    writeFileSync(join(bin, 'shim-config.json'), readFileSync(cfgPath));
    openBooking();
    const r = spawnSync(join(bin, 'claude'), JUDGE_ARGV, { input: 'pick', encoding: 'utf-8', env: { PATH: `${bin}:/usr/bin:/bin` } });
    expect(r.status, r.stderr).toBe(0);
    expect(JSON.parse(readFileSync(out, 'utf-8')).argv).toEqual(JUDGE_ARGV);
  });
});

describe('a call the hook kills', () => {
  it('SIGTERM on its deadline: the call is recorded as a timeout and leaves no pending file', async () => {
    writeFake({ sleepMs: 10_000 });
    openBooking();
    const child = spawn(process.execPath, [SHIM, ...JUDGE_ARGV], { env: { PATH: '/usr/bin:/bin', MEMORY_BENCH_SHIM_CONFIG: cfgPath }, stdio: ['pipe', 'pipe', 'pipe'] });
    child.stdin.end('pick');
    await new Promise((r) => setTimeout(r, 1500));
    child.kill('SIGTERM');
    await new Promise((r) => child.on('close', r));
    expect(readRecords().at(-1)).toMatchObject({ outcome: 'timeout', booking: 'acme-case:t:1' });
    expect(readdirSync(join(dir, 'pending'))).toEqual([]);
  }, 20_000);
});
