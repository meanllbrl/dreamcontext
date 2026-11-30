/**
 * C1 row 18, the Claude adapter only: the argv a surface's `CLAUDE_LAUNCH_SITES` entry builds for
 * one spec, produced by that entry's own exported builder, unchanged (plan gemini-esitlik D18).
 * `core/surface-policy.ts` reads it with `policyOf`; no other adapter restates a surface's limits.
 *
 * The headless rows (C7 rows 1-10) and the short rows call their builders here. The chat rows
 * (11-19: chat, `super`, card chat, the Super child, the board agent's conversation form) run
 * `chatChildArgs(chatPermissionParts(spec))`, the very builders `startChatSession` uses. Those
 * live in the chat server (`server/routes/agent-chat.ts`), which registers them here when it loads
 * ({@link registerChatArgv}): the bridge bundle and the gate hook never load the server. A process
 * that has not loaded it gets a throw, which `policyForSpec` reads as `SHORT_READ_POLICY`.
 *
 * The prompt and session id are placeholders by default: `policyOf` consumes a flag's value, so a
 * prompt word never reads as a token. The manifest carries no model, so no Eco Plus lowering
 * (and no lowering record) is triggered by a derivation.
 */
import { levelPermissionArgs, type AgentStep } from '../../../agents/permission.js';
import { autoSleepClaudeArgs } from '../../../auto-sleep-runner.js';
import { boardScopeArgs, openBoardArgs, withOpenBoardDenies } from '../../../automations/board-scope.js';
import { buildApprovalQuestionArgs, buildClaudeArgs } from '../../../automations/runner.js';
import type { AgentAutonomy, AutomationManifest, SpawnModelOverride } from '../../../automations/types.js';
import { buildResumeArgs } from '../../../automations/verdict.js';
import { builderArgv } from '../../../builder-spawn.js';
import { askCommand } from '../../../cross-tool-ask.js';
import { quickEditArgs } from '../../../whiteboards/quick-edit.js';
import type { SurfaceSpec } from '../../contract.js';
import { assertNotAppChat } from '../../../apps/chat-store.js';
import type { ChatChildArgParts, ChatPermissionParts } from './chat-argv-parts.js';

export const SURFACE_PROMPT = 'PROMPT';
export const SURFACE_SESSION = '00000000-0000-4000-8000-000000000000';
export const SURFACE_FORK_FROM = '00000000-0000-4000-8000-000000000001';

/** The surfaces derived through the chat argv (C7 rows 11-19). */
export const CHAT_SURFACES: readonly string[] = ['chat', 'super', 'card-chat', 'super-child'];

/** The chat server's own argv builders (agent-chat.ts), registered when that module loads. */
export interface ChatArgvBuilders {
  chatChildArgs(p: ChatChildArgParts): string[];
  chatPermissionParts(spec: SurfaceSpec): ChatPermissionParts;
}

/**
 * The registered builders, held on a function declaration (hoisted), never a `let`: agent-chat.ts
 * may register while this module is still being evaluated (an import cycle through the runner),
 * and a `let` would then be in its temporal dead zone.
 */
function chatSlot(): { b: ChatArgvBuilders | null } {
  const f = chatSlot as unknown as { slot?: { b: ChatArgvBuilders | null } };
  f.slot ??= { b: null };
  return f.slot;
}

/** Called once by `server/routes/agent-chat.ts` at load (and by tests that load it). */
export function registerChatArgv(b: ChatArgvBuilders): void {
  chatSlot().b = b;
}

/** MCP flags that grant nothing under D18: the derivation never reads live store or browser state. */
export const CHAT_MCP_PLACEHOLDER: readonly string[] = ['--mcp-config', '/dev/null'];

/** C7 rows 11-19: the chat argv `startChatSession` builds for this spec, with placeholders for the parts that carry no permission. */
function chatArgv(spec: SurfaceSpec, session: string): string[] {
  const b = chatSlot().b;
  if (!b) throw new SurfaceArgvPending(spec.surface, 'the chat argv builders are not loaded in this process');
  let s = spec;
  // A scoped card (row 11) named by its board: its board's rules at `default` (card-chat.ts).
  if (spec.surface === 'card-chat' && !Array.isArray(spec.extra?.permissionArgs) && typeof spec.extra?.board === 'string') {
    const home = str(spec.extra?.home) ?? undefined;
    const scope = { board: need(spec, 'board'), self: need(spec, 'self') };
    const paths = { outputSelf: need(spec, 'outputSelf'), scratch: need(spec, 'scratch'), ...(home ? { userHome: home } : {}) };
    s = { ...spec, extra: { ...spec.extra, permissionArgs: boardScopeArgs(scope, paths, 'default'), scopedCard: true } };
  }
  return b.chatChildArgs({
    ...b.chatPermissionParts(s),
    briefingArg: [], agentsArg: [], idArg: ['--session-id', session], model: '', effort: '',
    mcpArgs: (s.extra?.scopedCard === true) ? [] : [...CHAT_MCP_PLACEHOLDER],
  });
}

/** A manifest with nothing that changes the permission argv: no model, no effort, no read tools. */
const MANIFEST = {
  slug: 'surface-policy', id: 'agt_surface_policy', title: 'Surface policy', mode: 'call', enabled: true,
  schedule: null, scheduleError: null, prompt: '', soul: '', model: null, effort: null, learning: false, pattern: '',
  timeoutMinutes: 30, catchupHours: 24, outputDir: null, shared: false, notify: { success: false, failure: false, sound: null },
  review: 'off', outputInstructions: '', flow: null, job: '', runKind: 'agent', bindings: [], legacyKey: false, path: '', body: '',
  readTools: [],
} as unknown as AutomationManifest;

export class SurfaceArgvPending extends Error {
  constructor(readonly surface: string, why: string) { super(`${surface}: ${why}`); }
}

const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

function need(spec: SurfaceSpec, key: string): string {
  const v = str(spec.extra?.[key]);
  if (!v) throw new SurfaceArgvPending(spec.surface, `the spec carries no ${key}`);
  return v;
}

/** The level's step argv, with `.env*` closed to Read when a home board does not limit (runner.ts `runOn`). */
function taskStepPermission(spec: SurfaceSpec): string[] {
  const level = (spec.level === 'free' ? 'free' : 'balanced') as AgentAutonomy;
  const step = (spec.step ?? 'work') as AgentStep;
  const args = levelPermissionArgs(level, step);
  return spec.extra?.homeBoard === true ? withOpenBoardDenies(args) : args;
}

/**
 * The Claude argv for `spec`, as its launch site builds it. Throws `SurfaceArgvPending` for a row
 * not derived here (the chat rows until W2, peer, ask-write, an unknown surface).
 */
export function claudeSurfaceArgv(spec: SurfaceSpec, o: { prompt?: string; sessionId?: string } = {}): string[] {
  const prompt = o.prompt ?? SURFACE_PROMPT;
  const session = o.sessionId ?? SURFACE_SESSION;
  const home = str(spec.extra?.home) ?? undefined;
  switch (spec.surface) {
    // Row 1: builder-sessions.ts#launchDetached → builderArgv.
    case 'builder': {
      const fork = str(spec.extra?.forkFrom);
      const mode = fork ? { kind: 'fork' as const, from: fork, sessionId: session } : { kind: 'new' as const, sessionId: session };
      return builderArgv(prompt, mode, { model: str(spec.extra?.model) ?? 'opus', effort: str(spec.extra?.effort) ?? 'medium' });
    }
    // Rows 2-5: runner.ts#runOn → buildClaudeArgs with the level's step argv and a pinned session id.
    case 'task-step': {
      const permission = taskStepPermission(spec);
      return spec.extra?.resume === true
        ? ['--resume', assertNotAppChat(session), ...buildClaudeArgs(MANIFEST, prompt, permission)]
        : [...buildClaudeArgs(MANIFEST, prompt, permission), '--session-id', session];
    }
    // Rows 6-7: runner.ts#runOn → buildClaudeArgs (a home board that does not limit adds `.env*` read denies).
    case 'agent':
    case 'automation':
      return buildClaudeArgs(MANIFEST, prompt, spec.extra?.homeBoard === true ? openBoardArgs() : null);
    // Row 8: verdict.ts#spawnOn → buildResumeArgs.
    case 'verdict':
      return buildResumeArgs(MANIFEST, session, prompt, spec.extra?.homeBoard === true ? openBoardArgs() : null);
    // Row 9: auto-sleep-runner.ts#runAutoSleep → autoSleepClaudeArgs.
    case 'sleep':
      return autoSleepClaudeArgs(prompt);
    // Row 10: runner.ts#runOn @ board agent, unattended → buildClaudeArgs(boardScopeArgs(…, 'dontAsk')).
    case 'board-agent': {
      // Row 11: the conversation form is the card chat's argv.
      if (spec.boardForm === 'conversation') return chatArgv({ ...spec, surface: 'card-chat' }, session);
      const scope = { board: need(spec, 'board'), self: need(spec, 'self') };
      const paths = { outputSelf: need(spec, 'outputSelf'), scratch: need(spec, 'scratch'), ...(home ? { userHome: home } : {}) };
      return buildClaudeArgs(MANIFEST, prompt, boardScopeArgs(scope, paths, 'dontAsk'));
    }
    // ─── Short rows: never derived (SHORT_READ_POLICY); listed so the argv is still inspectable. ───
    // runner.ts#runOn @ light → buildClaudeArgs with the light override (lightRunArgs).
    case 'light':
      return buildClaudeArgs(MANIFEST, prompt, null, { model: null, effort: null, light: true } as SpawnModelOverride);
    // runner.ts#runAutomationInner → buildApprovalQuestionArgs.
    case 'approval-question':
      return buildApprovalQuestionArgs(prompt);
    // quick-edit-jobs.ts#run → quickEditArgs.
    case 'board-quick': {
      const brain = str(spec.extra?.brain);
      return quickEditArgs('SYSTEM', prompt, undefined, { ...(brain ? { brain } : {}), ...(home ? { home } : {}) });
    }
    // cross-tool-ask.ts#askCommand: the launcher adds `--settings <file>` (it writes one); that
    // pair is the launcher's, not the builder's, so it is taken off again.
    case 'ask': {
      const cmd = askCommand({ tool: 'claude', prompt, cwd: spec.cwd }, prompt);
      if ('error' in cmd) throw new SurfaceArgvPending(spec.surface, cmd.error);
      const i = cmd.args.indexOf('--settings');
      return i >= 0 ? [...cmd.args.slice(0, i), ...cmd.args.slice(i + 2)] : [...cmd.args];
    }
    // Rows 11-19: agent-chat.ts#startChatSession → chatChildArgs(chatPermissionParts(spec)).
    case 'chat':
    case 'super':
    case 'super-child':
    case 'card-chat':
      return chatArgv(spec, session);
    default:
      throw new SurfaceArgvPending(spec.surface, 'no Claude argv is derived for this surface');
  }
}
