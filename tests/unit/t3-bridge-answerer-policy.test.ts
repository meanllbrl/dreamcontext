/**
 * The Gemini answerer under the surface policy (plan gemini-esitlik D10, S4, S6, S9; C2 cases
 * "Run kinds", "S4 root scope", "S6", "Code-running config and the read set", "Gate missing").
 * The policy of each case is the one core derives from the launch's spec (`policyForSpec`), the
 * same value `t3-chat` hands the bridge; `policyAnswer` is what the bridge's session does with
 * one ask (session.ts `answeredByPolicy` / `answeredUnattended`).
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import '../../src/server/routes/agent-chat.js';
import { policyForSpec } from '../../src/lib/agent-runtime/core/policy-for-spec.js';
import { agentPlaces, baselineOf } from '../../src/lib/agent-runtime/core/surface-policy.js';
import type { SurfacePolicy, SurfaceSpec } from '../../src/lib/agent-runtime/contract.js';
import { geminiModeFor } from '../../src/lib/agent-runtime/adapters/gemini/index.js';
import { geminiWriteRoots } from '../../src/lib/t3-bridge/policy.js';
import { OWNER_ITEM_MESSAGE, cwdNote, policyAnswer, type PolicyAnswer } from '../../src/lib/t3-bridge/session.js';
import { GEMINI_GATE_LOSS_NOTICE, gateStartRule } from '../../src/lib/t3-bridge/stdio.js';

const posix = process.platform !== 'win32';
let root = '';
let project = '';
let outside = '';
const ENV = { PATH: '/usr/bin:/bin' } as NodeJS.ProcessEnv;

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'dc-answerer-')));
  project = join(root, 'fictional-project');
  outside = join(root, 'elsewhere');
  mkdirSync(join(project, 'src'), { recursive: true });
  mkdirSync(join(project, '.git'), { recursive: true });
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(project, 'README.md'), 'x');
  if (posix) symlinkSync(outside, join(project, 'out-link'));
});
afterAll(() => { if (root) rmSync(root, { recursive: true, force: true }); });

const spec = (o: Partial<SurfaceSpec>): SurfaceSpec => ({ surface: 'chat', cwd: project, projectRoot: project, ...o });
const ctxFor = (policy: SurfacePolicy, env: NodeJS.ProcessEnv = ENV) => ({
  cwd: project,
  roots: geminiWriteRoots(policy, { cwd: project, privateTmp: null, linked: () => [] }),
  env,
  places: agentPlaces({ projectRoot: project, policy, env, tmp: [] }),
});
const ask = (policy: SurfacePolicy, tool: string, input: Record<string, unknown>, env?: NodeJS.ProcessEnv): PolicyAnswer => policyAnswer(policy, tool, input, ctxFor(policy, env));
const bash = (policy: SurfacePolicy, command: string, env?: NodeJS.ProcessEnv): PolicyAnswer => ask(policy, 'Bash', { command }, env);

const chatAuto = () => policyForSpec(spec({ mode: 'auto' }));
const superAuto = () => policyForSpec(spec({ surface: 'super', isSuper: true, mode: 'auto' }));
const childAuto = () => policyForSpec(spec({ surface: 'super-child', superChild: true, mode: 'auto' }));
const stepBalanced = () => policyForSpec(spec({ surface: 'task-step', level: 'balanced', step: 'work' }));
const reviewBalanced = () => policyForSpec(spec({ surface: 'task-step', level: 'balanced', step: 'review' }));

describe.skipIf(!posix)('run kinds (C2)', () => {
  it('a Super child at Auto: `npm --version` is declined into the owner\'s item, no card waits', () => {
    const a = bash(childAuto(), 'npm --version');
    expect(a.action).toBe('owner-item');
    expect((a as { message: string }).message).toContain(OWNER_ITEM_MESSAGE);
  });
  it('a plain chat at Auto: the same command is the owner\'s card', () => {
    expect(bash(chatAuto(), 'npm --version')).toEqual({ action: 'card' });
  });
  it('a Balanced task step: declined with the reason', () => {
    const a = bash(stepBalanced(), 'npm --version');
    expect(a.action).toBe('deny');
    expect((a as { message: string }).message).toMatch(/^Refused: /);
  });
  it('the Super at Auto runs `dreamcontext super state` with no card; a plain chat gets a card', () => {
    expect(bash(superAuto(), 'dreamcontext super state')).toEqual({ action: 'allow' });
    expect(bash(chatAuto(), 'dreamcontext super state')).toEqual({ action: 'card' });
  });
  it('reads of the read set are admitted on every Auto row', () => {
    for (const p of [chatAuto(), superAuto(), childAuto(), stepBalanced()]) {
      expect(bash(p, 'cat README.md'), p.surface).toEqual({ action: 'allow' });
      expect(bash(p, 'grep -n x README.md | head -3'), p.surface).toEqual({ action: 'allow' });
      expect(bash(p, 'dreamcontext tasks show x'), p.surface).toEqual({ action: 'allow' });
    }
  });
});

describe.skipIf(!posix)('S6: under an allowlist these are not auto-allowed', () => {
  it.each([
    'dreamcontext super state; touch x',
    'dreamcontext super state && rm -rf x',
    'python3 -c "print(1)"',
    '/usr/local/bin/dreamcontext super state',
    'X=1 dreamcontext super state',
    'find . -delete',
    'git -c core.fsmonitor=x status',
    'git log',
    'dreamcontext super state $(id)',
  ])('%s', (command) => {
    expect(bash(superAuto(), command).action).not.toBe('allow');
  });
  it('a PATH folder an agent may write (or an empty entry) admits nothing', () => {
    const inProject = { PATH: `${join(project, 'bin')}:/usr/bin:/bin` };
    const empty = { PATH: '/usr/bin::/bin' };
    expect(bash(chatAuto(), 'cat README.md', inProject)).toEqual({ action: 'card' });
    expect(bash(chatAuto(), 'cat README.md', empty)).toEqual({ action: 'card' });
    expect(bash(superAuto(), 'dreamcontext super state', inProject)).toEqual({ action: 'card' });
  });
});

describe.skipIf(!posix)('S4 root scope on Auto', () => {
  it('an edit inside the project is admitted', () => {
    expect(ask(chatAuto(), 'Edit', { file_path: join(project, 'src', 'a.ts') })).toEqual({ action: 'allow' });
    expect(ask(chatAuto(), 'Write', { file_path: 'src/new.ts' })).toEqual({ action: 'allow' });
  });
  it('~/.zshrc, a symlink out of the project and ~/.dreamcontext are not', () => {
    expect(ask(chatAuto(), 'Edit', { file_path: join(homedir(), '.zshrc') })).toEqual({ action: 'card' });
    expect(ask(chatAuto(), 'Write', { file_path: join(project, 'out-link', 'x.txt') })).toEqual({ action: 'card' });
    expect(ask(chatAuto(), 'Write', { file_path: join(homedir(), '.dreamcontext', 'x.json') })).toEqual({ action: 'card' });
    expect(ask(childAuto(), 'Edit', { file_path: join(homedir(), '.zshrc') }).action).toBe('owner-item');
    expect(ask(stepBalanced(), 'Edit', { file_path: join(homedir(), '.zshrc') }).action).toBe('deny');
  });
  it('an edit that names no file is not admitted', () => {
    expect(ask(chatAuto(), 'Edit', {})).toEqual({ action: 'card' });
  });
  it('linked repos are roots only on the Super crew surfaces', () => {
    const linked = () => [outside];
    const chat = chatAuto();
    const sup = superAuto();
    expect(geminiWriteRoots(chat, { cwd: project, linked })).not.toContain(outside);
    expect(geminiWriteRoots(sup, { cwd: project, linked })).toContain(outside);
    expect(geminiWriteRoots(childAuto(), { cwd: project, linked })).toContain(outside);
  });
});

describe.skipIf(!posix)('code-running config and the read set (C2)', () => {
  const acceptEdits = () => baselineOf('acceptEdits', 'interactive', 'chat');
  it.each(['.git/config', 'sub/.gitattributes', '.gitmodules', 'wt/.git'])('an edit of %s is not auto-allowed on Auto or acceptEdits', (rel) => {
    expect(ask(chatAuto(), 'Edit', { file_path: join(project, rel) })).toEqual({ action: 'card' });
    expect(ask(acceptEdits(), 'Edit', { file_path: join(project, rel) })).toEqual({ action: 'card' });
  });
  it('git diff in a planted bare-repo-shaped folder: card in a chat, refused in a task step, the owner\'s item in a child', () => {
    const cmd = 'git diff --no-index a b';
    expect(bash(chatAuto(), cmd)).toEqual({ action: 'card' });
    expect(bash(stepBalanced(), cmd).action).toBe('deny');
    expect(bash(reviewBalanced(), cmd).action).toBe('deny');
    expect(bash(childAuto(), cmd).action).toBe('owner-item');
    expect(bash(chatAuto(), 'git status')).toEqual({ action: 'card' });
    expect(bash(chatAuto(), '/usr/bin/git status')).toEqual({ action: 'card' });
  });
});

describe.skipIf(!posix)('S4 levels and Bypass', () => {
  it('a member at Balanced in a Bypass pane opens at Auto, never Bypass', () => {
    const p = policyForSpec(spec({ level: 'balanced', paneBypass: true }));
    expect(p).toEqual(chatAuto());
    expect(geminiModeFor(p)).toEqual({ mode: 'default' });
  });
  it('a card capped at Ask never runs at Auto: no edit, no command, reads in the working folder', () => {
    const p = policyForSpec(spec({ mode: 'default', cardLevel: 'default' }));
    expect(ask(p, 'Edit', { file_path: join(project, 'src', 'a.ts') })).toEqual({ action: 'card' });
    expect(bash(p, 'cat README.md')).toEqual({ action: 'card' });
    expect(ask(p, 'Read', { file_path: join(project, 'README.md') })).toEqual({ action: 'allow' });
    expect(ask(p, 'Read', { file_path: join(outside, 'x') })).toEqual({ action: 'card' });
  });
  it('Bypass allows everything but what the owner holds', () => {
    const p = policyForSpec(spec({ mode: 'bypassPermissions', paneBypass: true }));
    expect(geminiModeFor(p)).toEqual({ mode: 'bypassPermissions' });
    expect(bash(p, 'npm --version')).toEqual({ action: 'allow' });
    expect(ask(p, 'WebFetch', { url: 'https://example.invalid/' })).toEqual({ action: 'allow' });
    expect(ask(p, 'Edit', { file_path: join(homedir(), '.gemini', 'config', 'hooks.json') })).toEqual({ action: 'card' });
  });
  it('web and MCP at Auto: the owner\'s card in a chat; an unknown tool too', () => {
    expect(ask(chatAuto(), 'WebFetch', { url: 'https://example.invalid/' })).toEqual({ action: 'card' });
    expect(ask(chatAuto(), 'mcp__crm__find', {})).toEqual({ action: 'card' });
    expect(ask(chatAuto(), 'some_new_tool', {})).toEqual({ action: 'card' });
  });
  it('a refused web, MCP or unknown call carries its reason (sleep: denied entries)', () => {
    const sleep = policyForSpec(spec({ surface: 'sleep' }));
    for (const [tool, input] of [['WebFetch', { url: 'x' }], ['mcp__crm__find', {}], ['some_new_tool', {}]] as const) {
      const a = ask(sleep, tool, input as Record<string, unknown>);
      expect(a.action, tool).toBe('deny');
      expect((a as { message: string }).message, tool).toMatch(/^Refused: .+/);
    }
    expect(bash(sleep, 'npm --version')).toEqual({ action: 'allow' });
    expect(ask(sleep, 'Edit', { file_path: join(outside, 'x') })).toEqual({ action: 'allow' });
  });
});

describe.skipIf(!posix)('gate missing (S1)', () => {
  const lost = { ok: false as const, reason: 'no hooks file' };
  const rule = (p: SurfacePolicy, unattended = false) => gateStartRule({ gate: lost, policy: p, fullBypass: 'mode' in geminiModeFor(p) && (geminiModeFor(p) as { mode: string }).mode === 'bypassPermissions', unattended, label: 'Antigravity' });
  it('chat@Auto, chat@default, a card chat and a Super child refuse to start', () => {
    expect(rule(chatAuto())).toHaveProperty('refuse');
    expect(rule(policyForSpec(spec({ mode: 'default' })))).toHaveProperty('refuse');
    expect(rule(policyForSpec(spec({ surface: 'card-chat', extra: { permissionArgs: ['--permission-mode', 'default'], scopedCard: true } })))).toHaveProperty('refuse');
    expect(rule(policyForSpec(spec({ surface: 'super-child', superChild: true, mode: 'bypassPermissions', paneBypass: true })), true)).toHaveProperty('refuse');
    expect(rule(policyForSpec(spec({ surface: 'task-step', level: 'free', step: 'work' })), true)).toHaveProperty('refuse');
  });
  it('chat@Bypass and Super@Bypass start at default with the notice', () => {
    expect(rule(policyForSpec(spec({ mode: 'bypassPermissions', paneBypass: true })))).toEqual({ degrade: true, notice: GEMINI_GATE_LOSS_NOTICE });
    expect(rule(policyForSpec(spec({ surface: 'super', isSuper: true, mode: 'bypassPermissions', paneBypass: true })))).toEqual({ degrade: true, notice: GEMINI_GATE_LOSS_NOTICE });
  });
});

describe('surface env: each session its own policy', () => {
  it.skipIf(!posix)('a light run and a chat at Auto differ, and each answers by its own', () => {
    const light = policyForSpec(spec({ surface: 'light' }));
    const chat = chatAuto();
    expect(light).not.toEqual(chat);
    expect(bash(light, 'cat README.md').action).toBe('deny');
    expect(bash(chat, 'cat README.md')).toEqual({ action: 'allow' });
  });
});

describe('the card names a command\'s folder when it is not the session\'s', () => {
  it('cwdNote', () => {
    expect(cwdNote({ command: 'ls', cwd: '/work/fictional-project/x' }, '/work/fictional-project')).toBe('Klasör: /work/fictional-project/x');
    expect(cwdNote({ command: 'ls', Cwd: '/work/fictional-project' }, '/work/fictional-project')).toBeNull();
    expect(cwdNote({ command: 'ls' }, '/work/fictional-project')).toBeNull();
  });
});
