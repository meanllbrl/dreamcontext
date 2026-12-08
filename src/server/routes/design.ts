/**
 * The Design tab's routes (C5): `GET /api/design/state` (the one summary the tab draws from) and
 * `GET /api/design/rev` (the cheap change signal it polls). Same owner session as every whiteboard
 * route; a share link never reaches them. A board that cannot be read is a `problems` row, never a 500.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { parseJsonBody, sendJson } from '../middleware.js';
import { createFlow, initSystem } from '../../lib/whiteboards/design-roles.js';
import { setWhiteboardGroup } from '../../lib/whiteboards/store.js';
import { designRev, designState } from '../../lib/whiteboards/design-state.js';
import { designCardPage, designSpecimen, designThemes } from '../../lib/whiteboards/design-pages.js';
import { sendWhiteboardError } from './whiteboards.js';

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

/** `GET /api/design/page/:slug/:card`: one screen card drawn as its page (C5's screens point at cards). */
export async function handleDesignPage(_req: IncomingMessage, res: ServerResponse, params: Record<string, string>, contextRoot: string): Promise<void> {
  try {
    const page = designCardPage(contextRoot, params.slug, params.card);
    if (!page) { sendJson(res, 404, { error: 'not_found', message: `no design card '${params.card}' on '${params.slug}'` }); return; }
    sendJson(res, 200, page);
  } catch (err) {
    sendWhiteboardError(res, err);
  }
}

/** `GET /api/design/specimen/:master?theme=`: a system master in every variant and state, one theme. */
export async function handleDesignSpecimen(req: IncomingMessage, res: ServerResponse, params: Record<string, string>, contextRoot: string): Promise<void> {
  try {
    const theme = new URL(req.url ?? '/', 'http://x').searchParams.get('theme');
    const spec = designSpecimen(contextRoot, params.master, theme);
    if (!spec) { sendJson(res, 404, { error: 'not_found', message: `the design system has no master '${params.master}'` }); return; }
    sendJson(res, 200, spec);
  } catch (err) {
    sendWhiteboardError(res, err);
  }
}

/** `GET /api/design/themes`: the system's themes, token by token. */
export async function handleDesignThemes(_req: IncomingMessage, res: ServerResponse, _params: Record<string, string>, contextRoot: string): Promise<void> {
  try {
    sendJson(res, 200, designThemes(contextRoot) ?? { themes: [], rows: [] });
  } catch (err) {
    sendWhiteboardError(res, err);
  }
}

/** `POST /api/design/system`: the empty state's "Start empty": the project's one system (a second finds it). */
export async function handleDesignSystemInit(_req: IncomingMessage, res: ServerResponse, _params: Record<string, string>, contextRoot: string): Promise<void> {
  try {
    sendJson(res, 200, await initSystem(contextRoot, {}));
  } catch (err) {
    sendWhiteboardError(res, err);
  }
}

/** `POST /api/design/flows` `{name, folder?}`: a new flow taking the system's theme, in a sidebar folder when named. */
export async function handleDesignFlowCreate(req: IncomingMessage, res: ServerResponse, _params: Record<string, string>, contextRoot: string): Promise<void> {
  const body = await parseJsonBody(req);
  const name = typeof body?.name === 'string' ? body.name.trim() : '';
  if (!name || name.length > 200) { sendJson(res, 400, { error: 'invalid', message: 'Send {name}: 1-200 characters.' }); return; }
  try {
    const flow = await createFlow(contextRoot, name);
    const folder = typeof body?.folder === 'string' ? body.folder.trim() : '';
    if (folder) await setWhiteboardGroup(contextRoot, flow.slug, folder, { by: 'owner' });
    sendJson(res, 201, flow);
  } catch (err) {
    sendWhiteboardError(res, err);
  }
}
