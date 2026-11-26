/**
 * The board chats (task tahtada-ajanla-calisma, C5): this Mac's small chats on the whiteboard,
 * one whole card per write. The store is `lib/whiteboards/board-chats.ts`.
 *
 *   GET    /api/board-chats       → { cards, tombstones }
 *   PUT    /api/board-chats/:id   { card } → { ok, dropped }   (410 closed, 413 too big)
 *   DELETE /api/board-chats/:id   → { ok }                      (an absent id succeeds)
 */
import { IncomingMessage, ServerResponse } from 'node:http';
import { parseJsonBody, sendError, sendJson } from '../middleware.js';
import { BoardChatError, deleteBoardChat, putBoardChat, readBoardChats } from '../../lib/whiteboards/board-chats.js';
import { readQuickJob } from '../../lib/whiteboards/quick-edit-jobs.js';
import { whiteboardSlugs } from '../../lib/whiteboards/store.js';

function fail(res: ServerResponse, err: unknown, tag: string): void {
  if (err instanceof BoardChatError) { sendError(res, err.status, err.code, err.message); return; }
  console.error(`[board-chats] ${tag} failed:`, err);
  sendError(res, 500, 'write_failed', 'The board chats could not be written.');
}

export async function handleBoardChatsGet(_req: IncomingMessage, res: ServerResponse, _params: Record<string, string>, contextRoot: string): Promise<void> {
  try {
    sendJson(res, 200, readBoardChats(contextRoot, (board, job) => readQuickJob(contextRoot, board, job) !== null));
  } catch (err) {
    fail(res, err, 'read');
  }
}

export async function handleBoardChatPut(req: IncomingMessage, res: ServerResponse, params: Record<string, string>, contextRoot: string): Promise<void> {
  const body = await parseJsonBody(req);
  if (!body) { sendError(res, 400, 'invalid_body', 'Request body must be valid JSON.'); return; }
  let boards: Set<string> | null;
  // A failed or empty listing never prunes (review r1): `boardFiles` answers [] on a read error,
  // and an empty set would delete every card of every board.
  try { boards = new Set(whiteboardSlugs(contextRoot)); } catch { boards = null; }
  if (boards && boards.size === 0) boards = null;
  try {
    const { dropped } = putBoardChat(contextRoot, params.id, body.card, boards);
    sendJson(res, 200, { ok: true, dropped });
  } catch (err) {
    fail(res, err, 'write');
  }
}

export async function handleBoardChatDelete(_req: IncomingMessage, res: ServerResponse, params: Record<string, string>, contextRoot: string): Promise<void> {
  try {
    deleteBoardChat(contextRoot, params.id);
    sendJson(res, 200, { ok: true });
  } catch (err) {
    fail(res, err, 'delete');
  }
}
