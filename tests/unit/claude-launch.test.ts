/**
 * Plan tahta-uyku-kopya D12: the launcher's own checks, and every registry entry's real argv
 * builder run through `claudeCommand` with each kind the entry declares, so no Claude surface that
 * starts today stops starting (criterion 3).
 */
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  claudeCommand, claudeShellLine, launchSettingsDir, LAUNCH_SETTINGS_ENV, settingsByEnvRef, SpawnGuardError,
  sweepLaunchSettings, withShareEdgeDeny, type SpawnGuard,
} from '../../src/lib/claude-launch.js';
import { CLAUDE_LAUNCH_SITES, launchSiteKey } from '../../src/lib/claude-launch-sites.js';
import { FLAG_EXTRA_DENY, SHARE_EDGE_DENY } from '../../src/lib/claude-settings.js';
import { chatChildArgs } from '../../src/server/routes/agent-chat.js';
import { agentExecCommand, openTerminalLine } from '../../src/server/routes/agent-terminal.js';
import { quickEditArgs } from '../../src/lib/whiteboards/quick-edit.js';
import { appAskArgs } from '../../src/lib/apps/assistant-ask.js';
import { buildApprovalQuestionArgs, buildClaudeArgs } from '../../src/lib/automations/runner.js';
import { buildResumeArgs } from '../../src/lib/automations/verdict.js';
import { boardScopeArgs } from '../../src/lib/automations/board-scope.js';
import { lightRunArgs } from '../../src/lib/automations/light-run.js';
import { codexRunArgs } from '../../src/lib/t3-bridge/headless-envelope.js';
import { builderArgv } from '../../src/lib/builder-spawn.js';
import { roomAgentArgs } from '../../src/server/telegram/room-agent.js';
import { judgeArgs } from '../../src/lib/access/judge.js';
import { autoSleepClaudeArgs } from '../../src/lib/auto-sleep-runner.js';
import { autoSleepClaudeArgs as autoSleepClaudeArgsV1 } from '../../src/lib/memory-v1/auto-sleep-runner.js';
import { claudeArgs as sleepEvalArgs } from '../../src/lib/sleep-eval/runner.js';
import { sleepEvalCandidateArgs } from '../../src/cli/commands/sleep-eval.js';
import { askCommand } from '../../src/lib/cross-tool-ask.js';
import { peerArgv } from '../../src/lib/peer-delivery.js';
import { claudeArgv as judgeArgv } from '../../src/lib/recall-judge.js';
import { claudeArgv as judgeArgvV1 } from '../../src/lib/memory-v1/recall-judge.js';
import { queryExtractorArgs } from '../../src/lib/recall-query-extractor.js';
import { usageProbeArgs } from '../../src/lib/claude-usage-probe.js';
import { liveChildArgs } from '../../src/lib/mcp-live.js';
import type { AutomationManifest } from '../../src/lib/automations/types.js';
import { claudeArgs } from '../helpers/launch-argv.js';

const ALL_DENY = [...SHARE_EDGE_DENY, ...FLAG_EXTRA_DENY];
const NODE = process.execPath;

let home = '';
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'dc-launch-')); });
afterEach(() => { rmSync(home, { recursive: true, force: true }); });

function denyOf(path: string): string[] {
  return (JSON.parse(readFileSync(path, 'utf8')) as { permissions: { deny: string[] } }).permissions.deny;
}

describe('each kind is checked at run time', () => {
  it('none: only auth, update, --version or --help, and never a prompt or session flag', () => {
    expect(() => claudeCommand('none', ['auth', 'login'], { home })).not.toThrow();
    expect(() => claudeCommand('none', ['--version'], { home })).not.toThrow();
    expect(() => claudeCommand('none', ['-p', 'x'], { home })).toThrow(SpawnGuardError);
    expect(() => claudeCommand('none', ['auth', '-p', 'x'], { home })).toThrow(SpawnGuardError);
    expect(() => claudeCommand('none', ['update', '--resume', 's'], { home })).toThrow(SpawnGuardError);
    expect(() => claudeCommand('none', ['auth', 'login'], { home, settings: {} })).toThrow(SpawnGuardError);
  });

  it("scoped: refuses any argv without --tools ''", () => {
    expect(() => claudeCommand('scoped', ['-p', 'x', '--tools', ''], { home })).not.toThrow();
    expect(() => claudeCommand('scoped', ['-p', 'x', '--tools='], { home })).not.toThrow();
    expect(() => claudeCommand('scoped', ['-p', 'x'], { home })).toThrow(SpawnGuardError);
    expect(() => claudeCommand('scoped', ['-p', 'x', '--tools', 'Read'], { home })).toThrow(SpawnGuardError);
    expect(claudeCommand('scoped', ['-p', 'x', '--tools', ''], { home, bin: 'word' }).settingsPath).toBeNull();
  });

  it('flag: one 0600 file in a 0700 folder at its content-addressed path, holding every deny entry', () => {
    const cmd = claudeCommand('flag', ['-p', 'x'], { home, bin: 'word' });
    expect(cmd.file).toBe('claude');
    expect(cmd.args).toEqual(['--settings', cmd.settingsPath, '-p', 'x']);
    expect(cmd.settingsPath!.startsWith(launchSettingsDir(home) + '/')).toBe(true);
    expect(cmd.settingsPath).toMatch(/\/[0-9a-f]{64}\.json$/);
    expect(denyOf(cmd.settingsPath!)).toEqual(ALL_DENY);
    if (process.platform !== 'win32') {
      expect(statSync(cmd.settingsPath!).mode & 0o777).toBe(0o600);
      expect(statSync(launchSettingsDir(home)).mode & 0o777).toBe(0o700);
    }
  });

  it("flag: keeps the caller's settings and its own deny entries, in order, deduplicated", () => {
    const settings = { permissions: { allow: ['Read'], deny: ['Bash(rm *)', SHARE_EDGE_DENY[0]] }, model: 'opus' };
    const cmd = claudeCommand('flag', ['-p', 'x'], { home, bin: 'word', settings });
    const file = JSON.parse(readFileSync(cmd.settingsPath!, 'utf8'));
    expect(file.model).toBe('opus');
    expect(file.permissions.allow).toEqual(['Read']);
    expect(file.permissions.deny).toEqual(['Bash(rm *)', ...ALL_DENY]);
    expect(withShareEdgeDeny(undefined)).toEqual({ permissions: { deny: ALL_DENY } });
  });

  it('flag: reuses a matching file (and touches it), rewrites a tampered one', () => {
    const a = claudeCommand('flag', ['-p', 'x'], { home, bin: 'word' }).settingsPath!;
    const old = new Date(Date.now() - 10 * 86_400_000);
    utimesSync(a, old, old);
    const b = claudeCommand('flag', ['-p', 'y'], { home, bin: 'word' }).settingsPath!;
    expect(b).toBe(a);
    expect(Date.now() - statSync(a).mtimeMs).toBeLessThan(60_000);
    writeFileSync(a, '{"permissions":{"deny":[]}}');
    claudeCommand('flag', ['-p', 'z'], { home, bin: 'word' });
    expect(denyOf(a)).toEqual(ALL_DENY);
  });

  it('flag: a symlink at the file is replaced, never followed', () => {
    const a = claudeCommand('flag', ['-p', 'x'], { home, bin: 'word' }).settingsPath!;
    const target = join(home, 'elsewhere.json');
    writeFileSync(target, 'keep');
    rmSync(a);
    symlinkSync(target, a);
    claudeCommand('flag', ['-p', 'x'], { home, bin: 'word' });
    expect(lstatSync(a).isSymbolicLink()).toBe(false);
    expect(readFileSync(target, 'utf8')).toBe('keep');
  });

  it('flag: refuses an argv that already carries --settings, and throws when the file cannot be written', () => {
    expect(() => claudeCommand('flag', ['--settings', '/x.json', '-p', 'x'], { home })).toThrow(SpawnGuardError);
    expect(() => claudeCommand('flag', ['-p', 'x', '--settings=/x.json'], { home })).toThrow(SpawnGuardError);
    // The launcher folder is a symlink: refused.
    const linked = mkdtempSync(join(tmpdir(), 'dc-launch-link-'));
    try {
      mkdirSync(join(linked, '.dreamcontext'));
      symlinkSync(home, join(linked, '.dreamcontext', 'claude-launch'));
      expect(() => claudeCommand('flag', ['-p', 'x'], { home: linked })).toThrow(SpawnGuardError);
    } finally { rmSync(linked, { recursive: true, force: true }); }
    // HOME's .dreamcontext is a file: nothing can be written.
    const blocked = mkdtempSync(join(tmpdir(), 'dc-launch-blocked-'));
    try {
      writeFileSync(join(blocked, '.dreamcontext'), 'not a folder');
      expect(() => claudeCommand('flag', ['-p', 'x'], { home: blocked })).toThrow();
    } finally { rmSync(blocked, { recursive: true, force: true }); }
    if (process.platform !== 'win32' && process.getuid?.() !== 0) {
      const ro = mkdtempSync(join(tmpdir(), 'dc-launch-ro-'));
      try {
        mkdirSync(join(ro, '.dreamcontext', 'claude-launch'), { recursive: true, mode: 0o700 });
        chmodSync(join(ro, '.dreamcontext', 'claude-launch'), 0o500);
        expect(() => claudeCommand('flag', ['-p', 'x'], { home: ro })).toThrow(SpawnGuardError);
      } finally { chmodSync(join(ro, '.dreamcontext', 'claude-launch'), 0o700); rmSync(ro, { recursive: true, force: true }); }
    }
  });

  it('not-claude: refuses a claude basename, needs a file, leaves argv untouched', () => {
    expect(() => claudeCommand('not-claude', ['x'], { file: '/usr/local/bin/claude' })).toThrow(SpawnGuardError);
    expect(() => claudeCommand('not-claude', ['x'], { file: 'C:\\bin\\Claude.EXE' })).toThrow(SpawnGuardError);
    expect(() => claudeCommand('not-claude', ['x'])).toThrow(SpawnGuardError);
    const c = claudeCommand('not-claude', ['cli.js', 't3-run', '--prompt=x'], { file: NODE });
    expect(c).toEqual({ file: NODE, args: ['cli.js', 't3-run', '--prompt=x'], settingsPath: null, resolved: true, argv: ['cli.js', 't3-run', '--prompt=x'] });
  });

  it('an unknown guard and a non-string argv are refused', () => {
    expect(() => claudeCommand('bogus' as SpawnGuard, ['-p'])).toThrow(SpawnGuardError);
    expect(() => claudeCommand('flag', [1 as unknown as string], { home })).toThrow(SpawnGuardError);
  });

  it('a shell line names the settings by env reference, and the reference must be where the launcher put it', () => {
    const cmd = claudeCommand('flag', ['-p', 'x'], { home, bin: 'word' });
    const ref = settingsByEnvRef(cmd);
    expect(ref.argv).toEqual(['--settings', `$${LAUNCH_SETTINGS_ENV}`, '-p', 'x']);
    expect(ref.env).toEqual({ [LAUNCH_SETTINGS_ENV]: cmd.settingsPath });
    expect(() => settingsByEnvRef({ argv: ['-p', cmd.settingsPath!], settingsPath: cmd.settingsPath })).toThrow(SpawnGuardError);
    expect(settingsByEnvRef({ argv: ['--version'], settingsPath: null })).toEqual({ argv: ['--version'], env: {} });
    expect(claudeShellLine('none', ['update']).line).toBe('claude update');
    const spaced = join(home, 'a home $(touch x)');
    mkdirSync(spaced);
    expect(claudeShellLine('flag', ['-p', 'x'], { home: spaced }).line).toMatch(/^claude --settings '.+a home \$\(touch x\)\/.+\.json' -p x$/);
  });

  it('the boot sweep removes only regular <64 hex>.json files unused for 30 days', () => {
    const fresh = claudeCommand('flag', ['-p', 'x'], { home, bin: 'word' }).settingsPath!;
    const dir = launchSettingsDir(home);
    const stale = join(dir, `${'a'.repeat(64)}.json`);
    const other = join(dir, 'notes.txt');
    writeFileSync(stale, '{}', { mode: 0o600 });
    writeFileSync(other, 'x');
    const old = new Date(Date.now() - 31 * 86_400_000);
    utimesSync(stale, old, old);
    utimesSync(other, old, old);
    expect(sweepLaunchSettings(home)).toBe(1);
    expect(existsSync(stale)).toBe(false);
    expect(existsSync(fresh)).toBe(true);
    expect(existsSync(other)).toBe(true);
    expect(sweepLaunchSettings(join(home, 'nobody'))).toBe(0);
  });
});

describe('the ESM cycle between claude-path and claude-launch loads in either order', () => {
  const load: Record<string, () => Promise<Record<string, unknown>>> = {
    'claude-path': () => import('../../src/lib/claude-path.js'),
    'claude-launch': () => import('../../src/lib/claude-launch.js'),
  };
  it.each([['claude-path', 'claude-launch'], ['claude-launch', 'claude-path']])('%s first', async (first, second) => {
    vi.resetModules();
    const a = await load[first]();
    const b = await load[second]();
    const path = first === 'claude-path' ? a : b;
    const launch = first === 'claude-path' ? b : a;
    expect(typeof launch.claudeCommand).toBe('function');
    expect(typeof path.claudeAwarePath).toBe('function');
    expect(typeof path.claudeBinDirs).toBe('function');
  });
});

// ─── Every registry entry's real argv, with each of its kinds ───────────────

const M = { slug: 'night', model: null, effort: null, readTools: [] } as unknown as AutomationManifest;
const SCOPE = () => boardScopeArgs({ board: 'ops', self: 'pilot' }, { outputSelf: join(home, 'out'), scratch: join(home, 'scratch'), userHome: home });
const CODEX = (surface: Parameters<typeof codexRunArgs>[0]['surface']) => ['/cli.js', ...codexRunArgs({ surface, prompt: 'P' })];
const CHAT_PARTS = {
  permissionArgs: ['--permission-mode', 'default'], extraArgs: [], allowed: ['Read'], settingSources: null, addDirs: [home],
  briefingArg: [], agentsArg: [], idArg: ['--session-id', 's1'], model: 'opus', effort: 'high', assistantTools: [], superTools: [],
  deniedArgs: [], assistantSettingArgs: [], mcpArgs: ['--mcp-config', '$DREAMCONTEXT_MCP_CFG_0'],
};

type Argvs = Partial<Record<SpawnGuard, (() => string[])[]>>;
/** One row per registry key; each kind the entry declares has at least one real argv. */
const CASES: Record<string, Argvs> = {
  'src/server/routes/agent-chat.ts#startChatSession': { flag: [() => chatChildArgs(CHAT_PARTS), () => chatChildArgs({ ...CHAT_PARTS, permissionArgs: SCOPE() })] },
  'src/server/routes/agent-terminal.ts#agentExecCommand': { flag: [() => ' --model opus --effort high'.trim().split(/\s+/)] },
  'src/server/routes/agent-terminal.ts#openTerminalLine': { flag: [() => ['--model', 'opus']] },
  'src/lib/whiteboards/quick-edit-jobs.ts#run': {
    flag: [() => quickEditArgs('S', 'U', undefined, { brain: join(home, 'brain'), home })],
    scoped: [() => quickEditArgs('S', 'U', undefined, { brain: null }), () => quickEditArgs('S', 'U', undefined, { stdin: true, brain: null })],
    'not-claude': [() => CODEX('board-quick')],
  },
  'src/lib/apps/assistant-ask.ts#startOwnAsk': { flag: [() => appAskArgs('P', join(home, 'app'), home)] },
  'src/lib/automations/runner.ts#runOn': {
    // Non-Claude starts moved into the adapters (agent-runtime, plan gemini-esitlik D12).
    flag: [() => buildClaudeArgs(M, 'P'), () => buildClaudeArgs(M, 'P', SCOPE()), () => buildClaudeArgs(M, 'P', null, { light: true } as never)],
  },
  'src/lib/automations/verdict.ts#spawnOn': {
    flag: [() => buildResumeArgs(M, 'S', 'P'), () => buildResumeArgs(M, 'S', 'P', SCOPE()), () => buildResumeArgs(M, 'S', 'P', null, { light: true } as never), () => ['--resume', 'S', '-p', 'P', ...lightRunArgs(M, home)]],
  },
  'src/cli/commands/builder-sessions.ts#launchDetached': {
    flag: [
      () => builderArgv('P', { kind: 'new', sessionId: 'b1' }, { model: 'opus', effort: 'medium' }),
      () => builderArgv('P', { kind: 'fork', from: 'b0', sessionId: 'b1' }, { model: 'opus', effort: 'medium' }),
      () => builderArgv('P', { kind: 'resume', sessionId: 'b1' }, { model: 'opus', effort: 'medium' }),
    ],
  },
  'src/server/access/judge-run.ts#runJudge': { flag: [() => judgeArgs({ system: 'S', user: 'U', schema: {} })] },
  'src/server/rooms/runner.ts#spawn': {
    flag: [() => roomAgentArgs({ system: 'S', user: 'U', brainReal: join(home, 'brain'), resume: null, home }), () => roomAgentArgs({ system: 'S', user: 'U', brainReal: join(home, 'brain'), resume: 'r1', home })],
  },
  'src/cli/onboarding-tty.ts#handOffToClaude': { flag: [() => ['Set up my project.']] },
  'src/lib/automations/runner.ts#runAutomationInner': { flag: [() => buildApprovalQuestionArgs('P')] },
  'src/lib/automations/verdict.ts#spawnCodexResume': { 'not-claude': [() => ['/cli.js', ...codexRunArgs({ surface: 'verdict', prompt: 'P', resume: 't1' })]] },
  'src/lib/auto-sleep-runner.ts#runAutoSleep': { flag: [() => autoSleepClaudeArgs('P')] },
  'src/lib/memory-v1/auto-sleep-runner.ts#runAutoSleep': { flag: [() => autoSleepClaudeArgsV1('P')] },
  'src/lib/sleep-eval/runner.ts#runRound': { flag: [() => sleepEvalArgs('P', 'sleep-state', 'opus', 'medium'), () => sleepEvalArgs('P', 'sleep-state', null, null)] },
  'src/cli/commands/sleep-eval.ts#candidateRunner': { scoped: [() => sleepEvalCandidateArgs('P')] },
  'src/lib/cross-tool-ask.ts#askCommand': {
    flag: [
      () => { const c = askCommand({ tool: 'claude', prompt: 'p', cwd: home }, 'p'); return 'args' in c ? claudeArgs(c.args) : []; },
      () => { const c = askCommand({ tool: 'claude', prompt: 'p', cwd: home, write: true }, 'p'); return 'args' in c ? claudeArgs(c.args) : []; },
    ],
  },
  'src/lib/peer-delivery.ts#runPeerHeadless': { flag: [() => [...peerArgv(), 'P'], () => [...peerArgv({ model: 'opus', effort: 'high' }), 'P']] },
  'src/lib/recall-judge.ts#runJudge': { scoped: [() => judgeArgv()] },
  'src/lib/memory-v1/recall-judge.ts#runJudge': { scoped: [() => judgeArgvV1()] },
  'src/lib/recall-query-extractor.ts#makeClaudeExecutor': { scoped: [() => queryExtractorArgs('P', 'S')] },
  'src/lib/claude-usage-probe.ts#spawnUsageProbe': { flag: [() => usageProbeArgs()] },
  'src/lib/mcp-live.ts#startLiveChild': { flag: [() => liveChildArgs([join(home, 'a.json'), join(home, 'b.json')])] },
  'src/lib/t3-bridge/session.ts#claudeBridgeLaunchArgs': { flag: [() => []] },
  'src/server/routes/agent-terminal.ts#parseEffortsFromCli': { none: [() => ['--help']] },
  'src/lib/claude-auth.ts#runProbe': { none: [() => ['auth', 'status', '--json']] },
  'src/lib/claude-update.ts#CLAUDE_UPDATE_COMMAND': { none: [() => ['update']] },
  'src/lib/claude-update.ts#CLAUDE_VERSION_SCRIPT': { none: [() => ['--version']] },
  'src/lib/onboarding/fixes.ts#claudeVersionCommand': { none: [() => ['--version']] },
  'src/lib/onboarding/fixes.ts#claudeInstall': { none: [() => ['--version']] },
  'src/lib/onboarding/fixes.ts#claudeLogin': { none: [() => ['auth', 'login']] },
  'src/lib/onboarding/fixes.ts#CLAUDE_SIGNIN': { none: [() => ['auth', 'login']] },
  'src/server/routes/agent-accounts.ts#signInto': { none: [() => ['auth', 'login']] },
};

describe("every registry entry's real argv passes its declared kinds", () => {
  it('the table covers every registry key and every declared kind, and nothing more', () => {
    expect(Object.keys(CASES).sort()).toEqual(CLAUDE_LAUNCH_SITES.map(launchSiteKey).sort());
    for (const s of CLAUDE_LAUNCH_SITES) {
      expect(Object.keys(CASES[launchSiteKey(s)]).sort(), launchSiteKey(s)).toEqual([...s.kinds].sort());
    }
  });

  const rows = CLAUDE_LAUNCH_SITES.flatMap((s) => s.kinds.flatMap((kind) => (CASES[launchSiteKey(s)]?.[kind] ?? []).map((argv, i) => ({ key: launchSiteKey(s), kind, i, argv }))));
  it.each(rows)('$key with $kind (#$i)', ({ kind, argv }) => {
    const a = argv();
    expect(a.every((x) => typeof x === 'string')).toBe(true);
    const cmd = claudeCommand(kind, a, { home, bin: 'word', ...(kind === 'not-claude' ? { file: NODE } : {}) });
    if (kind === 'flag') {
      expect(claudeArgs(cmd.argv)).toEqual(a);
      expect(denyOf(cmd.settingsPath!)).toEqual(expect.arrayContaining(ALL_DENY));
    } else {
      expect(cmd.argv).toEqual(a);
      expect(cmd.settingsPath).toBeNull();
    }
  });

  it("the Terminal lines carry the launcher's settings: the tab by env reference, Terminal.app quoted", () => {
    const tab = agentExecCommand(' --model opus', ' "$0"', ['$A'], home);
    expect(tab.line).toBe('exec claude --settings "$DREAMCONTEXT_LAUNCH_SETTINGS" --model opus "$0" --mcp-config "$A"');
    expect(denyOf(tab.env[LAUNCH_SETTINGS_ENV])).toEqual(ALL_DENY);
    const open = openTerminalLine('/tmp/p', ' --model opus', null, home);
    expect(open).toMatch(/exec claude --settings \S+\.json --model opus$/);
  });
});
