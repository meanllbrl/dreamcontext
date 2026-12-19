/**
 * The host relay of a Codex policy start (live run 2026-12-13: a task step could not deliver from
 * Codex's sandbox, and an Auto Super on one model failed its `super` verbs in silence). The
 * surface's named verbs run on the host through the bridge whatever the model asks; a refused
 * write says what it is instead of "busy".
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import '../../src/server/routes/agent-chat.js';
import { policyForSpec } from '../../src/lib/agent-runtime/core/policy-for-spec.js';
import type { SurfaceSpec } from '../../src/lib/agent-runtime/contract.js';
import { codexEscalationNote } from '../../src/lib/agent-runtime/adapters/codex/verbs.js';
import {
  HOST_RELAY_ENV, MAX_STDIN_BYTES, RELAY_VERB_WORDS, argsMatchVerb, argsReadStdin, relayToHost, spawnCliRunner, startHostRelay, type HostRelayRunner,
} from '../../src/lib/agent-runtime/adapters/codex/host-relay.js';
import { hostRelayPlan } from '../../src/lib/t3-bridge/stdio.js';
import { sandboxRefusalHint } from '../../src/lib/sandbox-hint.js';
import { acquireFileLock } from '../../src/lib/file-lock.js';
import { TaskFileBusyError, withTaskFileLock } from '../../src/lib/task-file-lock.js';

const posix = process.platform !== 'win32';
const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
let root = '';
let project = '';
let privateTmp = '';

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'dc-host-relay-')));
  project = join(root, 'fictional-project');
  mkdirSync(join(project, 'src'), { recursive: true });
  privateTmp = join(root, 'dc-codex-tmp');
  mkdirSync(privateTmp);
});
afterEach(() => { if (root) { try { chmodSync(join(root, 'ro'), 0o755); } catch { /* none */ } rmSync(root, { recursive: true, force: true }); } });

const spec = (o: Partial<SurfaceSpec>): SurfaceSpec => ({ surface: 'chat', cwd: project, projectRoot: project, ...o });
const superAuto = () => policyForSpec(spec({ surface: 'super', isSuper: true, mode: 'auto' }));
const safeEnv: NodeJS.ProcessEnv = { PATH: '/usr/bin:/bin' };
const stepWork = () => policyForSpec(spec({ surface: 'task-step', level: 'balanced', step: 'work' }));
const stepReview = () => policyForSpec(spec({ surface: 'task-step', level: 'balanced', step: 'review' }));
const builder = () => policyForSpec(spec({ surface: 'builder' }));

/** A runner that records what the host was asked to run and answers like the CLI would. */
const recorder = () => {
  const calls: Array<{ args: string[]; cwd: string; env: NodeJS.ProcessEnv }> = [];
  const run: HostRelayRunner = async (args, o) => { calls.push({ args, cwd: o.cwd, env: o.env }); return { code: 0, stdout: `ran ${args.join(' ')}\n`, stderr: '' }; };
  return { calls, run };
};

describe('which verbs relay', () => {
  it('only the named verbs, by whole words', () => {
    expect(argsMatchVerb(['super', 'state', '--brief'], RELAY_VERB_WORDS)).toBe(true);
    expect(argsMatchVerb(['tasks', 'deliver', 'x', '--note', 'n'], RELAY_VERB_WORDS)).toBe(true);
    expect(argsMatchVerb(['tasks', 'review', 'x'], RELAY_VERB_WORDS)).toBe(true);
    expect(argsMatchVerb(['automations', 'propose'], RELAY_VERB_WORDS)).toBe(true);
    expect(argsMatchVerb(['tasks', 'log', 'x'], RELAY_VERB_WORDS)).toBe(false);
    expect(argsMatchVerb(['tasks'], RELAY_VERB_WORDS)).toBe(false);
    expect(argsMatchVerb(['superx'], RELAY_VERB_WORDS)).toBe(false);
  });
});

describe('the plan: which starts relay (one place, every verb surface)', () => {
  it('the Super and a work step relay at Auto; a review step (read-only), Bypass and Plan do not', () => {
    const sup = hostRelayPlan({ policyStart: true, mode: 'auto', policy: superAuto(), cwd: project, privateTmp, env: safeEnv });
    expect(sup?.verbs).toEqual(['dreamcontext super']);
    expect(sup?.dir).toBe(join(privateTmp, 'dc-relay'));
    expect(sup?.roots).toContain(project);
    expect(hostRelayPlan({ policyStart: true, mode: 'auto', policy: stepWork(), cwd: project, privateTmp, env: safeEnv })?.verbs).toEqual(['dreamcontext tasks deliver', 'dreamcontext automations propose']);
    expect(hostRelayPlan({ policyStart: true, mode: 'default', policy: stepReview(), cwd: project, privateTmp, env: safeEnv })).toBeNull();
    expect(hostRelayPlan({ policyStart: true, mode: 'bypassPermissions', policy: superAuto(), cwd: project, privateTmp, env: safeEnv })).toBeNull();
    expect(hostRelayPlan({ policyStart: true, mode: 'plan', policy: superAuto(), cwd: project, privateTmp, env: safeEnv })).toBeNull();
  });
  it('a start that is not a policy start, or a surface with no verbs, never relays', () => {
    expect(hostRelayPlan({ policyStart: false, mode: 'auto', policy: superAuto(), cwd: project, privateTmp, env: safeEnv })).toBeNull();
    expect(hostRelayPlan({ policyStart: true, mode: 'auto', policy: builder(), cwd: project, privateTmp, env: safeEnv })).toBeNull();
  });
  it('admits no more than an escalation ask: an unsafe PATH or a shell-denied run never relays, on every verb surface', () => {
    const unsafe: NodeJS.ProcessEnv[] = [
      { PATH: `${join(project, 'bin')}:/usr/bin` },
      { PATH: 'bin:/usr/bin' },
      { PATH: '/usr/bin::/bin' },
      { PATH: `${join(privateTmp, 'x')}:/usr/bin` },
      {},
    ];
    for (const policy of [superAuto(), stepWork()]) {
      for (const env of unsafe) expect(hostRelayPlan({ policyStart: true, mode: 'auto', policy, cwd: project, privateTmp, env })).toBeNull();
      const noShell = { ...policy, denied: [...policy.denied, 'shell'] } as typeof policy;
      expect(hostRelayPlan({ policyStart: true, mode: 'auto', policy: noShell, cwd: project, privateTmp, env: safeEnv })).toBeNull();
      expect(hostRelayPlan({ policyStart: true, mode: 'auto', policy, cwd: project, privateTmp, env: safeEnv })).not.toBeNull();
    }
  });
  it('the brain is never a relay root', () => {
    const roots = hostRelayPlan({ policyStart: true, mode: 'auto', policy: stepWork(), cwd: project, privateTmp, env: safeEnv })?.roots ?? [];
    expect(roots.some((r) => /_dream_context/.test(r))).toBe(false);
  });
});

describe('the escalation note: every surface with verbs, from one function', () => {
  it('names each surface\'s own verbs; none for a surface without verbs', () => {
    expect(codexEscalationNote(superAuto())).toContain('`dreamcontext super …`');
    expect(codexEscalationNote(stepWork())).toContain('`dreamcontext tasks deliver …`');
    expect(codexEscalationNote(stepReview())).toContain('`dreamcontext tasks review …`');
    expect(codexEscalationNote(builder())).toBe('');
  });
});

describe.skipIf(!posix)('the relay end to end', () => {
  const env = (dir: string): NodeJS.ProcessEnv => ({ CODEX_SANDBOX: 'seatbelt', [HOST_RELAY_ENV]: dir });

  it('a sandboxed verb runs on the host with the session env, never the caller\'s', async () => {
    const dir = join(privateTmp, 'dc-relay');
    const r = recorder();
    const relay = startHostRelay({ dir, verbs: ['dreamcontext tasks deliver'], roots: [project, privateTmp], env: { SESSION: 'yes', [HOST_RELAY_ENV]: dir, CODEX_SANDBOX: 'seatbelt' }, run: r.run, pollMs: 10 });
    try {
      const out: string[] = [];
      const code = await relayToHost(['tasks', 'deliver', 't1', '--note', 'done'], { env: { ...env(dir), FORGED: '1' }, cwd: join(project, 'src'), out: (s) => out.push(s) });
      expect(code).toBe(0);
      expect(out.join('')).toBe('ran tasks deliver t1 --note done\n');
      expect(r.calls).toHaveLength(1);
      expect(r.calls[0]!.cwd).toBe(join(project, 'src'));
      expect(r.calls[0]!.env.SESSION).toBe('yes');
      expect(r.calls[0]!.env.FORGED).toBeUndefined();
      // The host run never relays again, and is not marked as sandboxed.
      expect(r.calls[0]!.env[HOST_RELAY_ENV]).toBeUndefined();
      expect(r.calls[0]!.env.CODEX_SANDBOX).toBeUndefined();
    } finally { relay.stop(); }
  });

  it('a command that reads stdin takes it to the host; too much stdin runs it where it is', async () => {
    const dir = join(privateTmp, 'dc-relay');
    const got: Array<string | undefined> = [];
    const relay = startHostRelay({ dir, verbs: ['dreamcontext super'], roots: [project], env: {}, run: async (_a, o) => { got.push(o.stdin); return { code: 0, stdout: '', stderr: '' }; }, pollMs: 10 });
    try {
      expect(argsReadStdin(['super', 'ask', '--json', '-'])).toBe(true);
      expect(argsReadStdin(['super', 'ask', '--json=-'])).toBe(true);
      expect(argsReadStdin(['super', 'state'])).toBe(false);
      expect(await relayToHost(['super', 'ask', '--json', '-'], { env: env(dir), cwd: project, readStdin: () => '{"q":"ğüş"}' })).toBe(0);
      expect(await relayToHost(['super', 'state'], { env: env(dir), cwd: project, readStdin: () => { throw new Error('never read'); } })).toBe(0);
      expect(got).toEqual(['{"q":"ğüş"}', undefined]);
      expect(await relayToHost(['super', 'ask', '--json', '-'], { env: env(dir), cwd: project, readStdin: () => 'x'.repeat(MAX_STDIN_BYTES + 1) })).toBeNull();
    } finally { relay.stop(); }
  });

  it('the real runner hands stdin to the command and keeps a split multi-byte char whole', async () => {
    const script = join(root, 'echo.cjs');
    writeFileSync(script, "let s='';process.stdin.on('data',c=>s+=c);process.stdin.on('end',()=>{process.stdout.write(Buffer.from(s+'ş'.repeat(40000)))});");
    const r = await spawnCliRunner(process.execPath, script)([], { cwd: root, env: process.env, limitMs: 20_000, stdin: 'ğ' });
    expect(r.code).toBe(0);
    expect(r.stdout).toBe('ğ' + 'ş'.repeat(40000));
  });

  it('the exit code and stderr come back as the host run gave them', async () => {
    const dir = join(privateTmp, 'dc-relay');
    const relay = startHostRelay({ dir, verbs: ['dreamcontext super'], roots: [project], env: {}, run: async () => ({ code: 3, stdout: '', stderr: 'nope\n' }), pollMs: 10 });
    try {
      const err: string[] = [];
      expect(await relayToHost(['super', 'state'], { env: env(dir), cwd: project, err: (s) => err.push(s) })).toBe(3);
      expect(err.join('')).toBe('nope\n');
    } finally { relay.stop(); }
  });

  it('another surface\'s verb, or a folder outside the session, is refused: the command runs where it is', async () => {
    const dir = join(privateTmp, 'dc-relay');
    const r = recorder();
    const relay = startHostRelay({ dir, verbs: ['dreamcontext super'], roots: [project], env: {}, run: r.run, pollMs: 10 });
    try {
      expect(await relayToHost(['tasks', 'deliver', 't1'], { env: env(dir), cwd: project })).toBeNull();
      expect(await relayToHost(['super', 'state'], { env: env(dir), cwd: root })).toBeNull();
      expect(r.calls).toHaveLength(0);
    } finally { relay.stop(); }
  });

  it('outside Codex\'s sandbox, without the folder, or for any other command, nothing relays', async () => {
    const dir = join(privateTmp, 'dc-relay');
    expect(await relayToHost(['super', 'state'], { env: { [HOST_RELAY_ENV]: dir }, cwd: project })).toBeNull();
    expect(await relayToHost(['super', 'state'], { env: { CODEX_SANDBOX: 'seatbelt' }, cwd: project })).toBeNull();
    expect(await relayToHost(['tasks', 'log', 'x'], { env: env(dir), cwd: project })).toBeNull();
    expect(await relayToHost(['super', 'state'], { env: env(join(root, 'missing')), cwd: project })).toBeNull();
  });

  it('an answer is written through a fresh file: a link planted at the answer path is replaced, never followed', async () => {
    const dir = join(privateTmp, 'dc-relay');
    mkdirSync(dir, { recursive: true });
    const target = join(root, 'outside.txt');
    writeFileSync(target, 'untouched');
    const relay = startHostRelay({ dir, verbs: ['dreamcontext super'], roots: [project], env: {}, run: async () => ({ code: 0, stdout: 'x', stderr: '' }), pollMs: 10 });
    try {
      writeFileSync(join(dir, 'planted-1.req.json'), JSON.stringify({ v: 1, args: ['super', 'state'], cwd: project }));
      symlinkSync(target, join(dir, 'planted-1.res.json'));
      for (let i = 0; i < 100 && readdirSync(dir).some((n) => n.endsWith('.req.json')); i++) await new Promise((res) => setTimeout(res, 10));
      await new Promise((res) => setTimeout(res, 50));
      expect(readFileSync(target, 'utf-8')).toBe('untouched');
    } finally { relay.stop(); }
  });

  it('a request that is not an argv of strings is refused', async () => {
    const dir = join(privateTmp, 'dc-relay');
    const r = recorder();
    const relay = startHostRelay({ dir, verbs: ['dreamcontext super'], roots: [project], env: {}, run: r.run, pollMs: 10 });
    try {
      writeFileSync(join(dir, 'bad-1.req.json'), JSON.stringify({ v: 1, args: 'super state; rm -rf /', cwd: project }));
      for (let i = 0; i < 100 && !existsSync(join(dir, 'bad-1.res.json')); i++) await new Promise((res) => setTimeout(res, 10));
      expect(JSON.parse(readFileSync(join(dir, 'bad-1.res.json'), 'utf-8')).refused).toBeTruthy();
      expect(r.calls).toHaveLength(0);
    } finally { relay.stop(); }
  });
});

describe('a refused command says so', () => {
  it('inside Codex\'s sandbox an EPERM gets the plain escalation line; elsewhere nothing changes', () => {
    const err = Object.assign(new Error('EPERM: operation not permitted, mkdir \'/x\''), { code: 'EPERM' });
    expect(sandboxRefusalHint(err, { CODEX_SANDBOX: 'seatbelt' })).toMatch(/escalated permissions/);
    expect(sandboxRefusalHint(new Error('connect EPERM 127.0.0.1:4000'), { CODEX_SANDBOX: 'seatbelt' })).toMatch(/escalated permissions/);
    expect(sandboxRefusalHint(err, {})).toBe('');
    expect(sandboxRefusalHint(new Error('ENOENT'), { CODEX_SANDBOX: 'seatbelt' })).toBe('');
  });

  it.skipIf(!posix || asRoot)('a task write in a folder it cannot write is that error, never "busy: another process is writing"', () => {
    const ctx = join(root, 'ro');
    mkdirSync(join(ctx, 'state', '.locks'), { recursive: true });
    chmodSync(join(ctx, 'state', '.locks'), 0o555);
    let thrown: unknown = null;
    try { withTaskFileLock(ctx, 'some-task', () => 1); } catch (e) { thrown = e; }
    chmodSync(join(ctx, 'state', '.locks'), 0o755);
    expect(thrown).not.toBeNull();
    expect(thrown).not.toBeInstanceOf(TaskFileBusyError);
    expect((thrown as NodeJS.ErrnoException).code).toMatch(/EACCES|EPERM/);
  });

  it.skipIf(!posix || asRoot)('every other lock caller keeps its answer (false), unchanged', () => {
    const dir = join(root, 'ro');
    mkdirSync(dir, { recursive: true });
    chmodSync(dir, 0o555);
    const held = acquireFileLock(join(dir, 'x.lock'), Date.now(), 1000);
    chmodSync(dir, 0o755);
    expect(held).toBe(false);
  });
});
