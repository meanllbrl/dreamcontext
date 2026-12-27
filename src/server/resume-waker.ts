/**
 * The waker of limit-stopped Super work (owner rule, 2026-11-27: a usage limit never makes work
 * wait). Each Super or child that a wall stopped has a record on disk (lib/resume-record.ts);
 * this reads them at server boot and every minute, outside any chat process, so a weekly wall
 * days away, a reaped windowless process and an app restart all still resume at the reset.
 *
 * Due and no process holds the conversation: it is started (the Super headless, a child the way
 * `super resume` reopens it), and the pane that comes up re-arms from its record and sends the one
 * continue turn through the account gate. Due and a pane is live: the pane owns it; one still
 * holding it well after the reset is reminded to re-arm. The waker never writes a turn itself, so
 * a reset is never continued twice. A chat the owner drives has no record (his Stop rule holds).
 */
import { homedir } from 'node:os';
import {
  dropResumeRecord, listResumeRecords, readResumeRecord, remindResumePane, saveResumeRecord, wakeStep, type ResumeRecord, type WakeStep,
} from '../lib/resume-record.js';

export const RESUME_SWEEP_MS = 60_000;

export type WakeOutcome = 'ok' | 'retry' | 'drop';

export interface ResumeWakerDeps {
  home?: string;
  now?: () => number;
  /** A process holds this conversation in this server. */
  live?: (session: string) => boolean;
  wakeSuper?: (rec: ResumeRecord) => Promise<WakeOutcome>;
  wakeChild?: (rec: ResumeRecord) => Promise<WakeOutcome>;
  remind?: (session: string) => boolean;
  log?: (line: string) => void;
}

async function liveDefault(session: string): Promise<boolean> {
  const { findLiveChat } = await import('./routes/agent-chat-live.js');
  return !!findLiveChat(session);
}

/** The Super: started headless through the same gate as a window's open of it. */
async function wakeSuperDefault(rec: ResumeRecord): Promise<WakeOutcome> {
  const { memberOfSuperId, parseSuperKey, readSuperState, superKey } = await import('../lib/super/store.js');
  const { superSanitizeOpts, superVaultName } = await import('../lib/super/inbox.js');
  const { wakeSuperHeadlessDetail } = await import('./headless-super.js');
  const key = rec.superKey ?? superKey(rec.contextRoot);
  const { root, superId } = parseSuperKey(key);
  const state = await readSuperState(key, superSanitizeOpts()).catch(() => null);
  if (!state) return 'retry';
  // Turned off, or rotated to a new conversation since: nothing of this one to continue.
  if (!state.enabled || state.session !== rec.session) return 'drop';
  const d = await wakeSuperHeadlessDetail({ contextRoot: root, sessionId: rec.session, member: memberOfSuperId(superId), cause: 'reset', vault: superVaultName(root) });
  return d === 'live' || d === 'started' ? 'ok' : d === 'gate' ? 'drop' : 'retry';
}

/** A child: reopened as `super resume` would, by the server (routes/super.ts). */
async function wakeChildDefault(rec: ResumeRecord): Promise<WakeOutcome> {
  const { superKey } = await import('../lib/super/store.js');
  const { resumeChildAtReset } = await import('./routes/super.js');
  return resumeChildAtReset(rec.superKey ?? superKey(rec.contextRoot), rec.session);
}

/** One pass over every record. Returns what it did, per session (tests read it). */
export async function sweepResumeRecords(deps: ResumeWakerDeps = {}): Promise<Array<{ session: string; step: WakeStep; outcome?: WakeOutcome }>> {
  const home = deps.home ?? homedir();
  const now = (deps.now ?? Date.now)();
  const log = deps.log ?? (() => {});
  const out: Array<{ session: string; step: WakeStep; outcome?: WakeOutcome }> = [];
  for (const rec of listResumeRecords(home)) {
    const live = deps.live ? deps.live(rec.session) : await liveDefault(rec.session).catch(() => false);
    const step = wakeStep(rec, now, live);
    if (step === 'wait' || step === 'pane') { out.push({ session: rec.session, step }); continue; }
    if (step === 'remind') { (deps.remind ?? remindResumePane)(rec.session); out.push({ session: rec.session, step }); continue; }
    if (step === 'drop') {
      log(`[resume-waker] ${rec.session.slice(0, 8)}: its reset went by long ago, dropped`);
      dropResumeRecord(rec.session, home);
      out.push({ session: rec.session, step });
      continue;
    }
    // Read again right before the mark: a pane that re-armed or dropped it since keeps its own.
    const now2 = readResumeRecord(rec.session, home);
    if (!now2 || now2.armedAt !== rec.armedAt || now2.until !== rec.until) { out.push({ session: rec.session, step: 'wait' }); continue; }
    // Marked before the start: a start that never comes up is tried again only after WAKE_RETRY_MS.
    const { v: _v, ...rest } = now2;
    saveResumeRecord({ ...rest, wokenAt: now }, home);
    let outcome: WakeOutcome;
    try {
      outcome = await (rec.kind === 'super' ? (deps.wakeSuper ?? wakeSuperDefault) : (deps.wakeChild ?? wakeChildDefault))(rec);
    } catch (err) {
      log(`[resume-waker] ${rec.session.slice(0, 8)}: ${(err as Error).message}`);
      outcome = 'retry';
    }
    if (outcome === 'drop') dropResumeRecord(rec.session, home);
    log(`[resume-waker] ${rec.kind} ${rec.session.slice(0, 8)} at its reset: ${outcome}`);
    out.push({ session: rec.session, step, outcome });
  }
  return out;
}

let timer: ReturnType<typeof setInterval> | null = null;

/** Boot sweep, then one every minute; one at a time. The app's own server only (desktop.ts `isAppServer`). */
export function startResumeWaker(deps: ResumeWakerDeps = {}): () => void {
  let sweeping = false;
  const run = () => {
    if (sweeping) return;
    sweeping = true;
    void sweepResumeRecords(deps)
      .catch((err) => deps.log?.(`[resume-waker] ${(err as Error).message}`))
      .finally(() => { sweeping = false; });
  };
  run();
  if (timer) clearInterval(timer);
  timer = setInterval(run, RESUME_SWEEP_MS);
  timer.unref?.();
  return () => { if (timer) clearInterval(timer); timer = null; };
}
