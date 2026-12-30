/**
 * The zero-feature-change boundary (plan gemini-esitlik C3, D17): outside the adapters
 * (`src/lib/agent-runtime/adapters/**`), the vendored tree and the tests, no file uses a tool id
 * literal AS A TOOL (a comparison, a union member, a switch case) or starts `claude` / `t3-run`
 * itself. Server, CLI and `dashboard/src` are all read.
 *
 * Every file that still does is a row of {@link ALLOWLIST} with its one-line reason, seeded from
 * the build base (d581a3b22). The list only shrinks: each wave removes its rows once, at the
 * wave's end, and a row whose file no longer offends is red.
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


/** file → why it may still name a tool (D17). Seeded from the build base; only ever shrinks. */
export const ALLOWLIST: Readonly<Record<string, string>> = {
  'src/lib/agents/watch-block.ts': "which permission modes of each engine can run `lab sync`: read to word the member's insight block, launches nothing",
  'src/lib/media/caption.ts': "union member of the judge's model argv, not a tool choice: a picture is described by Haiku through the recall judge's launcher",
  'src/lib/model-facts.ts': "each vendor's model families and their sourced strengths (plan model-bilgisi): facts per tool, not a tool choice inside a feature",
  'src/lib/model-pick.ts': 'the one model picker reads the facts per tool column (plan model-bilgisi D3)',
  'src/lib/super/model-route.ts': 'the delegate route settles a child\'s tool and model from the Model table (plan model-bilgisi C4)',
  'src/lib/super/tool-headroom.ts': "each tool's own accounts and usage readings (plan model-bilgisi D5): which accounts have room, per tool",
  'src/lib/model-catalog.ts': "per-account model lists of each vendor's own CLI (Settings > Models): which CLI to ask, not a tool choice inside a feature",
  'src/server/routes/agent-spawn-shared.ts': "effort words per vendor model list (`asCatalogTool`): which vendor's list to read, not a tool choice inside a feature",
  'dashboard/src/components/apps/InstallSheet.tsx': "install platform ids: which tool to install, not a tool choice inside a feature (`SettingsWay` 'claude' | 'self' = who sets up an app's install)",
  'dashboard/src/components/handsfree/macContract.ts': 'personal assistant (hands-free voice), out of scope',
  'dashboard/src/components/handsfree/rosterRehydrate.ts': 'personal assistant (hands-free voice), out of scope',
  'dashboard/src/components/settings/McpServers.tsx': "install platform ids: each installed CLI's own MCP config (Claude accounts, Codex config) per install, not a tool choice inside a feature",
  'dashboard/src/components/settings/SystemDependencies.tsx': 'install platform ids: which tool to install, update and check on this Mac (system dependencies), not a tool choice inside a feature',
  'dashboard/src/components/settings/ToolAccounts.tsx': "auth: each vendor's own sign-in panel (Google profile sign-in, ChatGPT login and `~/.codex`), not a tool choice inside a feature",
  'dashboard/src/components/sleepy/chat/chatEntities.ts': "not a tool choice: it recognises Claude's own `claude -p` executable in a transcript's shell command (a headless Claude run shown as an agent)",
  'dashboard/src/hooks/useOnboarding.ts': 'onboarding: setup checks and fixes per installed tool (D17)',
  'dashboard/src/lib/optionalTools.ts': "install platform ids: which tool to install, update and sign in (FixId `<tool>-install`, `codex-update`), and each vendor's account words, not a tool choice inside a feature",
  'dashboard/src/lib/setupStatus.ts': 'onboarding: setup checks and fixes per installed tool (D17)',
  'dashboard/src/pages/knowledge/PageProps.tsx': "not a tool choice: 'claude' is the edit-author label for any non-owner write (`data-by` hook in KnowledgePage.css)",
  'dashboard/src/pages/knowledge/knowledgeModel.ts': "not a tool choice: 'claude' is the edit-author label for any non-owner write (`editedBy`, pinned by knowledge-search.test.ts)",
  'dashboard/src/pages/onboarding/Onboarding.tsx': 'onboarding: setup checks and fixes per installed tool (D17)',
  'src/cli/commands/builder-sessions.ts': 'Claude launch site held by CLAUDE_LAUNCH_SITES (D8)',
  'src/cli/commands/memory.ts': "`memory recall --judge`: whether the chat's judge is Haiku or the tool's own (recall-tool-judge.ts)",
  'src/cli/commands/hook.ts': "the hook's own wire formats (`hook … --format codex|antigravity`, `hookTool()`) and the recall judge's tool (tool-less judge); the hook must stay light, so it cannot load the registry",
  'src/cli/hooks/pre-tool-use.ts': "the PreToolUse gate moved out of hook.ts unchanged (its own bundle, dist/gate.js): the hook's wire formats (`--format codex|antigravity`, `hookTool()`); it must stay light, so it cannot load the registry",
  'src/cli/commands/install-tool.ts': 'install platform ids: which tool to install, not a tool choice inside a feature',
  'src/cli/commands/sleep-eval.ts': 'tool-less eval: sleep eval candidate extraction stays on Claude (C7 out of scope)',
  'src/cli/commands/sleep.ts': 'tool-less judge: the recall "needed when" writer runs only in a Claude session (C7 out of scope)',
  'src/cli/commands/snapshot.ts': "hook wire format: the Codex hook's own sub-agent briefing cap (`hookTool()`), on the light hook path that never loads the registry",
  'src/cli/commands/t3-chat.ts': 'the `t3-run`/`t3-chat` command itself: the bridge entry the Gemini and Codex adapters drive (D1)',
  'src/cli/interactive.ts': 'install platform ids: the setup menu pre-checks the Claude platform, not a tool choice inside a feature',
  'src/cli/command-names.ts': 'the same command names as plain words for the prompt hook, not a spawn',
  'src/cli/lazy-program.ts': 'registers the `t3-run` command name in the CLI table, not a spawn',
  'src/cli/onboarding-tty.ts': 'onboarding: hands off to Claude after setup (out-of-scope launch site, C7)',
  'src/lib/account-switch.ts': 'light module: the registry loads every launch site (would load ~470 modules into hooks, the test setup and hot reads)',
  'src/lib/agent-pick.ts': "stored pick ids (D2: the stored id 'antigravity' stays); its gap states are read from the registry",
  'src/lib/automations/runner.ts': 'Claude launch site held by CLAUDE_LAUNCH_SITES (D8)',
  'src/lib/automations/verdict.ts': 'Claude launch site held by CLAUDE_LAUNCH_SITES (D8), plus `spawnCodexResume`, an out-of-scope `not-claude` entry kept until its CLAUDE_LAUNCH_SITES row is retired',
  'src/lib/claude-auth.ts': 'auth: `claude auth status` probe (out-of-scope launch site, C7)',
  'src/lib/claude-launch.ts': 'the Claude launcher itself, behind every CLAUDE_LAUNCH_SITES entry (D8)',
  'src/lib/claude-update.ts': 'update: `claude update` and `claude --version` (out-of-scope launch site, C7)',
  'src/lib/claude-usage-probe.ts': 'probe: the Claude /usage probe (C7 out of scope)',
  'src/lib/cross-tool-ask.ts': 'Claude launch site held by CLAUDE_LAUNCH_SITES (D8)',
  'src/lib/eco-plus.ts': 'light module: the registry loads every launch site (would load ~470 modules into hooks, the test setup and hot reads)',
  'src/lib/first-read.ts': "onboarding: reads the `claude` and `claude-auth` setup checks by their check ids (the server's copy of the window's canStartClaude, D17)",
  'src/lib/mcp-live.ts': 'probe: the Claude MCP check child (C7 out of scope)',
  'src/lib/onboarding/checks.ts': 'onboarding: setup checks and fixes per installed tool (D17)',
  'src/lib/onboarding/fixes.ts': 'onboarding: setup checks and fixes per installed tool (D17)',
  'src/lib/onboarding/runner.ts': 'onboarding: setup checks and fixes per installed tool (D17)',
  'src/lib/orphan-processes.ts': 'probe: recognises a running `claude` process by its binary name (a Claude process probe, D17)',
  'src/lib/owner-words.ts': 'light module: the registry loads every launch site (would load ~470 modules into hooks, the test setup and hot reads)',
  'src/lib/peer-delivery.ts': 'out-of-scope surface: peer stays on Claude for Gemini (peer `no`); its Codex branch is the relocated Codex path (D7)',
  'src/lib/recall-judge.ts': 'tool-less judge: the recall judge stays on Claude (C7 out of scope)',
  'src/lib/recall-tool-judge.ts': "the recall judge's one row per tool (owner 3teoz4): the prompt hook uses it, so it stays light and cannot load the registry",
  'src/lib/memory-v1/recall-judge.ts': "memory V1's frozen copy of src/lib/recall-judge.ts (behind the one-way memory V2 switch, c20211334): the same tool-less judge on Claude",
  'src/lib/memory-v1/sleep.ts': "memory V1's frozen copy of src/cli/commands/sleep.ts (behind the one-way memory V2 switch, c20211334): the same Claude-only \"needed when\" writer",
  'src/lib/recall-query-extractor.ts': 'tool-less judge: the recall query extractor stays on Claude (C7 out of scope)',
  'src/lib/session-id.ts': 'light module: the registry loads every launch site (would load ~470 modules into hooks, the test setup and hot reads)',
  'src/lib/sleep-eval/runner.ts': 'tool-less eval: sleep eval rounds stay on Claude (C7 out of scope)',
  'src/lib/super/capacity.ts': 'probe: counts running `claude` processes by name for `super state` (a Claude process probe, D17)',
  'src/lib/super/jobs.ts': 'light module: the registry loads every launch site (would load ~470 modules into hooks, the test setup and hot reads)',
  'src/lib/super/store.ts': 'light module: the registry loads every launch site (would load ~470 modules into hooks, the test setup and hot reads)',
  'src/lib/super/tools-block.ts': 'light module: the registry loads every launch site (would load ~470 modules into hooks, the test setup and hot reads)',
  'src/lib/t3-bridge/codex-history-route.ts': "the adapters' private library (D1)",
  'src/lib/t3-bridge/hook-timeouts.ts': "the adapters' private library (D1)",
  'src/lib/t3-bridge/eco.ts': "the adapters' private library (D1)",
  'src/lib/t3-bridge/headless-envelope.ts': "the adapters' private library (D1)",
  'src/lib/t3-bridge/main.ts': "the adapters' private library (D1)",
  'src/lib/t3-bridge/registry.ts': "the adapters' private library (D1)",
  'src/lib/t3-bridge/replace-session.ts': "the adapters' private library (D1)",
  'src/lib/t3-bridge/run.ts': "the adapters' private library (D1)",
  'src/lib/t3-bridge/session.ts': "the adapters' private library (D1)",
  'src/lib/t3-bridge/slash.ts': "the adapters' private library (D1)",
  'src/lib/t3-bridge/spawn.ts': "the adapters' private library (D1)",
  'src/lib/t3-bridge/stdio.ts': "the adapters' private library (D1)",
  'src/lib/t3-bridge/to-wire.ts': "the adapters' private library (D1)",
  'src/lib/tool-switch.ts': 'light module: the registry loads every launch site (would load ~470 modules into hooks, the test setup and hot reads)',
  'src/lib/tool-text.ts': 'light module: the registry loads every launch site (would load ~470 modules into hooks, the test setup and hot reads)',
  'src/lib/usage-ledger.ts': "usage ledger: each record's stored tool id picks its transcript-format parser (Claude JSONL or Codex rollout) and stays as written for old records (D2)",
  'src/lib/usage-report.ts': "usage report: groups ledger records by their stored tool id and names Claude's own accounts (D2, old records)",
  'src/lib/usage-super-effect.ts': 'usage: reads ledger records by their stored tool id (D2, old records)',
  'src/server/routes/agent-accounts.ts': "auth: an account's `claude auth login` (out-of-scope launch site, C7)",
  'src/server/routes/agent-chat.ts': 'Claude launch site held by CLAUDE_LAUNCH_SITES (D8)',
  'src/server/routes/agent-terminal.ts': 'out-of-scope launch site: the terminal tabs are a Claude terminal by nature (C7)',
  'src/server/routes/agent-tool-handoff.ts': 'light module: the registry loads every launch site (would load ~470 modules into hooks, the test setup and hot reads)',
  'src/server/routes/launcher.ts': 'stored settings (agent-ui.json, D2): `chatDefaultTool` and `superTool` keep the stored id `codex` (pinned by dashboard-tools-as-data.test.ts); `defaultAgent` is the agent kind',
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
    const stale = Object.keys(ALLOWLIST).filter((f) => !hits.has(f));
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
