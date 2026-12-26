import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { readBrainLocal, readSetupConfig } from './setup-config.js';
import { resolveBrainSyncEnabled, resolveMode } from './git-sync/brain-repo.js';
import { tryHoldSync } from './git-sync/sync-hold.js';
import { RUN_LIMIT_MS, landingJournalPath, processInfo, readSyncLock } from './git-sync/sync-run.js';
import type { WaitingFile } from './git-sync/held-files.js';
import { readSyncHealth, waitingFiles, waitsToSync } from './git-sync/sync-health.js';
import { closeInboxRows, listInboxRows, raiseInboxRow, type InboxRow } from './owner-inbox.js';
import { readLocalJson, updateLocalJson } from './local-store.js';
import { listVaults, type Vault } from './vaults.js';

/**
 * A brain whose sleep does not come still reaches the team (owner 2026-11-13): `sleep done` is
 * the only full sync (fetch, merge, push), so a project that does not sleep for days leaves the
 * other machines stale. The desktop server checks every registered project; one whose last full
 * sync on THIS machine (`lastFullSyncAt`, stamped by the engine) is 24 hours old runs the plain
 * `brain sync --strict` in the background.
 *
 * Each rule on its own:
 * - only when something waits (owner 2026-11-13, D10 2026-12-23): a change or a commit to send,
 *   fetched team commits not taken in, a stuck lock. A quiet project is skipped quietly, checked
 *   again later; a held file (two people changed it, the next sleep joins it) is not waiting;
 * - only a project with cloud sync on, mode `full-repo` and `autoSync`, the same gate the
 *   session-start pull uses; `DREAMCONTEXT_BRAIN_SYNC=0` turns it off (the job's gate);
 * - never while an agent works there (a chat or child mid-turn, a sleep, a half-done git
 *   operation): a half-written edit is never committed; the next check tries again;
 * - `--strict --headless`: nobody watches, so a WARN-tier scrub hit stops it too (never a home-folder
 *   path: a folder name is no secret, and it stopped two projects for weeks). No sync ever leaves
 *   a merge open: what two people changed at the same place is held for the next sleep;
 * - a stop only the owner settles (a scrub block, his own open git merge, a held
 *   push) is never forced and never retried in a loop: it waits a day, and the owner is told
 *   ONCE in his Waiting on you list with the one step to finish; the row closes by itself once
 *   any sync of that project lands (his `/dream-sync`, a sleep, the button). A stop at the same
 *   place on the next day's try too is stuck: the row becomes one line naming the days and the
 *   place, told once, and the notch lists it from every project (a project he never opens is
 *   never silent, 2026-11-25);
 * - a file two people changed at the same place is named in the same notice (2026-12-26), as news,
 *   not as a question: the next sleep joins it, and the row goes with it. Only one that holds a
 *   secret waits on him;
 * - a failure (network, auth) waits an hour; nothing here ever throws.
 */

export const AUTO_SYNC_AFTER_MS = 24 * 60 * 60_000;
/** A stop the owner settles is tried again after this (never in a loop). */
export const PAUSED_RETRY_MS = 24 * 60 * 60_000;
/** A failure (network, auth, a skipped check) is tried again after this. */
export const FAILED_RETRY_MS = 60 * 60_000;
/** The sync ends itself at its own limit; this is the belt over it. */
const SYNC_TIMEOUT_MS = RUN_LIMIT_MS + 5 * 60_000;

export const BRAIN_SYNC_INBOX_KIND = 'brain-sync-paused';
const RECORD = 'brain-auto-sync.json';

/** Why the background sync stopped. Each one has its own line in the owner's language. */
export type PauseReason = 'conflict' | 'code-conflict' | 'scrub' | 'held' | 'failed';

interface Pause {
  reason: PauseReason;
  /** The sync's own action word (`awaiting-agent`, `blocked-scrub`, `error`, …). */
  action: string;
  note: string | null;
  at: number;
  /** The owner was told about THIS reason (a row raised). Never raised twice for one reason. */
  told: boolean;
  /** When the sync first stopped at this same place (reason + note); kept across the daily retries. */
  since?: number;
  /** The row says it is stuck (two days in a row at one place): told once, never again for it. */
  stuck?: boolean;
}

interface AutoSyncRecord {
  pause?: Pause;
  /** The waiting files he was told about: a row he dismissed comes back only for a new one. */
  held?: string[];
}

/** What `brain sync --json` prints. */
export interface AutoSyncOutcome {
  action: string;
  note: string | null;
  /** The files that wait for a decision; absent when the sync could not tell. */
  held?: WaitingFile[];
}

export interface BrainAutoSyncDeps {
  home?: string;
  now?: () => number;
  vaults?: () => Vault[];
  /** Cloud sync on, `full-repo`, `autoSync`: the project syncs at all. */
  eligible?: (projectRoot: string) => boolean;
  /** Something waits for a sync here ({@link hasLocalChanges}). */
  hasLocalChanges?: (projectRoot: string) => boolean;
  /** Why this project must wait now (an agent works there), or null when it is free. */
  busy?: (projectRoot: string, name: string) => string | null;
  runSync?: (projectRoot: string) => Promise<AutoSyncOutcome>;
  /** The files that wait for a decision here (null: unknown). */
  heldFiles?: (projectRoot: string) => WaitingFile[] | null;
  /** Is the lock the sync met held past its limit? */
  lockStuck?: (projectRoot: string) => boolean;
  /** The job is stopping: end after the project in hand. */
  stopped?: () => boolean;
}

export interface BrainAutoSyncResult {
  synced: string[];
  waiting: string[];
  paused: string[];
}

/** The plain `brain sync` result words, sorted into what the job does with them. */
export function classifyOutcome(out: AutoSyncOutcome): 'synced' | 'again' | PauseReason {
  switch (out.action) {
    case 'pushed':
      return 'synced';
    // A noop with a note is a skipped check ("could not check …, retried at the next sync").
    case 'noop':
      return out.note ? 'failed' : 'synced';
    // Another sync holds the lock, or cloud sync was just turned off: nothing to tell.
    case 'locked':
    case 'disabled':
      return 'again';
    case 'awaiting-agent':
    case 'already-awaiting-agent':
      return 'conflict';
    case 'code-conflict':
    case 'user-merge-in-progress':
      return 'code-conflict';
    case 'blocked-scrub':
      return 'scrub';
    case 'error':
      // GitHub refusing a file over 100 MB, or a remote still ahead after a merge and a retry: only
      // the owner settles these, so they wait a day like any other stop.
      return /Push refused by GitHub|non-fast-forward\) twice/.test(out.note ?? '') ? 'held' : 'failed';
    default:
      // app-data-held, session-files-held, detached-head, no-remote, …: the note says what.
      return 'held';
  }
}

/** The row's title (the AI Team page shows it as is; the agenda draws its own line from `detail`). */
const TITLES: Record<PauseReason, string> = {
  conflict: 'Brain sync is paused: a teammate changed the same part of a note as you. Run /dream-sync in this project to finish it.',
  'code-conflict': 'Brain sync is paused: a code file conflicts with a teammate\'s change. Finish the merge in your editor, then run brain sync.',
  scrub: 'Brain sync is paused: something that looks like a key or password would be shared. Open the project and run brain sync to see it.',
  held: 'Brain sync is paused and needs you. Open the project and run brain sync to see why.',
  failed: 'Brain sync has not reached GitHub for a day. Open the project and run brain sync to see why.',
};

/** A stop at the same place this long after the first is stuck (the second daily retry, or more). */
export const STUCK_AFTER_MS = 20 * 60 * 60_000;

/** What a stuck sync's row says, in one line: since when (a date stays true while the row stays,
 *  a day count would not), the place, the one step. */
export function stuckLine(reason: PauseReason, since: number, note: string | null): string {
  const day = new Date(since).toISOString().slice(0, 10);
  const place = note ? ` ${note.replace(/\s+/g, ' ').trim().slice(0, 160)}` : '';
  const step = reason === 'conflict' ? 'Run /dream-sync in this project to finish it.' : 'Open the project and run brain sync to see it.';
  return `Brain sync has stopped at the same place every day since ${day}.${place} ${step}`;
}

function retryAfter(reason: PauseReason): number {
  return reason === 'failed' ? FAILED_RETRY_MS : PAUSED_RETRY_MS;
}

/** Is cloud sync on for this project in the mode that pushes, with `autoSync`? Never throws. */
export function autoSyncEligible(projectRoot: string): boolean {
  try {
    const cfg = readSetupConfig(projectRoot);
    if (!cfg?.brainRepo?.autoSync || resolveMode(cfg) !== 'full-repo') return false;
    return resolveBrainSyncEnabled(projectRoot, cfg).enabled;
  } catch {
    return false;
  }
}

/** Anything that waits for a sync (`waitsToSync`), read from the local repo only. Unknown = no. */
export function hasLocalChanges(projectRoot: string): boolean {
  return waitsToSync(projectRoot) === true;
}

/** What the job runs, after the CLI entry. A test checks every flag against the real `brain sync`. */
export const AUTO_SYNC_ARGS: readonly string[] = ['brain', 'sync', '--strict', '--headless', '--json'];

/** `brain sync --strict --headless --json` through this process's node (Finder-launched PATH safe). */
export function defaultRunSync(cliEntry: string): (projectRoot: string) => Promise<AutoSyncOutcome> {
  return (projectRoot) => new Promise((done) => {
    execFile(
      process.execPath,
      [cliEntry, ...AUTO_SYNC_ARGS],
      {
        cwd: projectRoot,
        timeout: SYNC_TIMEOUT_MS,
        maxBuffer: 16 * 1024 * 1024,
        env: { ...process.env, DREAMCONTEXT_SETUP_INTERNAL: '1', NO_COLOR: '1', FORCE_COLOR: '0' },
      },
      (err, stdout) => {
        const parsed = parseOutcome(String(stdout ?? ''));
        if (parsed) { done(parsed); return; }
        done({ action: 'error', note: err?.message ?? 'brain sync printed no result' });
      },
    );
  });
}

/** The last JSON line `brain sync --json` printed, or null. */
export function parseOutcome(stdout: string): AutoSyncOutcome | null {
  const lines = stdout.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('{'));
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const v = JSON.parse(lines[i]) as { action?: unknown; note?: unknown; held?: unknown };
      if (typeof v.action === 'string') return { action: v.action, note: typeof v.note === 'string' ? v.note : null, ...(Array.isArray(v.held) ? { held: v.held as WaitingFile[] } : {}) };
    } catch { /* not ours */ }
  }
  return null;
}

let inFlight: Promise<BrainAutoSyncResult> | null = null;

/** Test-only. */
export function __resetBrainAutoSync(): void {
  inFlight = null;
}

/** One check over every registered project. One at a time per process; never throws. */
export function runBrainAutoSync(deps: BrainAutoSyncDeps): Promise<BrainAutoSyncResult> {
  if (inFlight) return inFlight;
  const promise = check(deps).finally(() => {
    if (inFlight === promise) inFlight = null;
  });
  inFlight = promise;
  return promise;
}

async function check(deps: BrainAutoSyncDeps): Promise<BrainAutoSyncResult> {
  const home = deps.home ?? homedir();
  const now = deps.now ?? Date.now;
  const eligible = deps.eligible ?? autoSyncEligible;
  const result: BrainAutoSyncResult = { synced: [], waiting: [], paused: [] };
  const seen = new Set<string>();
  let vaults: Vault[] = [];
  try { vaults = (deps.vaults ?? listVaults)(); } catch { return result; }
  for (const v of vaults) {
    if (deps.stopped?.()) break;
    const root = resolve(v.path);
    if (seen.has(root) || !existsSync(root)) continue;
    seen.add(root);
    try {
      await checkProject(root, v.name, deps, home, now, eligible, result);
    } catch {
      /* one project's trouble never stops the next */
    }
  }
  return result;
}

async function checkProject(
  root: string,
  name: string,
  deps: BrainAutoSyncDeps,
  home: string,
  now: () => number,
  eligible: (projectRoot: string) => boolean,
  result: BrainAutoSyncResult,
): Promise<void> {
  if (!eligible(root)) {
    // Cloud sync turned off, or the mode changed: a stop it told about is no longer his to settle.
    if (readLocalJson<AutoSyncRecord>(root, RECORD, {}, home).pause) endPause(root, home);
    tellHeld(root, [], home, now());
    return;
  }
  finishCutSync(root);
  tellHeld(root, (deps.heldFiles ?? waitingFiles)(root), home, now());
  const last = readBrainLocal(root).lastFullSyncAt ?? 0;
  let pause = readLocalJson<AutoSyncRecord>(root, RECORD, {}, home).pause;
  // Any sync that landed since the stop (his /dream-sync, a sleep, the button) ended it.
  if (pause && last > pause.at) {
    endPause(root, home);
    pause = undefined;
  }
  if (now() - last < AUTO_SYNC_AFTER_MS) return;
  if (pause && now() - pause.at < retryAfter(pause.reason)) return;
  // Nothing waits: skipped quietly, the next check looks again.
  if (!(deps.hasLocalChanges ?? hasLocalChanges)(root)) return;
  const wait = deps.busy?.(root, name) ?? null;
  if (wait) {
    result.waiting.push(name);
    return;
  }
  if (!deps.runSync) return;
  const out = await deps.runSync(root);
  tellHeld(root, out.held, home, now());
  let kind = classifyOutcome(out);
  if (kind === 'again') {
    // A sync at work keeps its lock; one stuck there for a day is told, with who holds it.
    if (out.action !== 'locked' || !(deps.lockStuck ?? lockStuck)(root)) return;
    kind = 'failed';
  }
  if (kind === 'synced') {
    endPause(root, home);
    result.synced.push(name);
    return;
  }
  raisePause(root, kind, out, home, now(), pause);
  result.paused.push(name);
}

/** A sync that was killed left its lock, or a landing half done: finished now, not at the next sync (C5). */
function finishCutSync(root: string): void {
  const contextRoot = join(root, '_dream_context');
  try {
    const lock = readSyncLock(contextRoot);
    if (lock ? !processInfo(lock.pid).alive : existsSync(landingJournalPath(contextRoot))) tryHoldSync(contextRoot, { kind: 'recovery' }, () => true);
  } catch { /* the next sync does it */ }
}

function lockStuck(root: string): boolean {
  try { return readSyncHealth(root).lock?.stuck === true; } catch { return false; }
}

/**
 * What the sync after a sleep came to (C10): a failure is told by the same row, and only once the
 * brain has not been in step for a day while something waits. Never throws.
 */
export function noteSyncOutcome(projectRoot: string, out: AutoSyncOutcome, o: { home?: string; now?: number; waits?: (projectRoot: string) => boolean } = {}): void {
  try {
    const home = o.home ?? homedir();
    const at = o.now ?? Date.now();
    tellHeld(projectRoot, out.held, home, at);
    const kind = classifyOutcome(out);
    if (kind === 'synced') { endPause(projectRoot, home); return; }
    if (at - (readBrainLocal(projectRoot).lastFullSyncAt ?? 0) < AUTO_SYNC_AFTER_MS || !(o.waits ?? hasLocalChanges)(projectRoot)) return;
    if (kind === 'again' && (out.action !== 'locked' || !lockStuck(projectRoot))) return;
    raisePause(projectRoot, kind === 'again' ? 'failed' : kind, out, home, at, readLocalJson<AutoSyncRecord>(projectRoot, RECORD, {}, home).pause);
  } catch { /* the background check tells it */ }
}

/** The holder's age in a note grows by itself: the same stop reads the same without it. */
const placeOf = (note: string | null | undefined): string => (note ?? '').replace(/\(\d+ min\)/g, '');

function raisePause(root: string, kind: PauseReason, out: AutoSyncOutcome, home: string, at: number, pause: Pause | undefined): void {
  const now = (): number => at;
  // The same place: the same reason and the same note (a scrub stop's note names its file and line).
  const samePlace = !!pause && pause.reason === kind && placeOf(pause.note) === placeOf(out.note);
  // A stuck row names its place: once the stop moves, that row is no longer true and is replaced.
  const told = !!pause?.told && pause.reason === kind && !(pause.stuck && !samePlace);
  const since = samePlace ? pause!.since ?? pause!.at : now();
  // A second daily stop at the same place is "stuck": told once more, as one line naming the days.
  const stuck = now() - since >= STUCK_AFTER_MS;
  const stuckTold = samePlace && !!pause!.stuck;
  const next: Pause = { reason: kind, action: out.action, note: out.note, at: now(), told: true, since, ...(stuck ? { stuck: true } : {}) };
  updateLocalJson<AutoSyncRecord>(root, RECORD, {}, (cur) => ({ ...cur, pause: next }), home);
  if (stuck && !stuckTold) {
    closeInboxRows(root, isPauseRow, home);
    raiseInboxRow(root, {
      kind: BRAIN_SYNC_INBOX_KIND,
      ref: kind,
      agent: null,
      title: stuckLine(kind, since, out.note),
      detail: JSON.stringify({ reason: kind, note: out.note, stuck: true, since: new Date(since).toISOString() }),
      actions: ['dismiss'],
      dedupeKey: BRAIN_SYNC_INBOX_KIND,
    }, home, new Date(now()));
  } else if (!told) {
    // A new reason replaces the old row; the same reason is never raised twice.
    closeInboxRows(root, isPauseRow, home);
    raiseInboxRow(root, {
      kind: BRAIN_SYNC_INBOX_KIND,
      ref: kind,
      agent: null,
      title: TITLES[kind],
      detail: JSON.stringify({ reason: kind, note: out.note }),
      actions: ['dismiss'],
      dedupeKey: BRAIN_SYNC_INBOX_KIND,
    }, home, new Date(now()));
  }
}

function endPause(root: string, home: string): void {
  if (readLocalJson<AutoSyncRecord>(root, RECORD, {}, home).pause) {
    updateLocalJson<AutoSyncRecord>(root, RECORD, {}, ({ pause: _, ...rest }) => (Object.keys(rest).length ? rest : null), home);
  }
  closeInboxRows(root, isPauseRow, home);
}

const HELD_REF = 'waiting-files';
/** The row of a stop; the one that names waiting files lives by its own rule. */
const isPauseRow = (r: InboxRow): boolean => r.kind === BRAIN_SYNC_INBOX_KIND && r.ref !== HELD_REF;
const isHeldRow = (r: InboxRow): boolean => r.kind === BRAIN_SYNC_INBOX_KIND && r.ref === HELD_REF;

/** What the notice says about the files that wait, in plain words. */
export function heldTitle(held: readonly WaitingFile[]): string {
  const secret = held.filter((h) => h.reason === 'kept-out').length;
  const rest = held.length - secret;
  const files = (n: number): string => (n === 1 ? '1 file waits' : `${n} files wait`);
  return [
    rest ? `${files(rest)} for the next sleep: a teammate changed the same place as you. Both versions are kept and sleep joins them.` : '',
    secret ? `${files(secret)} for you: your copy holds something that looks like a key or password, so it was not shared. Take it out and sync again.` : '',
  ].filter(Boolean).join(' ');
}

/** Name the waiting files in the sync notice, and take it away once none waits. Undefined or null: unknown, it stays. */
function tellHeld(root: string, held: readonly WaitingFile[] | null | undefined, home: string, at: number): void {
  if (!held) return;
  const files = held.map((h) => h.path).sort();
  const told = readLocalJson<AutoSyncRecord>(root, RECORD, {}, home).held ?? [];
  const open = listInboxRows(root, home, new Date(at)).some(isHeldRow);
  if (!files.length && !told.length && !open) return;
  if (!files.length) closeInboxRows(root, isHeldRow, home);
  else if (open || files.some((f) => !told.includes(f))) {
    raiseInboxRow(root, {
      kind: BRAIN_SYNC_INBOX_KIND,
      ref: HELD_REF,
      agent: null,
      title: heldTitle(held),
      detail: JSON.stringify({ reason: HELD_REF, files, onOwner: held.some((h) => h.reason === 'kept-out') }),
      actions: ['dismiss'],
      dedupeKey: `${BRAIN_SYNC_INBOX_KIND}:${HELD_REF}`,
    }, home, new Date(at));
  }
  if (files.join('\n') !== told.join('\n')) {
    updateLocalJson<AutoSyncRecord>(root, RECORD, {}, ({ held: _, ...rest }) => (files.length ? { ...rest, held: files } : Object.keys(rest).length ? rest : null), home);
  }
}
