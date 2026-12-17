import { lstatSync } from 'node:fs';
import { isAbsolute, relative, sep } from 'node:path';
import { bm25Search, CORPUS_TYPES, type CorpusType } from '../../lib/recall.js';
import { buildCorpusCached } from '../../lib/recall-corpus-cache.js';
import { judgeShortlist, scopeArgsFromWire } from '../../lib/recall-judged.js';
import { teamFit, teamHitsOf, FIT_QUERY_CHARS } from '../../lib/agents/team-roster.js';
import { embedPassages, embedQuery, getEmbedModelStatus, startEmbedModelDownload } from '../../lib/embeddings/embedder.js';
import { realPath } from '../../lib/real-path.js';
import { corpusFor, serializeHit } from '../routes/recall.js';
import type { RecallWorkerErrorCode, RecallWorkerOp } from './protocol.js';

/**
 * What the recall worker runs (plan hafiza-sureci C1). Each route op returns exactly the body the
 * route sent when it ran in the server, so moving the work changes no byte on the wire; the
 * route's gates (loopback, vault, tier) stay in the server, before the call.
 */

export class OpError extends Error {
  readonly code: RecallWorkerErrorCode;
  constructor(code: RecallWorkerErrorCode, message: string) {
    super(message);
    this.name = 'OpError';
    this.code = code;
  }
}

const ALL_TYPES: CorpusType[] = [...CORPUS_TYPES];

function obj(args: unknown): Record<string, unknown> {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) throw new OpError('bad_args', 'args must be an object');
  return args as Record<string, unknown>;
}

function str(a: Record<string, unknown>, k: string): string {
  const v = a[k];
  if (typeof v !== 'string') throw new OpError('bad_args', `${k} must be a string`);
  return v;
}

function optStr(a: Record<string, unknown>, k: string): string | null {
  const v = a[k];
  if (v === undefined || v === null) return null;
  if (typeof v !== 'string') throw new OpError('bad_args', `${k} must be a string`);
  return v;
}

function typesOf(raw: unknown): CorpusType[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) throw new OpError('bad_args', 'types must be a list');
  const types = raw.filter((t): t is CorpusType => typeof t === 'string' && (ALL_TYPES as string[]).includes(t));
  return types.length ? types : undefined;
}

function levelOf(raw: unknown): 1 | 2 | 3 | undefined {
  return raw === 1 || raw === 2 || raw === 3 ? raw : undefined;
}

/**
 * The vault the server named, as the routes check it: it must resolve on disk. The worker never
 * picks a vault of its own; the server already proved this is the one it serves.
 */
function rootOf(a: Record<string, unknown>): string {
  const root = str(a, 'root');
  if (!root || !isAbsolute(root)) throw new OpError('bad_args', 'root must be an absolute path');
  try { realPath(root); } catch { throw new OpError('bad_args', 'root does not resolve'); }
  return root;
}

/** Within `root` (both already real paths): the root itself or below it. */
function inside(real: string, root: string): boolean {
  const rel = relative(root, real);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel) && rel.split(sep)[0] !== '..');
}

export interface OpContext {
  /** Report progress to the waiting caller (long jobs must, every few seconds). */
  progress(value: unknown): void;
}

export async function runRecallOp(op: RecallWorkerOp, rawArgs: unknown, ctx: OpContext): Promise<unknown> {
  const a = obj(rawArgs);
  switch (op) {
    case 'shortlist': {
      const root = rootOf(a);
      const search = str(a, 'search');
      const prev = optStr(a, 'prev');
      const now = new Date(str(a, 'now'));
      if (Number.isNaN(now.getTime())) throw new OpError('bad_args', 'now is not a date');
      const teamQueryRaw = optStr(a, 'teamQuery');
      const teamQuery = teamQueryRaw && teamQueryRaw.trim() ? teamQueryRaw.slice(0, FIT_QUERY_CHARS) : null;
      const corpus = buildCorpusCached(root);
      // Plan hafiza-yeni-yon C5: the hook's last guided event and its core's record ids, as the route passed them.
      const shortlist = await judgeShortlist(search, prev, corpus, root, { now, turn: true, ...scopeArgsFromWire(a) });
      const teamHits = teamQuery ? teamHitsOf(teamQuery, corpus, now) : undefined;
      return { kind: 'shortlist', tier: 'local', shortlist, ...(teamHits ? { teamHits } : {}) };
    }
    case 'search': {
      const root = rootOf(a);
      const query = str(a, 'query');
      const types = typesOf(a.types) ?? ALL_TYPES;
      const minLevel = levelOf(a.minLevel) ?? null;
      const topK = typeof a.topK === 'number' && Number.isFinite(a.topK) ? a.topK : 12;
      const corpus = corpusFor(root, types, minLevel);
      return bm25Search(query, corpus, topK).map(serializeHit);
    }
    case 'teamFit':
      return teamFit(rootOf(a), str(a, 'text'));
    case 'embedQuery': {
      const v = await embedQuery(str(a, 'text'));
      return { v, err: v === null ? modelErrorCode() : null };
    }
    case 'embedPassages': {
      const texts = a.texts;
      if (!Array.isArray(texts) || !texts.every((t) => typeof t === 'string')) throw new OpError('bad_args', 'texts must be strings');
      const v = await embedPassages(texts as string[], (done, total) => { ctx.progress({ done, total }); });
      return { v, err: v === null ? modelErrorCode() : null };
    }
    case 'modelDownload':
      return modelDownload(ctx);
    case 'compressImage':
      return compressImage(a);
    default:
      throw new OpError('unknown_op', 'unknown op');
  }
}

/** The worker's model-load failure, as a code (never the library's message: it can carry a path). */
function modelErrorCode(): string | null {
  const s = getEmbedModelStatus();
  return s.state === 'error' ? s.errorCode ?? 'download_failed' : null;
}

/** Run the e5 download (or load) to its end; a status every second while it runs, and the last one. */
async function modelDownload(ctx: OpContext): Promise<unknown> {
  let status = startEmbedModelDownload();
  ctx.progress(status);
  // The load sets `downloading` while it runs; poll its status until it settles.
  while (status.state === 'downloading') {
    await new Promise((r) => setTimeout(r, 1000));
    status = getEmbedModelStatus();
    ctx.progress(status);
  }
  return status;
}

/**
 * One board image, downscaled and re-encoded as WebP. The server already resolved the path inside
 * the board's search roots; the worker checks it again: no symlink, and its real path inside one
 * of those roots.
 */
async function compressImage(a: Record<string, unknown>): Promise<Buffer> {
  const path = str(a, 'path');
  const roots = a.roots;
  const maxDim = a.maxDim;
  const quality = a.quality;
  if (!Array.isArray(roots) || !roots.every((r) => typeof r === 'string')) throw new OpError('bad_args', 'roots must be strings');
  if (typeof maxDim !== 'number' || typeof quality !== 'number') throw new OpError('bad_args', 'maxDim and quality must be numbers');
  if (!isAbsolute(path)) throw new OpError('bad_args', 'path must be absolute');
  let real: string;
  try {
    if (lstatSync(path).isSymbolicLink()) throw new OpError('bad_args', 'path is a symlink');
    real = realPath(path);
  } catch (err) {
    if (err instanceof OpError) throw err;
    throw new OpError('bad_args', 'path does not resolve');
  }
  const realRoots = (roots as string[]).flatMap((r) => { try { return [realPath(r)]; } catch { return []; } });
  if (!realRoots.some((r) => inside(real, r))) throw new OpError('bad_args', 'path is outside its roots');
  const { default: sharp } = await import('sharp');
  return sharp(real)
    .rotate() // honour EXIF orientation
    .resize(maxDim, maxDim, { fit: 'inside', withoutEnlargement: true })
    .webp({ quality })
    .toBuffer();
}
