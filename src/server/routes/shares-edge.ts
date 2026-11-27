/**
 * The edge copy's owner routes (plan tahta-uyku-kopya C1-WIRE, D10, D22, D23, G2).
 *
 *  - `GET /api/shares/edge`: this Mac's desktop app. `{connected, protected, account?, address?,
 *    version?, usage, lastError?, pendingRevokes}`; never the token, the account id or the
 *    namespace id. Asks the Worker's health once (D23: a spent daily limit shows in the sheet).
 *  - `POST /api/shares/edge/connect` `{token}` (at most 2 KB): the owner's own page only
 *    (`fromOwnerPage`), never the CLI or an agent: it puts a key to his account on this Mac and
 *    deploys to it. The guard (D12) is written first; connect refuses while it is not in place.
 *  - `POST /api/shares/edge/disconnect`: any local caller (it only narrows). 409 `open_copies`
 *    while a copy-backed link of this install is open here or in a live peer server.
 *
 * Over any tunnel the main listener's `cf-*` backstop refuses all three; the phone's route policy
 * denies them; an app's gateway denies `/api/shares*` for everyone (page-routes.ts).
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { sendError, sendJson } from '../middleware.js';
import { requireLocalDesktop } from './agent-spawn-shared.js';
import { fromOwnerPage, ownerRefusalMessage } from './assistant.js';
import type { Router } from '../router.js';
import { listVaults } from '../../lib/vaults.js';
import { shareEdgeProtection } from '../../lib/claude-settings.js';
import { readDreamcontextVersionFromDisk } from '../../lib/manifest.js';
import { CONNECT_BODY_MAX_BYTES, type EdgeStatus } from '../../lib/shares/edge/contract.js';
import { publicCredentials } from '../../lib/shares/edge/credentials.js';
import { connectEdge, disconnectEdge, EdgeConnectError, edgeErrorOf } from '../../lib/shares/edge/deploy.js';
import { usageToday } from '../../lib/shares/edge/usage.js';
import { edgeCopies, type EdgeCopies } from '../../lib/shares/edge/publish.js';
import { shareDeps } from '../shares/registry.js';

let keeper: EdgeCopies = edgeCopies;
/** Tests only: a copy keeper over a fake account. */
export function setEdgeCopiesForTests(k: EdgeCopies | null): void {
  keeper = k ?? edgeCopies;
}

function noStore(res: ServerResponse): void {
  res.setHeader('Cache-Control', 'no-store');
}

/** C1-WIRE: what the sheet reads. Never the token, account id or namespace id. */
export async function edgeStatus(opts: { health?: boolean } = {}): Promise<EdgeStatus> {
  const home = shareDeps().home;
  const prot = shareEdgeProtection(listVaults(home), home);
  const creds = keeper.credentials();
  if (creds && opts.health) await keeper.checkHealth().catch(() => false);
  const usage = usageToday(home);
  const lastError = keeper.error();
  return {
    connected: creds !== null,
    protected: prot.protected,
    ...(prot.unprotected.length ? { unprotected: prot.unprotected } : {}),
    ...(creds ? { ...publicCredentials(creds), version: readDreamcontextVersionFromDisk() } : {}),
    usage: { writes: usage.writes, day: usage.day },
    ...(lastError ? { lastError } : {}),
    pendingRevokes: keeper.pendingRevokes(),
  };
}

/** The connect body, read whole only up to 2 KB (the token is short; anything longer is refused). */
function readSmallBody(req: IncomingMessage, max: number): Promise<string | null> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    const finish = (v: string | null): void => { if (!done) { done = true; resolve(v); } };
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > max) { req.destroy(); finish(null); return; }
      chunks.push(c);
    });
    req.on('end', () => finish(Buffer.concat(chunks).toString('utf8')));
    req.on('error', () => finish(null));
  });
}

export async function handleEdgeStatus(req: IncomingMessage, res: ServerResponse): Promise<void> {
  noStore(res);
  if (!requireLocalDesktop(req, res)) return;
  sendJson(res, 200, await edgeStatus({ health: true }));
}

export async function handleEdgeConnect(req: IncomingMessage, res: ServerResponse): Promise<void> {
  noStore(res);
  if (!requireLocalDesktop(req, res)) { req.resume(); return; }
  if (!fromOwnerPage(req)) {
    req.resume();
    sendError(res, 403, 'owner_page_only', ownerRefusalMessage(req, 'Only the owner\'s own page can connect Cloudflare (a click in the dreamcontext app\'s share sheet).'));
    return;
  }
  const raw = await readSmallBody(req, CONNECT_BODY_MAX_BYTES);
  let token: unknown = null;
  try { token = raw === null ? null : (JSON.parse(raw) as { token?: unknown }).token; } catch { token = null; }
  if (typeof token !== 'string') { sendJson(res, 400, { error: 'token_format' }); return; }
  try {
    await connectEdge(token.trim(), { home: shareDeps().home });
    keeper.reload();
    sendJson(res, 200, await edgeStatus());
  } catch (e) {
    keeper.reload();
    const code = edgeErrorOf(e);
    const unprotected = e instanceof EdgeConnectError && e.unprotected.length ? { unprotected: e.unprotected } : {};
    sendJson(res, 400, { error: code === 'budget' || code === 'not_connected' || code === 'edge_exhausted' ? 'cloudflare_unreachable' : code, ...unprotected });
  }
}

export async function handleEdgeDisconnect(req: IncomingMessage, res: ServerResponse): Promise<void> {
  noStore(res);
  if (!requireLocalDesktop(req, res)) { req.resume(); return; }
  req.resume();
  if (keeper.openCount() > 0) { sendJson(res, 409, { error: 'open_copies' }); return; }
  try {
    await disconnectEdge({ home: shareDeps().home });
    keeper.reload();
    sendJson(res, 200, await edgeStatus());
  } catch (e) {
    if (e instanceof EdgeConnectError && e.code === 'open_copies') { sendJson(res, 409, { error: 'open_copies' }); return; }
    sendJson(res, 502, { error: edgeErrorOf(e) });
  }
}

export function registerShareEdgeRoutes(router: Router): void {
  router.get('/api/shares/edge', handleEdgeStatus);
  router.post('/api/shares/edge/connect', handleEdgeConnect);
  router.post('/api/shares/edge/disconnect', handleEdgeDisconnect);
}
