import type { IncomingMessage, ServerResponse } from 'node:http';
import { resolve } from 'node:path';
import type { Router } from '../router.js';
import { parseJsonBody, sendError, sendJson } from '../middleware.js';
import { requireLocalDesktop } from './agent-spawn-shared.js';
import { fromOwnerPage, ownerRefusalMessage } from './assistant.js';
import { memoryVersion, type MemoryV2Report, type MemoryVersionPayload } from '../../lib/memory-version.js';
import {
  MEMORY_V2_DUE, markEntry, markProblemMessage, memoryV2PressedAt, newPressId, readStoredReport, sleepRunning, stoppedMessage,
  writeStoredReport, type ActivateResult, type StoredReport,
} from '../../lib/memory-v2-activate.js';
import { memoryV2SettleRecorded } from '../../migrations/0.50.4-memory-v2.js';
import { lockHolderPid } from '../../lib/file-lock.js';
import { memoryV2LockPath } from '../../lib/memory-version.js';
import { reclaimPressLocks, runMemoryV2Press } from '../memory-v2-worker/client.js';
import { migrationChildPrompt } from '../../lib/super/migration-event.js';
import { readSuperState } from '../../lib/super/store.js';
import { superSanitizeOpts } from '../../lib/super/inbox.js';
import { mainSuperCaller, startMigrationChild } from './super.js';
import { resolveActivePerson } from '../../lib/people-resolve.js';
import { readPeople } from '../../lib/people-store.js';
import { dreamcontextVersion } from '../../lib/manifest.js';
import { compareVersions } from '../../lib/version-check.js';
import { moveOutcome } from '../../lib/memory-v2-outcome.js';
import { betaFeaturesOn } from '../../lib/update-channel.js';

/** Test seam: the beta switch (null = the Mac's own update channel). */
let betaSwitch: (() => boolean) | null = null;
export function _setMemoryV2BetaForTests(f: (() => boolean) | null): void { betaSwitch = f; }
/** The move to V2 is offered on the Beta channel only (stable cut 2026-12-21: V2 is not ready). */
const v2PressOpen = (): boolean => (betaSwitch ? betaSwitch() : betaFeaturesOn());

/**
 * Memory version routes (plan hafiza-v2-ayar C5, D6, D7, D11).
 *
 *   GET  /api/memory/version      C1's view plus where a press stands (`phase`), its report, who
 *                                 finishes it (`session`), the app chat's prompt until claimed,
 *                                 this server's own version and whether the mark needs a newer one.
 *   POST /api/memory/v2           the owner's press: 202 `{ phase: 'moving', press }` at once (or a
 *                                 refusal), then the move runs in a child process and, on success,
 *                                 the settle session starts (main Super child, else an app chat).
 *   POST /api/memory/v2/claim     `{ press }`: the card takes the app chat's prompt, once per press.
 *
 * One way (D11): no route here, or anywhere, writes a version below 2; there is no off control.
 */

type Phase = MemoryVersionPayload['phase'];

interface PressState {
  phase: Phase;
  press: string;
  error?: { code: string; message: string };
}

/** Phase per project (its resolved `_dream_context/`), in server memory: a restart reads the mark. */
const presses = new Map<string, PressState>();

const keyOf = (root: string): string => resolve(root);

/** The roots whose press locks this server already checked for a dead holder (once per root). */
const swept = new Set<string>();

/** Test seam: forget every press this server saw. */
export function _resetMemoryVersionRoutesForTests(): void { presses.clear(); swept.clear(); }

/** Test seam: how the settle session starts (null = the real one). */
let sessionStarter: ((root: string) => Promise<'super' | 'app' | 'none'>) | null = null;
export function _setSettleSessionStarterForTests(f: ((root: string) => Promise<'super' | 'app' | 'none'>) | null): void { sessionStarter = f; }

/** The settle session's first message: server-built, a constant plus the task id (D7). */
export function settlePrompt(): string {
  return migrationChildPrompt([MEMORY_V2_DUE]);
}

function personName(root: string, slug: string | undefined): string | undefined {
  if (!slug) return undefined;
  try { return readPeople(root)[slug]?.name || undefined; } catch { return undefined; }
}

function plain(r: StoredReport): MemoryV2Report {
  const { session: _s, claimedAt: _c, ...rest } = r;
  return rest;
}

/** A live process holds the press lock (a move running in another process: the CLI, another server). */
function pressLockLive(root: string): boolean {
  const pid = lockHolderPid(memoryV2LockPath(root));
  if (pid === null) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code !== 'ESRCH'; }
}

/**
 * A refusal kept as `failed` lasts only while its cause does (class refusal-face-has-no-way-out):
 * `sleeping` while a sleep runs, `busy` while another move holds the lock, `mark_blocked` while
 * the mark's place is blocked. Once the cause is gone the stored refusal is dropped and the read is
 * V1 with Move again. A real failure (`failed`, `backup_failed`) stays, with Try again on the card.
 */
function stillRefused(root: string, s: PressState): boolean {
  const code = s.error?.code;
  if (code === 'sleeping') return sleepRunning(root);
  if (code === 'busy') return pressLockLive(root);
  if (code === 'mark_blocked') return markEntry(root) === 'blocked';
  return true;
}

/** The GET payload (over the disk and this server's memory; drops a refusal whose cause is gone). */
export function memoryVersionView(root: string): MemoryVersionPayload & { byName?: string } {
  const info = memoryVersion(root);
  let mem = presses.get(keyOf(root));
  if (mem?.phase === 'failed' && !stillRefused(root, mem)) { presses.delete(keyOf(root)); mem = undefined; }
  const own = dreamcontextVersion();
  const stored = readStoredReport(root);
  const phase: Phase = mem?.phase === 'moving'
    ? 'moving'
    : info.version === 2 ? 'done' : mem?.phase === 'failed' ? 'failed' : 'v1';
  const out: MemoryVersionPayload & { byName?: string } = {
    ...info,
    phase,
    ownVersion: own,
    requiresNewer: !!info.requires && compareVersions(info.requires, own) > 0,
    // A project already on V2 stays V2 and keeps its card; a V1 one sees no move off Beta.
    pressOpen: info.version === 2 || v2PressOpen(),
  };
  if (mem?.press) out.press = mem.press;
  if (phase === 'failed' && mem?.error) out.error = mem.error;
  // The mark's place holds something no press can use: say what to fix (the card offers no retry).
  if (info.problem && phase !== 'moving') out.error = { code: 'mark_blocked', message: markProblemMessage(info.problem) };
  const byName = personName(root, info.by);
  if (byName) out.byName = byName;
  if (info.version === 2) {
    const o = moveOutcome(root, stored, undefined, { light: true });
    out.outcome = { verdict: o.verdict, line: o.line, recordsMoved: o.recordsMoved, notesLeft: o.notesLeft, recordsNow: o.recordsNow };
  }
  if (info.version === 2 && stored) {
    out.report = plain(stored);
    // Only the Mac that pressed finishes the move: a synced report on a teammate's Mac offers nothing.
    // The chat line lasts while the settle task is due: once `migrations record` wrote it, no session.
    const here = memoryV2PressedAt(root) !== null && !memoryV2SettleRecorded(root);
    if (stored.session && here) {
      out.session = stored.session;
      if (stored.session === 'app' && !stored.claimedAt && stored.press) out.prompt = settlePrompt();
    } else if (here && phase === 'done') {
      out.session = 'none';
    }
  }
  return out;
}

/**
 * Start the settle session (D7) after a press that moved the brain: the main Super's migration child
 * when a Super is on and the child starts; else the app opens a chat with the server-built prompt.
 */
async function startSettleSession(root: string): Promise<'super' | 'app' | 'none'> {
  if (sessionStarter) return sessionStarter(root);
  try {
    const caller = await mainSuperCaller(root);
    if (caller) {
      const r = await startMigrationChild(root, caller, {}, { server: true });
      if (r.json.ok === true) return 'super';
      // Slots full: the job is kept in the Super's pool and starts when one frees (no second chat).
      if (r.json.error === 'held' && typeof r.json.pooled === 'string') return 'super';
      if (r.json.error === 'migration_busy' && typeof r.json.child === 'string') {
        // A child of THIS task already runs it: the Super row shows it.
        const s = await readSuperState(root, superSanitizeOpts()).catch(() => null);
        const ch = s?.children[r.json.child as string];
        if (ch?.migration?.includes(MEMORY_V2_DUE.id)) return 'super';
      }
    }
  } catch (err) {
    console.warn(`[memory-v2] ${root}: the settle child did not start: ${(err as Error).message}`);
  }
  return 'app';
}

function saveSession(root: string, session: 'super' | 'app' | 'none'): void {
  const stored = readStoredReport(root);
  if (!stored) return;
  try { writeStoredReport(root, { ...stored, session }); } catch { /* GET then reports no session */ }
}

/** The background part of a press: the move in its own process, then the session. */
async function runPress(root: string, press: string, by: string): Promise<void> {
  const key = keyOf(root);
  let result: ActivateResult;
  try {
    result = await runMemoryV2Press({ root, by, press, now: new Date().toISOString() });
  } catch (e) {
    result = { ok: false, code: 'failed', message: stoppedMessage((e as Error).name) };
  }
  // The settle session is owed whatever the run answered: a worker killed after the mark (hard cap,
  // app quit) still leaves a V2 brain this Mac moved, and the chat starts now, not at the next start.
  if (settleOwed(root)) saveSession(root, await startSettleSession(root));
  if (!result.ok && markEntry(root) !== 'file') {
    presses.set(key, { phase: 'failed', press, error: { code: result.code, message: result.message } });
    return;
  }
  presses.set(key, { phase: 'done', press: (result.ok ? result.report.press : '') || press });
}

/**
 * The one rule for starting the settle session: the brain is V2 (the mark is a regular file), THIS
 * Mac made the press the report names, the report holds no session yet, and the settle is not
 * recorded. A plain `already_on` with a session already chosen starts nothing.
 */
function settleOwed(root: string): boolean {
  return markEntry(root) === 'file'
    && memoryV2PressedAt(root) !== null
    && !readStoredReport(root)?.session
    && !memoryV2SettleRecorded(root);
}

function ownerOnly(req: IncomingMessage, res: ServerResponse): boolean {
  if (!requireLocalDesktop(req, res)) return false;
  if (!fromOwnerPage(req)) {
    sendError(res, 403, 'owner_page_only', ownerRefusalMessage(req, 'Only your own click in the dreamcontext app can move this project\'s memory.'));
    return false;
  }
  return true;
}

/** GET /api/memory/version */
async function handleGet(_req: IncomingMessage, res: ServerResponse, _p: Record<string, string>, contextRoot: string): Promise<void> {
  if (!contextRoot) { sendError(res, 404, 'no_project', 'No project is open.'); return; }
  // Once per project per server: a press lock left by a dead process (a worker cut off with the
  // server, a server that crashed mid-press) is reclaimed, so a sleep never waits out its age rule.
  const key = keyOf(contextRoot);
  if (!swept.has(key) && presses.get(key)?.phase !== 'moving') { swept.add(key); reclaimPressLocks(contextRoot); }
  sendJson(res, 200, memoryVersionView(contextRoot));
}

/** POST /api/memory/v2: the owner's press. Takes no version: the only move is to V2 (D11). */
export async function handlePress(req: IncomingMessage, res: ServerResponse, _p: Record<string, string>, contextRoot: string): Promise<void> {
  if (!ownerOnly(req, res)) return;
  if (!contextRoot) { sendError(res, 404, 'no_project', 'No project is open.'); return; }
  const body = (await parseJsonBody(req).catch(() => null)) as Record<string, unknown> | null;
  // Nothing in the body chooses anything; a version below 2 is never accepted (D11).
  if (body && typeof body === 'object' && 'version' in body && body.version !== 2) {
    sendError(res, 400, 'one_way', 'The memory version only moves to V2; it cannot be turned off.');
    return;
  }
  const root = contextRoot;
  if (!v2PressOpen()) {
    sendError(res, 403, 'beta_only', 'Memory V2 is on the Beta channel only for now; this Mac is on stable.');
    return;
  }
  const key = keyOf(root);
  const cur = presses.get(key);
  if (cur?.phase === 'moving') { sendJson(res, 409, { ok: false, error: 'busy', message: 'A move is already running for this project.', press: cur.press }); return; }
  // The refusals that need no lock, answered at once (the worker checks them again under its locks).
  const entry = markEntry(root);
  if (entry === 'blocked') { sendJson(res, 409, { ok: false, error: 'mark_blocked', message: markProblemMessage('not-a-file') }); return; }
  if (entry === 'absent' && sleepRunning(root)) { sendJson(res, 409, { ok: false, error: 'sleeping', message: 'A sleep is running; try again when it ends.' }); return; }
  const press = newPressId();
  const by = resolveActivePerson(root).slug ?? 'owner';
  presses.set(key, { phase: 'moving', press });
  sendJson(res, 202, { ok: true, phase: 'moving', press });
  void runPress(root, press, by).catch((err: unknown) => {
    presses.set(key, { phase: 'failed', press, error: { code: 'failed', message: stoppedMessage((err as Error).name) } });
  });
}

/** POST /api/memory/v2/claim `{ press }`: the app chat's prompt, taken once per press. */
export async function handleClaim(req: IncomingMessage, res: ServerResponse, _p: Record<string, string>, contextRoot: string): Promise<void> {
  if (!ownerOnly(req, res)) return;
  if (!contextRoot) { sendError(res, 404, 'no_project', 'No project is open.'); return; }
  const body = (await parseJsonBody(req).catch(() => null)) as Record<string, unknown> | null;
  const press = typeof body?.press === 'string' ? body.press : '';
  if (!/^[a-z0-9]{1,40}$/.test(press)) { sendError(res, 400, 'bad_body', 'Body must be { press }.'); return; }
  // Read, check and write with no await between: two windows racing get one winner.
  const stored = readStoredReport(contextRoot);
  if (!stored || stored.press !== press || stored.session !== 'app' || memoryV2PressedAt(contextRoot) === null) {
    sendJson(res, 409, { ok: false, error: 'not_offered', message: 'There is no chat to open for this move.' });
    return;
  }
  if (stored.claimedAt) { sendJson(res, 409, { ok: false, error: 'claimed', message: 'The chat for this move was already opened.' }); return; }
  try {
    writeStoredReport(contextRoot, { ...stored, claimedAt: new Date().toISOString() });
  } catch (e) {
    sendError(res, 500, 'claim_failed', `The claim could not be saved (${(e as Error).name}).`);
    return;
  }
  sendJson(res, 200, { ok: true, prompt: settlePrompt(), title: MEMORY_V2_DUE.title });
}

export function registerMemoryVersionRoutes(router: Router): void {
  router.get('/api/memory/version', handleGet);
  router.post('/api/memory/v2', handlePress);
  router.post('/api/memory/v2/claim', handleClaim);
}
