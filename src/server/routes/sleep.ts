import { IncomingMessage, ServerResponse } from 'node:http';
import { dirname } from 'node:path';
import { readSleepState, writeSleepState } from '../../cli/commands/sleep.js';
import { withSleepStateLock } from '../../lib/sleep-state-lock.js';
import { effectiveDebt } from '../../lib/sleep-consolidation.js';
import type { SleepState, SleepThresholds } from '../../lib/sleep-consolidation.js';
import {
  readBrainLocal, writeBrainLocal, SLEEP_SPECIALISTS, resolveAutoSleep, autoSleepOffBlock, triggerNumber,
} from '../../lib/setup-config.js';
import { readInstalledSpecialistDefaults } from '../../lib/sleep-settings.js';
import {
  readAutoSleepSidecar,
  liveAutoSleepJob,
  currentSleepScore,
  sleepBands,
  type SleepScore,
} from '../../lib/auto-sleep.js';
import { cancelAutoSleep } from '../../lib/auto-sleep-runner.js';
import { parseJsonBody, sendJson, sendError } from '../middleware.js';
import { recordDashboardChange, buildFieldSummary } from '../change-tracker.js';
import type { FieldChange } from '../change-tracker.js';
import { isMemoryV2 } from '../../lib/memory-version.js';
import * as v1 from '../../lib/memory-v1/routes-sleep.js';

/** Allowed recall modes — mirrors RECALL_MODES in src/cli/commands/sleep.ts. */
const RECALL_MODES = ['haiku', 'raw', 'off'] as const;
type RecallMode = typeof RECALL_MODES[number];

/** The stored mode as the UI should show it: a mode this build no longer has (the old `hybrid`) reads as the default. */
function shownRecallMode(state: SleepState): Partial<Pick<SleepState, 'recall_mode'>> {
  const m: unknown = state.recall_mode;
  if (m === undefined) return {};
  return { recall_mode: typeof m === 'string' && (RECALL_MODES as readonly string[]).includes(m) ? m as RecallMode : 'haiku' };
}

/** The persisted state plus the sleep score (D8) the UI levels on. */
export interface SleepStatePayload extends SleepState {
  /** The sleep score (D8): what the header bar and the Sleep page show. Same value as `score`. */
  effective_debt: number;
  score: number;
  score_parts: SleepScore['parts'];
  /** The score that starts a sleep on this machine: the bar's maximum. */
  trigger: number;
  /** Background sleep on this machine. */
  auto_enabled: boolean;
  /** The session ledger alone (what `sleep done` resets), kept for the history views. */
  ledger_debt: number;
  /** Estimated debt for sessions still awaiting analysis (score === null). */
  provisional_debt: number;
  /** How many sessions that estimate covers. */
  pending_sessions: number;
  /** Display bands: 40%, 67% and 100% of the trigger (D20). */
  thresholds: SleepThresholds;
}

/**
 * Decorate the persisted state with the sleep score the auto-sleep decision uses, so the
 * dashboard and the terminal cannot disagree. `debt` stays the exact persisted ledger: it is
 * what PATCH writes and what `sleep done` resets.
 */
function withEffectiveDebt(state: SleepState, contextRoot: string): SleepStatePayload {
  const eff = effectiveDebt(state);
  const auto = resolveAutoSleep(readBrainLocal(dirname(contextRoot)));
  const score = currentSleepScore(contextRoot, state);
  return {
    ...state,
    ...shownRecallMode(state),
    effective_debt: score.score,
    score: score.score,
    score_parts: score.parts,
    trigger: auto.trigger,
    auto_enabled: auto.enabled,
    ledger_debt: eff.effective,
    provisional_debt: eff.provisional,
    pending_sessions: eff.pendingCount,
    thresholds: sleepBands(auto.trigger),
  };
}

/**
 * GET /api/sleep - Get sleep state
 */
export async function handleSleepGet(
  _req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  // Memory V1 (plan hafiza-v2-ayar): 8a99127b4's handler.
  if (!isMemoryV2(contextRoot)) return v1.handleSleepGet(_req, res, _params, contextRoot);
  const state = readSleepState(contextRoot);
  sendJson(res, 200, withEffectiveDebt(state, contextRoot));
}

/**
 * PATCH /api/sleep - Update sleep state (manual debt add, etc.)
 */
export async function handleSleepUpdate(
  req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  // Memory V1 (plan hafiza-v2-ayar): 8a99127b4's handler.
  if (!isMemoryV2(contextRoot)) return v1.handleSleepUpdate(req, res, _params, contextRoot);
  const body = await parseJsonBody(req);
  if (!body) {
    sendError(res, 400, 'invalid_body', 'Request body must be JSON.');
    return;
  }

  // Validate before touching state so a bad value never partially persists.
  if (body.recall_mode !== undefined && !RECALL_MODES.includes(body.recall_mode as RecallMode)) {
    sendError(res, 400, 'invalid_value', `recall_mode must be one of: ${RECALL_MODES.join(', ')}.`);
    return;
  }

  const fieldChanges: FieldChange[] = [];
  // The read-modify-write under the .sleep.json lock (a Stop hook may write in between).
  const { value: state } = withSleepStateLock(contextRoot, () => {
  const state = readSleepState(contextRoot);
  const oldDebt = state.debt;

  if (typeof body.debt === 'number' && body.debt !== oldDebt) {
    state.debt = body.debt;
    fieldChanges.push({ field: 'debt', from: oldDebt, to: body.debt });
  }

  if (body.recall_mode !== undefined) {
    const oldMode = state.recall_mode ?? 'haiku';
    if (body.recall_mode !== oldMode) {
      state.recall_mode = body.recall_mode as RecallMode;
      fieldChanges.push({ field: 'recall_mode', from: oldMode, to: body.recall_mode as RecallMode });
    }
  }

  writeSleepState(contextRoot, state);
  return state;
  });

  if (fieldChanges.length > 0) {
    recordDashboardChange(contextRoot, {
      entity: 'sleep',
      action: 'update',
      target: 'state/.sleep.json',
      field: fieldChanges.map(f => f.field).join(', '),
      fields: fieldChanges,
      summary: buildFieldSummary('sleep', 'state/.sleep.json', fieldChanges),
    });
  }

  const updatedState = readSleepState(contextRoot);
  sendJson(res, 200, withEffectiveDebt(updatedState, contextRoot));
}


// ─── Background auto-sleep (machine-local) ───────────────────────────────────

/**
 * GET /api/sleep/auto — this machine's background-sleep setting plus any job.
 * On by default (D8): no setting means on at the default trigger; an unreadable one reads as off.
 */
export async function handleSleepAutoGet(
  _req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  // Memory V1 (plan hafiza-v2-ayar): 8a99127b4's handler.
  if (!isMemoryV2(contextRoot)) return v1.handleSleepAutoGet(_req, res, _params, contextRoot);
  const projectRoot = dirname(contextRoot);
  const local = readBrainLocal(projectRoot);
  const auto = resolveAutoSleep(local);
  sendJson(res, 200, {
    enabled: auto.enabled,
    trigger: auto.trigger,
    unreadable: !!local?.autoSleep?.unreadable,
    consentStale: false,
    job: readAutoSleepSidecar(contextRoot),
    jobLive: !!liveAutoSleepJob(contextRoot),
  });
}

/** PUT /api/sleep/auto — turn it on or off, or change the trigger score. */
export async function handleSleepAutoPut(
  req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  // Memory V1 (plan hafiza-v2-ayar): 8a99127b4's handler.
  if (!isMemoryV2(contextRoot)) return v1.handleSleepAutoPut(req, res, _params, contextRoot);
  const body = await parseJsonBody(req);
  if (!body) {
    sendError(res, 400, 'invalid_body', 'Request body must be JSON.');
    return;
  }
  if (typeof body.enabled !== 'boolean') {
    sendError(res, 400, 'invalid_value', 'enabled must be a boolean.');
    return;
  }
  const projectRoot = dirname(contextRoot);
  const local = readBrainLocal(projectRoot) ?? {};
  const current = resolveAutoSleep(local);
  const trigger = body.trigger === undefined ? current.trigger : triggerNumber(body.trigger);
  if (trigger === null) {
    sendError(res, 400, 'invalid_value', 'trigger must be a whole number from 1 to 1000.');
    return;
  }
  if (!body.enabled) {
    // Every off writer writes {enabled:false}: no block would read as on.
    writeBrainLocal(projectRoot, { ...local, autoSleep: { ...autoSleepOffBlock(local), trigger } });
    sendJson(res, 200, { enabled: false, trigger, consentStale: false });
    return;
  }
  writeBrainLocal(projectRoot, { ...local, autoSleep: { enabled: true, trigger } });
  sendJson(res, 200, { enabled: true, trigger, consentStale: false });
}

/**
 * POST /api/sleep/auto/cancel — stop a running background cycle.
 *
 * The dashboard shows the pid and start time on the button and asks once, which
 * is the human confirmation this subsystem requires before any process-group
 * kill (see `cancelAutoSleep`).
 */
export async function handleSleepAutoCancel(
  _req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  // Memory V1 (plan hafiza-v2-ayar): 8a99127b4's handler.
  if (!isMemoryV2(contextRoot)) return v1.handleSleepAutoCancel(_req, res, _params, contextRoot);
  const result = cancelAutoSleep(contextRoot);
  if (!result.found) {
    sendError(res, 404, 'not_found', 'No background sleep is running.');
    return;
  }
  if (!result.killed) {
    sendError(res, 409, 'refused', result.refusedReason ?? 'Could not stop the background sleep.');
    return;
  }
  sendJson(res, 200, { cancelled: true, pgid: result.pgid });
}


/**
 * GET /api/sleep/specialists — what the INSTALLED sleep coordinator currently declares.
 *
 * The Settings dropdowns offer "Package default" as the empty option, and a
 * default nobody can see is a setting nobody can reason about: a row reading
 * "Package default" tells you the brain is unconfigured, not what it will
 * actually run. This reports the real frontmatter values so the UI can say
 * "Package default (claude-opus-5)" — the same thing `dreamcontext sleep config`
 * prints in the terminal, from the same source.
 */
export async function handleSleepSpecialistsGet(
  _req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  // Memory V1 (plan hafiza-v2-ayar): 8a99127b4's handler.
  if (!isMemoryV2(contextRoot)) return v1.handleSleepSpecialistsGet(_req, res, _params, contextRoot);
  const projectRoot = dirname(contextRoot);
  const out: Record<string, { model: string | null; effort: string | null }> = {};
  for (const name of SLEEP_SPECIALISTS) {
    const installed = readInstalledSpecialistDefaults(projectRoot, name);
    out[name] = { model: installed.model ?? null, effort: installed.effort ?? null };
  }
  sendJson(res, 200, { defaults: out });
}
