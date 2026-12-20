import { ECO_PLUS_KEEP_ENV, resolveSpawnModel } from './eco-plus.js';
import { appendLowered, ecoPlusDefault } from './context-watch.js';
import { linkedWritableRoots } from './t3-bridge/roots.js';
import { getAdapter } from './agent-runtime/index.js';
import { effectiveSpecialist, readSetupConfig } from './setup-config.js';
import { isOpenRouterId } from './model-id.js';
import { cliAwarePath } from './automations/cli-path.js';
import { claudeAwarePath } from './claude-path.js';
import { noteSleepRunCost } from './usage-records.js';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { killPortable, recordedChildIsOurs } from './proc.js';
import { acquireFileLock, releaseFileLock } from './file-lock.js';
import { executeClaudeDetached, executeOnAdapter, sanitizeAutomationPrompt, surfaceRefusal } from './automations/runner.js';
import { notifyViaBundle } from './automations/notifier.js';
import { appLinkForContextRoot } from './app-link.js';
import { buildAutoSleepPrompt } from './sleep-prompt.js';
import {
  activeTaskSet,
  autoSleepSidecarPath,
  readAutoSleepSidecar,
  isPidAlive,
  AUTO_SLEEP_LOCK_REL,
  type AutoSleepSidecar,
  type AutoSleepStatus,
} from './auto-sleep.js';
import { SLEEP_LOCK_STALE_MS } from './sleep-consolidation.js';
import { join } from 'node:path';

/**
 * auto-sleep-runner — the dispatcher for a background consolidation.
 *
 * Everything about spawning is REUSED, not re-implemented: `executeClaudeDetached`
 * (process group, timeout → SIGTERM → SIGKILL, output collection) and
 * `sanitizeAutomationPrompt` come from the automations runner, which has already
 * paid for those edge cases once. What is new here is only what is specific to a
 * sleep: the lock, the sidecar, the hands-off list, and the idempotent close.
 */

/** A coordinator cycle can be slow. Well past that, and bounded — not unbounded. */
export const AUTO_SLEEP_TIMEOUT_MS = 40 * 60 * 1000;

/** Heartbeat cadence. Two purposes only: the dashboard job card, and gap detection. */
export const HEARTBEAT_MS = 60_000;

/**
 * A wall-clock gap larger than this between heartbeats means the machine slept.
 * On the next tick the dispatcher re-verifies it still owns the run rather than
 * blindly resuming writes into a brain something else may have taken over.
 */
export const SUSPEND_GAP_MS = 5 * 60_000;

/**
 * The tool budget. File tools, Bash (the CLI) and Agent (the fan-out) are what
 * the flow needs; web and MCP are not. An unsupervised `bypassPermissions` run
 * gets no wider reach than the job requires — and unlike a read-only ask, this one
 * keeps the Agent tool, because the fan-out IS the flow.
 */
export const AUTO_SLEEP_DISALLOWED_TOOLS = 'WebFetch,WebSearch,mcp__*';

export function autoSleepLockPath(contextRoot: string): string {
  return join(contextRoot, AUTO_SLEEP_LOCK_REL);
}

export function writeAutoSleepSidecar(contextRoot: string, sidecar: AutoSleepSidecar): void {
  const path = autoSleepSidecarPath(contextRoot);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(sidecar, null, 2) + '\n', 'utf-8');
}

export function patchAutoSleepSidecar(
  contextRoot: string,
  patch: Partial<AutoSleepSidecar>,
): AutoSleepSidecar | null {
  const current = readAutoSleepSidecar(contextRoot);
  if (!current) return null;
  const next = { ...current, ...patch };
  writeAutoSleepSidecar(contextRoot, next);
  return next;
}

/** The `.sleep.json` epoch, read directly (no CLI import — this runs detached). */
function readEpoch(contextRoot: string): string | null {
  const path = join(contextRoot, 'state', '.sleep.json');
  if (!existsSync(path)) return null;
  try {
    const state = JSON.parse(readFileSync(path, 'utf-8')) as { sleep_started_at?: unknown };
    return typeof state.sleep_started_at === 'string' ? state.sleep_started_at : null;
  } catch {
    return null;
  }
}

export interface RunAutoSleepOptions {
  /** A registered tool id or stored id (`gemini`, `antigravity`, `codex`) runs the cycle there
   *  through its adapter (`sleep auto-run --tool <tool>`), the tool the chat that triggered it ran
   *  on. Absent, or Claude = Claude's own launch site, unchanged. */
  tool?: string;
  /** Injected in tests so nothing actually spawns. */
  execImpl?: typeof executeClaudeDetached;
  /** `link` is the `dreamcontext://` link to this project's Sleep page, or null when the
   *  project is not a registered vault. */
  notifyImpl?: (title: string, body: string, link?: string | null) => void;
  /** Home for the vault lookup behind that link. Tests inject a temp dir. */
  home?: string;
  now?: () => Date;
  /** Injected so a test can drive gap detection without waiting a real minute. */
  heartbeatMs?: number;
}

export interface RunAutoSleepResult {
  started: boolean;
  status: AutoSleepStatus | 'refused';
  detail: string;
  sessionId?: string | null;
}

/**
 * Run one background consolidation to completion.
 *
 * Called by `dreamcontext sleep auto-run`, which the Stop hook spawns detached —
 * so THIS function is already off the user's turn and may take 40 minutes.
 */
/** The Sleep line's model when it is an OpenRouter id (V2 brains: the coordinator's), else null. */
export function sleepOpenRouterModel(projectRoot: string): string | null {
  const model = effectiveSpecialist(readSetupConfig(projectRoot)?.sleep, 'sleep-coordinator')?.model;
  return model && isOpenRouterId(model) ? model : null;
}

/** The Claude argv of a background sleep (kind flag, claude-launch-sites.ts). */
export function autoSleepClaudeArgs(prompt: string): string[] {
  return [
    '-p', prompt,
    '--permission-mode', 'bypassPermissions',
    '--output-format', 'json',
    '--disallowedTools', AUTO_SLEEP_DISALLOWED_TOOLS,
    ...autoSleepModelArgs(),
  ];
}

export async function runAutoSleep(
  contextRoot: string,
  opts: RunAutoSleepOptions = {},
): Promise<RunAutoSleepResult> {
  const exec = opts.execImpl ?? executeClaudeDetached;
  const now = opts.now ?? (() => new Date());
  // Every sleep banner lands on the Sleep page, where the cycle's outcome is shown.
  const sleepLink = appLinkForContextRoot(contextRoot, { kind: 'page', page: 'sleep' }, opts.home);
  const post = opts.notifyImpl
    ?? ((title: string, body: string, link?: string | null) => { notifyViaBundle(title, body, opts.home, { link }); });
  const notify = (title: string, body: string): void => post(title, body, sleepLink);
  const projectRoot = dirname(contextRoot);

  // ONE background cycle per brain. The lock outlives the timeout window so a
  // crashed dispatcher cannot be raced instantly, and pid-liveness means a slow
  // but ALIVE run is never reclaimed out from under itself.
  const lockPath = autoSleepLockPath(contextRoot);
  if (!acquireFileLock(lockPath, Date.now(), SLEEP_LOCK_STALE_MS + AUTO_SLEEP_TIMEOUT_MS, { verifyPidLiveness: true })) {
    return { started: false, status: 'refused', detail: 'Another background sleep holds the lock.' };
  }

  let heartbeat: NodeJS.Timeout | undefined;
  try {
    // The hands-off list is captured NOW, at dispatch — the set of tasks the
    // user is holding as the cycle begins.
    const handsOff = activeTaskSet(contextRoot, Date.now());
    // The tool's adapter. Claude (the adapter with its own argv) keeps its launch site below; any
    // other registered tool runs the cycle through `runHeadless` (plan gemini-esitlik D12, C7 row 9).
    // A Sleep line on an OpenRouter model runs the cycle on Codex with that model (plan
    // openrouter-modeller): the key, the price and the refusal when it is not connected are the
    // bridge's, as for a chat.
    const orModel = opts.tool ? null : sleepOpenRouterModel(projectRoot);
    const tool = opts.tool ?? (orModel ? 'codex' : undefined);
    const adapter = tool ? getAdapter(tool) : null;
    if (tool && !adapter) {
      return { started: false, status: 'refused', detail: `${tool} is not a registered tool.` };
    }
    const onAdapter = adapter && !adapter.surfaceArgv ? adapter : null;
    const refusal = onAdapter ? surfaceRefusal(onAdapter.id, 'sleep') : '';
    if (refusal) return { started: false, status: 'refused', detail: `${onAdapter!.label}: ${refusal}` };
    // Our text, in the words of the tool that reads it: its own sub-agent tool, never Claude's.
    const prompt = sanitizeAutomationPrompt(onAdapter ? onAdapter.text(buildAutoSleepPrompt(handsOff)) : buildAutoSleepPrompt(handsOff));

    const startedAt = now();
    const epochAtSpawn = readEpoch(contextRoot);
    // DREAMCONTEXT_AUTO_SLEEP is the guard that stops this session's own
    // Stop hooks chaining a second background sleep, AND switches the
    // task-filing bar on for everything it runs.
    // A sleep is its project's own work, never part of the session that fired it: an
    // escalated session's kept-heavy marker (eco-plus.ts) does not reach it.
    const sleepEnv = { DREAMCONTEXT_AUTO_SLEEP: '1', [ECO_PLUS_KEEP_ENV]: undefined };

    /**
     * The sidecar and its heartbeat. `track` is read at every tick: an adapter run's process
     * arrives after the sidecar is written, and its pid and kill replace the placeholders then.
     * `kill` stops the cycle when ownership is lost across a machine suspend.
     */
    const startTracking = (track: { pid: number; kill: (() => void) | null }, pgid: number, at: Date): void => {
      writeAutoSleepSidecar(contextRoot, {
        pid: track.pid,
        pgid,
        runnerPid: process.pid,
        startedAt: at.toISOString(),
        status: 'running',
        epoch: epochAtSpawn,
        heartbeatAt: at.toISOString(),
      });
      let lastTick = Date.now();
      // The epoch is stamped by the CYCLE (its own `sleep start`), seconds
      // AFTER we spawn — so `epochAtSpawn` is null for every cycle that was
      // not already in progress. Learn it on the first tick that sees one,
      // and from then on that is the epoch this run owns.
      let ownedEpoch: string | null = epochAtSpawn;
      heartbeat = setInterval(() => {
        const tick = Date.now();
        const gap = tick - lastTick;
        lastTick = tick;
        if (ownedEpoch === null) {
          const seen = readEpoch(contextRoot);
          if (seen) {
            ownedEpoch = seen;
            patchAutoSleepSidecar(contextRoot, { epoch: seen });
          }
        }
        // GAP DETECTION — the machine slept. Re-verify ownership instead of
        // resuming writes into a brain something else may now own.
        if (gap > SUSPEND_GAP_MS) {
          // Ownership = the sidecar still names OUR pid, and the epoch is
          // still the one we spawned against. Either changing means another
          // process took the brain over while this machine was suspended.
          const mine = readAutoSleepSidecar(contextRoot);
          const stillOurs = mine?.pid === track.pid && readEpoch(contextRoot) === ownedEpoch;
          if (!stillOurs) {
            patchAutoSleepSidecar(contextRoot, { status: 'aborted', finishedAt: new Date(tick).toISOString(), error: 'ownership lost across a machine suspend' });
            if (track.kill) { try { track.kill(); } catch { /* already gone */ } }
            return;
          }
        }
        patchAutoSleepSidecar(contextRoot, { heartbeatAt: new Date(tick).toISOString() });
      }, opts.heartbeatMs ?? HEARTBEAT_MS);
      heartbeat.unref?.();
    };

    const execution = onAdapter
      ? await (async () => {
        // Another tool: one turn, its own sub-agents, and the brain's MCP verbs as the write path
        // outside the project. Its policy is C7 row 9's, from core: web and MCP denied, and no MCP
        // server offered (the bridge offers servers only on a policy with `mcp: true`).
        // P1: the sidecar is written first (the dispatcher, no group yet, so a cancel before the
        // process exists refuses), then names the adapter's own process group the moment it exists:
        // `sleep cancel` and the heartbeat's ownership check stop the cycle itself, and the
        // timeout stops it for real (`executeOnAdapter`).
        const track: { pid: number; kill: (() => void) | null } = { pid: process.pid, kill: null };
        startTracking(track, 0, now());
        return executeOnAdapter(onAdapter.id, {
          spec: { surface: 'sleep', cwd: projectRoot, projectRoot, addDirs: linkedWritableRoots(projectRoot) },
          prompt,
          cwd: projectRoot,
          ...(orModel ? { model: orModel } : {}),
          env: { ...process.env, PATH: cliAwarePath(claudeAwarePath()), ...sleepEnv },
        }, {
          timeoutMs: AUTO_SLEEP_TIMEOUT_MS, now,
          onChild: (c, stop) => {
            track.pid = c.pid;
            track.kill = () => { stop('ownership lost across a machine suspend'); };
            patchAutoSleepSidecar(contextRoot, { pid: c.pid, pgid: c.pgid ?? 0 });
          },
        });
      })()
      : await (() => {
        // Eco Plus's record is written by the run that is lowered, never by the argv builder:
        // deriving the sleep surface's policy builds this argv too, and must leave no record.
        const lowered = autoSleepModelArgs();
        if (lowered.length) appendLowered({ site: 'auto-sleep', from: '', to: lowered[1]! });
        return exec(autoSleepClaudeArgs(prompt), {
          guard: 'flag',
          cwd: projectRoot,
          timeoutMs: AUTO_SLEEP_TIMEOUT_MS,
          env: sleepEnv,
          // Written SYNCHRONOUSLY at spawn: a sidecar written after an await can
          // be missed by a dispatcher that dies in between, leaving an orphaned
          // process group with no record — the one failure with no recovery.
          onSpawned: (child, at) => {
            const pid = child.pid as number;
            startTracking({ pid, kill: () => { killPortable(-pid, 'SIGKILL'); } }, pid /* detached ⇒ the child leads its own group */, at);
          },
        });
      })();

    if (heartbeat) clearInterval(heartbeat);

    if (!execution.spawned) {
      patchAutoSleepSidecar(contextRoot, { status: 'failed', finishedAt: now().toISOString(), error: 'claude failed to spawn' });
      notify('Auto sleep failed', 'The background consolidation could not start (claude did not spawn).');
      return { started: false, status: 'failed', detail: 'claude did not spawn' };
    }

    // A cancel that landed while we were waiting wins — do not overwrite it with
    // the exit status of the process the human just killed.
    const current = readAutoSleepSidecar(contextRoot);
    if (current?.status === 'cancelled' || current?.status === 'aborted') {
      return { started: true, status: current.status, detail: `Run ended as ${current.status}.` };
    }

    if (execution.timedOut) {
      patchAutoSleepSidecar(contextRoot, { status: 'timeout', finishedAt: now().toISOString(), error: execution.stderrTail || null });
      notify('Auto sleep timed out', `The background consolidation ran past ${Math.round(AUTO_SLEEP_TIMEOUT_MS / 60000)} minutes and was stopped.`);
      return { started: true, status: 'timeout', detail: 'timed out' };
    }

    const result = execution.result;
    const failed = !result || result.isError || execution.exitCode !== 0;
    if (failed) {
      const tail = execution.stderrTail?.trim().slice(-400) || result?.result?.slice(0, 400) || 'no output';
      patchAutoSleepSidecar(contextRoot, { status: 'failed', finishedAt: now().toISOString(), error: tail, sessionId: result?.sessionId ?? null });
      notify('Auto sleep failed', `The background consolidation did not finish cleanly: ${tail.slice(0, 160)}`);
      return { started: true, status: 'failed', detail: tail, sessionId: result?.sessionId ?? null };
    }

    noteSleepRunCost(contextRoot, result.sessionId, result.costUsd);
    const summary = (result.result ?? '').trim();
    patchAutoSleepSidecar(contextRoot, {
      status: 'ok',
      finishedAt: now().toISOString(),
      summary: summary.slice(0, 2000),
      sessionId: result.sessionId,
    });
    // Key on the epoch this run OWNED (learned above), falling back to the
    // sidecar's own startedAt — unique per dispatch and always present, so a
    // short cycle that finished before the first heartbeat still gets its line.
    const closing = readAutoSleepSidecar(contextRoot);
    recordAutoSleepChangelog(contextRoot, closing?.epoch ?? closing?.startedAt ?? null, summary);
    notify('Sleep complete', summary.slice(0, 300) || 'The brain consolidated in the background.');
    return { started: true, status: 'ok', detail: summary, sessionId: result.sessionId };
  } finally {
    if (heartbeat) clearInterval(heartbeat);
    releaseFileLock(lockPath);
  }
}

/**
 * Cancel a running background cycle — HUMAN-INVOKED only.
 *
 * Mirrors `killRunGroup`'s stance rather than adding a second one: refuse an
 * implausible pgid, refuse to kill ourselves, and let a person confirm what they
 * are about to kill (the caller does that). There is deliberately no automatic
 * reaper: an unattended negative-PID SIGKILL driven by file contents alone would
 * need identity probes this subsystem has already decided not to build.
 */
export interface CancelAutoSleepResult {
  found: boolean;
  killed: boolean;
  pgid: number | null;
  refusedReason: string | null;
}

export function cancelAutoSleep(
  contextRoot: string,
  opts: {
    killImpl?: (pid: number, sig: NodeJS.Signals | number) => void;
    /** Test seam for the win32 pid-reuse guard ({@link recordedChildIsOurs}). */
    isOurs?: (childPid: number, runnerPid: number) => boolean;
  } = {},
): CancelAutoSleepResult {
  const kill = opts.killImpl ?? ((pid: number, sig: NodeJS.Signals | number) => { killPortable(pid, sig as NodeJS.Signals | 0); });
  const sidecar = readAutoSleepSidecar(contextRoot);
  if (!sidecar) return { found: false, killed: false, pgid: null, refusedReason: null };
  if (sidecar.status !== 'running') {
    return { found: true, killed: false, pgid: sidecar.pgid, refusedReason: `the recorded run already ended (${sidecar.status})` };
  }
  if (!Number.isInteger(sidecar.pgid) || sidecar.pgid <= 1) {
    return { found: true, killed: false, pgid: sidecar.pgid, refusedReason: 'invalid process-group id recorded in the sidecar — refusing to kill' };
  }
  if (sidecar.pgid === process.pid) {
    return { found: true, killed: false, pgid: sidecar.pgid, refusedReason: 'the recorded process group matches the caller itself — refusing to kill' };
  }
  if (!isPidAlive(sidecar.pid)) {
    patchAutoSleepSidecar(contextRoot, { status: 'failed', finishedAt: new Date().toISOString(), error: 'process was already gone when cancel ran' });
    return { found: true, killed: false, pgid: sidecar.pgid, refusedReason: 'that process is already gone — the sidecar has been closed out' };
  }

  // Windows: the kill below is `taskkill /T` on whatever process owns that pid now, so it runs
  // only while the cycle is still the recorded runner's child. Identity elsewhere.
  const isOurs = opts.isOurs ?? recordedChildIsOurs;
  if (!isOurs(sidecar.pgid, sidecar.runnerPid ?? 0)) {
    return { found: true, killed: false, pgid: sidecar.pgid, refusedReason: 'could not confirm that process id still belongs to the recorded run (Windows reuses ids; the check found another parent, or could not run) — refusing to kill' };
  }

  try { kill(-sidecar.pgid, 'SIGTERM'); } catch { /* already gone */ }
  try { kill(-sidecar.pgid, 'SIGKILL'); } catch { /* already gone */ }
  patchAutoSleepSidecar(contextRoot, { status: 'cancelled', finishedAt: new Date().toISOString() });
  return { found: true, killed: true, pgid: sidecar.pgid, refusedReason: null };
}


/**
 * Leave one changelog line for a completed background cycle, keyed by the epoch
 * it owned.
 *
 * IDEMPOTENT BY EPOCH: a retry, a resumed dispatcher, or two runners that
 * somehow both reach the end of the same cycle must not append twice. The epoch
 * is the natural key — it is stamped once per cycle and cleared by `sleep done`.
 *
 * Best-effort: the consolidation already happened and its own coordinator wrote
 * the real changelog entries. This is the "and it happened while you were away"
 * line, not the record of what changed.
 */
export function recordAutoSleepChangelog(
  contextRoot: string,
  /** The epoch the run owned, or its dispatch `startedAt` — either is unique per cycle. */
  epoch: string | null,
  summary: string,
): boolean {
  if (!epoch) return false;
  const path = join(contextRoot, 'core', 'CHANGELOG.json');
  if (!existsSync(path)) return false;
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf-8'));
    const entries: Record<string, unknown>[] = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.entries) ? parsed.entries : [];
    // Already recorded for this epoch → nothing to do.
    if (entries.some((e) => e && (e as { auto_sleep_epoch?: unknown }).auto_sleep_epoch === epoch)) return false;

    const entry = {
      date: new Date().toISOString().slice(0, 10),
      type: 'chore',
      summary: `Auto sleep: ${summary.replace(/\s+/g, ' ').trim().slice(0, 300) || 'background consolidation completed'}`,
      auto_sleep_epoch: epoch,
    };
    if (Array.isArray(parsed)) {
      writeFileSync(path, JSON.stringify([entry, ...entries], null, 2) + '\n', 'utf-8');
    } else {
      writeFileSync(path, JSON.stringify({ ...parsed, entries: [entry, ...entries] }, null, 2) + '\n', 'utf-8');
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Eco Plus (plan eco-plus K3): an auto-sleep run names no model (`default`, the CLI's own, often
 * Opus), so under Eco Plus it runs `--model sonnet`; off, the argv is today's. The consent
 * fingerprint never reads this. Exported for the spawn-site test.
 */
export function autoSleepModelArgs(on: boolean = ecoPlusDefault()): string[] {
  // Pure: the lowering is recorded by `runAutoSleep`, the run it lowers. The surface policy
  // derivation (C7 row 9) builds this argv as well, and a derivation lowers nothing.
  const r = resolveSpawnModel({ model: '', source: 'default', tool: 'claude', on });
  if (!r.lowered) return [];
  return ['--model', r.model];
}
