/**
 * Studio's routes (plan studio-video C7, C9, S1-S5). Reads use the dashboard's own session like
 * every whiteboard route; every write (render, a layer field, a brief, a generation proposal, its
 * dismissal, its run) needs the owner's own page AND the owner key (`fromOwnerPage`): an agent's
 * curl, a script or the CLI is refused 403 `owner_page_only`. Files are served only through S1
 * (`resolveAssetFile`): raster images, video and audio, never SVG, always `nosniff`. On the phone
 * the project path is dropped and every write is refused by the route policy.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { statSync } from 'node:fs';
import { extname } from 'node:path';
import { parseJsonBody, sendError, sendJson } from '../middleware.js';
import { fileEtag, mediaContentType, REVALIDATE, serveMedia } from '../media.js';
import { isPhoneSocket } from '../phone-origin.js';
import { fromOwnerPage, ownerRefusalMessage } from './assistant.js';
import { resolveRecallMode } from '../../cli/commands/sleep.js';
import { captionAllowed } from '../../lib/media/caption.js';
import { resolveAssetFile } from '../../lib/studio/asset.js';
import { libraryState, assetState, assetHomeOf, type LibraryKind } from '../../lib/studio/state.js';
import { RenderError, startRender, type RenderKind } from '../../lib/studio/render.js';
import { studioBrief, type BriefIntent } from '../../lib/studio/pointer.js';
import { posterName } from '../../lib/studio/index.js';
import { layerState, writeLayerField } from '../../lib/studio/layers.js';
import { TimelineError } from '../../lib/studio/timeline.js';
import { genCopy, PHONE_ONLY_MAC, type GenView } from '../../lib/studio/view.js';
import { MODELS, PRICES_AS_OF } from '../../lib/studio/gen/catalog.js';
import { addProposal, cardOf, dismissProposal, GenError, readProposals, type Proposal } from '../../lib/studio/gen/proposals.js';
import { readFalKey } from '../../lib/studio/gen/fal.js';
import { resumeRunning, startProposal } from '../../lib/studio/gen/run.js';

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

const captionOk = (contextRoot: string): boolean => { try { return captionAllowed(resolveRecallMode(contextRoot)); } catch { return false; } };

/** Stream one S1-resolved file: raster image, video or audio, never SVG, `nosniff`. */
function sendFile(req: IncomingMessage, res: ServerResponse, abs: string): void {
  const ext = extname(abs).toLowerCase();
  const type = IMAGE_TYPES[ext] ?? mediaContentType(ext);
  if (!type) { sendError(res, 415, 'unsupported', 'not a media file Studio serves'); return; }
  let st;
  try { st = statSync(abs); } catch { sendError(res, 404, 'not_found', 'no such file'); return; }
  res.setHeader('X-Content-Type-Options', 'nosniff');
  serveMedia(req, res, abs, st.size, type, REVALIDATE, fileEtag(st));
}

// ─── reads ───────────────────────────────────────────────────────────────────

/** `GET /api/studio/library?q=&kind=all|screen|image|video` */
export async function handleStudioLibrary(req: IncomingMessage, res: ServerResponse, _p: Record<string, string>, contextRoot: string): Promise<void> {
  const u = new URL(req.url ?? '/', 'http://x');
  const k = u.searchParams.get('kind') ?? 'all';
  const kind: LibraryKind = k === 'screen' || k === 'image' || k === 'video' ? k : 'all';
  try {
    sendJson(res, 200, { ...libraryState(contextRoot, { q: u.searchParams.get('q') ?? '', kind }), phone: isPhoneSocket(req) ? PHONE_ONLY_MAC : null });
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

/** `GET /api/studio/assets/:slug/thumb/:n`: a version's poster (small JPEG). */
export async function handleStudioThumb(req: IncomingMessage, res: ServerResponse, params: Record<string, string>, contextRoot: string): Promise<void> {
  const slug = slugOf(params, res);
  if (!slug) return;
  const n = Number(params.n);
  const r = assetHomeOf(contextRoot, slug);
  if (!('home' in r) || !Number.isInteger(n) || n < 1) { sendError(res, 404, 'not_found', 'no such poster'); return; }
  const f = resolveAssetFile(r.home, `local:${posterName(r.home, n)}`);
  if (!f) { sendError(res, 404, 'not_found', 'no such poster'); return; }
  sendFile(req, res, f.abs);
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

// ─── generation (P2) ────────────────────────────────────────────────────────

function sendGenError(res: ServerResponse, err: unknown): void {
  if (err instanceof GenError) { sendError(res, err.status, err.code, err.message); return; }
  sendError(res, 500, 'gen_failed', (err as Error).message);
}

/** `GET /api/studio/gen?asset=`: the asset's cost cards, the panel's state, the catalog. */
export async function handleStudioGenList(req: IncomingMessage, res: ServerResponse, _p: Record<string, string>, contextRoot: string): Promise<void> {
  const slug = new URL(req.url ?? '/', 'http://x').searchParams.get('asset') ?? '';
  if (!SLUG_RE.test(slug)) { sendError(res, 400, 'invalid', 'Send ?asset=<slug>.'); return; }
  const r = assetHomeOf(contextRoot, slug);
  if (!('home' in r)) { sendError(res, 404, 'not_found', 'no such asset'); return; }
  // A run left `running` by a quit app is picked up (polled with fal's id, never paid again).
  void resumeRunning(contextRoot, slug, { captionAllowed: captionOk(contextRoot) }).catch(() => undefined);
  const cards = readProposals(r.home).filter((p) => p.state !== 'dismissed').map((p) => cardOf(r.home, slug, p)).reverse();
  const hasKey = !!readFalKey(contextRoot);
  const first = cards[0];
  const view: GenView = !hasKey ? 'no-key' : first ? (first.state === 'dismissed' ? 'idle' : first.state) : 'idle';
  const spent = readProposals(r.home).filter((p) => p.state === 'done' && typeof p.usd === 'number').reduce((s, p) => s + (p.usd ?? 0), 0);
  const phone = isPhoneSocket(req);
  sendJson(res, 200, {
    view, copy: genCopy(view), cards, hasKey,
    assetSpent: Math.round(spent * 10000) / 10000,
    pricesAsOf: PRICES_AS_OF,
    models: MODELS.map((m) => ({ id: m.id, kind: m.kind, label: m.label, output: m.output, params: m.params, refsMin: m.refsMin, refsMax: m.refsMax, note: m.note ?? null })),
    phone: phone ? PHONE_ONLY_MAC : null,
  });
}

/** `POST /api/studio/gen` `{asset, model, prompt, params?, refs?, region?, comment?, target?, layer?, on?, replaces?}`: the owner's own proposal. */
export async function handleStudioGenPropose(req: IncomingMessage, res: ServerResponse, _p: Record<string, string>, contextRoot: string): Promise<void> {
  if (!ownerOnly(req, res)) return;
  const body = await parseJsonBody(req);
  const slug = typeof body?.asset === 'string' ? body.asset : '';
  const r = SLUG_RE.test(slug) ? assetHomeOf(contextRoot, slug) : null;
  if (!r || !('home' in r)) { sendError(res, 404, 'not_found', 'no such asset'); return; }
  try {
    const input: Omit<Proposal, 'id' | 'state' | 'createdAt' | 'asset'> = {
      target: body?.target === 'new-asset' || body?.target === 'layer' ? body.target : 'new-version',
      ...(typeof body?.layer === 'string' ? { layer: body.layer } : {}),
      model: String(body?.model ?? ''),
      params: body?.params && typeof body.params === 'object' ? body.params as Record<string, string | number> : {},
      prompt: typeof body?.prompt === 'string' ? body.prompt : '',
      refs: Array.isArray(body?.refs) ? (body.refs as unknown[]).filter((x): x is string => typeof x === 'string') : [],
      ...(body?.region && typeof body.region === 'object' ? { region: body.region as Proposal['region'] } : {}),
      ...(typeof body?.comment === 'string' ? { comment: body.comment } : {}),
      ...(typeof body?.on === 'number' ? { on: body.on } : {}),
    };
    const p = await addProposal(r.home, slug, input, { owned: true });
    // "Change" = a new proposal and the old one dismissed.
    if (typeof body?.replaces === 'string') await dismissProposal(r.home, body.replaces).catch(() => undefined);
    sendJson(res, 201, { card: cardOf(r.home, slug, p) });
  } catch (err) {
    sendGenError(res, err);
  }
}

/** `POST /api/studio/gen/:id/dismiss` `{asset}` */
export async function handleStudioGenDismiss(req: IncomingMessage, res: ServerResponse, params: Record<string, string>, contextRoot: string): Promise<void> {
  if (!ownerOnly(req, res)) return;
  const body = await parseJsonBody(req);
  const slug = typeof body?.asset === 'string' ? body.asset : '';
  const r = SLUG_RE.test(slug) ? assetHomeOf(contextRoot, slug) : null;
  if (!r || !('home' in r)) { sendError(res, 404, 'not_found', 'no such asset'); return; }
  try {
    const p = await dismissProposal(r.home, params.id ?? '');
    sendJson(res, 200, { card: cardOf(r.home, slug, p) });
  } catch (err) {
    sendGenError(res, err);
  }
}

/**
 * `POST /api/studio/gen/:id/run` `{asset, shown}`: S3, the ONE call that spends. The owner's own
 * page only; the card's hash must match what would run now; the proposal runs once.
 */
export async function handleStudioGenRun(req: IncomingMessage, res: ServerResponse, params: Record<string, string>, contextRoot: string): Promise<void> {
  if (!ownerOnly(req, res)) return;
  const body = await parseJsonBody(req);
  const slug = typeof body?.asset === 'string' ? body.asset : '';
  if (!SLUG_RE.test(slug)) { sendError(res, 404, 'not_found', 'no such asset'); return; }
  try {
    const started = await startProposal(contextRoot, slug, params.id ?? '', typeof body?.shown === 'string' ? body.shown : '', { captionAllowed: captionOk(contextRoot) });
    void started.done.catch(() => undefined);
    sendJson(res, 202, { id: started.id, state: started.state });
  } catch (err) {
    sendGenError(res, err);
  }
}

