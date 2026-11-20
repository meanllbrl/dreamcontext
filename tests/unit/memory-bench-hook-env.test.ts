/**
 * THE hook environment (plan hafiza-en-iyi C5, SG2, SG3, SG4, criterion 4): the isolation switches,
 * HOME and the bin-first PATH are applied last and cannot be overridden by a surface profile or an
 * extra; the caller's session markers never travel; an `npm install -g` through PATH reaches only
 * the recorder; app update needs no switch of its own (it sits inside the version-check block); the
 * landed delivery replay takes its env from here and never writes the recall key to the scratch HOME.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  HookEnvRefused, ISOLATION_SWITCHES, RESERVED_KEYS, hookEnv, installBin, npmCalls,
} from '../../scripts/memory-eval/bench/hook-env.js';

const ROOT = join(__dirname, '..', '..');
let dir: string;
let bin: string;
let home: string;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'bench-hookenv-')));
  bin = join(dir, 'bin');
  home = join(dir, 'home');
  mkdirSync(home, { recursive: true });
  installBin(bin, { npmRecorder: true });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('hookEnv', () => {
  const callerEnv = {
    PATH: '/Users/kerem/.nvm/versions/node/v22/bin:/usr/bin', HOME: '/Users/kerem', LANG: 'en_US.UTF-8',
    DREAMCONTEXT_VERSION_CHECK: '1', DREAMCONTEXT_AUTO_UPGRADE: '1', DREAMCONTEXT_SPAWNED: 'develop',
    DREAMCONTEXT_AUTOMATION_SLUG: 'nightly', CLAUDE_CODE_SESSION_ID: 'abc', CLAUDECODE: '1', CODEX_THREAD_ID: 't1',
    CODEX_HOME: '/Users/kerem/.codex', ANTIGRAVITY_SESSION: 'x', NODE_OPTIONS: '--inspect', GIT_DIR: '/x/.git', GH_TOKEN: 'ghp_fake',
  };

  it('carries every switch, the scratch HOME and a bin-first PATH whatever the caller had', () => {
    const env = hookEnv({ scratchHome: home, binDir: bin, base: callerEnv, at: '2026-01-12T09:30:00.000Z' });
    for (const [k, v] of Object.entries(ISOLATION_SWITCHES)) expect(env[k], k).toBe(v);
    expect(Object.keys(ISOLATION_SWITCHES).sort()).toEqual(['DREAMCONTEXT_AUTO_UPGRADE', 'DREAMCONTEXT_BRAIN_SYNC', 'DREAMCONTEXT_RECALL_VIA_SERVER', 'DREAMCONTEXT_VERSION_CHECK']);
    expect(env.HOME).toBe(home);
    expect(env.PATH!.split(':')[0]).toBe(bin);
    expect(env.PATH).not.toContain('/Users/kerem');
    expect(env.MEMORY_EVAL_AT).toBe('2026-01-12T09:30:00.000Z');
    expect(env.NODE_OPTIONS).toMatch(/^--import=file:.*clock\.mjs$/);
    expect(env.DREAMCONTEXT_RECALL_TIMING).toBe('1');
    expect(env.LANG).toBe('en_US.UTF-8');
  });

  it('the calling session\'s markers, tokens and tool variables never travel', () => {
    const env = hookEnv({ scratchHome: home, binDir: bin, base: callerEnv });
    for (const k of ['DREAMCONTEXT_SPAWNED', 'DREAMCONTEXT_AUTOMATION_SLUG', 'CLAUDE_CODE_SESSION_ID', 'CLAUDECODE', 'CODEX_THREAD_ID', 'CODEX_HOME', 'ANTIGRAVITY_SESSION', 'GIT_DIR', 'GH_TOKEN']) {
      expect(env[k], k).toBeUndefined();
    }
    expect(env.MEMORY_EVAL_AT).toBeUndefined();
  });

  it('a surface profile adds its variables, applied before the isolation', () => {
    const env = hookEnv({ scratchHome: home, binDir: bin, base: {}, profile: { DREAMCONTEXT_TEAM_ROUTE: 'super', DREAMCONTEXT_AGENT_CHAT: 'app-chat' }, extra: { DREAMCONTEXT_MEMORY_HOOK: '0' } });
    expect(env.DREAMCONTEXT_TEAM_ROUTE).toBe('super');
    expect(env.DREAMCONTEXT_AGENT_CHAT).toBe('app-chat');
    expect(env.DREAMCONTEXT_MEMORY_HOOK).toBe('0');
  });

  it('refuses a profile or extra that names PATH, HOME, a switch, the clock or the judge binary', () => {
    for (const k of RESERVED_KEYS) {
      expect(() => hookEnv({ scratchHome: home, binDir: bin, base: {}, profile: { [k]: 'x' } }), `profile ${k}`).toThrow(HookEnvRefused);
      expect(() => hookEnv({ scratchHome: home, binDir: bin, base: {}, extra: { [k]: 'x' } }), `extra ${k}`).toThrow(HookEnvRefused);
    }
    expect(RESERVED_KEYS).toEqual(expect.arrayContaining(['PATH', 'HOME', 'DREAMCONTEXT_VERSION_CHECK', 'DREAMCONTEXT_AUTO_UPGRADE', 'DREAMCONTEXT_RECALL_VIA_SERVER', 'DREAMCONTEXT_BRAIN_SYNC', 'DREAMCONTEXT_RECALL_JUDGE_BIN']));
  });

  it('refuses a bin folder without its claude and npm', () => {
    expect(() => hookEnv({ scratchHome: home, binDir: join(dir, 'empty'), base: {} })).toThrow(/installBin/);
  });
});

describe('the bin folder', () => {
  it('an npm install -g through PATH reaches only the recorder', () => {
    const env = hookEnv({ scratchHome: home, binDir: bin, base: { PATH: process.env.PATH } });
    const r = spawnSync('/bin/sh', ['-c', 'npm install -g dreamcontext@latest'], { env, encoding: 'utf-8' });
    expect(r.status).toBe(1);
    expect(npmCalls(bin)).toEqual(['install -g dreamcontext@latest']);
  });

  it('writes extensionless executables', () => {
    for (const f of ['claude', 'npm']) expect(statSync(join(bin, f)).mode & 0o111).not.toBe(0);
  });

  it('without a shim, claude refuses; with one, it runs the script with the argv unchanged', () => {
    const env = hookEnv({ scratchHome: home, binDir: bin, base: {} });
    expect(spawnSync('/bin/sh', ['-c', 'claude -p --model x'], { env, encoding: 'utf-8' }).status).toBe(1);
    const script = join(dir, 'stub.mjs');
    const out = join(dir, 'argv.json');
    writeFileSync(script, `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(out)}, JSON.stringify(process.argv.slice(2)));\n`);
    const bin2 = join(dir, 'bin2');
    installBin(bin2, { claude: script, npmRecorder: true });
    const env2 = hookEnv({ scratchHome: home, binDir: bin2, base: {} });
    const r = spawnSync('/bin/sh', ['-c', `claude -p --tools '' --settings '{"disableAllHooks":true}'`], { env: env2, encoding: 'utf-8' });
    expect(r.status, r.stderr).toBe(0);
    expect(JSON.parse(readFileSync(out, 'utf-8'))).toEqual(['-p', '--tools', '', '--settings', '{"disableAllHooks":true}']);
  });
});

describe('app update needs no switch of its own (r3 critic)', () => {
  it('every maybeTriggerAppUpdate() and maybeAutoUpgrade( call of the hook sits inside the VERSION_CHECK block', () => {
    const src = readFileSync(join(ROOT, 'src', 'cli', 'commands', 'hook.ts'), 'utf-8');
    const opener = "if (process.env.DREAMCONTEXT_VERSION_CHECK !== '0') {";
    const blocks: Array<[number, number]> = [];
    for (let at = src.indexOf(opener); at >= 0; at = src.indexOf(opener, at + 1)) {
      let depth = 0;
      let end = -1;
      for (let i = at + opener.length - 1; i < src.length; i++) {
        if (src[i] === '{') depth++;
        else if (src[i] === '}') { depth--; if (depth === 0) { end = i; break; } }
      }
      blocks.push([at, end]);
    }
    expect(blocks.length).toBeGreaterThan(0);
    for (const call of ['maybeTriggerAppUpdate()', 'maybeAutoUpgrade(']) {
      const sites: number[] = [];
      for (let at = src.indexOf(call); at >= 0; at = src.indexOf(call, at + 1)) {
        if (/function\s+$/.test(src.slice(Math.max(0, at - 20), at))) continue; // a definition, not a call
        sites.push(at);
      }
      expect(sites.length, call).toBeGreaterThan(0);
      for (const s of sites) expect(blocks.some(([a, b]) => s > a && s < b), `${call} at ${s}`).toBe(true);
    }
  });
});

describe('the landed delivery replay (C5, SG4)', () => {
  const KEY = 'sk-or-v1-fake-acme-0000000000';
  let prevHome: string | undefined;
  beforeEach(() => {
    prevHome = process.env.MEMORY_EVAL_HOME;
    process.env.MEMORY_EVAL_HOME = join(dir, 'realhome');
    mkdirSync(join(dir, 'realhome', '.dreamcontext', 'models', 'onnx-community', 'voyage-4-nano-ONNX'), { recursive: true });
    writeFileSync(join(dir, 'realhome', '.dreamcontext', 'recall-cloud.json'), JSON.stringify({ openRouterKey: KEY, keyOrigin: 'manual', spend: { dailyUsd: 1 }, vaults: { '/x': {} } }));
  });
  afterEach(() => { if (prevHome === undefined) delete process.env.MEMORY_EVAL_HOME; else process.env.MEMORY_EVAL_HOME = prevHome; });

  it('takes its env from hookEnv and passes the key in the environment only', async () => {
    const d = await import('../../scripts/memory-eval/delivery.js');
    const fake = d.makeFakeHome(join(dir, 'fakehome'));
    const env = d.hookEnv(fake, '2026-01-12T09:30:00.000Z');
    expect(env.PATH!.split(':')[0]).toBe(join(fake, '.bin'));
    expect(env.HOME).toBe(fake);
    for (const [k, v] of Object.entries(ISOLATION_SWITCHES)) expect(env[k]).toBe(v);
    expect(env.DREAMCONTEXT_RECALL_OPENROUTER_KEY).toBe(KEY);
    const files: string[] = [];
    const walk = (p: string): void => { for (const n of readdirSync(p, { withFileTypes: true })) { const a = join(p, n.name); if (n.isDirectory()) walk(a); else if (n.isFile()) files.push(a); } };
    walk(fake);
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) expect(readFileSync(f, 'utf-8'), f).not.toContain(KEY);
    const cfg = JSON.parse(readFileSync(join(fake, '.dreamcontext', 'recall-cloud.json'), 'utf-8')) as Record<string, unknown>;
    expect(cfg.vaults).toEqual({});
  });

  it('a run variable naming PATH is refused', async () => {
    const d = await import('../../scripts/memory-eval/delivery.js');
    const fake = d.makeFakeHome(join(dir, 'fakehome2'));
    d.RUN_ENV.PATH = '/usr/local/bin';
    try { expect(() => d.hookEnv(fake, '2026-01-12T09:30:00.000Z')).toThrow(HookEnvRefused); } finally { delete d.RUN_ENV.PATH; }
  });
});
