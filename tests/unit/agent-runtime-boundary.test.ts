/**
 * The zero-feature-change boundary (plan gemini-esitlik C3, D17): outside the adapters
 * (`src/lib/agent-runtime/adapters/**`), the vendored tree and the tests, no file uses a tool id
 * literal AS A TOOL (a comparison, a union member, a switch case) or starts `claude` / `t3-run`
 * itself. Server, CLI and `dashboard/src` are all read.
 *
 * Every file that still does is a row of {@link ALLOWLIST} with its one-line reason, seeded from
 * the build base (d581a3b22). The list only shrinks: each wave removes its rows once, at the
 * wave's end, and a row whose file no longer offends is red (except the rows W1's other lanes are
 * editing right now, {@link W1_TOUCHED}, which the lead prunes at the wave's end).
 *
 * The scan reads code with its comments stripped, so prose naming a tool is never a hit.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..', '..');

const TOOL = '(?:claude|codex|antigravity|gemini)';
const Q = '[\'"`]';
/** What "uses a tool id as a tool" looks like in code. */
export const BOUNDARY_PATTERNS: ReadonlyArray<readonly [string, RegExp]> = [
  ['comparison', new RegExp(`[=!]==?\\s*${Q}${TOOL}${Q}|${Q}${TOOL}${Q}\\s*[=!]==?`)],
  ['switch case', new RegExp(`\\bcase\\s+${Q}${TOOL}${Q}\\s*:`)],
  ['union member', new RegExp(`\\|\\s*${Q}${TOOL}${Q}|${Q}${TOOL}${Q}\\s*\\|(?!\\|)`)],
  ['spawn argv', new RegExp(`\\b(?:spawn|spawnSync|execFile|execFileSync|fork)\\(\\s*${Q}claude${Q}`)],
  ['t3-run spawn', new RegExp(`${Q}t3-run${Q}`)],
  ['claude launcher', /\b(?:claudeCommand|claudeShellLine|executeClaudeDetached)\(/],
];

/** Code without its comments: block comments, then line comments not inside a URL or a string's `//`. */
export function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\\w])\/\/.*$/gm, '$1');
}

/** The patterns a source hits, by name. */
export function boundaryHits(src: string): string[] {
  const code = stripComments(src);
  return BOUNDARY_PATTERNS.filter(([, re]) => re.test(code)).map(([n]) => n);
}

function walk(dir: string, out: string[]): string[] {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    const st = statSync(p);
    if (st.isDirectory()) { if (n !== 'node_modules') walk(p, out); }
    else if (/\.(?:ts|tsx|mts|mjs|js)$/.test(n) && !/\.d\.ts$/.test(n) && !/\.test\./.test(n)) out.push(p);
  }
  return out;
}

/** Every file the boundary judges, repo-relative with `/`. */
function judgedFiles(): string[] {
  return [...walk(join(ROOT, 'src'), []), ...walk(join(ROOT, 'dashboard', 'src'), [])]
    .map((p) => relative(ROOT, p).split('\\').join('/'))
    .filter((f) => !f.startsWith('src/vendor/') && !f.startsWith('src/lib/agent-runtime/adapters/'));
}

/** Files W1's Lanes B and C are editing in this wave: a row of theirs going stale is the lead's to prune. */
const W1_TOUCHED = new Set([
  'src/lib/tool-text.ts',
  'src/lib/t3-bridge/to-wire.ts',
  'src/lib/t3-bridge/run.ts',
  'src/lib/t3-bridge/stdio.ts',
  'src/lib/t3-bridge/headless-envelope.ts',
  'src/cli/commands/t3-chat.ts',
]);

/** file → why it may still name a tool (D17). Seeded from the build base; only ever shrinks. */
export const ALLOWLIST: Readonly<Record<string, string>> = {
  'dashboard/src/components/agents/AutomationDialog.tsx': 'in scope: W3 moves it (the dashboard reads tools as data from /api/agent-runtime/tools)',
  'dashboard/src/components/agents/identityFields.tsx': 'in scope: W3 moves it (the dashboard reads tools as data from /api/agent-runtime/tools)',
  'dashboard/src/components/aiteam/member/MemberProfile.tsx': 'in scope: W3 moves it (the dashboard reads tools as data from /api/agent-runtime/tools)',
  'dashboard/src/components/aiteam/member/ProfileBody.tsx': 'in scope: W3 moves it (the dashboard reads tools as data from /api/agent-runtime/tools)',
  'dashboard/src/components/apps/InstallSheet.tsx': 'in scope: W3 moves it (the dashboard reads tools as data from /api/agent-runtime/tools)',
  'dashboard/src/components/automations/AutomationDetailPanel.tsx': 'in scope: W3 moves it (the dashboard reads tools as data from /api/agent-runtime/tools)',
  'dashboard/src/components/handsfree/macContract.ts': 'personal assistant (hands-free voice), out of scope',
  'dashboard/src/components/handsfree/rosterRehydrate.ts': 'personal assistant (hands-free voice), out of scope',
  'dashboard/src/components/settings/McpServers.tsx': 'in scope: W3 moves it (the dashboard reads tools as data from /api/agent-runtime/tools)',
  'dashboard/src/components/settings/SystemDependencies.tsx': 'in scope: W3 moves it (the dashboard reads tools as data from /api/agent-runtime/tools)',
  'dashboard/src/components/settings/ToolAccounts.tsx': 'in scope: W3 moves it (the dashboard reads tools as data from /api/agent-runtime/tools)',
  'dashboard/src/components/settings/window/JobChip.tsx': 'in scope: W3 moves it (the dashboard reads tools as data from /api/agent-runtime/tools)',
  'dashboard/src/components/settings/window/ModelChip.tsx': 'in scope: W3 moves it (the dashboard reads tools as data from /api/agent-runtime/tools)',
  'dashboard/src/components/settings/window/ToolRules.tsx': 'in scope: W3 moves it (the dashboard reads tools as data from /api/agent-runtime/tools)',
  'dashboard/src/components/settings/window/pages/ModelsPage.tsx': 'in scope: W3 moves it (the dashboard reads tools as data from /api/agent-runtime/tools)',
  'dashboard/src/components/settings/window/sections.ts': 'in scope: W3 moves it (the dashboard reads tools as data from /api/agent-runtime/tools)',
  'dashboard/src/components/sleepy/AgentSurface.tsx': 'in scope: W3 moves it (the dashboard reads tools as data from /api/agent-runtime/tools)',
  'dashboard/src/components/sleepy/ChatHistoryPicker.tsx': 'in scope: W3 moves it (the dashboard reads tools as data from /api/agent-runtime/tools)',
  'dashboard/src/components/sleepy/ChatPane.tsx': 'in scope: W3 moves it (the dashboard reads tools as data from /api/agent-runtime/tools)',
  'dashboard/src/components/sleepy/ChatPaneHost.tsx': 'in scope: W3 moves it (the dashboard reads tools as data from /api/agent-runtime/tools)',
  'dashboard/src/components/sleepy/chat/AutomationApprovalCard.tsx': 'in scope: W3 moves it (the dashboard reads tools as data from /api/agent-runtime/tools)',
  'dashboard/src/components/sleepy/chat/Banners.tsx': 'in scope: W3 moves it (the dashboard reads tools as data from /api/agent-runtime/tools)',
  'dashboard/src/components/sleepy/chat/Composer.tsx': 'in scope: W3 moves it (the dashboard reads tools as data from /api/agent-runtime/tools)',
  'dashboard/src/components/sleepy/chat/ComposerRefLayer.tsx': 'in scope: W3 moves it (the dashboard reads tools as data from /api/agent-runtime/tools)',
  'dashboard/src/components/sleepy/chat/chatEntities.ts': 'in scope: W3 moves it (the dashboard reads tools as data from /api/agent-runtime/tools)',
  'dashboard/src/components/sleepy/chat/model-picker/ComposerModelPicker.tsx': 'in scope: W3 moves it (the dashboard reads tools as data from /api/agent-runtime/tools)',
  'dashboard/src/components/sleepy/chat/model-picker/ModelPicker.tsx': 'in scope: W3 moves it (the dashboard reads tools as data from /api/agent-runtime/tools)',
  'dashboard/src/components/sleepy/chat/model-picker/pickerModel.ts': 'in scope: W3 moves it (the dashboard reads tools as data from /api/agent-runtime/tools)',
  'dashboard/src/components/sleepy/super/AgentCard.tsx': 'in scope: W3 moves it (the dashboard reads tools as data from /api/agent-runtime/tools)',
  'dashboard/src/components/sleepy/super/MemberPanel.tsx': 'in scope: W3 moves it (the dashboard reads tools as data from /api/agent-runtime/tools)',
  'dashboard/src/components/sleepy/super/memberStageModel.ts': 'in scope: W3 moves it (the dashboard reads tools as data from /api/agent-runtime/tools)',
  'dashboard/src/components/sleepy/super/superHandover.ts': 'in scope: W3 moves it (the dashboard reads tools as data from /api/agent-runtime/tools)',
  'dashboard/src/components/stats/StatsSheets.tsx': 'in scope: W3 moves it (the dashboard reads tools as data from /api/agent-runtime/tools)',
  'dashboard/src/components/stats/statsTypes.ts': 'in scope: W3 moves it (the dashboard reads tools as data from /api/agent-runtime/tools)',
  'dashboard/src/components/tasks/detail/GiveToAgentMenu.tsx': 'in scope: W3 moves it (the dashboard reads tools as data from /api/agent-runtime/tools)',
  'dashboard/src/components/whiteboard/BoardChats.tsx': 'in scope: W3 moves it (the dashboard reads tools as data from /api/agent-runtime/tools)',
  'dashboard/src/components/whiteboard/boardChatsLogic.ts': 'in scope: W3 moves it (the dashboard reads tools as data from /api/agent-runtime/tools)',
  'dashboard/src/components/whiteboard/quickEditLogic.ts': 'in scope: W3 moves it (the dashboard reads tools as data from /api/agent-runtime/tools)',
  'dashboard/src/hooks/useAgentCapabilities.ts': 'in scope: W3 moves it (the dashboard reads tools as data from /api/agent-runtime/tools)',
  'dashboard/src/hooks/useAgents.ts': 'in scope: W3 moves it (the dashboard reads tools as data from /api/agent-runtime/tools)',
  'dashboard/src/hooks/useAutomations.ts': 'in scope: W3 moves it (the dashboard reads tools as data from /api/agent-runtime/tools)',
  'dashboard/src/hooks/useOnboarding.ts': 'onboarding: setup checks and fixes per installed tool (D17)',
  'dashboard/src/lib/agentSettings.ts': 'in scope: W3 moves it (the dashboard reads tools as data from /api/agent-runtime/tools)',
  'dashboard/src/lib/chatToolBinding.ts': 'in scope: W3 moves it (the dashboard reads tools as data from /api/agent-runtime/tools)',
  'dashboard/src/lib/optionalTools.ts': 'in scope: W3 moves it (the dashboard reads tools as data from /api/agent-runtime/tools)',
  'dashboard/src/lib/setupStatus.ts': 'onboarding: setup checks and fixes per installed tool (D17)',
  'dashboard/src/lib/superTypes.ts': 'in scope: W3 moves it (the dashboard reads tools as data from /api/agent-runtime/tools)',
  'dashboard/src/lib/taskAgentJob.ts': 'in scope: W3 moves it (the dashboard reads tools as data from /api/agent-runtime/tools)',
  'dashboard/src/pages/knowledge/PageProps.tsx': 'in scope: W3 moves it (the dashboard reads tools as data from /api/agent-runtime/tools)',
  'dashboard/src/pages/knowledge/knowledgeModel.ts': 'in scope: W3 moves it (the dashboard reads tools as data from /api/agent-runtime/tools)',
  'dashboard/src/pages/onboarding/Onboarding.tsx': 'onboarding: setup checks and fixes per installed tool (D17)',
  'src/cli/commands/ask.ts': 'in scope: W2 moves it (a tool choice inside a feature)',
  'src/cli/commands/builder-sessions.ts': 'in scope: W2 moves it (a tool choice inside a feature)',
  'src/cli/commands/hook.ts': 'in scope: W2 moves it (a tool choice inside a feature)',
  'src/cli/commands/install-tool.ts': 'install platform ids: which tool to install, not a tool choice inside a feature',
  'src/cli/commands/peer.ts': 'in scope: W2 moves it (a tool choice inside a feature)',
  'src/cli/commands/sleep-eval.ts': 'tool-less eval: sleep eval candidate extraction stays on Claude (C7 out of scope)',
  'src/cli/commands/sleep.ts': 'in scope: W2 moves it (a tool choice inside a feature)',
  'src/cli/commands/snapshot.ts': 'in scope: W2 moves it (a tool choice inside a feature)',
  'src/cli/commands/t3-chat.ts': 'the `t3-run`/`t3-chat` command itself: the bridge entry the Gemini and Codex adapters drive (D1)',
  'src/cli/interactive.ts': 'in scope: W2 moves it (a tool choice inside a feature)',
  'src/cli/lazy-program.ts': 'registers the `t3-run` command name in the CLI table, not a spawn',
  'src/cli/onboarding-tty.ts': 'onboarding: hands off to Claude after setup (out-of-scope launch site, C7)',
  'src/lib/account-rules.ts': 'in scope: W2 moves it (a tool choice inside a feature)',
  'src/lib/account-switch.ts': 'in scope: W2 moves it (a tool choice inside a feature)',
  'src/lib/agent-filing-guard.ts': 'in scope: W2 moves it (a tool choice inside a feature)',
  'src/lib/agent-pick.ts': "stored pick ids (D2: the stored id 'antigravity' stays); its gap states are read from the registry",
  'src/lib/agents/task-assignment.ts': 'in scope: W2 moves it (a tool choice inside a feature)',
  'src/lib/agents/types.ts': 'in scope: W2 moves it (a tool choice inside a feature)',
  'src/lib/agents/work-trace.ts': 'in scope: W2 moves it (a tool choice inside a feature)',
  'src/lib/auto-sleep-runner.ts': 'in scope: W2 moves it (a tool choice inside a feature)',
  'src/lib/automations/approval-card.ts': 'in scope: W2 moves it (a tool choice inside a feature)',
  'src/lib/automations/codex-account.ts': 'in scope: W2 moves it (Codex account rules behind adapters/codex)',
  'src/lib/automations/runner.ts': 'in scope: W2 moves it (a tool choice inside a feature)',
  'src/lib/automations/store.ts': 'in scope: W2 moves it (a tool choice inside a feature)',
  'src/lib/automations/types.ts': 'in scope: W2 moves it (a tool choice inside a feature)',
  'src/lib/automations/verdict.ts': 'in scope: W2 moves it (a tool choice inside a feature)',
  'src/lib/claude-auth.ts': 'auth: `claude auth status` probe (out-of-scope launch site, C7)',
  'src/lib/claude-launch.ts': 'the Claude launcher itself (CLAUDE_LAUNCH_SITES); its in-scope callers move behind adapters/claude in W2',
  'src/lib/claude-update.ts': 'update: `claude update` and `claude --version` (out-of-scope launch site, C7)',
  'src/lib/claude-usage-probe.ts': 'probe: the Claude /usage probe (C7 out of scope)',
  'src/lib/cross-tool-ask.ts': 'in scope: W2 moves it (a tool choice inside a feature)',
  'src/lib/draw-intent.ts': 'in scope: W2 moves it (a tool choice inside a feature)',
  'src/lib/eco-plus.ts': 'in scope: W2 moves it (a tool choice inside a feature)',
  'src/lib/first-read.ts': 'in scope: W2 moves it (a tool choice inside a feature)',
  'src/lib/hook-tool.ts': 'in scope: W2 moves it (a tool choice inside a feature)',
  'src/lib/mcp-live.ts': 'probe: the Claude MCP check child (C7 out of scope)',
  'src/lib/model-facts.ts': 'in scope: W2 moves it (a tool choice inside a feature)',
  'src/lib/onboarding/checks.ts': 'onboarding: setup checks and fixes per installed tool (D17)',
  'src/lib/onboarding/fixes.ts': 'onboarding: setup checks and fixes per installed tool (D17)',
  'src/lib/onboarding/runner.ts': 'onboarding: setup checks and fixes per installed tool (D17)',
  'src/lib/orphan-processes.ts': 'in scope: W2 moves it (a tool choice inside a feature)',
  'src/lib/owner-words.ts': 'in scope: W2 moves it (a tool choice inside a feature)',
  'src/lib/peer-delivery.ts': 'peer stays on Claude for Gemini (C7 out of scope, peer `no`); its Codex branch is relocated in W2',
  'src/lib/recall-judge.ts': 'tool-less judge: the recall judge stays on Claude (C7 out of scope)',
  'src/lib/recall-query-extractor.ts': 'tool-less judge: the recall query extractor stays on Claude (C7 out of scope)',
  'src/lib/session-id.ts': 'in scope: W2 moves it (a tool choice inside a feature)',
  'src/lib/sleep-eval/runner.ts': 'tool-less eval: sleep eval rounds stay on Claude (C7 out of scope)',
  'src/lib/snapshot-budget.ts': 'in scope: W2 moves it (a tool choice inside a feature)',
  'src/lib/super/capacity.ts': 'in scope: W2 moves it (a tool choice inside a feature)',
  'src/lib/super/jobs.ts': 'in scope: W2 moves it (a tool choice inside a feature)',
  'src/lib/super/member-crew.ts': 'in scope: W2 moves it (a tool choice inside a feature)',
  'src/lib/super/send-rotation.ts': 'in scope: W2 moves it (a tool choice inside a feature)',
  'src/lib/super/store.ts': 'in scope: W2 moves it (a tool choice inside a feature)',
  'src/lib/super/tools-block.ts': 'in scope: W2 moves it (a tool choice inside a feature)',
  'src/lib/super/types.ts': 'in scope: W2 moves it (a tool choice inside a feature)',
  'src/lib/t3-bridge/codex-history-route.ts': "the adapters' private library (D1): its tool branches move behind adapters/ in W2-W4",
  'src/lib/t3-bridge/eco.ts': "the adapters' private library (D1): its tool branches move behind adapters/ in W2-W4",
  'src/lib/t3-bridge/headless-envelope.ts': "the adapters' private library (D1): its tool branches move behind adapters/ in W2-W4",
  'src/lib/t3-bridge/main.ts': "the adapters' private library (D1): its tool branches move behind adapters/ in W2-W4",
  'src/lib/t3-bridge/registry.ts': "the adapters' private library (D1): its tool branches move behind adapters/ in W2-W4",
  'src/lib/t3-bridge/replace-session.ts': "the adapters' private library (D1): its tool branches move behind adapters/ in W2-W4",
  'src/lib/t3-bridge/run.ts': "the adapters' private library (D1): its tool branches move behind adapters/ in W2-W4",
  'src/lib/t3-bridge/session.ts': "the adapters' private library (D1): its tool branches move behind adapters/ in W2-W4",
  'src/lib/t3-bridge/slash.ts': "the adapters' private library (D1): its tool branches move behind adapters/ in W2-W4",
  'src/lib/t3-bridge/spawn.ts': "the adapters' private library (D1): its tool branches move behind adapters/ in W2-W4",
  'src/lib/t3-bridge/stdio.ts': "the adapters' private library (D1): its tool branches move behind adapters/ in W2-W4",
  'src/lib/t3-bridge/to-wire.ts': "the adapters' private library (D1): its tool branches move behind adapters/ in W2-W4",
  'src/lib/tool-switch.ts': 'in scope: W2 moves it (a tool choice inside a feature)',
  'src/lib/tool-text.ts': 'in scope: W2 moves it (a tool choice inside a feature)',
  'src/lib/usage-ledger.ts': 'in scope: W2 moves it (a tool choice inside a feature)',
  'src/lib/usage-report.ts': 'in scope: W2 moves it (a tool choice inside a feature)',
  'src/lib/usage-super-effect.ts': 'in scope: W2 moves it (a tool choice inside a feature)',
  'src/lib/whiteboards/quick-edit-jobs.ts': 'in scope: W2 moves it (board quick edit picks its tool here)',
  'src/lib/whiteboards/quick-edit-tools.ts': 'in scope: W2 moves it (a tool choice inside a feature)',
  'src/server/routes/agent-accounts.ts': "auth: an account's `claude auth login` (out-of-scope launch site, C7)",
  'src/server/routes/agent-chat.ts': 'in scope: W2 moves it (a tool choice inside a feature)',
  'src/server/routes/agent-sessions.ts': 'in scope: W2 moves it (a tool choice inside a feature)',
  'src/server/routes/agent-terminal.ts': 'out-of-scope launch site: the terminal tabs are a Claude terminal by nature (C7)',
  'src/server/routes/agent-tool-accounts.ts': 'in scope: W2 moves it (a tool choice inside a feature)',
  'src/server/routes/agent-tool-handoff.ts': 'in scope: W2 moves it (a tool choice inside a feature)',
  'src/server/routes/agent-work.ts': 'in scope: W2 moves it (a tool choice inside a feature)',
  'src/server/routes/agents.ts': 'in scope: W2 moves it (a tool choice inside a feature)',
  'src/server/routes/automations.ts': 'in scope: W2 moves it (a tool choice inside a feature)',
  'src/server/routes/launcher.ts': 'in scope: W2 moves it (a tool choice inside a feature)',
  'src/server/routes/super.ts': 'in scope: W2 moves it (a tool choice inside a feature)',
  'src/server/routes/whiteboards.ts': 'in scope: W2 moves it (a tool choice inside a feature)',
};

describe('agent-runtime boundary (C3)', () => {
  const files = judgedFiles();
  const hits = new Map<string, string[]>();
  for (const f of files) {
    const h = boundaryHits(readFileSync(join(ROOT, f), 'utf-8'));
    if (h.length) hits.set(f, h);
  }

  it('reads a real tree (a broken walker cannot pass by finding nothing)', () => {
    expect(files.length).toBeGreaterThan(200);
    expect(files.some((f) => f.startsWith('dashboard/src/'))).toBe(true);
    expect(files.some((f) => f.startsWith('src/vendor/'))).toBe(false);
  });

  it('every file that uses a tool id as a tool, or spawns claude or t3-run, is on the allowlist', () => {
    const offenders = [...hits.entries()].filter(([f]) => !(f in ALLOWLIST)).map(([f, h]) => `${f}: ${h.join(', ')}`);
    expect(offenders).toEqual([]);
  });

  it('the core of agent-runtime names no tool at all (registry.ts reaches the adapters by import path only)', () => {
    const core = files.filter((f) => f.startsWith('src/lib/agent-runtime/'));
    expect(core.filter((f) => hits.has(f))).toEqual([]);
    expect(Object.keys(ALLOWLIST).filter((f) => f.startsWith('src/lib/agent-runtime/'))).toEqual([]);
    for (const f of core) {
      const code = stripComments(readFileSync(join(ROOT, f), 'utf-8'));
      expect([f, /['"`](?:claude|codex|antigravity|gemini)['"`]/.test(code)]).toEqual([f, false]);
    }
  });

  it('every allowlist row carries a reason', () => {
    expect(Object.entries(ALLOWLIST).filter(([, why]) => why.trim().length < 10).map(([f]) => f)).toEqual([]);
  });

  it('keeps no row whose file is gone or no longer offends (the list only shrinks)', () => {
    const stale = Object.keys(ALLOWLIST).filter((f) => !W1_TOUCHED.has(f) && !hits.has(f));
    expect(stale).toEqual([]);
  });
});

describe('boundary patterns', () => {
  it('see a comparison, a union, a case, a spawn and a launcher call', () => {
    expect(boundaryHits(`if (tool === 'codex') {}`)).toEqual(['comparison']);
    expect(boundaryHits(`type T = 'claude' | 'other';`)).toEqual(['union member']);
    expect(boundaryHits(`switch (t) { case "gemini": break; }`)).toEqual(['switch case']);
    expect(boundaryHits(`spawn('claude', ['-p'])`)).toEqual(['spawn argv']);
    expect(boundaryHits(`const a = ['t3-run', '--surface'];`)).toEqual(['t3-run spawn']);
    expect(boundaryHits(`claudeCommand(argv, 'flag')`)).toEqual(['claude launcher']);
  });

  it('ignore comments, a path that holds a tool name, and a logical or', () => {
    expect(boundaryHits(`// tool === 'codex'\n/* 'claude' | x */ const x = 1;`)).toEqual([]);
    expect(boundaryHits(`import { a } from './adapters/claude/index.js';`)).toEqual([]);
    expect(boundaryHits(`const u = 'https://x.test//y'; const ok = a || b;`)).toEqual([]);
  });
});
