/**
 * A Super's delegated child starts with what its kind of work uses (plan baslangic-baglami D1, D2,
 * D3, D7; contracts C1-C3).
 *
 *  - The kind is `child` only for a Super-delegated child on the Claude engine that is not the
 *    first read and not a sleep job; everything else is `owner`, today's spawn.
 *  - A `child` denies ListAgents, ScheduleWakeup and Workflow in ONE `--disallowedTools` element,
 *    carries DREAMCONTEXT_SPAWN_PROFILE=child and DREAMCONTEXT_SPAWN_SESSION=<the id Claude gets>,
 *    its agents block keeps the rule without per-agent lines and its surface never names ListAgents.
 *  - An `owner` spawn gets both env vars empty and today's argv.
 *  - The computed surface policy of a super-child spec is the same with and without the denials.
 *
 * Part one drives the pure pieces; part two the REAL `startChatSession` with a stand-in `claude`
 * (the crew-binding harness).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';

const env = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { mkdtempSync, realpathSync } = require('node:fs') as typeof import('node:fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { tmpdir } = require('node:os') as typeof import('node:os');
  const home = realpathSync(mkdtempSync(`${tmpdir()}/dc-spawn-profile-`));
  process.env.HOME = home;
  return { home };
});

const spawned: Array<{ child: FakeChild; args: string[]; env: Record<string, string | undefined> }> = [];
class FakeChild extends EventEmitter {
  stdin = { write: vi.fn(() => true), end: vi.fn(), on: vi.fn() };
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  kill = vi.fn();
  pid = 4262;
}
vi.mock('node:child_process', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:child_process')>();
  return {
    ...real,
    spawn: vi.fn((_file: string, args: string[], o: { env?: Record<string, string | undefined> }) => {
      const child = new FakeChild();
      spawned.push({ child, args: [...(args ?? [])], env: { ...(o?.env ?? {}) } });
      return child as unknown as import('node:child_process').ChildProcess;
    }),
  };
});
// The first read finds its plugin beside the built bundle (`dist/first-read-plugin`), and a read
// without it refuses `not_isolated` before any spawn: this file must not depend on a build, so the
// plugin is a stand-in folder (its lookup has its own tests, first-read-spawn.test.ts).
vi.mock('../../src/lib/first-read.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/lib/first-read.js')>();
  return { ...real, firstReadPluginDir: vi.fn(() => `${env.home}/first-read-plugin`) };
});
vi.mock('../../src/lib/claude-accounts.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/lib/claude-accounts.js')>();
  return { ...real, listClaudeAccounts: vi.fn(() => []) };
});
vi.mock('../../src/lib/claude-limit-rejections.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/lib/claude-limit-rejections.js')>();
  return { ...real, readAccountRejections: vi.fn(() => ({})) };
});
vi.mock('../../src/lib/claude-usage-probe.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/lib/claude-usage-probe.js')>();
  const probe = vi.fn(async () => ({ status: 'healthy-unmeasured', reason: 'test' }));
  return { ...real, probeAccountUsage: probe, probeAccountForDecision: probe };
});

const { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync, existsSync, readFileSync } = await import('node:fs');
const { tmpdir } = await import('node:os');
const { join } = await import('node:path');
const chat = await import('../../src/server/routes/agent-chat.js');
const reg = await import('../../src/lib/assistant/chat-registry.js');
const crew = await import('../../src/server/routes/crew-binding.js');
const { SUPER_STATE_REL, readSuperState, resetSuperIndex, isSleepChild } = await import('../../src/lib/super/store.js');
const { emptySuperState } = await import('../../src/lib/super/types.js');
const { _resetSuperInbox } = await import('../../src/lib/super/inbox.js');
const claims = await import('../../src/lib/super/start-claim.js');
const { policyForSpec } = await import('../../src/lib/agent-runtime/index.js');
const { SUPER_CHILD_BRIEFING, SUPER_CHILD_BRIEFING_LEAN } = await import('../../src/server/chat-surface.js');

const base = { isSuper: false, agent: false, leanMcp: true, app: false, firstRead: false, sleep: false, bridge: false, adapter: false };

describe('spawnProfileFor (pure, D1)', () => {
  it('a Super-delegated Claude child is `child`', () => {
    expect(chat.spawnProfileFor(base)).toBe('child');
  });
  it.each([
    ['the first read', { firstRead: true }],
    ['a sleep job', { sleep: true }],
    ['a Codex/Antigravity/T3 bridge child', { bridge: true }],
    ['an adapter (Gemini) child', { adapter: true }],
    ['an owner chat', { leanMcp: false }],
    ['the Super itself', { isSuper: true }],
    ["a member's own Super", { isSuper: true, agent: true }],
    ["a member's tab", { agent: true }],
    ['an app chat', { app: true }],
  ])('%s is `owner`', (_why, over) => {
    expect(chat.spawnProfileFor({ ...base, ...over })).toBe('owner');
  });
});

describe('spawnProfileEnv (pure, C1)', () => {
  it('a child binds to the id on its argv, fresh or resumed', () => {
    expect(chat.spawnProfileEnv('child', ['--session-id', 'abc'])).toEqual({ DREAMCONTEXT_SPAWN_PROFILE: 'child', DREAMCONTEXT_SPAWN_SESSION: 'abc' });
    expect(chat.spawnProfileEnv('child', ['--resume', 'def'])).toEqual({ DREAMCONTEXT_SPAWN_PROFILE: 'child', DREAMCONTEXT_SPAWN_SESSION: 'def' });
  });
  it('no id on the argv, or an owner spawn: both empty', () => {
    const empty = { DREAMCONTEXT_SPAWN_PROFILE: '', DREAMCONTEXT_SPAWN_SESSION: '' };
    expect(chat.spawnProfileEnv('child', [])).toEqual(empty);
    expect(chat.spawnProfileEnv('owner', ['--session-id', 'abc'])).toEqual(empty);
  });
});

describe('chatPermissionParts (C2) and the policy (C3)', () => {
  const spec = (extra: Record<string, unknown> = {}) => ({
    surface: 'super-child', mode: 'auto', cwd: '/p', projectRoot: '/p', addDirs: [], isSuper: false, paneBypass: false, superChild: true, extra,
  });
  it('a child: ONE --disallowedTools element, plan mode first, the three after it', () => {
    expect(chat.chatPermissionParts(spec({ spawnProfile: 'child' }) as never).deniedArgs)
      .toEqual(['--disallowedTools', 'EnterPlanMode,ExitPlanMode,ListAgents,ScheduleWakeup,Workflow']);
  });
  it('app denials keep their place before the child denials', () => {
    expect(chat.chatPermissionParts(spec({ spawnProfile: 'child', app: { permissionMode: 'default', denied: ['Bash'] } }) as never).deniedArgs)
      .toEqual(['--disallowedTools', 'EnterPlanMode,ExitPlanMode,Bash,ListAgents,ScheduleWakeup,Workflow']);
  });
  it('an owner spec: today\'s list; a scoped card: none', () => {
    expect(chat.chatPermissionParts(spec() as never).deniedArgs).toEqual(['--disallowedTools', 'EnterPlanMode,ExitPlanMode']);
    expect(chat.chatPermissionParts(spec({ scopedCard: true, spawnProfile: 'child' }) as never).deniedArgs).toEqual([]);
  });
  it.each(['auto', 'default', 'acceptEdits', 'bypassPermissions', 'plan'])('mode %s: the super-child policy is identical with and without the child denials', (mode) => {
    const owner = policyForSpec({ ...spec(), mode } as never);
    const child = policyForSpec({ ...spec({ spawnProfile: 'child' }), mode } as never);
    expect(child).toEqual(owner);
    expect(child.subagents).toBe(owner.subagents);
  });
});

describe('the child surface texts (D7)', () => {
  it('the lean briefing names no ListAgents and keeps every other line', () => {
    expect(SUPER_CHILD_BRIEFING_LEAN).not.toContain('ListAgents');
    expect(SUPER_CHILD_BRIEFING_LEAN).toContain('`SendMessage`');
    expect(SUPER_CHILD_BRIEFING_LEAN.startsWith('## Reaching the Super Agent')).toBe(true);
    expect(SUPER_CHILD_BRIEFING).toContain('`ListAgents`');
    const tail = (t: string) => t.slice(t.indexOf('You never file a task'));
    expect(tail(SUPER_CHILD_BRIEFING_LEAN)).toBe(tail(SUPER_CHILD_BRIEFING));
  });
});

describe('the sleep fact (D1 sources)', () => {
  let root: string;
  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'dc-sleep-fact-')));
    mkdirSync(join(root, '_dream_context', 'state'), { recursive: true });
    resetSuperIndex();
    claims._resetStartClaimsForTests();
  });
  afterEach(() => { rmSync(root, { recursive: true, force: true }); resetSuperIndex(); });

  it('the pending delegate claim carries it before the record lands', () => {
    claims.expectDelegatedChild('kid-sleep', Date.now() + 60_000, Date.now(), { sleep: true });
    claims.expectDelegatedChild('kid-work', Date.now() + 60_000);
    expect(claims.delegatedChildIsSleep('kid-sleep')).toBe(true);
    expect(claims.delegatedChildIsSleep('kid-work')).toBe(false);
    expect(claims.delegatedChildIsSleep('')).toBe(false);
  });

  it('the super index knows a recorded sleep child, live or ended', async () => {
    const state = { ...emptySuperState(), session: 'sup', children: {
      'kid-a': { sessionId: 'kid-a', brief: 'sleep', adopted: false, startedAt: 1, sleep: true },
      'kid-b': { sessionId: 'kid-b', brief: 'work', adopted: false, startedAt: 1 },
      'kid-c': { sessionId: 'kid-c', brief: 'sleep', adopted: false, startedAt: 1, sleep: true, endedAt: 2 },
    } };
    writeFileSync(join(root, '_dream_context', SUPER_STATE_REL), JSON.stringify(state));
    await readSuperState(join(root, '_dream_context'));
    expect(isSleepChild('kid-a')).toBe(true);
    expect(isSleepChild('kid-c')).toBe(true);
    expect(isSleepChild('kid-b')).toBe(false);
    expect(isSleepChild('')).toBe(false);
  });
});

describe('through the real spawn (agent-chat.ts)', () => {
  const SUPER = '11111111-2222-4333-8444-555555555555';
  const KID = '33333333-2222-4333-8444-555555555555';
  class FakeWs extends EventEmitter { OPEN = 1; readyState = 1; send = vi.fn(); close = vi.fn(); }
  let project: string;

  const open = (over: Record<string, unknown>) => {
    const ws = new FakeWs();
    chat.startChatSession(ws as unknown as import('ws').WebSocket, project, {
      bypass: false, sessionId: KID, resumeId: '', model: '', effort: '', initialPrompt: '', deferPrompt: false,
      account: '', mode: 'develop' as never, vault: 'acme', ...over,
    } as never);
    const last = spawned[spawned.length - 1]!;
    const argv = last.args.join(' ');
    // The briefing file the spawn wrote (`--append-system-prompt-file <path>`).
    const m = /--append-system-prompt-file"? "?([^" ]+)/.exec(argv);
    const brief = m && existsSync(m[1]!) ? readFileSync(m[1]!, 'utf-8') : '';
    return { last, argv, brief, close: () => last.child.emit('close', 0) };
  };

  beforeEach(async () => {
    spawned.length = 0;
    project = realpathSync(mkdtempSync(join(tmpdir(), 'dc-spawn-')));
    mkdirSync(join(project, '_dream_context', 'state'), { recursive: true });
    rmSync(join(env.home, '.dreamcontext'), { recursive: true, force: true });
    crew._resetCrewSeats();
    crew._setCrewDeps({ sys: { selfPid: 1, parentOf: () => null, startTimeOf: () => null, realpath: (p) => p }, probePath: async () => null });
    reg._resetChatRegistry();
    resetSuperIndex();
    _resetSuperInbox();
    claims._resetStartClaimsForTests();
    writeFileSync(join(project, '_dream_context', SUPER_STATE_REL), JSON.stringify({ ...emptySuperState(), session: SUPER }));
    await readSuperState(join(project, '_dream_context'));
  });
  afterEach(() => {
    crew._setCrewDeps(null);
    crew._resetCrewSeats();
    _resetSuperInbox();
    rmSync(project, { recursive: true, force: true });
  });

  it('a delegated Claude child: `child`, bound to its id, the three tools denied, the lean surface', () => {
    const s = open({ leanMcp: [] });
    expect(s.last.env.DREAMCONTEXT_SPAWN_PROFILE).toBe('child');
    expect(s.last.env.DREAMCONTEXT_SPAWN_SESSION).toBe(KID);
    expect(s.argv).toContain('EnterPlanMode,ExitPlanMode,ListAgents,ScheduleWakeup,Workflow');
    expect(s.brief).toContain('## Reaching the Super Agent');
    expect(s.brief).not.toContain('ListAgents');
    s.close();
  });

  it('a successor spawn of the same child (same opts) keeps the kind', () => {
    open({ leanMcp: [] }).close();
    const again = open({ leanMcp: [], sessionId: '', resumeId: KID });
    expect(again.last.env.DREAMCONTEXT_SPAWN_PROFILE).toBe('child');
    expect(again.argv).toContain('ListAgents,ScheduleWakeup,Workflow');
    again.close();
  });

  const owner = (s: ReturnType<typeof open>) => {
    expect(s.last.env.DREAMCONTEXT_SPAWN_PROFILE).toBe('');
    expect(s.last.env.DREAMCONTEXT_SPAWN_SESSION).toBe('');
    expect(s.argv).not.toContain('ListAgents');
    s.close();
  };

  it('the first read is `owner`', () => owner(open({ leanMcp: [], firstRead: true })));
  it('a fresh headless sleep child (the job\'s option) is `owner`', () => owner(open({ leanMcp: [], sleep: true })));
  it('a fresh window sleep child (the pending claim) is `owner`', () => {
    claims.expectDelegatedChild(KID, Date.now() + 60_000, Date.now(), { sleep: true });
    owner(open({ leanMcp: [] }));
  });
  it('a sleep child resumed by a window (the super index) is `owner`', async () => {
    writeFileSync(join(project, '_dream_context', SUPER_STATE_REL), JSON.stringify({ ...emptySuperState(), session: SUPER, children: {
      [KID]: { sessionId: KID, brief: 'sleep', adopted: false, startedAt: 1, sleep: true },
    } }));
    await readSuperState(join(project, '_dream_context'));
    owner(open({ leanMcp: [], sessionId: '', resumeId: KID }));
  });
  it('an owner chat is `owner` with today\'s denies', () => {
    const s = open({ mode: 'basic' });
    expect(s.argv).toContain('EnterPlanMode,ExitPlanMode');
    owner(s);
  });
  it('the Super itself is `owner`', () => owner(open({ mode: 'super', sessionId: SUPER })));
});
