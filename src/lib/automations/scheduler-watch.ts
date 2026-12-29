import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { foreignOwner } from '../agents/owner.js';
import { placement } from '../agents/active.js';
import {
  defaultExecRunner, dispatcherPlistPath, dispatcherWrapperPath, heldElsewhere, installDispatcher, isAccountHome, isLabelDisabled, loadPlist, readRegistration,
  type ExecRunner,
} from './launchd.js';
import { checkApproval, listDistinctProjects, readDispatcherHeartbeat } from './registry.js';
import { nextFire } from './schedule.js';
import { listAutomations } from './store.js';

/**
 * Is the scheduler really running? The scheduler cannot answer that itself: a dead one runs
 * nothing, so nothing it does can say so (2026-12-24: 39 hours, every project, nobody told).
 * The desktop server asks once a minute from outside, puts a dead one back, and hands over what
 * did not run while it was down.
 *
 * Dead means: another home's plist holds the label (at once), the label is gone (two checks in a
 * row: an update takes it out for a moment), or no pass STARTED for five awake checks in a row
 * while none is running. A pass that runs for an hour is healthy; a Mac that slept is not a dead
 * scheduler, so a gap between two checks starts the count again.
 *
 * Only a scheduler the owner turned on is touched: turning it off deletes the plist, and one
 * disabled in macOS stays off. A launchctl that gives no answer proves nothing and counts nothing.
 */
export const WATCH_EVERY_MS = 60_000;
const STALE_MS = 5 * 60_000;
const STALE_CHECKS = 5;
const GONE_CHECKS = 2;
const SLEPT_MS = 3 * 60_000;
/** After two repairs that did not bring a pass, it is told once and tried again hourly. */
const RETRY_MS = 5 * 60_000;
const SLOW_RETRY_MS = 60 * 60_000;
const MAX_GAP_MS = 31 * 86_400_000;

export interface MissedRoutine {
  projectRoot: string;
  slug: string;
  title: string;
  /** Planned times that will never run. */
  lost: number;
  /** The newest one is still inside its catch-up window: the scheduler runs it now. */
  late: boolean;
}

export interface Outage { from: string; to: string; missed: MissedRoutine[] }

interface Pending { from: string; repairedAt: string; triedAt: string; tries: number; toldFailed?: true }

export interface WatchMemory { lastCheckAt: number | null; stale: number; gone: number }
export const newWatchMemory = (): WatchMemory => ({ lastCheckAt: null, stale: 0, gone: 0 });

export interface WatchDeps {
  home?: string;
  now?: () => Date;
  runner?: ExecRunner;
  uid?: number;
  platform?: NodeJS.Platform;
  install?: typeof installDispatcher;
  sleep?: (ms: number) => Promise<void>;
  /** Tests: which home is the login's own. */
  accountHome?: string;
  /** It runs again: what the stop cost. */
  onBack: (o: Outage) => void | Promise<void>;
  /** Two repairs did not help. */
  onStuck: (from: string) => void | Promise<void>;
  log?: (line: string) => void;
}

export type WatchResult = 'off' | 'ok' | 'suspect' | 'repaired' | 'waiting' | 'back' | 'stuck';

/** The repair in progress outlives an app restart, so its message is never lost. */
export function watchFilePath(home: string = homedir()): string {
  return join(home, '.dreamcontext', 'automations-watch.json');
}

function readPending(home: string): Pending | null {
  try {
    const p = JSON.parse(readFileSync(watchFilePath(home), 'utf-8')) as Partial<Pending> | null;
    if (!p || ![p.from, p.repairedAt, p.triedAt].every((x) => typeof x === 'string' && Number.isFinite(Date.parse(x)))) return null;
    return { from: p.from!, repairedAt: p.repairedAt!, triedAt: p.triedAt!, tries: Number(p.tries) || 1, ...(p.toldFailed ? { toldFailed: true as const } : {}) };
  } catch { return null; }
}

function writePending(p: Pending | null, home: string): void {
  const file = watchFilePath(home);
  if (!p) { rmSync(file, { force: true }); return; }
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(p)}\n`, { mode: 0o600 });
  renameSync(tmp, file);
}

/** Every planned time inside the stop, per routine this Mac would have run. */
export function missedDuring(from: Date, to: Date, home?: string): MissedRoutine[] {
  const out: MissedRoutine[] = [];
  const start = Math.max(from.getTime(), to.getTime() - MAX_GAP_MS);
  for (const projectRoot of listDistinctProjects(home).roots) {
    const contextRoot = join(projectRoot, '_dream_context');
    let manifests: ReturnType<typeof listAutomations>;
    try { manifests = listAutomations(contextRoot, home); } catch { continue; }
    for (const m of manifests) {
      try {
        if (!m.enabled || m.mode === 'call' || !m.schedule || foreignOwner(m)) continue;
        if (!placement(contextRoot, m.agent || m.slug, m.owner ?? null, home, to).here) continue;
        const v = checkApproval(projectRoot, m, home, 'run');
        if (!v.approved) continue;
        // A routine approved during the stop owes nothing from before that.
        let at = new Date(Math.max(start, Date.parse(v.entry.approvedAt) || 0));
        let fires = 0;
        let last: Date | null = null;
        for (let f = nextFire(m.schedule, at); f && f <= to; f = nextFire(m.schedule, at)) { fires++; last = f; at = f; }
        if (!last) continue;
        const late = to.getTime() - last.getTime() <= m.catchupHours * 3_600_000;
        out.push({ projectRoot, slug: m.slug, title: m.title, lost: fires - (late ? 1 : 0), late });
      } catch { /* one unreadable routine never costs the message */ }
    }
  }
  return out;
}

/** One look. Never throws for a launchctl answer; the caller logs anything else. */
export async function checkScheduler(mem: WatchMemory, deps: WatchDeps): Promise<WatchResult> {
  const home = deps.home ?? homedir();
  const runner = deps.runner ?? defaultExecRunner;
  const uid = deps.uid ?? process.getuid?.() ?? 501;
  const now = (deps.now ?? (() => new Date()))();
  const log = deps.log ?? (() => {});
  if ((deps.platform ?? process.platform) !== 'darwin') return 'off';
  // A trial app on a copied home watches nothing: its repair would take the real scheduler's place.
  if (!isAccountHome(home, deps.accountHome)) return 'off';

  const slept = mem.lastCheckAt !== null && now.getTime() - mem.lastCheckAt > SLEPT_MS;
  mem.lastCheckAt = now.getTime();
  if (slept) { mem.stale = 0; mem.gone = 0; }

  const plist = dispatcherPlistPath(home);
  if (!existsSync(plist)) {
    mem.stale = 0; mem.gone = 0;
    if (existsSync(watchFilePath(home))) writePending(null, home);
    return 'off';
  }

  const beat = Date.parse(readDispatcherHeartbeat(home).lastTickStartedAt ?? '');
  const repair = async (from: string, tries: number, toldFailed: boolean): Promise<void> => {
    writePending({ from, repairedAt: now.toISOString(), triedAt: now.toISOString(), tries, ...(toldFailed ? { toldFailed: true as const } : {}) }, home);
    mem.stale = 0; mem.gone = 0;
    // First the files as they are: they worked until something else took the label. A second try
    // writes them again, for a command that moved.
    if (tries === 1 && existsSync(dispatcherWrapperPath(home))) {
      const r = await loadPlist(plist, runner, uid, deps.sleep);
      log(`[scheduler-watch] put back: ${r.bootstrapped ? 'loaded' : r.error}`);
      return;
    }
    try {
      const r = await (deps.install ?? installDispatcher)({ home, runner, uid, force: true, sleep: deps.sleep, accountHome: deps.accountHome });
      log(`[scheduler-watch] installed again: ${r.bootstrapped ? 'loaded' : r.warnings.join(' ')}`);
    } catch (err) { log(`[scheduler-watch] install failed: ${(err as Error).message}`); }
  };

  const reg = await readRegistration(runner, uid);
  if (reg.unknown) return 'suspect';
  /** Asked before every repair: a result here ends the look with nothing touched. */
  const hold = async (): Promise<WatchResult | null> => {
    const disabled = await isLabelDisabled(runner, uid);
    if (disabled === null) return 'suspect';
    if (!disabled) return null;
    mem.stale = 0; mem.gone = 0;
    writePending(null, home);
    return 'off';
  };

  const pending = readPending(home);
  if (pending) {
    const taken = heldElsewhere(reg, home);
    if (!taken && Number.isFinite(beat) && beat >= Date.parse(pending.repairedAt)) {
      const to = new Date(beat);
      const missed = missedDuring(new Date(pending.from), to, home);
      // Cleared first: a message that fails is logged, never repeated every minute.
      writePending(null, home);
      await deps.onBack({ from: pending.from, to: to.toISOString(), missed });
      return 'back';
    }
    if (now.getTime() - Date.parse(pending.triedAt) < (pending.tries < 2 ? RETRY_MS : pending.toldFailed ? SLOW_RETRY_MS : RETRY_MS)) return 'waiting';
    const held = await hold();
    if (held) return held;
    if (pending.tries >= 2 && !pending.toldFailed) {
      writePending({ ...pending, triedAt: now.toISOString(), toldFailed: true }, home);
      await deps.onStuck(pending.from);
      return 'stuck';
    }
    await repair(pending.from, pending.tries + 1, pending.toldFailed === true);
    return 'repaired';
  }

  const from = Number.isFinite(beat) ? new Date(beat).toISOString() : now.toISOString();
  const taken = heldElsewhere(reg, home);
  mem.gone = reg.registered ? 0 : mem.gone + 1;
  const stale = !reg.running && !(Number.isFinite(beat) && now.getTime() - beat <= STALE_MS);
  mem.stale = stale ? mem.stale + 1 : 0;
  if (taken || mem.gone >= GONE_CHECKS || mem.stale >= STALE_CHECKS) {
    const held = await hold();
    if (held) return held;
    log(`[scheduler-watch] the scheduler is down (${taken ? `held by ${reg.plist}` : mem.gone ? 'not registered' : 'no pass started'}), last pass ${from}`);
    await repair(from, 1, false);
    return 'repaired';
  }
  return stale || mem.gone ? 'suspect' : 'ok';
}
