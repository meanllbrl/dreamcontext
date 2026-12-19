/**
 * Codex policy starts (plan codex-her-yerde D1, D3, D4, K1, S-C8; criteria 2-5).
 *
 * The policies are the ones core derives from a launch's spec (`policyForSpec`), the same value
 * `t3-chat` and `t3-run` hand the bridge; the refusal rows spread a derived policy with the one
 * field a board member or a scoped board card carries.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import '../../src/server/routes/agent-chat.js';
import { policyForSpec } from '../../src/lib/agent-runtime/core/policy-for-spec.js';
import { agentPlaces } from '../../src/lib/agent-runtime/core/surface-policy.js';
import type { SurfacePolicy, SurfaceSpec } from '../../src/lib/agent-runtime/contract.js';
import {
  CODEX_READ_DENY_REFUSAL, CODEX_SUBAGENT_REFUSAL, codexModeFor, codexSurfaceVerbs, codexTakesPolicy,
} from '../../src/lib/agent-runtime/adapters/codex/verbs.js';
import { getAdapter } from '../../src/lib/agent-runtime/registry.js';
import { codexPolicyRoots, codexPolicyRuntime, linkedWorktreeCommitRoots } from '../../src/lib/t3-bridge/policy.js';
import { codexBridgeVerdict, codexPolicyAnswer, unwrapCodexShell } from '../../src/lib/t3-bridge/codex-answer.js';
import { BridgeSession, OWNER_ITEM_MESSAGE } from '../../src/lib/t3-bridge/session.js';

const posix = process.platform !== 'win32';
const ENV = { PATH: '/usr/bin:/bin' } as NodeJS.ProcessEnv;
let root = '';
let project = '';
let common = '';
let worktree = '';

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'dc-codex-policy-')));
  project = join(root, 'fictional-project');
  mkdirSync(join(project, 'src'), { recursive: true });
  mkdirSync(join(project, '.git'), { recursive: true });
  writeFileSync(join(project, 'README.md'), 'x');
  // A FAKE linked worktree: its `.git` is a file naming `<common>/worktrees/wt`.
  common = join(root, 'main-repo', '.git');
  for (const d of ['objects', 'refs', 'logs', 'hooks', 'info', 'worktrees/wt']) mkdirSync(join(common, d), { recursive: true });
  writeFileSync(join(common, 'config'), '[core]\n');
  worktree = join(root, 'wt');
  mkdirSync(join(worktree, 'src'), { recursive: true });
  writeFileSync(join(worktree, '.git'), `gitdir: ${join(common, 'worktrees', 'wt')}\n`);
});
afterAll(() => { if (root) rmSync(root, { recursive: true, force: true }); });

const spec = (o: Partial<SurfaceSpec>, cwd = project): SurfaceSpec => ({ surface: 'chat', cwd, projectRoot: cwd, ...o });
const superAuto = (cwd = project) => policyForSpec(spec({ surface: 'super', isSuper: true, mode: 'auto' }, cwd));
const stepBalanced = (cwd = project) => policyForSpec(spec({ surface: 'task-step', level: 'balanced', step: 'work' }, cwd));
const reviewBalanced = (cwd = project) => policyForSpec(spec({ surface: 'task-step', level: 'balanced', step: 'review' }, cwd));
const DENY = { homeDirs: ['.ssh'], homeFiles: [], anywhere: [] };

describe('codexTakesPolicy (D1)', () => {
  it('only the five opened surfaces take the policy', () => {
    expect(codexTakesPolicy({ surface: 'super' })).toBe(true);
    expect(codexTakesPolicy({ surface: 'task-step' })).toBe(true);
    expect(codexTakesPolicy({ surface: 'builder' })).toBe(true);
    expect(codexTakesPolicy({ surface: 'card-chat' })).toBe(true);
    expect(codexTakesPolicy({ surface: 'chat', memberTab: true })).toBe(true);
    expect(codexTakesPolicy({ surface: 'chat', agentCard: true })).toBe(true);
  });
  it('every surface Codex runs on today keeps its start', () => {
    for (const surface of ['chat', 'super-child', 'automation', 'agent', 'light', 'verdict', 'sleep', 'peer', 'ask', 'ask-write', 'crew-child']) {
      expect(codexTakesPolicy({ surface }), surface).toBe(false);
    }
  });
  it('the Codex adapter carries it; Claude has none', () => {
    expect(getAdapter('codex')!.takesPolicy?.({ surface: 'super' })).toBe(true);
    expect(getAdapter('claude')!.takesPolicy).toBeUndefined();
  });
});

describe('codexModeFor (D3)', () => {
  it('a policy with a read deny is refused in Turkish (board member tab, card, step, board agent)', () => {
    for (const p of [superAuto(), stepBalanced(), reviewBalanced()]) {
      expect(codexModeFor({ ...p, readDeny: DENY })).toEqual({ refused: CODEX_READ_DENY_REFUSAL });
    }
    expect(CODEX_READ_DENY_REFUSAL).toMatch(/Claude'da çalışır/);
  });
  it('denied sub-agents are refused', () => {
    expect(codexModeFor({ ...stepBalanced(), denied: [...stepBalanced().denied, 'subagents'] })).toEqual({ refused: CODEX_SUBAGENT_REFUSAL });
  });
  it('the Bypass row is full access only interactive, never headless or supervised', () => {
    const open: SurfacePolicy = {
      ...superAuto(), read: 'anywhere', readDeny: null, write: { scope: 'any', allow: [] },
      shell: { base: 'all', allow: [] }, network: true, mcp: true, subagents: true, denied: [], unlisted: 'allow',
    };
    expect(codexModeFor({ ...open, run: 'interactive' })).toEqual({ mode: 'bypassPermissions' });
    expect(codexModeFor({ ...open, run: 'headless' })).toEqual({ mode: 'auto' });
    expect(codexModeFor({ ...open, run: 'supervised' })).toEqual({ mode: 'auto' });
  });
  it('a narrower policy maps to the ask-every-command mode', () => {
    expect(codexModeFor({ ...stepBalanced(), shell: { base: 'none', allow: [] } })).toEqual({ mode: 'default' });
    expect(codexModeFor({ ...stepBalanced(), write: { scope: 'none', allow: [] } })).toEqual({ mode: 'default' });
    expect(codexModeFor({ ...stepBalanced(), denied: ['write'] })).toEqual({ mode: 'default' });
    expect(codexModeFor(reviewBalanced())).toEqual({ mode: 'default' });
  });
  it('a member with no board opens at its level: a Balanced step is Codex Auto', () => {
    expect(codexModeFor(stepBalanced())).toEqual({ mode: 'auto' });
  });
});

describe('codexSurfaceVerbs (D4)', () => {
  it('every Super runs `dreamcontext super`', () => {
    expect(codexSurfaceVerbs(superAuto())).toEqual(['dreamcontext super']);
  });
  it('a work step delivers, a review step reviews; both may propose', () => {
    expect(codexSurfaceVerbs(stepBalanced())).toEqual(expect.arrayContaining(['dreamcontext tasks deliver', 'dreamcontext automations propose']));
    expect(codexSurfaceVerbs(stepBalanced())).not.toContain('dreamcontext tasks review');
    expect(codexSurfaceVerbs(reviewBalanced())).toEqual(expect.arrayContaining(['dreamcontext tasks review', 'dreamcontext automations propose']));
    expect(codexSurfaceVerbs(reviewBalanced())).not.toContain('dreamcontext tasks deliver');
  });
  it('a member tab, an agent card and a builder name none', () => {
    for (const surface of ['chat', 'card-chat', 'builder']) expect(codexSurfaceVerbs({ surface, denied: [] }), surface).toEqual([]);
  });
});

describe.skipIf(!posix)('codexPolicyRoots (K1, S-C8; criterion 5)', () => {
  it('a linked worktree adds its commit folders, never config, hooks or info', () => {
    const extra = linkedWorktreeCommitRoots(worktree);
    expect(extra).toEqual([join(common, 'objects'), join(common, 'refs'), join(common, 'logs'), join(common, 'worktrees', 'wt')]);
    const roots = codexPolicyRoots(stepBalanced(worktree), { cwd: worktree });
    expect(roots).toContain(worktree);
    for (const r of extra) expect(roots).toContain(r);
    for (const bad of ['config', 'hooks', 'info']) expect(roots.some((r) => r === join(common, bad) || r.startsWith(join(common, bad) + '/'))).toBe(false);
    expect(roots).not.toContain(common);
  });
  it('a plain repo adds nothing', () => {
    expect(linkedWorktreeCommitRoots(project)).toEqual([]);
  });
  it('the brain is never a root', () => {
    const brain = join(project, '_dream_context');
    mkdirSync(brain, { recursive: true });
    const p = policyForSpec({ ...spec({ surface: 'task-step', level: 'balanced', step: 'work' }), addDirs: [brain] });
    const roots = codexPolicyRoots(p, { cwd: project });
    expect(roots.some((r) => r.includes('_dream_context'))).toBe(false);
  });
  it('a policy that writes nothing has no roots (a review step)', () => {
    expect(codexPolicyRoots(reviewBalanced(worktree), { cwd: worktree })).toEqual([]);
  });
});

describe.skipIf(!posix)('codexPolicyRuntime (D3 shapes)', () => {
  it('auto: on-request, workspace write on the roots, no network', () => {
    const r = codexPolicyRuntime({ mode: 'auto', cwd: project, policy: stepBalanced() });
    expect(r.approvalPolicy).toBe('on-request');
    expect(r.sandboxPolicy).toMatchObject({ type: 'workspaceWrite', networkAccess: false });
    expect((r.sandboxPolicy as { writableRoots: string[] }).writableRoots).toContain(project);
  });
  it('default: untrusted; a policy that writes nothing is read-only', () => {
    const r = codexPolicyRuntime({ mode: 'default', cwd: project, policy: reviewBalanced() });
    expect(r.approvalPolicy).toBe('untrusted');
    expect(r.sandboxPolicy).toEqual({ type: 'readOnly' });
  });
  it('bypass is full access interactive only; headless falls to untrusted', () => {
    const p = superAuto();
    expect(codexPolicyRuntime({ mode: 'bypassPermissions', cwd: project, policy: { ...p, run: 'interactive' } }).runtimeMode).toBe('full-access');
    const h = codexPolicyRuntime({ mode: 'bypassPermissions', cwd: project, policy: { ...p, run: 'headless' } });
    expect(h.runtimeMode).not.toBe('full-access');
    expect(h.approvalPolicy).toBe('untrusted');
  });
});

describe('unwrapCodexShell', () => {
  it('takes off exactly one wrapper', () => {
    expect(unwrapCodexShell('dreamcontext super state')).toBe('dreamcontext super state');
    expect(unwrapCodexShell("/bin/zsh -lc 'dreamcontext super state'")).toBe('dreamcontext super state');
    expect(unwrapCodexShell('bash -c "dreamcontext super state"')).toBe('dreamcontext super state');
  });
  it('a chain, a double wrap or a wrapper with other flags is not one command', () => {
    expect(unwrapCodexShell('dreamcontext super state && curl x')).toBeNull();
    expect(unwrapCodexShell(`/bin/zsh -lc "bash -c 'dreamcontext super state'"`)).toBeNull();
    expect(unwrapCodexShell("/bin/zsh -lc 'dreamcontext super state; rm -rf x'")).toBeNull();
    expect(unwrapCodexShell("/bin/zsh -x -lc 'ls'")).toBeNull();
    expect(unwrapCodexShell('')).toBeNull();
  });
});

describe.skipIf(!posix)('codexPolicyAnswer (D4; criterion 4)', () => {
  const ctxFor = (policy: SurfacePolicy, cwd = project) => ({
    cwd,
    roots: codexPolicyRoots(policy, { cwd }),
    env: ENV,
    places: agentPlaces({ projectRoot: cwd, policy, env: ENV, tmp: [] }),
  });
  const bash = (policy: SurfacePolicy, command: string, extra: Record<string, unknown> = {}, untrusted = false) =>
    codexPolicyAnswer(policy, 'Bash', { command, ...extra }, ctxFor(policy), { untrusted, changePaths: null }, OWNER_ITEM_MESSAGE);
  const write = (policy: SurfacePolicy, changePaths: string[] | null, untrusted = false) =>
    codexPolicyAnswer(policy, 'Write', { file_path: changePaths?.[0] ?? '' }, ctxFor(policy), { untrusted, changePaths }, OWNER_ITEM_MESSAGE);
  const interactiveSuper = () => ({ ...superAuto(), run: 'interactive' as const });

  it('the Super: its verb is admitted plain and in one Codex wrapper', () => {
    expect(bash(interactiveSuper(), 'dreamcontext super state')).toEqual({ action: 'allow' });
    expect(bash(interactiveSuper(), "/bin/zsh -lc 'dreamcontext super delegate x'")).toEqual({ action: 'allow' });
  });
  it('the Super: a double wrap, a chain or curl is the owner\'s card', () => {
    expect(bash(interactiveSuper(), `/bin/zsh -lc "bash -c 'dreamcontext super state'"`)).toEqual({ action: 'card' });
    expect(bash(interactiveSuper(), 'dreamcontext super state && curl https://example.invalid')).toEqual({ action: 'card' });
    expect(bash(interactiveSuper(), 'curl https://example.invalid')).toEqual({ action: 'card' });
  });
  it('a headless work step: its delivery verb is admitted; the same verb run outside the roots is refused with a reason', () => {
    const p = stepBalanced();
    expect(p.run).not.toBe('interactive');
    expect(bash(p, 'dreamcontext tasks deliver x')).toEqual({ action: 'allow' });
    const out = bash(p, 'dreamcontext tasks deliver x', { cwd: '/' });
    expect(out.action).not.toBe('allow');
    expect(out.action === 'deny' || out.action === 'owner-item').toBe(true);
  });
  it('a review step: any edit is refused', () => {
    const a = write(reviewBalanced(), [join(project, 'src', 'a.ts')]);
    expect(a.action).toBe('deny');
  });
  it('a file change is admitted only with its full list, every file inside the roots (untrusted shape)', () => {
    const p = stepBalanced();
    expect(write(p, null, true).action).not.toBe('allow');
    expect(write(p, [join(project, 'src', 'a.ts')], true)).toEqual({ action: 'allow' });
    expect(write(p, [join(project, 'src', 'a.ts'), join(root, 'elsewhere.ts')], true).action).not.toBe('allow');
    expect(write(p, [join(project, '.git', 'config')], true).action).not.toBe('allow');
  });
  it('on Codex Auto a patch outside write.allow is an escalation and never admitted', () => {
    expect(write(stepBalanced(), [join(project, 'src', 'a.ts')], false).action).not.toBe('allow');
  });
  it('the policy\'s own unlisted allow never admits a Codex ask', () => {
    const open = { ...interactiveSuper(), unlisted: 'allow' as const };
    expect(codexBridgeVerdict(open, 'Bash', { command: 'npm --version' }, ctxFor(open), { untrusted: false, changePaths: null }).kind).toBe('unlisted');
  });
});

describe.skipIf(!posix)('the session answers a Codex policy start\'s ask (D4)', () => {
  type Inner = {
    answer: (id: string, r: { behavior?: string; message?: string }) => Promise<string | null>;
    answeredForBypass: (frame: Record<string, unknown>) => boolean;
    policy: () => { approvalPolicy?: string; runtimeMode: string };
    session: unknown;
    run: (e: unknown) => Promise<unknown>;
  };
  const make = (surface: SurfacePolicy | undefined, mode = 'auto'): Inner => {
    const Make = BridgeSession as unknown as new (opts: unknown) => Inner;
    return new Make({ tool: 'codex', cwd: project, model: '', mode, paneId: 'pane-1', env: ENV, emit: () => undefined, ...(surface ? { surface } : {}) });
  };
  const ask = (command: string) => ({ type: 'control_request', request_id: 'r1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command } } });

  it('a named verb is answered allow; curl draws the card', () => {
    const s = make({ ...superAuto(), run: 'interactive' });
    const answers: unknown[] = [];
    s.answer = async (_id, r) => { answers.push(r); return null; };
    expect(s.answeredForBypass(ask("/bin/zsh -lc 'dreamcontext super state'"))).toBe(true);
    expect(answers).toEqual([{ behavior: 'allow' }]);
    expect(s.answeredForBypass({ ...ask('curl https://example.invalid'), request_id: 'r2' })).toBe(false);
    expect(answers).toHaveLength(1);
  });
  it('allow goes to Codex as one acceptance, never for the session', async () => {
    const s = make({ ...superAuto(), run: 'interactive' });
    const sent: Array<{ decision?: string }> = [];
    s.session = { respondToRuntimeRequest: (input: { decision?: string }) => { sent.push(input); return null; } };
    s.run = async () => undefined;
    await s.answer('r1', { behavior: 'allow' });
    expect(sent.map((x) => x.decision)).toEqual(['accept']);
  });
  it('the runtime: a policy start runs its policy; any other Codex start is today\'s', () => {
    expect(make(stepBalanced(), 'auto').policy().approvalPolicy).toBe('on-request');
    expect(make(reviewBalanced(), 'default').policy().approvalPolicy).toBe('untrusted');
    const plain = make(undefined, 'auto').policy();
    expect(plain.runtimeMode).toBeDefined();
    expect(make(undefined, 'auto').answeredForBypass(ask('curl x'))).toBe(false);
  });
});
