import { IncomingMessage, ServerResponse } from 'node:http';
import { monitorEventLoopDelay, type IntervalHistogram } from 'node:perf_hooks';
import { sendJson } from '../middleware.js';
import { dreamcontextVersion } from '../../lib/manifest.js';
import { getUpgradeReadyVersion } from '../lifecycle.js';
import { anyChatBusy } from '../chat-activity.js';
import { getUpgradeRun } from '../upgrade-job.js';
import { selfUpdateInFlight } from '../../lib/self-update.js';
import { isPhoneSocket } from '../phone-origin.js';
import { countWorkingAgents } from '../chat-park.js';
import { hasValidDeviceSession } from '../handsfree-auth.js';
import { recallWorkerState } from '../recall-worker/client.js';

/**
 * LEGACY capability list, kept only so OLDER dashboard bundles (which compare
 * against it) don't false-positive their stale-server banner against a new
 * server. Version skew is now detected by the `version` field below — an exact
 * bundle↔server version handshake — plus the server-side version-drift watch
 * that exits an upgraded-under server outright (lifecycle.ts). Do NOT extend
 * this list for new routes; it proved unmaintainable (the tasks.token routes
 * shipped in v0.10.0 without an entry, so the banner never fired and users hit
 * raw "No route" errors).
 */
/**
 * The event loop's delay, read only by the load measurement (`verify:refetch-load`, plan
 * yeniden-indirme-kok C8) and only when the server runs under `DC_VERIFY=1`: the histogram starts
 * at the first health read and `?eventLoop=reset` starts a fresh window.
 */
let loopDelay: IntervalHistogram | null = null;
function eventLoopReading(reset: boolean): { p50Ms: number; p95Ms: number; maxMs: number; samples: number } | undefined {
  if (process.env.DC_VERIFY !== '1') return undefined;
  if (!loopDelay) { loopDelay = monitorEventLoopDelay({ resolution: 10 }); loopDelay.enable(); }
  const ms = (ns: number) => Math.round(ns / 1e4) / 100;
  const out = { p50Ms: ms(loopDelay.percentile(50)), p95Ms: ms(loopDelay.percentile(95)), maxMs: ms(loopDelay.max), samples: loopDelay.count };
  if (reset) loopDelay.reset();
  return out;
}

const CAPABILITIES = [
  'tasks.members',
  'tasks.delete',
  'tasks.sync',
  'tasks.sync-status',
  'tasks.sync-test',
  'config.task-backend',
  'tasks.containers',
  'tasks.provision',
  'tasks.token',
  'tasks.token-status',
];

export async function handleHealthGet(
  req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  if (isPhoneSocket(req)) {
    // Mac mode's phone listener: public through the tunnel. A paired phone gets the build
    // version only (its stale-server check); anyone else gets `{ok:true}` and nothing that tells
    // a scanner of a permanent address which build runs there (D10). No context root, no
    // capabilities; the gate stamps the reachability probe's value as a header either way.
    sendJson(res, 200, hasValidDeviceSession(req) ? { version: dreamcontextVersion() } : { ok: true });
    return;
  }
  sendJson(res, 200, {
    ok: true,
    contextRoot,
    capabilities: CAPABILITIES,
    // The version this PROCESS is running (not what's on disk) — the bundle
    // and ensure-dashboard compare it against their own to detect skew.
    version: dreamcontextVersion(),
    // Desktop self-heal: the newer on-disk version when an upgrade landed under
    // this running server (else null). The bundle uses it to offer a relaunch of the
    // app onto the new version (the owner's click) without any manual quit/reopen. Still held
    // back while an upgrade run is going (the relaunch would reap it); a chat mid-turn no longer
    // hides it, because the Relaunch click asks the owner first (`agentsWorking`).
    upgradeReady: relaunchableUpgrade(getUpgradeReadyVersion(), () => false),
    // Live tabs mid-work (a turn, a question, background tasks). A Relaunch click while
    // this is above zero asks the owner first, so an update never cuts an agent off unseen.
    agentsWorking: countWorkingAgents(),
    // Why the recall worker is held down (`version_mismatch`, `crash_loop`, `entry_missing`), else null:
    // recall then runs its fallbacks (the hook's own list, a keyword search, original images).
    recallWorkerDown: recallWorkerState().down,
    eventLoop: eventLoopReading(new URL(req.url ?? '/', 'http://x').searchParams.get('eventLoop') === 'reset'),
  });
}

/**
 * The relaunch quits the app, which reaps the server's whole process group: every chat process,
 * and the `upgrade --yes` job itself, still refreshing projects after npm already rewrote the
 * package.json the ready watch reads. So the upgrade is reported only while no in-app chat is
 * mid-turn AND no upgrade run (the badge's or the self-update's) is still going; the next health
 * poll after both settle brings it, and the relaunch countdown, back.
 */
export function relaunchableUpgrade(
  ready: string | null,
  busy: () => boolean = anyChatBusy,
  upgrading: () => boolean = () => getUpgradeRun()?.state === 'running' || selfUpdateInFlight(),
): string | null {
  if (!ready) return null;
  if (upgrading()) return null;
  return busy() ? null : ready;
}
