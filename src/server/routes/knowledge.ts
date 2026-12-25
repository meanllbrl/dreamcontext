import { IncomingMessage, ServerResponse } from 'node:http';
import { mtimeStamp } from '../../lib/file-identity.js';
import { existsSync, lstatSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname, basename, extname } from 'node:path';
import { buildKnowledgeIndex, lightKnowledgeEntry } from '../../lib/knowledge-index.js';
import { readFrontmatter } from '../../lib/frontmatter.js';
import { parseJsonBody, sendJson, sendError } from '../middleware.js';
import { safeChildPath } from '../safe-path.js';
import { recordDashboardChange, recordKnowledgeEdit, buildFieldSummary } from '../change-tracker.js';
import type { FieldChange, FieldValue } from '../change-tracker.js';
import { readCappedBody } from '../capped-body.js';
import { KnowledgePathError, isDiagramPage, knowledgeDir, resolveExistingPage, resolveFolder } from '../../lib/knowledge-paths.js';
import {
  KnowledgeWriteError, MAX_PAGE_BODY_BYTES, createKnowledgePage, headData, listKnowledgeTrash,
  parseFrontmatterUpdate, patchKnowledgeFrontmatter, readPageState, rememberBody, restoreKnowledgeTrash,
  saveKnowledgeBody, splitPage as splitHead, trashKnowledgePage, withPageLock, writeFileThroughGate, type PageState,
} from '../../lib/knowledge-write.js';
import { moveKnowledgeFile } from '../../lib/knowledge-move.js';
import { migrateKnowledgeAccessKey } from '../../cli/commands/sleep.js';
import { whiteboardSlugs, readWhiteboard, boardName } from '../../lib/whiteboards/store.js';
import { widgetPayloadOf } from '../../lib/whiteboards/widgets.js';
import fg from '../../lib/glob.js';
import { modelHost } from '../../lib/embeddings/embedder.js';
import { registerMemo, touchMemo } from '../../lib/memo-clock.js';
import { callRecallWorker } from '../recall-worker/client.js';

function getKnowledgeDir(contextRoot: string): string {
  return join(contextRoot, 'knowledge');
}

// Image extensions Obsidian Excalidraw boards embed. Only these are served by
// the assets route — never arbitrary file types.
const IMAGE_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp',
};

// Cap the total payload so a board with many large screenshots can't blow up
// the response. Localhost-only, so generous.
const MAX_ASSETS_BYTES = 64 * 1024 * 1024;

/**
 * Parse the Obsidian Excalidraw `## Embedded Files` map. Each line is
 * `<fileId-sha1>: [[vault/relative/path.png]]` (optional `|alias`/`#anchor`).
 * Scanning the whole body is safe: the `<hex>: [[…]]` shape never appears in the
 * scene JSON (which uses `"fileId":"…"`), so there are no false matches.
 */
function parseEmbeddedFiles(body: string): Array<{ fileId: string; path: string }> {
  const re = /([a-f0-9]{8,}):\s*\[\[([^\]|#]+?)(?:[|#][^\]]*)?\]\]/gi;
  const out: Array<{ fileId: string; path: string }> = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(body)) !== null) {
    out.push({ fileId: m[1], path: m[2].trim() });
  }
  return out;
}

// Downscale + recompress embedded images before inlining them into the exported
// SVG. A board full of full-res phone screenshots otherwise ships tens of MB of
// base64 — slow to fetch, slow for exportToSvg, and janky to pan. Cap the longest
// side and re-encode as WebP; cached by path+mtime+settings so re-opening a board
// is instant. sharp is optional: if it can't load (e.g. the app fell back to its
// bundled dist with no node_modules), serve the original bytes so images still
// render — just larger.
//
// Bounded LRU: the dashboard server is long-lived and a vault can hold many large
// boards, so an unbounded Map would grow without limit (each entry holds a
// multi-MB base64 string). Cap the entry count and evict the least-recently-used.
const ASSET_CACHE_MAX = 256;
const assetCache = new Map<string, { mimeType: string; dataURL: string; bytes: number }>();
// Released after the server's quiet window with every other memo (memo-clock.ts).
registerMemo('board-assets', () => { assetCache.clear(); });
/** Test seam: how many board images the server holds. */
export function _assetCacheSize(): number { return assetCache.size; }

function cacheGet(key: string): { mimeType: string; dataURL: string; bytes: number } | undefined {
  touchMemo();
  const hit = assetCache.get(key);
  if (hit) { assetCache.delete(key); assetCache.set(key, hit); } // bump recency
  return hit;
}

function cacheSet(key: string, value: { mimeType: string; dataURL: string; bytes: number }): void {
  touchMemo();
  assetCache.set(key, value);
  while (assetCache.size > ASSET_CACHE_MAX) {
    const oldest = assetCache.keys().next().value;
    if (oldest === undefined) break;
    assetCache.delete(oldest);
  }
}

/**
 * Compression strength scaled to how many images the board carries — gently, so
 * a sparse board stays crisp and a screenshot-heavy board doesn't balloon the
 * payload. Not aggressive: even the top tier keeps images readable. Phone
 * screenshots are ~1170px wide, so the cap mostly avoids downscaling — the size
 * win there is just PNG→WebP. Very heavy boards trim a touch.
 */
function compressionFor(imageCount: number): { maxDim: number; quality: number } {
  if (imageCount > 40) return { maxDim: 1800, quality: 90 };
  return { maxDim: 2400, quality: 93 };
}

/** The compression deadline (C2): under the asset route's 30 s socket. */
const COMPRESS_DEADLINE_MS = 10_000;

/**
 * One request's images. `workerDown` is set at the first image the worker did not compress (it is
 * down, late or gone): the rest of that request go out as they are, so serial images never stack
 * deadlines past the socket limit.
 */
interface AssetPass { roots: string[]; workerDown: boolean }

/** WebP bytes of one image: the recall worker in the server (sharp never loads here), else in-process. */
async function compressed(abs: string, maxDim: number, quality: number, pass: AssetPass): Promise<Buffer | 'down' | null> {
  if (modelHost() !== null) {
    if (pass.workerDown) return 'down';
    try {
      const buf = await callRecallWorker('compressImage', { path: abs, roots: pass.roots, maxDim, quality }, { deadlineMs: COMPRESS_DEADLINE_MS });
      return Buffer.isBuffer(buf) ? buf : Buffer.from(buf as Uint8Array);
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code === 'timeout' || code === 'worker_exited' || code === 'worker_unavailable') { pass.workerDown = true; return 'down'; }
      return null; // sharp could not read this one: the original, as before
    }
  }
  try {
    const { default: sharp } = await import('sharp');
    return await sharp(abs)
      .rotate() // honour EXIF orientation
      .resize(maxDim, maxDim, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality })
      .toBuffer();
  } catch { return null; } /* sharp unavailable / unsupported format — fall back to original */
}

async function loadAssetDataURL(
  abs: string,
  maxDim: number,
  quality: number,
  pass: AssetPass,
): Promise<{ mimeType: string; dataURL: string; bytes: number } | null> {
  let mtimeMs: number;
  try { mtimeMs = statSync(abs).mtimeMs; } catch { return null; }
  const key = `${abs}:${mtimeStamp(mtimeMs)}:${maxDim}:${quality}`;
  const cached = cacheGet(key);
  if (cached) return cached;

  const ext = extname(abs).toLowerCase();
  const origMime = IMAGE_MIME[ext] ?? 'application/octet-stream';

  // SVG is already vector — don't rasterize it.
  let workerDown = false;
  if (ext !== '.svg') {
    const buf = await compressed(abs, maxDim, quality, pass);
    if (Buffer.isBuffer(buf)) {
      const out = {
        mimeType: 'image/webp',
        dataURL: `data:image/webp;base64,${buf.toString('base64')}`,
        bytes: buf.length,
      };
      cacheSet(key, out);
      return out;
    }
    workerDown = buf === 'down';
  }
  try {
    const raw = readFileSync(abs);
    const out = {
      mimeType: origMime,
      dataURL: `data:${origMime};base64,${raw.toString('base64')}`,
      bytes: raw.length,
    };
    // An original served only because the worker was down is not remembered: the next open compresses it.
    if (!workerDown) cacheSet(key, out);
    return out;
  } catch { return null; }
}

/**
 * GET /api/knowledge - List knowledge index
 */
export async function handleKnowledgeList(
  req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  // Feature PRDs (knowledge/features/**, type: feature) are first-class typed
  // knowledge on the dashboard Knowledge page — the standalone Features tab is
  // gone. Other index consumers (snapshot, graph, recall) keep the default
  // exclusion because they surface features through their own dedicated paths.
  const entries = buildKnowledgeIndex(contextRoot, { includeFeatures: true });
  // Light by default (plan yeniden-indirme-kok C3): no body per row. `?full=1` is today's answer,
  // byte for byte, for the one reader that searches the text.
  const full = new URL(req.url ?? '/', 'http://x').searchParams.get('full') === '1';
  sendJson(res, 200, { entries: full ? entries : entries.map(lightKnowledgeEntry) }, req);
}

/**
 * GET /api/knowledge/:slug - Get single knowledge file
 */
export async function handleKnowledgeGet(
  _req: IncomingMessage,
  res: ServerResponse,
  params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  const { slug } = params;
  try {
    const state = readPageState(contextRoot, slug);
    rememberBody(state.page.real, state.rev, state.body);
    // Invariant: `content` stays the RAW body (frontmatter stripped, scene JSON intact) for the
    // Excalidraw renderer; `body` is the byte-exact split the editor saves against.
    sendJson(res, 200, { entry: entryOf(slug, state) });
  } catch (e) {
    sendKnowledgeError(res, e);
  }
}

/**
 * Resolve every image an Excalidraw board embeds, as `{ <fileId>: { mimeType, dataURL } }`
 * for the renderer to merge into the scene's `files` map.
 *
 * Obsidian boards reference images by an external wikilink (`## Embedded Files`) rather
 * than inlining base64 into the scene, so a non-Obsidian renderer has no pixels to draw.
 *
 * Security: ONLY the paths the board itself names are read, each one resolved against the
 * caller's `searchRoots` through `safeChildPath` (so a wikilink can never escape a root it
 * was offered), and only image extensions are returned. `searchRoots` is therefore the whole
 * containment story for a caller — hand it the narrowest set that can resolve the board's
 * own links, never a parent "just in case".
 *
 * Shared by `handleKnowledgeAssets` (a knowledge board) and agent-chat's `board-assets`
 * (a board anywhere in the project, drawn inline in the Chat transcript) so both surfaces
 * resolve, compress, cap and cache embeds identically.
 */
export async function resolveBoardAssets(
  content: string,
  searchRoots: string[],
  label: string,
): Promise<Record<string, { mimeType: string; dataURL: string }>> {
  const embedded = parseEmbeddedFiles(content);

  // Scale compression to the board's image count.
  const imageCount = embedded.filter(e => IMAGE_MIME[extname(e.path).toLowerCase()]).length;
  const { maxDim, quality } = compressionFor(imageCount);

  const files: Record<string, { mimeType: string; dataURL: string }> = {};
  const pass: AssetPass = { roots: searchRoots, workerDown: false };
  let total = 0;
  let dropped = 0;
  for (const { fileId, path } of embedded) {
    if (!IMAGE_MIME[extname(path).toLowerCase()]) continue; // images only
    // Each root is tried both with the link verbatim (handles `assets/x.png`) and with just
    // its basename (handles a bare `[[x.png]]`, which in Obsidian only resolves through the
    // vault-wide index).
    const candidates = searchRoots.flatMap((root) => [
      safeChildPath(root, path),
      safeChildPath(root, basename(path)),
    ]);
    const abs = candidates.find((c): c is string => c !== null && existsSync(c));
    if (!abs) continue;
    const loaded = await loadAssetDataURL(abs, maxDim, quality, pass);
    if (!loaded) continue;
    if (total + loaded.bytes > MAX_ASSETS_BYTES) { dropped++; continue; }
    total += loaded.bytes;
    files[fileId] = { mimeType: loaded.mimeType, dataURL: loaded.dataURL };
  }
  if (dropped > 0) {
    // Don't fail silently: a screenshot-heavy board past the cap renders with
    // blank images, so make the truncation explainable in the server log.
    console.warn(
      `[board-assets] ${label}: payload cap (${MAX_ASSETS_BYTES} bytes) reached — ` +
      `${dropped} image(s) omitted; board will render with missing images.`,
    );
  }
  return files;
}

/**
 * GET /api/knowledge-assets/:slug - Resolve an Excalidraw board's embedded images.
 * See {@link resolveBoardAssets} for the resolution + security model.
 */
export async function handleKnowledgeAssets(
  _req: IncomingMessage,
  res: ServerResponse,
  params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  const { slug } = params;
  // C1: the page through the one path rule (no symlink anywhere on the way, realpath inside).
  let filePath: string;
  try {
    filePath = resolveExistingPage(contextRoot, slug).abs;
  } catch (e) {
    sendKnowledgeError(res, e);
    return;
  }

  const { content } = readFrontmatter<Record<string, unknown>>(filePath);

  // Wikilinks are vault-root-relative (the vault root is the parent of the context root,
  // e.g. `<project>/` for `<project>/_dream_context`). Try that first, then
  // context-root-relative, then the board's own folder — plus its `assets/` and
  // `Attachments/` subfolders, covering how different Obsidian path settings store the
  // link. The `assets/` case is the self-contained board-folder convention
  // (`<board>/assets/<img>.png`) where a bare `[[img.png]]` wikilink only resolves via
  // Obsidian's vault-wide index; without it every embed in a co-located board folder
  // renders blank (Bug B).
  const boardDir = dirname(filePath);
  const files = await resolveBoardAssets(content, [
    dirname(contextRoot),
    contextRoot,
    boardDir,
    join(boardDir, 'assets'),
    join(boardDir, 'Attachments'),
  ], slug);

  sendJson(res, 200, { files });
}

/** A page response: today's fields plus `rev` and the byte-exact `body`. */
function entryOf(slug: string, state: PageState & { page: { abs: string } }) {
  const data = headData(state.head);
  const { content } = readFrontmatter<Record<string, unknown>>(state.page.abs);
  return {
    slug,
    name: typeof data.name === 'string' && data.name ? data.name : slug,
    description: typeof data.description === 'string' ? data.description : '',
    tags: Array.isArray(data.tags) ? data.tags.filter((t) => typeof t === 'string') : [],
    date: data.date instanceof Date ? data.date.toISOString().slice(0, 10) : (data.date ?? ''),
    pinned: data.pinned === true,
    type: typeof data.type === 'string' ? data.type : undefined,
    status: typeof data.status === 'string' ? data.status : undefined,
    content,
    body: state.body,
    rev: state.rev,
    readOnly: isDiagramPage(slug, state.body),
    mtime: statSync(state.page.abs).mtimeMs,
    // The event paths it reaches the agent on (memory V2's `paths:` frontmatter; [] = none).
    paths: Array.isArray(data.paths) ? data.paths.filter((p): p is string => typeof p === 'string') : [],
  };
}

/** A page's response as every knowledge route answers it (the memory tag route reuses it). */
export function knowledgeEntry(contextRoot: string, slug: string): ReturnType<typeof entryOf> {
  return entryOf(slug, readPageState(contextRoot, slug));
}

/** One error mapping for every knowledge write route. */
function sendKnowledgeError(res: ServerResponse, e: unknown): void {
  if (e instanceof KnowledgePathError) {
    if (e.code === 'not_found') { sendError(res, 404, 'not_found', e.message); return; }
    sendError(res, 400, 'invalid_path', e.message);
    return;
  }
  if (e instanceof KnowledgeWriteError) {
    const status = e.code === 'invalid_body' ? 400 : e.code === 'not_found' ? 404 : 409;
    sendJson(res, status, { error: e.code, message: e.message, ...e.extra });
    return;
  }
  throw e;
}

/** Read a JSON request body through the shared capped reader (413 `too_large`). */
async function readJson(req: IncomingMessage, res: ServerResponse, cap: number): Promise<Record<string, unknown> | null> {
  const raw = await readCappedBody(req, cap, () => sendError(res, 413, 'too_large', 'Too large to save here.'));
  if (!raw) return null;
  try {
    const v = JSON.parse(raw.toString('utf-8') || '{}');
    if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>;
  } catch { /* fall through */ }
  sendError(res, 400, 'invalid_body', 'Request body must be a JSON object.');
  return null;
}

const MAX_REQUEST_BYTES = 8 * 1024 * 1024;

/**
 * PATCH /api/knowledge/*slug - frontmatter: `{ pinned?, name?, description?, tags? }` (C4).
 * Goes through the page-write gate; the body bytes never change.
 */
export async function handleKnowledgeUpdate(
  req: IncomingMessage,
  res: ServerResponse,
  params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  const { slug } = params;
  try {
    resolveExistingPage(contextRoot, slug);
  } catch (e) { sendKnowledgeError(res, e); return; }
  const body = await parseJsonBody(req);
  if (!body) {
    sendError(res, 400, 'invalid_body', 'Request body must be JSON.');
    return;
  }
  try {
    const update = parseFrontmatterUpdate(body);
    const { state, changes } = patchKnowledgeFrontmatter(contextRoot, slug, update);
    if (changes.length > 0) {
      const fields: FieldChange[] = changes.map((c) => ({ field: c.field, from: c.from as FieldValue, to: c.to as FieldValue }));
      recordDashboardChange(contextRoot, {
        entity: 'knowledge',
        action: 'update',
        target: `knowledge/${slug}.md`,
        field: fields.map((f) => f.field).join(', '),
        fields,
        summary: buildFieldSummary('knowledge', `knowledge/${slug}.md`, fields),
      });
    }
    sendJson(res, 200, { entry: entryOf(slug, state) });
  } catch (e) {
    sendKnowledgeError(res, e);
  }
}

/**
 * PUT /api/knowledge/*slug/body - `{ rev, baseBody, body }` (C3). rev current → written; rev
 * moved → block merge; a same-block clash writes nothing and answers 409 `conflict`.
 */
export async function handleKnowledgeBodyPut(
  req: IncomingMessage,
  res: ServerResponse,
  params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  const { slug } = params;
  const body = await readJson(req, res, MAX_REQUEST_BYTES);
  if (!body) return;
  if (typeof body.rev !== 'string' || typeof body.body !== 'string' || (body.baseBody !== undefined && typeof body.baseBody !== 'string')) {
    sendError(res, 400, 'invalid_body', '`rev` and `body` are required strings.');
    return;
  }
  // The base is held to the same cap as the body: it feeds the merge's diff too.
  if (Buffer.byteLength(body.body, 'utf-8') > MAX_PAGE_BODY_BYTES
    || (typeof body.baseBody === 'string' && Buffer.byteLength(body.baseBody, 'utf-8') > MAX_PAGE_BODY_BYTES)) {
    sendError(res, 413, 'too_large', 'Too large to save here.');
    return;
  }
  try {
    const r = saveKnowledgeBody(contextRoot, slug, { rev: body.rev, baseBody: body.baseBody as string | undefined, body: body.body });
    // The page is saved: a change-log row that cannot be written never turns that into a 500.
    if (r.changed) { try { recordKnowledgeEdit(contextRoot, `knowledge/${slug}.md`, `knowledge '${slug}': edited`); } catch { /* the save stands */ } }
    sendJson(res, 200, { rev: r.rev, body: r.body, merged: r.merged });
  } catch (e) {
    sendKnowledgeError(res, e);
  }
}

/** POST /api/knowledge - `{ folder, name, body, id? }` (C5): a new page, slug from the name; the same `id` again answers that page (200), never a second one. */
export async function handleKnowledgeCreate(
  req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  const body = await readJson(req, res, MAX_REQUEST_BYTES);
  if (!body) return;
  const folder = body.folder ?? '';
  const name = body.name ?? '';
  const text = body.body ?? '';
  const id = body.id ?? undefined;
  if (typeof folder !== 'string' || typeof name !== 'string' || typeof text !== 'string' || (id !== undefined && typeof id !== 'string')) {
    sendError(res, 400, 'invalid_body', '`folder`, `name`, `body` and `id` must be strings.');
    return;
  }
  if (Buffer.byteLength(text, 'utf-8') > MAX_PAGE_BODY_BYTES) {
    sendError(res, 413, 'too_large', 'Too large to save here.');
    return;
  }
  try {
    const { slug, existed } = createKnowledgePage(contextRoot, folder, name, text, id as string | undefined);
    if (!existed) {
      recordDashboardChange(contextRoot, {
        entity: 'knowledge', action: 'create', target: `knowledge/${slug}.md`, summary: `knowledge '${slug}': created`,
      });
    }
    const state = readPageState(contextRoot, slug);
    sendJson(res, existed ? 200 : 201, { entry: entryOf(slug, state) });
  } catch (e) {
    sendKnowledgeError(res, e);
  }
}

/** DELETE /api/knowledge/*slug (C6): into the local trash, with a sidecar. */
export async function handleKnowledgeDelete(
  _req: IncomingMessage,
  res: ServerResponse,
  params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  const { slug } = params;
  try {
    const { id } = trashKnowledgePage(contextRoot, slug);
    recordDashboardChange(contextRoot, {
      entity: 'knowledge', action: 'delete', target: `knowledge/${slug}.md`, summary: `knowledge '${slug}': moved to trash`,
    });
    sendJson(res, 200, { id });
  } catch (e) {
    sendKnowledgeError(res, e);
  }
}

/** GET /api/knowledge/trash → `{ entries: [{ id, slug, name, deletedAt }] }`, newest first. */
export async function handleKnowledgeTrashList(
  _req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  sendJson(res, 200, { entries: listKnowledgeTrash(contextRoot) });
}

/** POST /api/knowledge/trash/:id/restore → `{ slug }` (its own slug when free). */
export async function handleKnowledgeTrashRestore(
  _req: IncomingMessage,
  res: ServerResponse,
  params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  try {
    const { slug } = restoreKnowledgeTrash(contextRoot, params.id);
    recordDashboardChange(contextRoot, {
      entity: 'knowledge', action: 'create', target: `knowledge/${slug}.md`, summary: `knowledge '${slug}': restored from trash`,
    });
    sendJson(res, 200, { slug });
  } catch (e) {
    sendKnowledgeError(res, e);
  }
}

/** POST /api/knowledge/*slug/move `{ folder }` ('' = root) → `{ slug }` (C6). */
export async function handleKnowledgeMove(
  req: IncomingMessage,
  res: ServerResponse,
  params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  const { slug } = params;
  const body = await parseJsonBody(req);
  const folder = body?.folder ?? '';
  if (typeof folder !== 'string') { sendError(res, 400, 'invalid_body', '`folder` must be a string.'); return; }
  try {
    const page = resolveExistingPage(contextRoot, slug);
    const cur = readPageState(contextRoot, slug);
    if (isDiagramPage(slug, cur.body)) throw new KnowledgeWriteError('read_only', 'Diagram pages are not moved here.');
    resolveFolder(contextRoot, folder);
    // The source page's lock is held around the rewrite and the rename; each file the rewrite
    // touches goes through the page-write gate (a symlinked file is skipped by the walk).
    const result = withPageLock(contextRoot, page.real, () => moveKnowledgeFile(contextRoot, slug, folder, {
      writer: (file, transform) => {
        let changed = false;
        writeFileThroughGate(contextRoot, file, (s) => {
          const next = transform(s.text);
          changed = next !== s.text;
          return next;
        });
        return changed;
      },
    }));
    if (!result.ok) {
      const status = result.code === 'not-found' ? 404 : result.code === 'unsafe-slug' || result.code === 'unsafe-folder' ? 400 : 409;
      sendError(res, status, result.code, result.message);
      return;
    }
    try { migrateKnowledgeAccessKey(contextRoot, result.oldSlug, result.newSlug); } catch { /* best-effort */ }
    recordDashboardChange(contextRoot, {
      entity: 'knowledge', action: 'update', target: `knowledge/${result.newSlug}.md`,
      summary: `knowledge '${result.oldSlug}': moved to ${result.newSlug}`,
    });
    sendJson(res, 200, { slug: result.newSlug, rewritten: result.wikilinksRewritten.length });
  } catch (e) {
    sendKnowledgeError(res, e);
  }
}

// ─── C10 backlinks ───────────────────────────────────────────────────────────

const MAX_SCAN_BYTES = 2 * 1024 * 1024;
const WIKILINK_RE = /\[\[([^\]]+)\]\]/g;

/** Every wikilink target a text names (`[[t]]`, `[[t|…]]`, `[[t#…]]`), trimmed. */
export function wikilinkTargets(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of text.matchAll(WIKILINK_RE)) {
    out.add(m[1].split('|')[0].split('#')[0].trim());
  }
  return out;
}

function readCapped(file: string): string | null {
  try {
    const st = lstatSync(file);
    if (!st.isFile() || st.size > MAX_SCAN_BYTES) return null;
    return readFileSync(file, 'utf-8');
  } catch {
    return null;
  }
}

export interface Backlink { kind: 'page' | 'feature' | 'task' | 'board'; slug: string; name: string; status?: string }

export function findBacklinks(contextRoot: string, slug: string): Backlink[] {
  const out: Backlink[] = [];
  const kdir = knowledgeDir(contextRoot);
  const pages = fg.sync('**/*.md', { cwd: kdir, dot: false, followSymbolicLinks: false, onlyFiles: true });
  for (const rel of pages.sort()) {
    const other = rel.replace(/\.md$/, '');
    if (other === slug) continue;
    const text = readCapped(join(kdir, rel));
    if (text === null || !wikilinkTargets(text).has(slug)) continue;
    const { head } = splitHead(text);
    const data = headData(head);
    const isFeature = other.startsWith('features/') || data.type === 'feature';
    out.push({ kind: isFeature ? 'feature' : 'page', slug: other, name: typeof data.name === 'string' && data.name ? data.name : other });
  }
  const stateDir = join(contextRoot, 'state');
  let tasks: string[] = [];
  try { tasks = readdirSync(stateDir).filter((f) => f.endsWith('.md')).sort(); } catch { /* no state */ }
  for (const f of tasks) {
    const text = readCapped(join(stateDir, f));
    if (text === null || !wikilinkTargets(text).has(slug)) continue;
    const data = headData(splitHead(text).head);
    const task = f.replace(/\.md$/, '');
    out.push({
      kind: 'task', slug: task,
      name: typeof data.name === 'string' && data.name ? data.name : task,
      status: typeof data.status === 'string' ? data.status : undefined,
    });
  }
  const refs = new Set([slug, `knowledge/${slug}.md`, `_dream_context/knowledge/${slug}.md`]);
  for (const board of whiteboardSlugs(contextRoot)) {
    let read;
    try { read = readWhiteboard(contextRoot, board); } catch { continue; }
    const hit = read.board.elements.some((el) => {
      if (el.isDeleted === true) return false;
      const dc = widgetPayloadOf(el) as Record<string, unknown> | null;
      if (!dc) return false;
      if (dc.kind === 'knowledge' && typeof dc.ref === 'string' && refs.has(dc.ref)) return true;
      if (dc.kind === 'wiki' && Array.isArray(dc.sections)) {
        for (const section of dc.sections as Array<{ pages?: Array<{ ref?: unknown }> }>) {
          for (const p of Array.isArray(section?.pages) ? section.pages : []) {
            if (typeof p?.ref === 'string' && refs.has(p.ref)) return true;
          }
        }
      }
      return false;
    });
    if (hit) out.push({ kind: 'board', slug: board, name: boardName(read.board, board) });
  }
  return out;
}

/** GET /api/knowledge/*slug/backlinks → `{ links: Backlink[] }`. */
export async function handleKnowledgeBacklinks(
  _req: IncomingMessage,
  res: ServerResponse,
  params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  try {
    resolveExistingPage(contextRoot, params.slug);
    sendJson(res, 200, { links: findBacklinks(contextRoot, params.slug) });
  } catch (e) {
    sendKnowledgeError(res, e);
  }
}
