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
import { designChanges, markSeen } from '../../lib/whiteboards/design-changes.js';
import { SCREEN_KEY_RE } from '../../lib/whiteboards/design-shown.js';
import { listWhiteboards, resolveWhiteboardPath } from '../../lib/whiteboards/store.js';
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

/** `GET /api/design/page/:slug/:card[?version=n]`: one screen card drawn as its page (C5's screens
 *  point at cards), or as that kept version of its screen drew it. */
export async function handleDesignPage(req: IncomingMessage, res: ServerResponse, params: Record<string, string>, contextRoot: string): Promise<void> {
  try {
    const raw = new URL(req.url ?? '/', 'http://x').searchParams.get('version');
    const version = raw === null ? undefined : Number(raw);
    if (version !== undefined && (!Number.isInteger(version) || version < 1)) { sendJson(res, 400, { error: 'invalid', message: 'version is a number from 1' }); return; }
    const page = designCardPage(contextRoot, params.slug, params.card, version);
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

/**
 * `GET /api/design/changes/:flow?screens=a,b`: what a card of this board shows. `role` says which
 * face it has (a `flow` with screens is Studio's viewer, `system` its Components); `screens` are the
 * named ones, else the new and changed ones (design-changes.ts). A read: it marks nothing as seen.
 */
export async function handleDesignChanges(req: IncomingMessage, res: ServerResponse, params: Record<string, string>, contextRoot: string): Promise<void> {
  try {
    resolveWhiteboardPath(contextRoot, params.flow);
    const board = listWhiteboards(contextRoot).find((b) => b.slug === params.flow);
    const role = board?.role ?? null;
    const named = (new URL(req.url ?? '/', 'http://x').searchParams.get('screens') ?? '').split(',').map((k) => k.trim()).filter((k) => SCREEN_KEY_RE.test(k));
    const c = role === 'flow' ? await designChanges(contextRoot, params.flow, named) : null;
    sendJson(res, 200, { role, title: board?.name ?? params.flow, screens: c?.screens ?? [], source: c?.source ?? null });
  } catch (err) {
    sendWhiteboardError(res, err);
  }
}

/** `POST /api/design/seen` `{flow, key, size}`: the owner has had this screen in front of him. */
export async function handleDesignSeen(req: IncomingMessage, res: ServerResponse, _params: Record<string, string>, contextRoot: string): Promise<void> {
  const body = await parseJsonBody(req);
  const flow = typeof body?.flow === 'string' ? body.flow : '';
  const key = typeof body?.key === 'string' ? body.key : '';
  const size = body?.size === 'phone' || body?.size === 'tablet' || body?.size === 'desktop' ? body.size : undefined;
  if (!flow || !SCREEN_KEY_RE.test(key)) { sendJson(res, 400, { error: 'invalid', message: 'Send {flow, key, size}.' }); return; }
  try {
    const ok = await markSeen(contextRoot, flow, key, size);
    sendJson(res, ok ? 200 : 404, ok ? { ok: true } : { error: 'not_found', message: `no screen '${key}' in '${flow}'` });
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
