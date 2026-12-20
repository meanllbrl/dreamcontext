/**
 * C7, pinned literally (plan gemini-esitlik criterion 17, W1 Lane C). Five parts:
 *  1. each in-scope headless row's `policyOf(claude.surfaceArgv(spec), run)` deep-equals its literal;
 *  2. every argv token of every in-scope row is in D18's vocabulary (a miss names site, spec, token);
 *  3. the short rows never reach `policyOf` (a spy);
 *  4. Table A's baselines, each pinned once;
 *  5. the rows' launch-site keys cover `CLAUDE_LAUNCH_SITES` exactly.
 * Plus: the three `--allowedTools` shapes, `--tools`, the env schema, run kinds, `CODE_CONFIG`
 * and Gemini's read set (never git, the PATH rule, the set pinned literally).
 *
 * The chat rows (11-19) are W2's (`chatChildArgs(chatPermissionParts(spec))`); they are listed
 * below as pending with that reason, so part 5 still covers every entry.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { claudeAdapter } from '../../src/lib/agent-runtime/adapters/claude/index.js';
import { claudeSurfaceArgv } from '../../src/lib/agent-runtime/adapters/claude/surface-argv.js';
import { SHORT_READ_POLICY, SHORT_SURFACES, type SurfacePolicy, type SurfaceSpec } from '../../src/lib/agent-runtime/contract.js';
import {
  CODE_CONFIG, READ_SET, TABLE_A, agentPlaces, baselineOf, isCodeConfigPath, isGeminiRead, parseSurfacePolicy,
  policyOf, runKindOf, splitRules, vocabularyMisses,
} from '../../src/lib/agent-runtime/core/surface-policy.js';
import { policyForSpec, surfacePolicyInternals } from '../../src/lib/agent-runtime/core/policy-for-spec.js';
import { TASK_DOER_ALLOWED } from '../../src/lib/agents/permission.js';
import { BUILDER_ALLOWED_TOOLS } from '../../src/lib/builder-spawn.js';
import { CLAUDE_LAUNCH_SITES, launchSiteKey } from '../../src/lib/claude-launch-sites.js';
import { READ_DC, READ_PROGRAMS } from '../../src/lib/t3-bridge/headless-envelope.js';
// Loading the chat server registers its argv builders (agent-chat.ts `registerChatArgv`), which the
// chat rows (C7 11-19) derive through.
import '../../src/server/routes/agent-chat.js';

const P = '/work/fictional-project';
const BASE: Pick<SurfaceSpec, 'cwd' | 'projectRoot'> = { cwd: P, projectRoot: P };
const HOME = '/home/h';
const OUT = '/work/fictional-project/_dream_context/automations/output/desk';
const SCRATCH = '/var/scratch/dc-board-x';

const RUNNER = 'src/lib/automations/runner.ts#runOn';

/** Every field at its value, so a literal is total. */
const pol = (o: Partial<SurfacePolicy> & Pick<SurfacePolicy, 'surface' | 'run'>): SurfacePolicy => ({
  read: 'anywhere', readDeny: null, write: { scope: 'none', allow: [] }, extraRoots: [], shell: { base: 'none', allow: [] },
  network: false, mcp: false, subagents: true, denied: [], unlisted: 'deny', ...o,
});
const BYPASS = (surface: string): SurfacePolicy => pol({ surface, run: 'headless', write: { scope: 'any', allow: [] }, shell: { base: 'all', allow: [] }, network: true, mcp: true, unlisted: 'allow' });
const ENV_ANYWHERE = { homeDirs: [], homeFiles: [], anywhere: ['**/.env*'] };

const BOARD_READ_VERBS = [
  'snapshot', 'memory recall', 'tasks list', 'knowledge index', 'lab list', 'lab show', 'agents insights list', 'whiteboard list', 'whiteboard show',
  'whiteboard focus', 'whiteboard place', 'whiteboard kit', 'whiteboard nav list', 'whiteboard group list', 'whiteboard design list', 'whiteboard design show', 'whiteboard design pick', 'whiteboard design users', 'automations list', 'automations show',
  'automations thread', 'automations pattern', 'automations flow', 'agents list', 'agents show', 'apps list', 'apps tools', 'apps status',
];
const BOARD_BOARD_VERBS = [
  'whiteboard add', 'whiteboard update', 'whiteboard remove', 'whiteboard draw', 'whiteboard render', 'whiteboard mockup', 'whiteboard nav add',
  'whiteboard nav remove', 'whiteboard nav move', 'whiteboard group set', 'whiteboard group clear', 'whiteboard design init', 'whiteboard design theme', 'whiteboard design token', 'whiteboard design master', 'whiteboard design use',
  'whiteboard design relink', 'whiteboard design theme-source', 'whiteboard design merge', 'whiteboard design archive',  'whiteboard design fit',
];
const BOARD_SELF_VERBS = ['automations post', 'automations learn', 'automations propose'];

interface Row { n: string; key: string; spec: SurfaceSpec; expected: SurfacePolicy }

const ROWS: Row[] = [
  {
    n: '1', key: 'src/cli/commands/builder-sessions.ts#launchDetached', spec: { ...BASE, surface: 'builder' },
    expected: pol({ surface: 'builder', run: 'headless', write: { scope: 'roots', allow: [] }, shell: { base: 'all', allow: [] } }),
  },
  {
    n: '1 fork', key: 'src/cli/commands/builder-sessions.ts#launchDetached', spec: { ...BASE, surface: 'builder', extra: { forkFrom: '00000000-0000-4000-8000-0000000000aa' } },
    expected: pol({ surface: 'builder', run: 'headless', write: { scope: 'roots', allow: [] }, shell: { base: 'all', allow: [] } }),
  },
  ...(['work', 'rework'] as const).map((step): Row => ({
    n: `2 ${step}`, key: RUNNER, spec: { ...BASE, surface: 'task-step', level: 'balanced', step },
    expected: pol({ surface: 'task-step', run: 'headless', write: { scope: 'roots', allow: [] }, shell: { base: 'reads', allow: ['dreamcontext tasks deliver', 'dreamcontext automations propose'] } }),
  })),
  {
    n: '2 home board', key: RUNNER, spec: { ...BASE, surface: 'task-step', level: 'balanced', step: 'work', extra: { homeBoard: true } },
    expected: pol({ surface: 'task-step', run: 'headless', readDeny: ENV_ANYWHERE, write: { scope: 'roots', allow: [] }, shell: { base: 'reads', allow: ['dreamcontext tasks deliver', 'dreamcontext automations propose'] } }),
  },
  {
    n: '2 resumed', key: RUNNER, spec: { ...BASE, surface: 'task-step', level: 'balanced', step: 'work', extra: { resume: true } },
    expected: pol({ surface: 'task-step', run: 'headless', write: { scope: 'roots', allow: [] }, shell: { base: 'reads', allow: ['dreamcontext tasks deliver', 'dreamcontext automations propose'] } }),
  },
  {
    n: '3', key: RUNNER, spec: { ...BASE, surface: 'task-step', level: 'balanced', step: 'review' },
    expected: pol({ surface: 'task-step', run: 'headless', shell: { base: 'reads', allow: ['dreamcontext tasks review', 'dreamcontext automations propose'] }, denied: ['write'] }),
  },
  {
    n: '3 home board', key: RUNNER, spec: { ...BASE, surface: 'task-step', level: 'balanced', step: 'review', extra: { homeBoard: true } },
    expected: pol({ surface: 'task-step', run: 'headless', readDeny: ENV_ANYWHERE, shell: { base: 'reads', allow: ['dreamcontext tasks review', 'dreamcontext automations propose'] }, denied: ['write'] }),
  },
  { n: '4', key: RUNNER, spec: { ...BASE, surface: 'task-step', level: 'free', step: 'work' }, expected: BYPASS('task-step') },
  {
    n: '5', key: RUNNER, spec: { ...BASE, surface: 'task-step', level: 'free', step: 'review' },
    expected: { ...BYPASS('task-step'), write: { scope: 'none', allow: [] }, denied: ['write'] },
  },
  { n: '6', key: RUNNER, spec: { ...BASE, surface: 'agent' }, expected: BYPASS('agent') },
  { n: '6 home board', key: RUNNER, spec: { ...BASE, surface: 'agent', extra: { homeBoard: true } }, expected: { ...BYPASS('agent'), readDeny: ENV_ANYWHERE } },
  { n: '7', key: RUNNER, spec: { ...BASE, surface: 'automation' }, expected: BYPASS('automation') },
  { n: '8', key: 'src/lib/automations/verdict.ts#spawnOn', spec: { ...BASE, surface: 'verdict' }, expected: BYPASS('verdict') },
  {
    n: '9', key: 'src/lib/auto-sleep-runner.ts#runAutoSleep', spec: { ...BASE, surface: 'sleep' },
    expected: { ...BYPASS('sleep'), network: false, mcp: false, denied: ['network', 'mcp'] },
  },
  {
    n: '10', key: RUNNER,
    spec: { ...BASE, surface: 'board-agent', boardForm: 'unattended', extra: { board: 'home', self: 'desk', outputSelf: OUT, scratch: SCRATCH, home: HOME } },
    expected: pol({
      surface: 'board-agent', run: 'headless',
      readDeny: {
        homeDirs: ['.ssh', '.aws', '.claude', '.dreamcontext', '.config/gh', '.config/gcloud', '.docker', '.gnupg', '.kube', '.azure'].map((d) => `${HOME}/${d}`),
        homeFiles: ['.claude.json', '.npmrc', '.netrc', '.git-credentials', '.pypirc'].map((f) => `${HOME}/${f}`),
        anywhere: ['**/.env*', '**/*.pem', '**/*.key', '**/id_rsa*', '**/id_ed25519*'],
      },
      write: { scope: 'none', allow: [`${OUT}/**`, `${SCRATCH}/**`] },
      shell: {
        base: 'none',
        allow: [
          ...BOARD_READ_VERBS.map((v) => `dreamcontext ${v}`),
          ...BOARD_BOARD_VERBS.map((v) => `dreamcontext ${v} home`),
          ...BOARD_SELF_VERBS.map((v) => `dreamcontext ${v} desk`),
        ],
      },
      network: true, subagents: false, denied: ['subagents'],
    }),
  },
];

const CHAT = 'src/server/routes/agent-chat.ts#startChatSession';
const APP_DIR = '/work/fictional-app';
/** Row 12's shape: Auto in a chat the owner sits in. */
const CHAT_AUTO = (surface: string, o: Partial<SurfacePolicy> = {}): SurfacePolicy =>
  pol({ surface, run: 'interactive', write: { scope: 'roots', allow: [] }, shell: { base: 'reads', allow: [] }, unlisted: 'ask', ...o });
/** Row 13's shape: Bypass in a chat the owner sits in. */
const CHAT_BYPASS = (surface: string, run: SurfacePolicy['run'] = 'interactive'): SurfacePolicy =>
  pol({ surface, run, write: { scope: 'any', allow: [] }, shell: { base: 'all', allow: [] }, network: true, mcp: true, unlisted: 'allow' });
const BOARD_CARD = (surface: string): SurfacePolicy => ({ ...ROWS.find((r) => r.n === '10')!.expected, surface, run: 'interactive', unlisted: 'ask' });

/** C7 rows 11-19: `chatChildArgs(chatPermissionParts(spec))`, the builders `startChatSession` itself uses. */
const CHAT_ROWS: Row[] = [
  {
    n: '11', key: CHAT,
    spec: { ...BASE, surface: 'card-chat', extra: { board: 'home', self: 'desk', outputSelf: OUT, scratch: SCRATCH, home: HOME } },
    expected: BOARD_CARD('card-chat'),
  },
  {
    n: '11 board agent, conversation form', key: CHAT,
    spec: { ...BASE, surface: 'board-agent', boardForm: 'conversation', extra: { board: 'home', self: 'desk', outputSelf: OUT, scratch: SCRATCH, home: HOME } },
    expected: BOARD_CARD('board-agent'),
  },
  { n: '12', key: CHAT, spec: { ...BASE, surface: 'chat', mode: 'auto' }, expected: CHAT_AUTO('chat') },
  { n: '12 app roots', key: CHAT, spec: { ...BASE, surface: 'chat', mode: 'auto', addDirs: [APP_DIR] }, expected: CHAT_AUTO('chat', { extraRoots: [APP_DIR] }) },
  { n: '12 pane default', key: CHAT, spec: { ...BASE, surface: 'chat', paneBypass: false }, expected: CHAT_AUTO('chat') },
  { n: '13', key: CHAT, spec: { ...BASE, surface: 'chat', mode: 'bypassPermissions', paneBypass: true }, expected: CHAT_BYPASS('chat') },
  { n: '14 Balanced', key: CHAT, spec: { ...BASE, surface: 'chat', level: 'balanced' }, expected: CHAT_AUTO('chat') },
  // S4 levels: a member at Balanced opens at Auto, never at the pane's Bypass.
  { n: '14 Balanced in a Bypass pane', key: CHAT, spec: { ...BASE, surface: 'chat', level: 'balanced', paneBypass: true }, expected: CHAT_AUTO('chat') },
  { n: '14 Free', key: CHAT, spec: { ...BASE, surface: 'chat', level: 'free' }, expected: CHAT_BYPASS('chat') },
  // S4 levels: a card capped at Ask never runs at Auto.
  { n: '15', key: CHAT, spec: { ...BASE, surface: 'chat', mode: 'default', cardLevel: 'default' }, expected: pol({ surface: 'chat', run: 'interactive', read: 'cwd', unlisted: 'ask' }) },
  { n: '15 app roots', key: CHAT, spec: { ...BASE, surface: 'chat', mode: 'default', addDirs: [APP_DIR] }, expected: pol({ surface: 'chat', run: 'interactive', read: 'cwd', extraRoots: [APP_DIR], unlisted: 'ask' }) },
  {
    n: '17', key: CHAT, spec: { ...BASE, surface: 'super', isSuper: true, mode: 'auto' },
    expected: CHAT_AUTO('super', { shell: { base: 'reads', allow: ['dreamcontext super'] } }),
  },
  // Build notes: a member's Super in a Bypass pane, the member at Balanced: `auto` from its level, no super prefix.
  { n: "17 member's Super, Bypass pane, Balanced", key: CHAT, spec: { ...BASE, surface: 'super', isSuper: true, paneBypass: true, level: 'balanced' }, expected: CHAT_AUTO('super') },
  { n: '18', key: CHAT, spec: { ...BASE, surface: 'super', isSuper: true, mode: 'bypassPermissions', paneBypass: true }, expected: CHAT_BYPASS('super') },
  { n: '19 Auto', key: CHAT, spec: { ...BASE, surface: 'super-child', superChild: true, mode: 'auto' }, expected: CHAT_AUTO('super-child', { run: 'supervised' }) },
  { n: '19 Bypass', key: CHAT, spec: { ...BASE, surface: 'super-child', superChild: true, mode: 'bypassPermissions', paneBypass: true }, expected: CHAT_BYPASS('super-child', 'supervised') },
  { n: "19 a member's child at Balanced", key: CHAT, spec: { ...BASE, surface: 'super-child', superChild: true, mode: 'auto', paneBypass: true }, expected: CHAT_AUTO('super-child', { run: 'supervised' }) },
];
ROWS.push(...CHAT_ROWS);

/** The short rows: never derived, `SHORT_READ_POLICY`. */
const SHORT_ROWS: { key: string; surface: string }[] = [
  { key: 'src/lib/cross-tool-ask.ts#askCommand', surface: 'ask' },
  { key: 'src/lib/whiteboards/quick-edit-jobs.ts#run', surface: 'board-quick' },
  { key: 'src/lib/automations/runner.ts#runAutomationInner', surface: 'approval-question' },
  { key: RUNNER, surface: 'light' },
];

/** Nothing pending: the chat rows (C7 11-19) are derived since W2 (CHAT_ROWS). */
const PENDING_W2: { key: string; why: string }[] = [];

/** Out of scope (C7), each with its reason. */
const OUT_OF_SCOPE: { key: string; why: string }[] = [
  { key: 'src/server/routes/agent-terminal.ts#agentExecCommand', why: 'a Claude terminal by nature' },
  { key: 'src/server/routes/agent-terminal.ts#openTerminalLine', why: 'a Claude terminal by nature' },
  { key: 'src/server/routes/agent-terminal.ts#parseEffortsFromCli', why: '`claude --help`, read for the effort list' },
  { key: 'src/lib/apps/assistant-ask.ts#startOwnAsk', why: 'the app assistant, not in the owner\'s list' },
  { key: 'src/server/rooms/runner.ts#spawn', why: 'a Telegram group\'s or Slack channel\'s room agent, not in the owner\'s list' },
  { key: 'src/server/access/judge-run.ts#runJudge', why: 'tool-less judges and evals' },
  { key: 'src/cli/onboarding-tty.ts#handOffToClaude', why: 'onboarding' },
  { key: 'src/lib/sleep-eval/runner.ts#runRound', why: 'tool-less judges and evals' },
  { key: 'src/cli/commands/sleep-eval.ts#candidateRunner', why: 'tool-less judges and evals' },
  { key: 'src/lib/recall-judge.ts#runJudge', why: 'tool-less judges and evals' },
  { key: 'src/lib/memory-v1/recall-judge.ts#runJudge', why: 'tool-less judges and evals (the V1 copy, plan hafiza-v2-ayar)' },
  { key: 'src/lib/memory-v1/auto-sleep-runner.ts#runAutoSleep', why: 'the V1 copy of the background sleep (8a99127b4 bytes, plan hafiza-v2-ayar): kept as the base launched it' },
  { key: 'src/lib/recall-query-extractor.ts#makeClaudeExecutor', why: 'tool-less judges and evals' },
  { key: 'src/lib/claude-usage-probe.ts#spawnUsageProbe', why: 'a Claude probe' },
  { key: 'src/lib/mcp-live.ts#startLiveChild', why: 'a Claude probe' },
  { key: 'src/lib/peer-delivery.ts#runPeerHeadless', why: 'peer stays `no` on Gemini' },
  { key: 'src/lib/automations/verdict.ts#spawnCodexResume', why: 'already not Claude' },
  { key: 'src/lib/t3-bridge/session.ts#claudeBridgeLaunchArgs', why: 'closed' },
  { key: 'src/lib/claude-auth.ts#runProbe', why: 'auth call' },
  { key: 'src/lib/claude-update.ts#CLAUDE_UPDATE_COMMAND', why: 'update call' },
  { key: 'src/lib/claude-update.ts#CLAUDE_VERSION_SCRIPT', why: 'version call' },
  { key: 'src/lib/onboarding/fixes.ts#claudeVersionCommand', why: 'version call' },
  { key: 'src/lib/onboarding/fixes.ts#claudeInstall', why: 'version call' },
  { key: 'src/lib/onboarding/fixes.ts#claudeLogin', why: 'auth call' },
  { key: 'src/lib/onboarding/fixes.ts#CLAUDE_SIGNIN', why: 'auth call' },
  { key: 'src/server/routes/agent-accounts.ts#signInto', why: 'auth call' },
];

const posix = process.platform !== 'win32';

describe('C7 part 1: each in-scope row equals its literal', () => {
  it.skipIf(!posix).each(ROWS)('row $n', (row) => {
    const argv = claudeAdapter.surfaceArgv!(row.spec);
    expect(policyOf(argv, runKindOf(row.spec.surface, row.spec), row.spec.surface)).toEqual(row.expected);
    // The one runtime entry point gives the same.
    expect(policyForSpec(row.spec)).toEqual(row.expected);
  });
});

describe('C7 part 2: every argv token is in the vocabulary', () => {
  it.skipIf(!posix).each(ROWS)('row $n', (row) => {
    const argv = claudeSurfaceArgv(row.spec);
    expect(vocabularyMisses(argv), `${row.key} @ ${JSON.stringify(row.spec)}`).toEqual([]);
  });
  it('a token outside it makes the policy SHORT_READ_POLICY and is named', () => {
    for (const extra of [['--dangerously-skip-permissions'], ['--settings', '/x.json'], ['--allowedTools', 'mcp__crm__getTeacher'], ['--disallowedTools', 'Skill'], ['--add-dir', 'rel/dir'], ['stray']]) {
      const argv = ['-p', 'x', '--permission-mode', 'auto', ...extra];
      expect(vocabularyMisses(argv).length, extra.join(' ')).toBeGreaterThan(0);
      expect(policyOf(argv, 'headless', 'automation')).toEqual({ ...SHORT_READ_POLICY, surface: 'automation' });
    }
  });
  it("a flag's value is consumed, never read as a token", () => {
    const argv = ['-p', 'Bash WebFetch --allowedTools', '--model', 'Bash', '--append-system-prompt', '--tools Bash', '--permission-mode', 'default', '--output-format', 'json'];
    expect(vocabularyMisses(argv)).toEqual([]);
    expect(policyOf(argv, 'headless', 'x')).toEqual(baselineOf('default', 'headless', 'x'));
  });
  it('no permission mode at all is SHORT_READ_POLICY', () => {
    expect(policyOf(['-p', 'x', '--output-format', 'json'], 'headless', 'automation')).toEqual({ ...SHORT_READ_POLICY, surface: 'automation' });
  });
});

describe('C7 part 3: the short rows never derive', () => {
  afterEach(() => vi.restoreAllMocks());
  it.each([...SHORT_ROWS.map((r) => r.surface), '', 'unset'])('%s', (surface) => {
    const policySpy = vi.spyOn(surfacePolicyInternals, 'policyOf');
    const argvSpy = vi.spyOn(surfacePolicyInternals, 'claudeSurfaceArgv');
    const got = surface === 'unset' ? policyForSpec(undefined) : policyForSpec({ ...BASE, surface });
    expect(got).toEqual(surface && surface !== 'unset' ? { ...SHORT_READ_POLICY, surface } : SHORT_READ_POLICY);
    expect(policySpy).not.toHaveBeenCalled();
    expect(argvSpy).not.toHaveBeenCalled();
  });
  it('the contract lists exactly these four', () => {
    expect([...SHORT_SURFACES].sort()).toEqual(['approval-question', 'ask', 'board-quick', 'light']);
  });
  it('a surface with no Claude argv, or a spec missing its paths, is SHORT_READ_POLICY too', () => {
    for (const surface of ['peer', 'ask-write', 'nonsense']) {
      expect(policyForSpec({ ...BASE, surface }), surface).toEqual({ ...SHORT_READ_POLICY, surface });
    }
    expect(policyForSpec({ ...BASE, surface: 'board-agent', boardForm: 'unattended' })).toEqual({ ...SHORT_READ_POLICY, surface: 'board-agent' });
    // A scoped card that names its board but not its paths is not derived either.
    expect(policyForSpec({ ...BASE, surface: 'card-chat', extra: { board: 'home' } })).toEqual({ ...SHORT_READ_POLICY, surface: 'card-chat' });
  });
});

describe('C7 part 4: Table A, each baseline pinned once', () => {
  it('is the table, verbatim', () => {
    expect(TABLE_A).toEqual({
      bypassPermissions: { read: 'anywhere', write: 'any', shell: 'all', network: true, mcp: true, subagents: true, unlisted: ['allow', 'allow', 'allow'] },
      auto: { read: 'anywhere', write: 'roots', shell: 'reads', network: false, mcp: false, subagents: true, unlisted: ['ask', 'ask', 'deny'] },
      acceptEdits: { read: 'cwd', write: 'roots', shell: 'none', network: false, mcp: false, subagents: true, unlisted: ['ask', 'ask', 'deny'] },
      default: { read: 'cwd', write: 'none', shell: 'none', network: false, mcp: false, subagents: true, unlisted: ['ask', 'ask', 'deny'] },
      dontAsk: { read: 'cwd', write: 'none', shell: 'none', network: false, mcp: false, subagents: true, unlisted: ['deny', 'deny', 'deny'] },
      plan: { read: 'cwd', write: 'none', shell: 'none', network: false, mcp: false, subagents: true, unlisted: ['deny', 'deny', 'deny'] },
    });
  });
  it('bypassPermissions', () => {
    expect(baselineOf('bypassPermissions', 'interactive', 's')).toEqual(pol({ surface: 's', run: 'interactive', write: { scope: 'any', allow: [] }, shell: { base: 'all', allow: [] }, network: true, mcp: true, unlisted: 'allow' }));
  });
  it('auto, by run kind', () => {
    const auto = (run: 'interactive' | 'supervised' | 'headless', unlisted: SurfacePolicy['unlisted']) => pol({ surface: 's', run, write: { scope: 'roots', allow: [] }, shell: { base: 'reads', allow: [] }, unlisted });
    expect(baselineOf('auto', 'interactive', 's')).toEqual(auto('interactive', 'ask'));
    expect(baselineOf('auto', 'supervised', 's')).toEqual(auto('supervised', 'ask'));
    expect(baselineOf('auto', 'headless', 's')).toEqual(auto('headless', 'deny'));
  });
  it('acceptEdits', () => {
    expect(baselineOf('acceptEdits', 'interactive', 's')).toEqual(pol({ surface: 's', run: 'interactive', read: 'cwd', write: { scope: 'roots', allow: [] }, unlisted: 'ask' }));
  });
  it('default (C7 row 15 shape)', () => {
    expect(baselineOf('default', 'interactive', 's')).toEqual(pol({ surface: 's', run: 'interactive', read: 'cwd', unlisted: 'ask' }));
  });
  it('dontAsk and plan (C7 row 16)', () => {
    expect(baselineOf('dontAsk', 'interactive', 's')).toEqual(pol({ surface: 's', run: 'interactive', read: 'cwd', unlisted: 'deny' }));
    expect(baselineOf('plan', 'interactive', 's')).toEqual(pol({ surface: 's', run: 'interactive', read: 'cwd', unlisted: 'deny' }));
  });
  it('none or unknown is SHORT_READ_POLICY', () => {
    expect(baselineOf(null, 'interactive')).toEqual(SHORT_READ_POLICY);
    expect(baselineOf('yolo', 'interactive', 's')).toEqual({ ...SHORT_READ_POLICY, surface: 's' });
  });
});

describe('C7 part 5: the rows cover CLAUDE_LAUNCH_SITES exactly', () => {
  it('every entry has a row (in scope, short, pending W2 or out of scope), and no row names a gone entry', () => {
    const named = new Set([...ROWS.map((r) => r.key), ...SHORT_ROWS.map((r) => r.key), ...PENDING_W2.map((r) => r.key), ...OUT_OF_SCOPE.map((r) => r.key)]);
    const sites = new Set(CLAUDE_LAUNCH_SITES.map(launchSiteKey));
    expect([...named].sort()).toEqual([...sites].sort());
    for (const r of [...PENDING_W2, ...OUT_OF_SCOPE]) expect(r.why.trim().length, r.key).toBeGreaterThan(0);
  });
  it('an out-of-scope key is never also an in-scope row', () => {
    const inScope = new Set([...ROWS.map((r) => r.key), ...SHORT_ROWS.map((r) => r.key), ...PENDING_W2.map((r) => r.key)]);
    for (const r of OUT_OF_SCOPE) expect(inScope.has(r.key), r.key).toBe(false);
  });
});

describe('the three --allowedTools shapes (and --disallowedTools)', () => {
  it('splits at commas and spaces outside parentheses', () => {
    expect(splitRules(BUILDER_ALLOWED_TOOLS)).toEqual(['Read', 'Glob', 'Grep', 'Write', 'Edit', 'MultiEdit', 'Bash']);
    expect(splitRules(TASK_DOER_ALLOWED)).toEqual(['Bash(dreamcontext tasks deliver:*)', 'Bash(dreamcontext automations propose:*)']);
    expect(splitRules('Bash(dreamcontext lab show:*)')).toEqual(['Bash(dreamcontext lab show:*)']);
  });
  it('one space-joined value (builder)', () => {
    expect(policyOf(['--permission-mode', 'acceptEdits', '--allowedTools', BUILDER_ALLOWED_TOOLS], 'headless', 'b')).toMatchObject({ read: 'anywhere', write: { scope: 'roots' }, shell: { base: 'all' } });
  });
  it('one comma-joined value (task doer)', () => {
    expect(policyOf(['--permission-mode', 'auto', '--allowedTools', TASK_DOER_ALLOWED], 'headless', 't').shell).toEqual({ base: 'reads', allow: ['dreamcontext tasks deliver', 'dreamcontext automations propose'] });
  });
  it('separate variadic words (board agent)', () => {
    const got = policyOf(['--permission-mode', 'dontAsk', '--allowedTools', 'Read', 'Bash(dreamcontext lab show:*)', 'Write(//o/**)', '--disallowedTools', 'Agent', 'Read(//h/.ssh/**)', 'Read(**/.env*)'], 'headless', 'b');
    expect(got).toMatchObject({ read: 'anywhere', shell: { base: 'none', allow: ['dreamcontext lab show'] }, write: { scope: 'none', allow: ['/o/**'] }, subagents: false, denied: ['subagents'], readDeny: { homeDirs: ['/h/.ssh'], homeFiles: [], anywhere: ['**/.env*'] } });
  });
  it('a root-anchored glob deny (light) reads as the same anywhere pattern', () => {
    expect(policyOf(['--permission-mode', 'dontAsk', '--disallowedTools', 'Read(//**/.env*)', 'Read(//h/.npmrc)'], 'headless', 'x').readDeny).toEqual({ homeDirs: [], homeFiles: ['/h/.npmrc'], anywhere: ['**/.env*'] });
  });
  it('a bare Write never widens past roots; --add-dir is an extra root', () => {
    expect(policyOf(['--permission-mode', 'default', '--allowedTools', 'Edit', '--add-dir', '/a', '/b'], 'interactive', 'c')).toMatchObject({ write: { scope: 'roots' }, extraRoots: ['/a', '/b'] });
  });
  it('--tools keeps only the listed tools', () => {
    expect(policyOf(['-p', 'x', '--permission-mode', 'acceptEdits', '--tools', 'Read,Grep,Glob,Edit,MultiEdit,Write', '--strict-mcp-config'], 'headless', 'ask-write'))
      .toEqual(pol({ surface: 'ask-write', run: 'headless', read: 'cwd', write: { scope: 'roots', allow: [] }, subagents: false }));
    expect(policyOf(['--permission-mode', 'bypassPermissions', '--tools', ''], 'headless', 'q'))
      .toEqual(pol({ surface: 'q', run: 'headless', read: 'cwd', subagents: false }));
  });
  it('EnterPlanMode/ExitPlanMode change nothing', () => {
    expect(policyOf(['--permission-mode', 'auto', '--disallowedTools', 'EnterPlanMode,ExitPlanMode'], 'interactive', 'chat')).toEqual(baselineOf('auto', 'interactive', 'chat'));
  });
});

describe('run kinds come from the core table', () => {
  it('interactive, supervised, headless', () => {
    expect(['chat', 'super', 'card-chat'].map((s) => runKindOf(s))).toEqual(['interactive', 'interactive', 'interactive']);
    expect(runKindOf('board-agent', { ...BASE, surface: 'board-agent', boardForm: 'conversation' })).toBe('interactive');
    expect(runKindOf('board-agent', { ...BASE, surface: 'board-agent', boardForm: 'unattended' })).toBe('headless');
    expect(runKindOf('super-child')).toBe('supervised');
    expect(runKindOf('chat', { ...BASE, surface: 'chat', superChild: true })).toBe('supervised');
    for (const s of ['automation', 'agent', 'verdict', 'sleep', 'task-step', 'builder', 'light', 'ask', 'anything']) expect(runKindOf(s), s).toBe('headless');
  });
});

describe('DREAMCONTEXT_SURFACE read back (C5)', () => {
  const good = ROWS[0]!.expected;
  it('round-trips a policy', () => {
    expect(parseSurfacePolicy(JSON.stringify(good))).toEqual(good);
    expect(parseSurfacePolicy(JSON.stringify(ROWS.find((r) => r.n === '10')!.expected))).toEqual(ROWS.find((r) => r.n === '10')!.expected);
  });
  it('a missing, malformed or out-of-schema value is SHORT_READ_POLICY', () => {
    const bad = [
      undefined, null, '', '   ', '{', '[]', '7', JSON.stringify({ ...good, run: 'yolo' }), JSON.stringify({ ...good, surface: '' }),
      JSON.stringify({ ...good, write: { scope: 'everything', allow: [] } }), JSON.stringify({ ...good, extraRoots: ['relative'] }),
      JSON.stringify({ ...good, denied: ['all'] }), JSON.stringify({ ...good, network: 'yes' }), JSON.stringify({ ...good, readDeny: { homeDirs: [] } }),
      JSON.stringify({ ...good, shell: { base: 'reads' } }), JSON.stringify({ ...good, write: { scope: 'roots', allow: ['rel/**'] } }),
    ];
    for (const raw of bad) expect(parseSurfacePolicy(raw as string), String(raw)).toEqual(SHORT_READ_POLICY);
  });
  it('a headless run never keeps ask', () => {
    expect(parseSurfacePolicy(JSON.stringify({ ...good, unlisted: 'ask' })).unlisted).toBe('deny');
    expect(parseSurfacePolicy(JSON.stringify({ ...good, run: 'interactive', unlisted: 'ask' })).unlisted).toBe('ask');
  });
});

describe('CODE_CONFIG (S9)', () => {
  it('names the code-running config, folder name provisional until W2 pins it', () => {
    expect(CODE_CONFIG).toEqual({ segments: ['.git', '.agent', '.antigravity'], names: ['.gitattributes', '.gitmodules'] });
  });
  it('matches by path segment', () => {
    for (const p of [`${P}/.git/config`, `${P}/.git`, `${P}/wt/.git`, `${P}/sub/.gitattributes`, `${P}/.gitmodules`, `${P}/.agent/rules.md`, `${P}/.antigravity/x`, 'C:\\p\\.git\\hooks\\pre-commit']) expect(isCodeConfigPath(p), p).toBe(true);
    for (const p of [`${P}/src/a.ts`, `${P}/.github/workflows/ci.yml`, `${P}/.gitignore`, `${P}/my.git/x`, `${P}/.agents-notes.md`, '']) expect(isCodeConfigPath(p), p).toBe(false);
  });
});

describe("Gemini's read set (D18 R1-R3, S6)", () => {
  let project: string;
  let outside: string;
  const SAFE_PATH = '/usr/bin:/bin:/usr/sbin:/sbin';
  beforeAll(() => {
    project = realpathSync(mkdtempSync(join(tmpdir(), 'dc-readset-proj-')));
    outside = realpathSync(mkdtempSync(join(tmpdir(), 'dc-readset-out-')));
    mkdirSync(join(project, 'bin'));
  });
  afterAll(() => {
    rmSync(project, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });
  /** `UNSET` = no PATH in the env at all (a default parameter cannot stand for "absent"). */
  const UNSET = Symbol('PATH unset');
  const read = (c: string, path: string | typeof UNSET = SAFE_PATH, places: string[] = [project]) =>
    isGeminiRead(c, path === UNSET ? {} : { PATH: path }, places);

  it('is pinned literally', () => {
    expect(READ_SET).toEqual({
      programs: ['cat', 'diff', 'echo', 'find', 'grep', 'head', 'ls', 'printf', 'pwd', 'stat', 'tail', 'true', 'wc'],
      sed: 'sed -n <a>[,<b>]p',
      dreamcontext: [
        'memory recall', 'knowledge index|show|list|read', 'tasks list|show|get', 'features list|show', 'bookmark list',
        'changelog list', 'insight(s) list|show', 'lab list|show', 'theses list', 'peer list', 'super read|jobs|status',
        '--version', '--help',
      ],
    });
  });
  it("drifts with nothing: the parser's program set and dreamcontext verbs are the same set", () => {
    expect([...READ_PROGRAMS].sort()).toEqual(READ_SET.programs);
    expect(READ_DC.source).toBe('^(?:memory recall|knowledge (?:index|show|list|read)|tasks (?:list|show|get)|features (?:list|show)|bookmark list|changelog list|insights? (?:list|show)|lab (?:list|show)|theses list|peer list|super (?:read|jobs|status)|agents (?:list|show)|--version|--help)\\b');
  });
  it('admits the reads', () => {
    for (const c of ['cat README.md', 'grep -rn x src', "sed -n '1,20p' a.md", "sed -n '5p' a.md", 'dreamcontext tasks show lane-c', 'dreamcontext memory recall "lid colour"',
      'cat a | head -5', '/bin/cat a', '/usr/bin/grep -n x a', 'find . -name "*.ts"', 'ls -la && pwd', 'wc -l a', 'diff a b', 'stat a', 'echo hi', 'printf x', 'true', 'dreamcontext --version']) {
      expect(read(c), c).toBe(true);
    }
  });
  it('R1: never git, by any path or flag', () => {
    for (const c of ['git status', 'git diff --no-index a b', 'git log', 'git log --oneline -5', 'git show HEAD', '/usr/bin/git status', '/bin/git log',
      'git -c core.fsmonitor=x status', 'cat a && git status', 'git rev-parse HEAD']) expect(read(c), c).toBe(false);
  });
  it('refuses what is not a read', () => {
    for (const c of ['npm --version', 'python3 -c 1', 'node -e 1', 'find . -delete', 'find . -exec rm {} ;', 'dreamcontext super state; touch x', 'dreamcontext super state',
      'cat a > b', 'X=/bin/cat rm x', 'bash -c "ls"', '/bin/zsh -lc "cat a"', '', '   ', './cat a', '/tmp/x/cat a', "sed -i '1d' a", "sed -n 'w out' a",
      'dreamcontext snapshot', 'dreamcontext roadmap', 'dreamcontext automations list', 'dreamcontext agents list', 'dreamcontext agents show desk',
      'dreamcontext history read x', 'dreamcontext history list', 'dreamcontext t3-run --surface sleep --prompt=x', 'echo $(id)', 'cat a; cat b; cat c; cat d; cat e; cat f; cat g; cat h; cat i',
      'tree -o x', 'file -C -m x', 'touch x']) expect(read(c), c).toBe(false);
  });
  it('R2: nothing when a PATH folder is unset, relative, empty or agent-writable', () => {
    expect(read('cat README.md', `${project}/bin:${SAFE_PATH}`)).toBe(false);
    expect(read('cat README.md', `${SAFE_PATH}:`)).toBe(false);
    expect(read('cat README.md', `/usr/bin::/bin`)).toBe(false);
    expect(read('cat README.md', `bin:${SAFE_PATH}`)).toBe(false);
    expect(read('cat README.md', `./node_modules/.bin:${SAFE_PATH}`)).toBe(false);
    expect(read('cat README.md', UNSET)).toBe(false);
    expect(read('cat README.md', '')).toBe(false);
    // A folder that does not exist yet inside a place is the place's.
    expect(read('cat README.md', `${project}/not-yet/bin:${SAFE_PATH}`)).toBe(false);
    // The system path form does not escape the rule either.
    expect(read('/bin/cat README.md', `${project}/bin:${SAFE_PATH}`)).toBe(false);
  });
  it.skipIf(!posix)('R2: a PATH folder that is a symlink into a place is the place', () => {
    const link = join(outside, 'innocent-bin');
    symlinkSync(join(project, 'bin'), link);
    expect(read('cat README.md', `${link}:${SAFE_PATH}`)).toBe(false);
    expect(read('cat README.md', `${outside}:${SAFE_PATH}`)).toBe(true);
  });
  it('agentPlaces: the project, extra roots, write.allow folders, temp folders and TMPDIR, realpath\'d', () => {
    const extra = join(outside, 'extra');
    mkdirSync(extra, { recursive: true });
    const policy = pol({ surface: 'board-agent', run: 'headless', extraRoots: [extra], write: { scope: 'none', allow: [`${outside}/out/**`] } });
    const tmpOwn = join(outside, 'own-tmp');
    const places = agentPlaces({ projectRoot: project, policy, env: { TMPDIR: tmpOwn }, tmp: [] });
    expect(places).toEqual([project, extra, join(outside, 'out'), tmpOwn]);
    // Every place found refuses a PATH inside it.
    for (const pl of places) expect(isGeminiRead('cat a', { PATH: `${pl}/bin:${SAFE_PATH}` }, places), pl).toBe(false);
    // The default temp folders are places.
    const withTmp = agentPlaces({ projectRoot: project, policy: SHORT_READ_POLICY, env: {} });
    expect(withTmp).toContain(realpathSync(tmpdir()));
  });
});
