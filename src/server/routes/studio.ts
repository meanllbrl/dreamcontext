/**
 * Studio's routes (plan studio-video C7, C9, S1-S5). Reads use the dashboard's own session like
 * every whiteboard route; every write (render, a layer field, a brief) needs the owner's own page AND the owner key (`fromOwnerPage`): an agent's
 * curl, a script or the CLI is refused 403 `owner_page_only`. Files are served only through S1
 * (`resolveAssetFile`): raster images, video and audio, never SVG, always `nosniff`. On the phone
 * the project path is dropped and every write is refused by the route policy. Studio has no
 * generation of its own (owner, 9 Dec): Claude makes an image or a video in chat with his skills.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { statSync } from 'node:fs';
import { extname } from 'node:path';
import { parseJsonBody, sendError, sendJson } from '../middleware.js';
import { fileEtag, mediaContentType, REVALIDATE, serveMedia } from '../media.js';

const KEEP = 'private, max-age=31536000, immutable';
import { isPhoneSocket } from '../phone-origin.js';
import { fromOwnerPage, ownerRefusalMessage } from './assistant.js';
import { cleanFolders, patchStudio, resolveAssetFile } from '../../lib/studio/asset.js';
import { listVersions } from '../../lib/studio/versions.js';
import { libraryStateInSlices, assetState, assetHomeOf, posterStamp, type LibraryKind } from '../../lib/studio/state.js';
import { RenderError, startRender, type RenderKind } from '../../lib/studio/render.js';
import { studioBrief, type BriefIntent } from '../../lib/studio/pointer.js';
import { posterName } from '../../lib/studio/index.js';
import { layerState, writeLayerField } from '../../lib/studio/layers.js';
import { TimelineError } from '../../lib/studio/timeline.js';
import { PHONE_ONLY_MAC } from '../../lib/studio/view.js';

const IMAGE_TYPES: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,120}$/;

function ownerOnly(req: IncomingMessage, res: ServerResponse): boolean {
  if (fromOwnerPage(req)) return true;
  sendError(res, 403, 'owner_page_only', ownerRefusalMessage(req, 'only the owner\'s own click in Studio can do this'));
  return false;
}

function slugOf(params: Record<string, string>, res: ServerResponse): string | null {
  const slug = params.slug ?? '';
  if (!SLUG_RE.test(slug)) { sendError(res, 400, 'invalid', 'not an asset name'); return null; }
  return slug;
}

/** Stream one S1-resolved file: raster image, video or audio, never SVG, `nosniff`. */
function sendFile(req: IncomingMessage, res: ServerResponse, abs: string, keep = false): void {
  const ext = extname(abs).toLowerCase();
  const type = IMAGE_TYPES[ext] ?? mediaContentType(ext);
  if (!type) { sendError(res, 415, 'unsupported', 'not a media file Studio serves'); return; }
  let st;
  try { st = statSync(abs); } catch { sendError(res, 404, 'not_found', 'no such file'); return; }
  res.setHeader('X-Content-Type-Options', 'nosniff');
  serveMedia(req, res, abs, st.size, type, keep ? KEEP : REVALIDATE, fileEtag(st));
}

// ─── reads ───────────────────────────────────────────────────────────────────

/** `GET /api/studio/library?q=&kind=all|screen|image|video&folder=<name>&open=1` → also `folders: [{name, count}]`. */
export async function handleStudioLibrary(req: IncomingMessage, res: ServerResponse, _p: Record<string, string>, contextRoot: string): Promise<void> {
  const u = new URL(req.url ?? '/', 'http://x');
  const k = u.searchParams.get('kind') ?? 'all';
  const kind: LibraryKind = k === 'screen' || k === 'image' || k === 'video' ? k : 'all';
  try {
    sendJson(res, 200, { ...await libraryStateInSlices(contextRoot, { q: u.searchParams.get('q') ?? '', kind, folder: u.searchParams.get('folder'), open: u.searchParams.get('open') === '1' }), phone: isPhoneSocket(req) ? PHONE_ONLY_MAC : null });
  } catch (err) {
    sendError(res, 500, 'studio_library_failed', (err as Error).message);
  }
}

/** `GET /api/studio/assets/:slug` */
export async function handleStudioAsset(req: IncomingMessage, res: ServerResponse, params: Record<string, string>, contextRoot: string): Promise<void> {
  const slug = slugOf(params, res);
  if (!slug) return;
  const phone = isPhoneSocket(req);
  const state = assetState(contextRoot, slug, { phone });
  if (!state) { sendError(res, 404, 'not_found', `no Studio asset '${slug}'`); return; }
  const r = assetHomeOf(contextRoot, slug);
  const layers = 'home' in r && r.asset.kind === 'video' ? layerState(r.home, slug) : null;
  sendJson(res, 200, { ...state, layers, phone: phone ? PHONE_ONLY_MAC : null });
}

/** `GET /api/studio/assets/:slug/v/:n`: a version's file (range-served). */
export async function handleStudioVersionFile(req: IncomingMessage, res: ServerResponse, params: Record<string, string>, contextRoot: string): Promise<void> {
  const slug = slugOf(params, res);
  if (!slug) return;
  const n = Number(params.n);
  const r = assetHomeOf(contextRoot, slug);
  if (!('home' in r) || !Number.isInteger(n) || n < 1) { sendError(res, 404, 'not_found', 'no such version'); return; }
  const v = ['png', 'jpg', 'gif', 'webp', 'mp4', 'mov'].map((e) => resolveAssetFile(r.home, `${r.home.prefix}${n}.${e}`)).find(Boolean);
  if (!v) { sendError(res, 404, 'not_found', 'no such version'); return; }
  sendFile(req, res, v.abs);
}

/** `GET /api/studio/assets/:slug/path?n=`: where a version's file sits on disk (the shown one by default), for "Show in Finder". */
export async function handleStudioVersionPath(req: IncomingMessage, res: ServerResponse, params: Record<string, string>, contextRoot: string): Promise<void> {
  const slug = slugOf(params, res);
  if (!slug) return;
  const r = assetHomeOf(contextRoot, slug);
  const state = assetState(contextRoot, slug, { phone: false });
  if (!('home' in r) || !state) { sendError(res, 404, 'not_found', 'no such version'); return; }
  const asked = Number(new URL(req.url ?? '', 'http://x').searchParams.get('n'));
  const n = Number.isInteger(asked) && asked > 0 ? asked : state.current ?? state.versions[state.versions.length - 1]?.n;
  const v = typeof n === 'number' ? ['png', 'jpg', 'gif', 'webp', 'mp4', 'mov'].map((e) => resolveAssetFile(r.home, `${r.home.prefix}${n}.${e}`)).find(Boolean) : null;
  if (!v) { sendError(res, 404, 'not_found', 'no such version'); return; }
  sendJson(res, 200, { path: v.abs });
}

/** `GET /api/studio/assets/:slug/thumb/:n`: a version's poster (small JPEG). */
export async function handleStudioThumb(req: IncomingMessage, res: ServerResponse, params: Record<string, string>, contextRoot: string): Promise<void> {
  const slug = slugOf(params, res);
  if (!slug) return;
  const n = Number(params.n);
  const r = assetHomeOf(contextRoot, slug);
  if (!('home' in r) || !Number.isInteger(n) || n < 1) { sendError(res, 404, 'not_found', 'no such poster'); return; }
  const f = resolveAssetFile(r.home, `local:${posterName(r.home, n)}`);
  if (!f) { sendError(res, 404, 'not_found', 'no such poster'); return; }
  const t = new URL(req.url ?? '/', 'http://x').searchParams.get('t');
  // The URL names the poster's file time: while it matches, the browser keeps the picture for good (no revalidation per tile).
  sendFile(req, res, f.abs, !!t && t === String(posterStamp(f.abs)));
}

/** `GET /api/studio/assets/:slug/file?path=local:…|public:…|r5.mp4`: any S1 file (layer audio, refs, results). */
export async function handleStudioFile(req: IncomingMessage, res: ServerResponse, params: Record<string, string>, contextRoot: string): Promise<void> {
  const slug = slugOf(params, res);
  if (!slug) return;
  const path = new URL(req.url ?? '/', 'http://x').searchParams.get('path') ?? '';
  const r = assetHomeOf(contextRoot, slug);
  if (!('home' in r)) { sendError(res, 404, 'not_found', 'no such asset'); return; }
  const f = path ? resolveAssetFile(r.home, path) : null;
  if (!f) { sendError(res, 404, 'not_found', 'no such file in this asset'); return; }
  sendFile(req, res, f.abs);
}

// ─── writes (owner's own page only) ─────────────────────────────────────────

/** `POST /api/studio/assets/:slug/render` `{kind: preview|export}` */
export async function handleStudioRender(req: IncomingMessage, res: ServerResponse, params: Record<string, string>, contextRoot: string): Promise<void> {
  if (!ownerOnly(req, res)) return;
  const slug = slugOf(params, res);
  if (!slug) return;
  const body = await parseJsonBody(req);
  const kind: RenderKind = body?.kind === 'export' ? 'export' : 'preview';
  try {
    sendJson(res, 202, { job: await startRender(contextRoot, slug, kind, 'owner') });
  } catch (err) {
    if (err instanceof RenderError) {
      const status = err.code === 'already_rendering' ? 409 : err.code === 'not_found' ? 404 : 400;
      sendError(res, status, err.code, err.message);
      return;
    }
    sendError(res, 500, 'render_failed', (err as Error).message);
  }
}

/** `POST /api/studio/assets/:slug/layers/:id` `{field, value}` (C4: hidden | muted | volume | src, drives: true only). */
export async function handleStudioLayer(req: IncomingMessage, res: ServerResponse, params: Record<string, string>, contextRoot: string): Promise<void> {
  if (!ownerOnly(req, res)) return;
  const slug = slugOf(params, res);
  if (!slug) return;
  const body = await parseJsonBody(req);
  const r = assetHomeOf(contextRoot, slug);
  if (!('home' in r)) { sendError(res, 404, 'not_found', 'no such asset'); return; }
  try {
    await writeLayerField(r.home, params.id ?? '', String(body?.field ?? ''), body?.value);
    sendJson(res, 200, { layers: layerState(r.home, slug) });
  } catch (err) {
    if (err instanceof TimelineError) { sendError(res, 400, 'invalid', err.message); return; }
    sendError(res, 500, 'layer_failed', (err as Error).message);
  }
}

/** `POST /api/studio/brief` `{intent: new|add-existing, kind: image|video, text}` → `{prompt, title}` */
export async function handleStudioBrief(req: IncomingMessage, res: ServerResponse, _p: Record<string, string>, contextRoot: string): Promise<void> {
  if (!ownerOnly(req, res)) return;
  const body = await parseJsonBody(req);
  const intent: BriefIntent | null = body?.intent === 'new' || body?.intent === 'add-existing' ? body.intent : null;
  const kind = body?.kind === 'image' || body?.kind === 'video' ? body.kind : null;
  const text = typeof body?.text === 'string' ? body.text : '';
  if (!intent || !kind || !text.trim() || text.length > 4000) { sendError(res, 400, 'invalid', 'Send {intent: new|add-existing, kind: image|video, text}.'); return; }
  sendJson(res, 200, studioBrief(contextRoot, intent, kind, text));
}

/**
 * `POST /api/studio/assets/:slug/folders` `{add?: name, remove?: name}` → `{folders}`: the owner
 * files an asset (wgordr 3; an asset can sit in several). The agent's side is `studio folder`.
 */
export async function handleStudioFolders(req: IncomingMessage, res: ServerResponse, params: Record<string, string>, contextRoot: string): Promise<void> {
  if (!ownerOnly(req, res)) return;
  const slug = slugOf(params, res);
  if (!slug) return;
  const body = await parseJsonBody(req);
  const r = assetHomeOf(contextRoot, slug);
  if (!('home' in r)) { sendError(res, 404, 'not_found', 'no such asset'); return; }
  const add = typeof body?.add === 'string' ? cleanFolders([body.add])[0] : undefined;
  const remove = typeof body?.remove === 'string' ? body.remove.trim().toLowerCase() : undefined;
  if (!add && !remove) { sendError(res, 400, 'invalid', 'Send {add: <folder>} or {remove: <folder>}.'); return; }
  let next = (r.asset.folders ?? []).filter((f) => !remove || f.toLowerCase() !== remove);
  if (add) next = cleanFolders([...next, add]);
  try {
    const a = await patchStudio(contextRoot, slug, { folders: next.length ? next : null });
    sendJson(res, 200, { folders: a.folders ?? [] });
  } catch (err) {
    sendError(res, 400, 'invalid', (err as Error).message);
  }
}

/** `POST /api/studio/assets/:slug/current` `{n}` → `{current}`: the version Studio shows first ("v1'e dön"). */
export async function handleStudioCurrent(req: IncomingMessage, res: ServerResponse, params: Record<string, string>, contextRoot: string): Promise<void> {
  if (!ownerOnly(req, res)) return;
  const slug = slugOf(params, res);
  if (!slug) return;
  const body = await parseJsonBody(req);
  const r = assetHomeOf(contextRoot, slug);
  if (!('home' in r)) { sendError(res, 404, 'not_found', 'no such asset'); return; }
  const ns = listVersions(r.home).map((v) => v.n);
  const n = Number(body?.n);
  if (!Number.isInteger(n) || !ns.includes(n)) { sendError(res, 400, 'invalid', 'no such version'); return; }
  try {
    await patchStudio(contextRoot, slug, { current: n === ns[ns.length - 1] ? null : n });
    sendJson(res, 200, { current: n });
  } catch (err) {
    sendError(res, 400, 'invalid', (err as Error).message);
  }
}
