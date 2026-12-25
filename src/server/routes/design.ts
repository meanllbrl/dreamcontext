/**
 * The Design tab's routes (C5): `GET /api/design/state` (the one summary the tab draws from) and
 * `GET /api/design/rev` (the cheap change signal it polls). Same owner session as every whiteboard
 * route; a share link never reaches them. A board that cannot be read is a `problems` row, never a 500.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { parseJsonBody, sendJson } from '../middleware.js';
import { createFlow, initSystem } from '../../lib/whiteboards/design-roles.js';
import { designRev, designStateInSlices } from '../../lib/whiteboards/design-state.js';
import { designCardPage, designSpecimen, designThemes } from '../../lib/whiteboards/design-pages.js';
import { coverJpeg, coverPlan } from '../../lib/whiteboards/design-covers.js';
import { sendWhiteboardError } from './whiteboards.js';

export async function handleDesignState(_req: IncomingMessage, res: ServerResponse, _params: Record<string, string>, contextRoot: string): Promise<void> {
  try {
    sendJson(res, 200, await designStateInSlices(contextRoot));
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

/**
 * `GET /api/design/cover/:slug/:card?k=<flow cover key>`: one screen card as a small JPEG (Studio's
 * gallery covers). Under its cover key the browser keeps it for good (the key changes when
 * anything the screen is drawn from changes); its ETag is the page's own hash. 503 when this
 * machine has no browser to draw it: the gallery then shows the live page.
 */
export async function handleDesignCover(req: IncomingMessage, res: ServerResponse, params: Record<string, string>, contextRoot: string): Promise<void> {
  try {
    const keyed = !!new URL(req.url ?? '/', 'http://x').searchParams.get('k');
    const plan = coverPlan(contextRoot, params.slug, params.card);
    if (!plan) { sendJson(res, 404, { error: 'not_found', message: `no design card '${params.card}' on '${params.slug}'` }); return; }
    const etag = `"${plan.hash}"`;
    const cache = keyed ? 'private, max-age=31536000, immutable' : 'private, no-cache';
    if (req.headers['if-none-match'] === etag) { res.writeHead(304, { ETag: etag, 'Cache-Control': cache }); res.end(); return; }
    const cover = await coverJpeg(contextRoot, params.slug, params.card, { plan });
    if (!cover) { sendJson(res, 503, { error: 'no_cover', message: 'this machine has no browser to draw screen covers with' }); return; }
    res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': cover.jpeg.length, ETag: `"${cover.hash}"`, 'Cache-Control': cache, 'X-Content-Type-Options': 'nosniff' });
    res.end(cover.jpeg);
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
    const folder = typeof body?.folder === 'string' ? body.folder.trim() : '';
    sendJson(res, 201, await createFlow(contextRoot, name, { folder: folder || null }));
  } catch (err) {
    sendWhiteboardError(res, err);
  }
}
