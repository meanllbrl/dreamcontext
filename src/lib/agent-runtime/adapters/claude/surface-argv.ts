/**
 * C1 row 18, the Claude adapter only: the argv a surface's `CLAUDE_LAUNCH_SITES` entry builds for
 * one spec, produced by that entry's own exported builder, unchanged (plan gemini-esitlik D18).
 * `core/surface-policy.ts` reads it with `policyOf`; no other adapter restates a surface's limits.
 *
 * W1 holds the headless rows (C7 rows 1-10) and the short rows. The chat rows (11-19: chat,
 * `super`, card chat, the Super child, the board agent's conversation form) come in W2 through
 * `chatChildArgs(chatPermissionParts(spec))`; until then they throw, and `policyForSpec` reads a
 * throw as `SHORT_READ_POLICY` (narrowest).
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

export const SURFACE_PROMPT = 'PROMPT';
export const SURFACE_SESSION = '00000000-0000-4000-8000-000000000000';
export const SURFACE_FORK_FROM = '00000000-0000-4000-8000-000000000001';

/** The surfaces W2 derives through the chat argv (C7 rows 11-19). */
export const CHAT_SURFACES: readonly string[] = ['chat', 'super', 'card-chat', 'super-child'];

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
        ? ['--resume', session, ...buildClaudeArgs(MANIFEST, prompt, permission)]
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
      if (spec.boardForm === 'conversation') throw new SurfaceArgvPending(spec.surface, 'the conversation form is the card chat argv (C7 row 11, W2)');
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
    default:
      if (CHAT_SURFACES.includes(spec.surface)) throw new SurfaceArgvPending(spec.surface, 'the chat rows (C7 11-19) are derived in W2 through chatChildArgs(chatPermissionParts(spec))');
      throw new SurfaceArgvPending(spec.surface, 'no Claude argv is derived for this surface');
  }
}
