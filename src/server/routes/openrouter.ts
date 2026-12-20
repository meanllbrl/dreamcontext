/**
 * OpenRouter models (plan openrouter-modeller C3): search OpenRouter's live list and connect or
 * disconnect a model on this Mac. Behind the server's origin and token guard, like every
 * `/api/agent*` route. No reply ever holds the key: only `key: true/false`.
 *
 *   GET    /api/openrouter/models?q=        the live list, searched (D4)
 *   GET    /api/openrouter/connected        this Mac's connected models + key state
 *   POST   /api/openrouter/connected        { id } → connect (in the live list, supports tools)
 *   DELETE /api/openrouter/connected?id=    disconnect
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { sendError, sendJson } from '../middleware.js';
import { readCappedBody } from '../capped-body.js';
import { isAgentHost, isAgentRequest, isDesktop } from '../desktop.js';
import { asOpenRouterId } from '../../lib/model-id.js';
import { connectModel, connectedModels, disconnectModel, openRouterCatalog, searchModels, type OpenRouterModel } from '../../lib/openrouter/catalog.js';
import { openRouterKey } from '../../lib/openrouter/key.js';

/** At most this many search rows go back (the picker shows a short list). */
const MAX_ROWS = 40;

/** Same gate as `/api/agent-runtime/tools`: the owner's desktop or an agent of his. */
function allowed(req: IncomingMessage, res: ServerResponse): boolean {
  if (isAgentHost() && (isDesktop() || isAgentRequest(req))) return true;
  sendError(res, 403, 'desktop_only', 'OpenRouter models are desktop-only.');
  return false;
}

export interface OpenRouterModelWire extends OpenRouterModel { connected: boolean }

export async function handleOpenRouterModels(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!allowed(req, res)) return;
  const url = new URL(req.url ?? '/', 'http://x');
  const q = (url.searchParams.get('q') ?? '').slice(0, 80);
  const cat = await openRouterCatalog();
  const connected = new Set(connectedModels().map((m) => m.id));
  const rows: OpenRouterModelWire[] = searchModels(cat.models, q).slice(0, MAX_ROWS).map((m) => ({ ...m, connected: connected.has(m.id) }));
  sendJson(res, 200, { models: rows, total: cat.models.length, fetchedAt: cat.fetchedAt, stale: cat.stale, available: cat.models.length > 0 });
}

export async function handleOpenRouterConnected(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!allowed(req, res)) return;
  sendJson(res, 200, { models: connectedModels(), key: !!openRouterKey() });
}

export async function handleOpenRouterConnect(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!allowed(req, res)) return;
  const buf = await readCappedBody(req, 4096, () => sendError(res, 413, 'too_large', 'Request too large.'));
  if (!buf) return;
  let raw: unknown;
  try { raw = (JSON.parse(buf.toString('utf-8') || '{}') as { id?: unknown }).id; } catch { sendError(res, 400, 'invalid_json', 'Body must be JSON.'); return; }
  const id = asOpenRouterId(raw);
  if (!id) { sendError(res, 400, 'invalid_id', 'Not an OpenRouter model id.'); return; }
  const r = await connectModel(id);
  if (!r.ok) {
    const status = r.code === 'catalog_unavailable' ? 503 : r.code === 'write_failed' ? 500 : 400;
    sendError(res, status, r.code, r.message);
    return;
  }
  sendJson(res, 200, { model: r.model, already: r.already, models: connectedModels() });
}

export async function handleOpenRouterDisconnect(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!allowed(req, res)) return;
  const id = asOpenRouterId(new URL(req.url ?? '/', 'http://x').searchParams.get('id'));
  if (!id) { sendError(res, 400, 'invalid_id', 'Not an OpenRouter model id.'); return; }
  const removed = disconnectModel(id);
  sendJson(res, 200, { removed, models: connectedModels() });
}
