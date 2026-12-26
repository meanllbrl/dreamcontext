import type { IncomingMessage } from 'node:http';
import { isScratchHome } from '../lib/scratch-home.js';
import { hasValidDeviceSession } from './handsfree-auth.js';
import { isLoopbackPeer } from './network-auth.js';
import { isPhoneSocket, isShareSocket } from './phone-origin.js';

/**
 * Shared desktop-gate for server routes.
 *
 * The desktop Rust shell exports `DREAMCONTEXT_DESKTOP=1`; interactive-shell and
 * privileged local features (agent terminal, file drop, session roster, the
 * brain cloud-sync routes) only exist inside the desktop app and 403 otherwise.
 *
 * `src/server/` is flat (no `lib/` sub-dir), so this lives at the server root.
 * It is DISTINCT from `dashboard/src/lib/desktop.ts`, which detects the desktop
 * shell client-side.
 */
export function isDesktop(): boolean {
  return process.env.DREAMCONTEXT_DESKTOP === '1';
}

/**
 * May this server hold the Mac's one phone connection (its address, tunnel, App hosts, widgets)?
 * Only the server the app itself started. An agent's shell inherits DREAMCONTEXT_DESKTOP=1, so a
 * `dreamcontext dashboard` it opens looks like the app and used to take the address from it. A
 * trial home (a temp folder) has its own address, or none, and is free to.
 */
export function ownsPhoneConnection(env: NodeJS.ProcessEnv = process.env, ppid: number = process.ppid, home?: string): boolean {
  return env.DREAMCONTEXT_DESKTOP === '1' && (ppid === Number(env.DREAMCONTEXT_PARENT_PID) || isScratchHome(home));
}

/** A server that hosts agents: the desktop app. */
export function isAgentHost(): boolean {
  return isDesktop();
}

/**
 * May this request drive an agent surface? On the desktop: a loopback peer. On a Mac-mode phone
 * socket, where cloudflared makes every request loopback, only a live Mac device session counts.
 */
export function isAgentRequest(req: IncomingMessage): boolean {
  // A live-link guest never drives an agent surface (shares/listener.ts).
  if (isShareSocket(req)) return false;
  if (isPhoneSocket(req)) return hasValidDeviceSession(req);
  return isDesktop() && isLoopbackPeer(req);
}
