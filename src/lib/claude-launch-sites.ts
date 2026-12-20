import type { SpawnGuard } from './claude-launch.js';

/**
 * The ONE list of every place dreamcontext starts Claude Code (plan tahta-uyku-kopya D12, rule 3).
 *
 * Every proof reads this list, so a start can be missing from none of them:
 *  - `tests/unit/claude-launch-sweep.test.ts` asserts that the launcher calls its scanner finds on
 *    today's tree (`claudeCommand`, `claudeShellLine`, `executeClaudeDetached`, keyed by file and
 *    enclosing function) equal these entries, and that the scanner run on the base commit
 *    (`fcf536490`, before the launcher) finds every start an entry's `base` names;
 *  - `tests/unit/claude-launch.test.ts` runs each entry's real argv builder through
 *    `claudeCommand` with each of the entry's kinds;
 *  - the verify script observes every entry with a `surface` in the real app.
 *
 * A new start with no entry is red; an entry whose start is gone is red.
 */

export type LaunchObservation =
  | { readonly surface: string }
  | { readonly noScreen: string };

export interface ClaudeLaunchSite {
  /** Repo-relative source file. */
  readonly file: string;
  /** The enclosing function, method or const the sweep finds the launcher call in. */
  readonly within: string;
  /** Every guard this start may pass (a call can pick its kind by branch). */
  readonly kinds: readonly SpawnGuard[];
  /** The exported argv builder the argv test runs (`module#name`), or the literal argv. */
  readonly builder: string;
  /** Where the owner sees this start, or why there is nothing to see. */
  readonly observation: LaunchObservation;
  /** The base commit's starts this entry replaced (`file#within`), for the positive control. */
  readonly base: readonly string[];
}

export const CLAUDE_LAUNCH_SITES: readonly ClaudeLaunchSite[] = [
  // ─── Sessions the owner sees ─────────────────────────────────────────────
  {
    file: 'src/server/routes/agent-chat.ts', within: 'startChatSession', kinds: ['flag'],
    builder: 'src/server/routes/agent-chat.ts#chatChildArgs',
    observation: { surface: 'chat, member chat and scoped card chat' },
    base: ['src/server/routes/agent-chat.ts#startChatSession', 'src/server/routes/agent-chat.ts#chatSpawnCommand'],
  },
  {
    file: 'src/server/routes/agent-terminal.ts', within: 'agentExecCommand', kinds: ['flag'],
    builder: 'src/server/routes/agent-terminal.ts#agentExecLine',
    observation: { surface: 'the embedded Terminal tab' },
    base: ['src/server/routes/agent-terminal.ts#agentExecLine'],
  },
  {
    file: 'src/server/routes/agent-terminal.ts', within: 'openTerminalLine', kinds: ['flag'],
    builder: 'src/server/routes/agent-terminal.ts#openTerminalLine',
    observation: { surface: "Terminal'de aç (Terminal.app opens Claude)" },
    base: ['src/server/routes/agent-terminal.ts#handleOpenTerminal'],
  },
  {
    file: 'src/lib/whiteboards/quick-edit-jobs.ts', within: 'run', kinds: ['flag', 'not-claude', 'scoped'],
    builder: 'src/lib/whiteboards/quick-edit.ts#quickEditArgs',
    observation: { surface: 'a board quick edit, with and without memory' },
    base: ['src/lib/whiteboards/quick-edit-jobs.ts#run'],
  },
  {
    file: 'src/lib/apps/assistant-ask.ts', within: 'startOwnAsk', kinds: ['flag'],
    builder: 'src/lib/apps/assistant-ask.ts#appAskArgs',
    observation: { surface: 'an app assistant question' },
    base: ['src/lib/apps/assistant-ask.ts#startOwnAsk'],
  },
  {
    // Non-Claude starts moved into the adapters (agent-runtime, plan gemini-esitlik D12): Claude only here.
    file: 'src/lib/automations/runner.ts', within: 'runOn', kinds: ['flag'],
    builder: 'src/lib/automations/runner.ts#buildClaudeArgs',
    observation: { surface: 'an automation run' },
    base: ['src/lib/automations/runner.ts#runOn'],
  },
  {
    file: 'src/lib/automations/verdict.ts', within: 'spawnOn', kinds: ['flag'],
    builder: 'src/lib/automations/verdict.ts#buildResumeArgs',
    observation: { surface: "the owner's reply to an automation" },
    base: ['src/lib/automations/verdict.ts#spawnOn'],
  },
  {
    file: 'src/cli/commands/builder-sessions.ts', within: 'launchDetached', kinds: ['flag'],
    builder: 'src/lib/builder-spawn.ts#builderArgv',
    observation: { surface: 'a builder session' },
    base: ['src/cli/commands/builder-sessions.ts#launchDetached'],
  },
  {
    file: 'src/server/rooms/runner.ts', within: 'spawn', kinds: ['flag'],
    builder: 'src/server/rooms/runner.ts#roomAgentArgs',
    observation: { surface: 'a Telegram or Slack room agent turn' },
    base: ['src/server/telegram/room-agent.ts#spawn'],
  },
  {
    file: 'src/cli/onboarding-tty.ts', within: 'handOffToClaude', kinds: ['flag'],
    builder: '[prompt]',
    observation: { surface: 'the onboarding hand-off to Claude' },
    base: ['src/cli/onboarding-tty.ts#handOffToClaude'],
  },

  // ─── Background runs and probes (nothing on a screen) ────────────────────
  {
    file: 'src/server/access/judge-run.ts', within: 'runJudge', kinds: ['flag'],
    builder: 'src/lib/access/judge.ts#judgeArgs',
    observation: { noScreen: 'the access judges: only their verdict reaches a card' },
    base: [],
  },
  {
    // Non-Claude starts moved into the adapters (agent-runtime, plan gemini-esitlik D12): Claude only here.
    file: 'src/lib/automations/runner.ts', within: 'runAutomationInner', kinds: ['flag'],
    builder: 'src/lib/automations/runner.ts#buildApprovalQuestionArgs',
    observation: { noScreen: "an automation's approval question: its answer lands in the run's own thread" },
    base: ['src/lib/automations/runner.ts#runAutomationInner'],
  },
  {
    file: 'src/lib/automations/verdict.ts', within: 'spawnCodexResume', kinds: ['not-claude'],
    builder: 'src/lib/t3-bridge/headless-envelope.ts#codexRunArgs',
    observation: { noScreen: 'Codex or Antigravity, never Claude' },
    base: ['src/lib/automations/verdict.ts#spawnCodexResume'],
  },
  {
    // Non-Claude starts moved into the adapters (agent-runtime, plan gemini-esitlik D12): Claude only here.
    file: 'src/lib/auto-sleep-runner.ts', within: 'runAutoSleep', kinds: ['flag'],
    builder: 'src/lib/auto-sleep-runner.ts#autoSleepClaudeArgs',
    observation: { noScreen: 'a background sleep; only its outcome banner shows' },
    base: ['src/lib/auto-sleep-runner.ts#runAutoSleep'],
  },
  {
    // The V1 copy (plan hafiza-v2-ayar: 8a99127b4's runner, dispatched on a brain with no V2 mark).
    file: 'src/lib/memory-v1/auto-sleep-runner.ts', within: 'runAutoSleep', kinds: ['flag'],
    builder: 'src/lib/memory-v1/auto-sleep-runner.ts#autoSleepClaudeArgs',
    observation: { noScreen: 'a background sleep on a V1 brain; only its outcome banner shows' },
    base: ['src/lib/auto-sleep-runner.ts#runAutoSleep'],
  },
  {
    file: 'src/lib/sleep-eval/runner.ts', within: 'runRound', kinds: ['flag'],
    builder: 'src/lib/sleep-eval/runner.ts#claudeArgs',
    observation: { noScreen: 'a sleep eval round in a scratch project' },
    base: ['src/lib/sleep-eval/runner.ts#runRound'],
  },
  {
    file: 'src/cli/commands/sleep-eval.ts', within: 'candidateRunner', kinds: ['scoped'],
    builder: 'src/cli/commands/sleep-eval.ts#sleepEvalCandidateArgs',
    observation: { noScreen: 'the sleep eval candidate extraction (CLI only)' },
    base: ['src/cli/commands/sleep-eval.ts#candidateRunner'],
  },
  {
    file: 'src/lib/cross-tool-ask.ts', within: 'askCommand', kinds: ['flag'],
    builder: 'src/lib/cross-tool-ask.ts#askCommand',
    observation: { noScreen: '`dreamcontext ask claude`, a CLI answer' },
    base: ['src/lib/cross-tool-ask.ts#askCommand'],
  },
  {
    file: 'src/lib/peer-delivery.ts', within: 'runPeerHeadless', kinds: ['flag'],
    builder: 'src/lib/peer-delivery.ts#peerArgv',
    observation: { noScreen: "a peer project's headless turn" },
    base: ['src/lib/peer-delivery.ts#runPeerHeadless'],
  },
  {
    file: 'src/lib/recall-judge.ts', within: 'runJudge', kinds: ['scoped'],
    builder: 'src/lib/recall-judge.ts#claudeArgv',
    observation: { noScreen: 'the recall judge, no tools' },
    base: ['src/lib/recall-judge.ts#runJudge'],
  },
  {
    // The V1 copy (plan hafiza-v2-ayar).
    file: 'src/lib/memory-v1/recall-judge.ts', within: 'runJudge', kinds: ['scoped'],
    builder: 'src/lib/memory-v1/recall-judge.ts#claudeArgv',
    observation: { noScreen: 'the recall judge on a V1 brain, no tools' },
    base: ['src/lib/recall-judge.ts#runJudge'],
  },
  {
    file: 'src/lib/recall-query-extractor.ts', within: 'makeClaudeExecutor', kinds: ['scoped'],
    builder: 'src/lib/recall-query-extractor.ts#queryExtractorArgs',
    observation: { noScreen: 'the recall query extractor, no tools' },
    base: ['src/lib/recall-query-extractor.ts#makeClaudeExecutor'],
  },
  {
    file: 'src/lib/claude-usage-probe.ts', within: 'spawnUsageProbe', kinds: ['flag'],
    builder: 'src/lib/claude-usage-probe.ts#usageProbeArgs',
    observation: { noScreen: 'the /usage probe' },
    base: ['src/lib/claude-usage-probe.ts#spawnUsageProbe'],
  },
  {
    file: 'src/lib/mcp-live.ts', within: 'startLiveChild', kinds: ['flag'],
    builder: 'src/lib/mcp-live.ts#liveChildArgs',
    observation: { noScreen: 'the MCP check child' },
    base: ['src/lib/mcp-live.ts#startLiveChild'],
  },
  {
    file: 'src/lib/t3-bridge/session.ts', within: 'claudeBridgeLaunchArgs', kinds: ['flag'],
    builder: '[]',
    observation: { noScreen: 'the T3 Claude engine pane, closed (T3_CLAUDE_ENGINE_OPEN is false)' },
    base: [],
  },
  {
    file: 'src/server/routes/agent-terminal.ts', within: 'parseEffortsFromCli', kinds: ['none'],
    builder: '[--help]',
    observation: { noScreen: '`claude --help`, read for the effort list' },
    base: ['src/server/routes/agent-terminal.ts#parseEffortsFromCli'],
  },
  {
    file: 'src/lib/claude-auth.ts', within: 'runProbe', kinds: ['none'],
    builder: '[auth, status, --json]',
    observation: { noScreen: '`claude auth status`' },
    base: ['src/lib/claude-auth.ts#runProbe'],
  },
  {
    file: 'src/lib/claude-update.ts', within: 'CLAUDE_UPDATE_COMMAND', kinds: ['none'],
    builder: '[update]',
    observation: { noScreen: '`claude update`' },
    base: ['src/lib/claude-update.ts#CLAUDE_UPDATE_COMMAND'],
  },
  {
    file: 'src/lib/claude-update.ts', within: 'CLAUDE_VERSION_SCRIPT', kinds: ['none'],
    builder: '[--version]',
    observation: { noScreen: '`claude --version`' },
    base: ['src/lib/claude-update.ts#CLAUDE_VERSION_SCRIPT'],
  },
  {
    file: 'src/lib/onboarding/fixes.ts', within: 'claudeVersionCommand', kinds: ['none'],
    builder: '[--version]',
    observation: { noScreen: "the onboarding fix's `claude --version` check" },
    base: ['src/lib/onboarding/fixes.ts#defaultFixDeps', 'src/lib/onboarding/fixes.ts#<module>'],
  },
  {
    file: 'src/lib/onboarding/fixes.ts', within: 'claudeInstall', kinds: ['none'],
    builder: '[--version]',
    observation: { noScreen: "the installer's `~/.local/bin/claude --version` check" },
    base: ['src/lib/onboarding/fixes.ts#claudeInstall'],
  },
  {
    file: 'src/lib/onboarding/fixes.ts', within: 'claudeLogin', kinds: ['none'],
    builder: '[auth, login]',
    observation: { noScreen: '`claude auth login`, which opens the browser' },
    base: ['src/lib/onboarding/fixes.ts#claudeLogin'],
  },
  {
    file: 'src/lib/onboarding/fixes.ts', within: 'CLAUDE_SIGNIN', kinds: ['none'],
    builder: '[auth, login]',
    observation: { noScreen: '`claude auth login` in the setup terminal, which opens the browser' },
    base: ['src/lib/onboarding/fixes.ts#CLI_INTERACTIVE'],
  },
  {
    file: 'src/server/routes/agent-accounts.ts', within: 'signInto', kinds: ['none'],
    builder: '[auth, login]',
    observation: { noScreen: "an account's `claude auth login`, which opens the browser" },
    base: ['src/server/routes/agent-accounts.ts#signInto'],
  },
];

/** `file#within`: the key the sweep compares on. */
export function launchSiteKey(s: { file: string; within: string }): string {
  return `${s.file}#${s.within}`;
}
