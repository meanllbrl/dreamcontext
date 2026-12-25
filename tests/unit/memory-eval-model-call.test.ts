/**
 * The harness's one model call (plan hafiza-en-iyi SG6, criterion 2): runClaude always carries the
 * fixed containment flags, refuses a caller flag that would loosen them (before anything is booked),
 * runs with an allowlisted env from a fresh 0700 folder under the system temp folder that it removes
 * after, and is booked and settled through the spend guard. No other file under scripts/memory-eval/
 * starts `claude`. A fake `claude` (a shell script) stands in; no model is called.
 */
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CONTAINMENT_FLAGS, ContainmentError, MODEL_CALL_ENV_KEYS, REFUSED_FLAGS, SpendGuard, ledgerTotal, modelCallArgv, modelCallDir, modelCallEnv, runClaude,
} from '../../scripts/memory-eval/lib.js';

const ROOT = join(__dirname, '..', '..');
let dir: string;
beforeEach(() => { dir = realpathSync(mkdtempSync(join(tmpdir(), 'memory-eval-call-test-'))); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('containment flags', () => {
  it('are appended to every call, in a fixed order', () => {
    const argv = modelCallArgv(['-p', '--model', 'claude-haiku-5-5', '--output-format', 'json']);
    expect(argv.slice(0, 5)).toEqual(['-p', '--model', 'claude-haiku-5-5', '--output-format', 'json']);
    expect(argv.slice(5)).toEqual([...CONTAINMENT_FLAGS]);
    expect(CONTAINMENT_FLAGS).toEqual(['--tools', '', '--strict-mcp-config', '--no-session-persistence', '--setting-sources', 'project', '--settings', '{"disableAllHooks":true}', '--disable-slash-commands']);
  });

  it('a flag that loosens or overrides them is refused, in either spelling', () => {
    for (const f of REFUSED_FLAGS) expect(() => modelCallArgv(['-p', f, 'x']), f).toThrow(ContainmentError);
    expect(() => modelCallArgv(['-p', '--permission-mode=bypassPermissions'])).toThrow(ContainmentError);
    expect(() => modelCallArgv(['-p', '--allowedTools=Bash'])).toThrow(ContainmentError);
    expect(() => modelCallArgv(['-p', '--dangerously-skip-permissions'])).toThrow(ContainmentError);
  });
});

describe('env and working folder', () => {
  it('the env is the allowlist only, and it carries what the sign-in needs', () => {
    const env = modelCallEnv({ PATH: '/usr/bin', HOME: '/Users/kerem', USER: 'kerem', LOGNAME: 'kerem', TMPDIR: '/tmp/', LANG: 'C', CLAUDE_CONFIG_DIR: '/c', OPENROUTER_API_KEY: 'k', DREAMCONTEXT_RECALL_OPENROUTER_KEY: 'k', ANTHROPIC_API_KEY: 'k', CLAUDECODE: '1', GH_TOKEN: 'k' });
    expect(Object.keys(env).sort()).toEqual([...MODEL_CALL_ENV_KEYS].sort());
    // macOS looks the Keychain sign-in up by USER and LOGNAME: without them `claude -p` cannot authenticate.
    expect(env.USER).toBe('kerem');
    expect(env.LOGNAME).toBe('kerem');
    expect(MODEL_CALL_ENV_KEYS).toEqual(['PATH', 'HOME', 'USER', 'LOGNAME', 'TMPDIR', 'LANG', 'CLAUDE_CONFIG_DIR']);
  });

  it('the forwarding shim allows exactly the same variables (drift test)', async () => {
    // The shim sets PATH and HOME from its config and copies CALL_ENV_KEYS from the caller's env.
    const shim = await import('../../scripts/memory-eval/bench/shim/claude.mjs') as { CALL_ENV_KEYS: readonly string[] };
    expect(['PATH', 'HOME', ...shim.CALL_ENV_KEYS].sort()).toEqual([...MODEL_CALL_ENV_KEYS].sort());
  });

  it('the working folder is a fresh empty 0700 folder under the temp folder, refused under the home folder', () => {
    const d = modelCallDir(join(dir, 'not-home'));
    try {
      expect(statSync(d).mode & 0o777).toBe(0o700);
      expect(readdirSync(d)).toEqual([]);
      expect(realpathSync(d).startsWith(realpathSync(tmpdir()))).toBe(true);
    } finally { rmSync(d, { recursive: true, force: true }); }
    expect(() => modelCallDir(tmpdir())).toThrow(/under the home folder/);
  });
});

describe('runClaude', () => {
  it('runs the fixed argv from a removed temp folder with the allowlisted env, booked and settled', async () => {
    const rec = join(dir, 'rec.json');
    const fake = join(dir, 'claude');
    writeFileSync(fake, `#!/bin/sh\ninput=$(cat)\nnode -e 'const fs=require("fs");fs.writeFileSync(process.argv[1],JSON.stringify({argv:process.argv.slice(3),cwd:process.cwd(),env:Object.keys(process.env),input:process.argv[2]}))' ${JSON.stringify(rec)} "$input" "$@"\necho '{"type":"result","result":"{\\"labels\\":{}}","total_cost_usd":0.0012,"session_id":"s1","is_error":false}'\n`);
    chmodSync(fake, 0o755);
    const ledger = join(dir, 'spend.jsonl');
    const guard = new SpendGuard({ script: 'test', capUsd: 1, ledger, confirm: true, log: () => {} });
    guard.announce(1, 0.001, 0.05, 'a fake call');
    const r = await runClaude(['-p', '--model', 'claude-haiku-5-5', '--output-format', 'json'], { guard, id: 'call-1', maxUsd: 0.05, timeoutMs: 20_000, input: 'quoted transcript text', bin: fake });
    expect(r.ok, r.stderr).toBe(true);
    expect(r.costUsd).toBeCloseTo(0.0012);
    const got = JSON.parse(readFileSync(rec, 'utf-8')) as { argv: string[]; cwd: string; env: string[]; input: string };
    expect(got.argv).toEqual(['-p', '--model', 'claude-haiku-5-5', '--output-format', 'json', ...CONTAINMENT_FLAGS]);
    expect(got.input).toBe('quoted transcript text');
    expect(got.cwd.startsWith(realpathSync(tmpdir()))).toBe(true);
    expect(existsSync(got.cwd)).toBe(false);
    // The shell itself may add PWD, SHLVL and `_`; nothing else of the caller's env arrives.
    expect(got.env.filter((k) => !['PWD', 'SHLVL', '_', 'OLDPWD', '__CF_USER_TEXT_ENCODING'].includes(k)).every((k) => MODEL_CALL_ENV_KEYS.includes(k))).toBe(true);
    expect(ledgerTotal(ledger)).toEqual({ spent: 0.0012, open: 0, total: 0.0012 });
  });

  it('a refused flag books nothing', async () => {
    const ledger = join(dir, 'spend.jsonl');
    const guard = new SpendGuard({ script: 'test', capUsd: 1, ledger, confirm: true, log: () => {} });
    guard.announce(1, 0.001, 0.05, 'a refused call');
    await expect(runClaude(['-p', '--tools', 'Bash'], { guard, id: 'call-2', maxUsd: 0.05, timeoutMs: 1000, bin: '/usr/bin/false' })).rejects.toThrow(ContainmentError);
    expect(ledgerTotal(ledger).total).toBe(0);
  });
});

describe('no other model spawn under scripts/memory-eval/', () => {
  // Calling runClaude is the allowed path. The one other spawn is the W2 shim (bench/shim/), which
  // forwards a measured hook's own judge argv unchanged (its own test asserts argv out equals argv in).
  const ALLOWED = new Set(['lib.ts', 'bench/shim/claude.mjs']);
  it('only lib.ts starts claude', () => {
    const base = join(ROOT, 'scripts', 'memory-eval');
    const files: string[] = [];
    const walk = (p: string): void => { for (const n of readdirSync(p, { withFileTypes: true })) { const a = join(p, n.name); if (n.isDirectory()) walk(a); else if (/\.(ts|mjs|js|cjs)$/.test(n.name)) files.push(a); } };
    walk(base);
    const SPAWN_CLAUDE = /(?:spawn|spawnSync|exec|execSync|execFile|execFileSync|fork)\s*\(\s*['"`][^'"`]*\bclaude['"`]|whichClaude\s*\(|['"`]claude\s+-p\b/;
    const offenders = files.filter((f) => !ALLOWED.has(relative(base, f).split(sep).join('/')) && SPAWN_CLAUDE.test(readFileSync(f, 'utf-8')));
    expect(offenders.map((f) => relative(base, f).split(sep).join('/'))).toEqual([]);
  });
});
