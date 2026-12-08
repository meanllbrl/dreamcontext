/**
 * The Design tab's routes (C5): `GET /api/design/state` (the one summary the tab draws from) and
 * `GET /api/design/rev` (the cheap change signal it polls). Same owner session as every whiteboard
 * route; a share link never reaches them. A board that cannot be read is a `problems` row, never a 500.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { sendJson } from '../middleware.js';
import { designRev, designState } from '../../lib/whiteboards/design-state.js';

export async function handleDesignState(_req: IncomingMessage, res: ServerResponse, _params: Record<string, string>, contextRoot: string): Promise<void> {
  try {
    sendJson(res, 200, designState(contextRoot));
  } catch (err) {
    sendJson(res, 500, { error: 'design_state_failed', message: (err as Error).message });
  }
}

export async function handleDesignRev(_req: IncomingMessage, res: ServerResponse, _params: Record<string, string>, contextRoot: string): Promise<void> {
  try {
    sendJson(res, 200, { rev: designRev(contextRoot) });
  } catch (err) {
    sendJson(res, 500, { error: 'design_rev_failed', message: (err as Error).message });
  }
}
