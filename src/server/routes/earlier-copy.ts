import type { IncomingMessage, ServerResponse } from 'node:http';
import { closeEarlierCopy, earlierCopy } from '../orphan-chats.js';
import { parseJsonBody, sendError, sendJson } from '../middleware.js';
import { WINDOW_TOKEN_HEADER } from '../../lib/window-control.js';
import { UUID_RE } from '../../lib/agent-session-map.js';
import { fromOwnerPage, ownerRefusalMessage } from './assistant.js';
import { isLoopback } from './agent-spawn-shared.js';

/**
 * Why a chat still says "Reconnecting…" after a server died hard: an earlier process holds it
 * (server/orphan-chats.ts). The window asks while it waits, and offers the owner one button.
 *
 *  - `GET /api/agent/earlier-copy?claudeId=<id>`: `{ state, closable }`, reads only.
 *  - `POST /api/agent/earlier-copy/close { claudeId, running? }`: ends it. The owner's own window
 *    only (`fromOwnerPage`): never an agent, never a phone or a guest. One that still works is
 *    ended only with `running: true`, the owner's second word; without it 409 `turn_running`.
 */

type Params = Record<string, string>;

/** GET /api/agent/earlier-copy */
export async function handleEarlierCopy(req: IncomingMessage, res: ServerResponse, _params: Params, contextRoot: string | null): Promise<void> {
  const id = new URL(req.url || '/', 'http://localhost').searchParams.get('claudeId') ?? '';
  if (!isLoopback(req) || !contextRoot || !UUID_RE.test(id)) { sendJson(res, 200, { state: 'none', closable: false }); return; }
  sendJson(res, 200, await earlierCopy(contextRoot, id));
}

/** POST /api/agent/earlier-copy/close */
export async function handleEarlierCopyClose(req: IncomingMessage, res: ServerResponse, _params: Params, contextRoot: string | null): Promise<void> {
  if (!isLoopback(req) || req.headers[WINDOW_TOKEN_HEADER] !== undefined || !fromOwnerPage(req)) {
    sendError(res, 403, 'owner_only', ownerRefusalMessage(req, 'Only the owner can close an earlier process, from the app itself.'));
    return;
  }
  const body = ((await parseJsonBody(req)) ?? {}) as Record<string, unknown>;
  const id = typeof body.claudeId === 'string' ? body.claudeId : '';
  if (!contextRoot || !UUID_RE.test(id)) { sendError(res, 400, 'invalid_args', 'claudeId is a chat of this project.'); return; }
  const r = await closeEarlierCopy(contextRoot, id, body.running === true);
  if (r === 'gone') { sendJson(res, 200, { ok: true }); return; }
  if (r === 'running') { sendError(res, 409, 'turn_running', 'It is still working.'); return; }
  sendError(res, 409, 'not_closed', 'That process could not be closed. The chat goes on by itself when it ends.');
}
