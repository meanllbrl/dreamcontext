/**
 * OpenRouter models: the live list, the search, and this Mac's connected list
 * (plan openrouter-modeller D3, D4, C1).
 *
 * - OpenRouter's list: the public `GET /api/v1/models` (no key sent), cached in
 *   `~/.dreamcontext/openrouter-catalog.json` for 6 h; a failed fetch serves the last good copy.
 * - Connected: `~/.dreamcontext/openrouter-models.json`, one row per model the owner connected.
 *   Connect = the id is in the live list AND it supports tools. Each Mac keeps its own (D13).
 *
 * Every file is `lstat`-checked (a symlink is never read or written) and written temp + rename.
 */
import { randomBytes } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { asOpenRouterId, isOpenRouterId } from '../model-id.js';
import { OPENROUTER_BASE, OPENROUTER_HEADERS } from './key.js';

export interface OpenRouterModel {
  id: string;
  /** OpenRouter's name minus its "Vendor: " prefix. */
  name: string;
  contextLength: number | null;
  /** USD per 1M tokens; null = OpenRouter gives none. */
  priceIn: number | null;
  priceOut: number | null;
  /** Unix seconds OpenRouter lists the model as created; null = unknown. */
  created: number | null;
  tools: boolean;
}

export interface ConnectedModel extends Omit<OpenRouterModel, 'tools'> { addedAt: string }

export const CATALOG_TTL_MS = 6 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 15_000;

export const connectedPath = (home: string = homedir()): string => join(home, '.dreamcontext', 'openrouter-models.json');
export const catalogCachePath = (home: string = homedir()): string => join(home, '.dreamcontext', 'openrouter-catalog.json');

// ─── files ────────────────────────────────────────────────────────────────────────────────

function readJson(file: string): unknown {
  try {
    if (lstatSync(file).isSymbolicLink()) return null;
    return JSON.parse(readFileSync(file, 'utf-8'));
  } catch { return null; }
}

function writeJson(file: string, value: unknown): boolean {
  const dir = dirname(file);
  try { if (lstatSync(dir).isSymbolicLink()) return false; } catch { mkdirSync(dir, { recursive: true, mode: 0o700 }); }
  try { if (lstatSync(file).isSymbolicLink()) return false; } catch { /* not there yet */ }
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, file);
  return true;
}

const num = (v: unknown): number | null => {
  const n = typeof v === 'string' ? Number(v) : typeof v === 'number' ? v : NaN;
  return Number.isFinite(n) && n >= 0 ? n : null;
};
const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : '');

/** OpenRouter's "DeepSeek: DeepSeek V4.1 Flash 1214" → "DeepSeek V4.1 Flash 1214". */
export function displayName(raw: string, id: string): string {
  const n = raw.replace(/^[^:]{1,40}:\s+/, '').trim();
  return n || id;
}

/** One row of OpenRouter's `/models` answer, cleaned; null = not a usable model row. */
export function cleanApiModel(raw: unknown): OpenRouterModel | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const id = asOpenRouterId(r.id);
  if (!id) return null;
  const pricing = (r.pricing && typeof r.pricing === 'object' ? r.pricing : {}) as Record<string, unknown>;
  const perTok = (v: unknown): number | null => { const n = num(v); return n === null ? null : Math.round(n * 1e6 * 1e6) / 1e6; };
  const params = Array.isArray(r.supported_parameters) ? r.supported_parameters : [];
  return {
    id,
    name: displayName(text(r.name, 120), id),
    contextLength: num(r.context_length),
    priceIn: perTok(pricing.prompt),
    priceOut: perTok(pricing.completion),
    created: num(r.created),
    tools: params.includes('tools'),
  };
}

function cleanConnected(raw: unknown): ConnectedModel | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const id = asOpenRouterId(r.id);
  if (!id) return null;
  return {
    id,
    name: text(r.name, 120) || id,
    contextLength: num(r.contextLength),
    priceIn: num(r.priceIn),
    priceOut: num(r.priceOut),
    created: num(r.created),
    addedAt: text(r.addedAt, 40),
  };
}

// ─── connected (C1) ───────────────────────────────────────────────────────────────────────

/** This Mac's connected models, in the order they were connected. Never throws. */
let connectedMemo: { file: string; mtime: number; size: number; list: ConnectedModel[] } | null = null;

export function connectedModels(home: string = homedir()): ConnectedModel[] {
  const file = connectedPath(home);
  let st;
  try { st = statSync(file); } catch { return []; }
  if (connectedMemo && connectedMemo.file === file && connectedMemo.mtime === st.mtimeMs && connectedMemo.size === st.size) return connectedMemo.list;
  const list = readConnected(file);
  connectedMemo = { file, mtime: st.mtimeMs, size: st.size, list };
  return list;
}

function readConnected(file: string): ConnectedModel[] {
  const raw = readJson(file) as { models?: unknown } | null;
  const list = Array.isArray(raw?.models) ? raw!.models as unknown[] : [];
  const seen = new Set<string>();
  const out: ConnectedModel[] = [];
  for (const m of list) {
    const c = cleanConnected(m);
    if (c && !seen.has(c.id)) { seen.add(c.id); out.push(c); }
  }
  return out;
}

/** C1: the connected row for `id`, or null (not an OpenRouter id, not connected, unreadable). */
export function openRouterModel(id: unknown, home: string = homedir()): ConnectedModel | null {
  if (!isOpenRouterId(id)) return null;
  try { return connectedModels(home).find((m) => m.id === id) ?? null; } catch { return null; }
}

function writeConnected(models: ConnectedModel[], home: string): boolean {
  connectedMemo = null;
  return writeJson(connectedPath(home), { version: 1, models });
}

/** D11: the per-1M price of a connected model as the usage pricer reads it
 *  ([input, output, cacheRead, cacheWrite]; cached input at the input price), or null. */
export function openRouterPrice(id: string, home: string = homedir()): [number, number, number, number] | null {
  const row = openRouterModel(id, home);
  if (!row || row.priceIn === null || row.priceOut === null) return null;
  return [row.priceIn, row.priceOut, row.priceIn, row.priceIn];
}

/** D11: one turn's cost in USD from its usage (`input` holds the cached part), or null when unpriced. */
export function openRouterTurnCost(id: string, usage: { input?: number; cached?: number; output?: number }, home: string = homedir()): number | null {
  const p = openRouterPrice(id, home);
  if (!p) return null;
  return ((usage.input ?? 0) * p[0] + (usage.output ?? 0) * p[1]) / 1_000_000;
}

export type ConnectResult =
  | { ok: true; model: ConnectedModel; already: boolean }
  | { ok: false; code: 'not_found' | 'no_tools' | 'catalog_unavailable' | 'write_failed'; message: string };

/** Connect `id`: it must be in OpenRouter's live list and support tools (D3). */
export async function connectModel(id: string, opts: { home?: string; fetchImpl?: typeof fetch; now?: () => Date } = {}): Promise<ConnectResult> {
  const home = opts.home ?? homedir();
  const cat = await openRouterCatalog({ home, fetchImpl: opts.fetchImpl, now: opts.now });
  if (!cat.models.length) return { ok: false, code: 'catalog_unavailable', message: 'OpenRouter\'s model list could not be read. Try again in a minute.' };
  const m = cat.models.find((x) => x.id === id);
  if (!m) return { ok: false, code: 'not_found', message: `${id} is not on OpenRouter.` };
  if (!m.tools) return { ok: false, code: 'no_tools', message: `${m.name} cannot use tools, so it cannot run an agent.` };
  const cur = connectedModels(home);
  const had = cur.find((x) => x.id === id);
  if (had) return { ok: true, model: had, already: true };
  const { tools: _t, ...row } = m;
  const model: ConnectedModel = { ...row, addedAt: (opts.now?.() ?? new Date()).toISOString() };
  if (!writeConnected([...cur, model], home)) return { ok: false, code: 'write_failed', message: 'The connected list could not be written.' };
  return { ok: true, model, already: false };
}

/** Disconnect `id`; true when it was connected. A running chat keeps going (D3). */
export function disconnectModel(id: string, home: string = homedir()): boolean {
  const cur = connectedModels(home);
  const next = cur.filter((m) => m.id !== id);
  if (next.length === cur.length) return false;
  return writeConnected(next, home);
}

// ─── OpenRouter's list (D4) ───────────────────────────────────────────────────────────────

export interface CatalogRead { models: OpenRouterModel[]; fetchedAt: string | null; stale: boolean }

function readCache(home: string): { models: OpenRouterModel[]; fetchedAt: string | null } {
  const raw = readJson(catalogCachePath(home)) as { fetchedAt?: unknown; models?: unknown } | null;
  const models = Array.isArray(raw?.models)
    ? (raw!.models as unknown[]).map((m) => {
      if (!m || typeof m !== 'object') return null;
      const r = m as Record<string, unknown>;
      const id = asOpenRouterId(r.id);
      return id ? {
        id, name: text(r.name, 120) || id, contextLength: num(r.contextLength), priceIn: num(r.priceIn),
        priceOut: num(r.priceOut), created: num(r.created), tools: r.tools === true,
      } satisfies OpenRouterModel : null;
    }).filter((m): m is OpenRouterModel => m !== null)
    : [];
  return { models, fetchedAt: typeof raw?.fetchedAt === 'string' ? raw.fetchedAt : null };
}

let inFlight: Promise<CatalogRead> | null = null;

/** OpenRouter's model list: the cache when fresh, else a fetch; a failed fetch serves the last copy. */
export async function openRouterCatalog(opts: { home?: string; fetchImpl?: typeof fetch; now?: () => Date; force?: boolean } = {}): Promise<CatalogRead> {
  const home = opts.home ?? homedir();
  const now = (opts.now?.() ?? new Date()).getTime();
  const cached = readCache(home);
  const age = cached.fetchedAt ? now - Date.parse(cached.fetchedAt) : Infinity;
  if (!opts.force && cached.models.length && age < CATALOG_TTL_MS) return { ...cached, stale: false };
  if (inFlight && !opts.fetchImpl) return inFlight;
  const run = (async (): Promise<CatalogRead> => {
    try {
      const f = opts.fetchImpl ?? fetch;
      const res = await f(`${OPENROUTER_BASE}/models`, { headers: { ...OPENROUTER_HEADERS }, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
      if (!res.ok) throw new Error(`status ${res.status}`);
      const body = await res.json() as { data?: unknown };
      const models = (Array.isArray(body.data) ? body.data : []).map(cleanApiModel).filter((m): m is OpenRouterModel => m !== null);
      if (!models.length) throw new Error('empty list');
      const fetchedAt = new Date(now).toISOString();
      writeJson(catalogCachePath(home), { version: 1, fetchedAt, models });
      return { models, fetchedAt, stale: false };
    } catch {
      return { ...cached, stale: true };
    }
  })();
  if (!opts.fetchImpl) { inFlight = run; void run.finally(() => { inFlight = null; }); }
  return run;
}

// ─── search (D4) ──────────────────────────────────────────────────────────────────────────

/** "deepseek1214" → ['deepseek', '1214']; "v4.1 flash" → ['v', '4', '1', 'flash']. */
export function searchRuns(q: string): string[] {
  return (q.toLowerCase().match(/[a-z]+|[0-9]+/g) ?? []);
}

const variantOf = (id: string): string => (id.includes(':') ? id.slice(id.indexOf(':') + 1) : '');

/**
 * The models matching `q`: every letter run and digit run of the query is in the id or the name.
 * `:batch` variants are hidden; base ids come before `:tee`/`:free` ones, then the newest first.
 */
export function searchModels(models: readonly OpenRouterModel[], q: string): OpenRouterModel[] {
  const runs = searchRuns(q);
  return models
    .filter((m) => variantOf(m.id) !== 'batch')
    .filter((m) => {
      if (!runs.length) return true;
      const hay = `${m.id} ${m.name}`.toLowerCase();
      return runs.every((r) => hay.includes(r));
    })
    .sort((a, b) => {
      const va = variantOf(a.id) ? 1 : 0;
      const vb = variantOf(b.id) ? 1 : 0;
      if (va !== vb) return va - vb;
      return (b.created ?? 0) - (a.created ?? 0);
    });
}

/** The one base model a query resolves to, or the candidates (D12's `connect <query>`). */
export function resolveQuery(models: readonly OpenRouterModel[], q: string): { one: OpenRouterModel | null; candidates: OpenRouterModel[] } {
  const exact = models.find((m) => m.id === q.trim());
  if (exact) return { one: exact, candidates: [exact] };
  const hits = searchModels(models, q);
  const bases = hits.filter((m) => !variantOf(m.id));
  return { one: bases.length === 1 ? bases[0]! : null, candidates: hits };
}

/** An id's own words: its segments after the vendor (`deepseek-v4.1-flash-1214` → deepseek, v4, 1,
 *  flash, 1214), the vendor first, lower case. */
function idSegments(id: string): string[] {
  return id.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}

/**
 * Whether a naming (one word, or two words side by side, joined) names this model: two or more of
 * its id's segments in order with the separators dropped, one of them the model's own family word
 * (its first word after the vendor: `deepseek flash`, `deepseek1214`, `google gemini`). One word
 * alone never does, so a vendor, a family word that is also an ordinary word (`google`, `command`,
 * `meta`), a number, a date, a time or a piece of a word never opens the gate.
 */
function namingNamesId(naming: string, id: string): boolean {
  const w = naming.replace(/[^a-z0-9]/g, '');
  if (w.length < 4) return false;
  const slash = id.indexOf('/');
  const family = idSegments(id.slice(slash + 1))[0] ?? '';
  if (family.length < 3 || !/[a-z]/.test(family)) return false;
  // A one-letter segment (`command-a`) is never a word of its own here.
  const segs = idSegments(id).filter((x) => x.length >= 2);
  const walk = (from: number, rest: string, fam: boolean, n: number): boolean => {
    if (rest === '') return n >= 2 && fam;
    for (let i = from; i < segs.length; i++) {
      const x = segs[i]!;
      if (rest.startsWith(x) && walk(i + 1, rest.slice(x.length), fam || x === family, n + 1)) return true;
    }
    return false;
  };
  return walk(0, w, false, 0);
}

/** His words as namings: each word cut at its first apostrophe (Turkish suffixes: `DeepSeek'le` →
 *  deepseek), then every word alone and every two side by side. */
function namingsOf(lower: string): string[] {
  const words = lower.split(/\s+/).map((t) => t.split(/['\u2019]/)[0]!).filter(Boolean);
  const out: string[] = [...words];
  for (let i = 0; i + 1 < words.length; i++) out.push(words[i]! + words[i + 1]!);
  return out;
}

/** Whether the owner's words name this connected model (D8): its id or its display name, or a
 *  naming ({@link namingNamesId}) that names it and no other connected model. */
export function wordsNameModel(words: string, id: string, home: string = homedir()): boolean {
  const lower = words.toLowerCase();
  const connected = connectedModels(home);
  const row = connected.find((m) => m.id === id);
  if (!row) return false;
  if (lower.includes(id.toLowerCase()) || lower.includes(row.name.toLowerCase())) return true;
  for (const n of namingsOf(lower)) {
    if (!namingNamesId(n, id)) continue;
    if (connected.every((m) => m.id === id || !namingNamesId(n, m.id))) return true;
  }
  return false;
}
