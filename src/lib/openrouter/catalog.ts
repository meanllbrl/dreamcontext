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
import { settledMtime } from '../file-identity.js';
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
  /** The reasoning levels OpenRouter lists for the model, lowest first; [] = it takes none.
   *  Absent = not read yet (a row stored before efforts were kept). */
  efforts?: string[];
  /** The level the model runs at when nobody picks one; null = OpenRouter names none. */
  defaultEffort?: string | null;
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

/** Reasoning levels, lowest first: the order the picker draws. An unknown word goes last. */
const EFFORT_ORDER = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const EFFORT_WORD = /^[a-z]{1,16}$/;
const effortRank = (e: string): number => { const at = EFFORT_ORDER.indexOf(e); return at < 0 ? EFFORT_ORDER.length : at; };

function cleanEfforts(v: unknown): string[] {
  const list = Array.isArray(v) ? v.filter((e): e is string => typeof e === 'string' && EFFORT_WORD.test(e)) : [];
  return [...new Set(list)].slice(0, 16).sort((a, b) => effortRank(a) - effortRank(b));
}

/** The model's levels from OpenRouter's own `reasoning` block (never a list of ours). A model that
 *  does not reason unless asked (`default_enabled: false`) starts at `none`. */
function effortsOf(raw: unknown): { efforts: string[]; defaultEffort: string | null } {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const efforts = cleanEfforts(r.supported_efforts);
  const def = r.default_enabled === false && efforts.includes('none') ? 'none' : r.default_effort;
  return { efforts, defaultEffort: typeof def === 'string' && efforts.includes(def) ? def : null };
}

/** The same two fields as a file of ours stores them; nothing when the row holds none yet. */
function storedEfforts(r: Record<string, unknown>): Pick<OpenRouterModel, 'efforts' | 'defaultEffort'> {
  if (!Array.isArray(r.efforts)) return {};
  const efforts = cleanEfforts(r.efforts);
  return { efforts, defaultEffort: typeof r.defaultEffort === 'string' && efforts.includes(r.defaultEffort) ? r.defaultEffort : null };
}

/**
 * The level a run on this model really takes for `asked`: itself when listed; nothing asked = the
 * model's own default; a level it lacks = the nearest one below, else above (never `none`, which
 * would turn its thinking off). '' = send none. Levels not read yet: `asked` as it is.
 * MIRRORED in `dashboard/src/lib/runtimeTools.ts` (`openRouterEffort`), so the chip says what runs.
 */
export function openRouterEffort(m: Pick<OpenRouterModel, 'efforts' | 'defaultEffort'>, asked: string | null | undefined): string {
  if (!m.efforts) return asked || '';
  if (asked && m.efforts.includes(asked)) return asked;
  if (!asked || !EFFORT_ORDER.includes(asked)) return m.defaultEffort ?? '';
  const real = m.efforts.filter((e) => e !== 'none');
  const below = real.filter((e) => effortRank(e) < effortRank(asked));
  return below[below.length - 1] ?? real[0] ?? m.defaultEffort ?? '';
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
    ...effortsOf(r.reasoning),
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
    ...storedEfforts(r),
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
  const mtime = settledMtime(st.mtimeMs);
  const list = readConnected(file);
  connectedMemo = { file, mtime, size: st.size, list };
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

const LEVELS_CHECK_MS = 60 * 60 * 1000;
const LEVELS_RETRY_MS = 60 * 1000;
const levelsCheckedAt = new Map<string, number>();

/**
 * Keep each connected model's levels as OpenRouter lists them now: fills a row connected before
 * levels were kept, and follows a later change. Asked at most hourly (every minute while a row has
 * none). No answer changes nothing.
 */
export async function refreshConnectedEfforts(opts: { home?: string; fetchImpl?: typeof fetch; now?: () => Date } = {}): Promise<void> {
  const home = opts.home ?? homedir();
  const rows = connectedModels(home);
  if (!rows.length) return;
  const now = (opts.now?.() ?? new Date()).getTime();
  const wait = rows.some((m) => !m.efforts) ? LEVELS_RETRY_MS : LEVELS_CHECK_MS;
  if (now - (levelsCheckedAt.get(home) ?? 0) < wait) return;
  levelsCheckedAt.set(home, now);
  const cat = await openRouterCatalog({ home, fetchImpl: opts.fetchImpl, now: opts.now });
  if (cat.stale) return;
  const byId = new Map(cat.models.map((m) => [m.id, m]));
  let changed = false;
  // Read again: a model may have been connected or disconnected while the list was fetched.
  const next = connectedModels(home).map((m) => {
    const live = byId.get(m.id);
    if (!live?.efforts || (m.efforts?.join() === live.efforts.join() && m.defaultEffort === live.defaultEffort)) return m;
    changed = true;
    return { ...m, efforts: live.efforts, defaultEffort: live.defaultEffort ?? null };
  });
  if (changed) writeConnected(next, home);
}

// ─── OpenRouter's list (D4) ───────────────────────────────────────────────────────────────

export interface CatalogRead { models: OpenRouterModel[]; fetchedAt: string | null; stale: boolean }

/** 2 = rows carry their reasoning levels; an older file is fetched again, and still serves offline. */
const CACHE_VERSION = 2;

function readCache(home: string): { models: OpenRouterModel[]; fetchedAt: string | null; current: boolean } {
  const raw = readJson(catalogCachePath(home)) as { version?: unknown; fetchedAt?: unknown; models?: unknown } | null;
  const models = Array.isArray(raw?.models)
    ? (raw!.models as unknown[]).map((m) => {
      if (!m || typeof m !== 'object') return null;
      const r = m as Record<string, unknown>;
      const id = asOpenRouterId(r.id);
      return id ? {
        id, name: text(r.name, 120) || id, contextLength: num(r.contextLength), priceIn: num(r.priceIn),
        priceOut: num(r.priceOut), created: num(r.created), tools: r.tools === true, ...storedEfforts(r),
      } satisfies OpenRouterModel : null;
    }).filter((m): m is OpenRouterModel => m !== null)
    : [];
  return { models, fetchedAt: typeof raw?.fetchedAt === 'string' ? raw.fetchedAt : null, current: raw?.version === CACHE_VERSION };
}

let inFlight: Promise<CatalogRead> | null = null;

/** OpenRouter's model list: the cache when fresh, else a fetch; a failed fetch serves the last copy. */
export async function openRouterCatalog(opts: { home?: string; fetchImpl?: typeof fetch; now?: () => Date; force?: boolean } = {}): Promise<CatalogRead> {
  const home = opts.home ?? homedir();
  const now = (opts.now?.() ?? new Date()).getTime();
  const { current, ...cached } = readCache(home);
  const age = cached.fetchedAt ? now - Date.parse(cached.fetchedAt) : Infinity;
  if (!opts.force && current && cached.models.length && age < CATALOG_TTL_MS) return { ...cached, stale: false };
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
      writeJson(catalogCachePath(home), { version: CACHE_VERSION, fetchedAt, models });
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

/** An id's own words, split on every separator (the compact form's walk). */
function idSegments(id: string): string[] {
  return id.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}

/** Turkish case endings he types after a name, with or without the apostrophe ("deepseekle",
 *  "flasha", "qwen'den"). Only ever stripped from the last word of a naming. */
const TR_SUFFIX = new Set([
  'a', 'e', 'ya', 'ye', 'i', 'ı', 'u', 'ü', 'yi', 'yı', 'yu', 'yü', 'la', 'le', 'yla', 'yle',
  'da', 'de', 'ta', 'te', 'dan', 'den', 'tan', 'ten', 'in', 'ın', 'un', 'ün', 'nin', 'nın', 'nun', 'nün',
  'ca', 'ce',
]);

/** A model's name as words: its id after the vendor split on dashes (a version like `v4.1` stays
 *  whole), its display name's words, its family word and that word without trailing digits
 *  (`qwen3` → qwen). */
interface ModelWords { seqs: string[][]; family: string; base: string }
function modelWords(id: string, name: string): ModelWords {
  const slash = id.indexOf('/');
  const vendor = id.slice(0, slash).toLowerCase();
  const tail = id.slice(slash + 1).toLowerCase().replace(/:[a-z0-9-]+$/, '');
  const idWords = tail.split(/[-_/\s]+/).filter(Boolean);
  const nameWords = name.toLowerCase().split(/[\s:()/,]+/).filter(Boolean);
  const family = (idWords[0] ?? '').split(/[^a-z0-9]/)[0] ?? '';
  const base = family.replace(/\d+$/, '');
  return { seqs: [[...vendor.split(/[^a-z0-9]+/).filter(Boolean), ...idWords], nameWords], family, base };
}

/** Does his word say this model word, the last word of a naming also with a Turkish ending? */
function wordIs(his: string, w: string, last: boolean): boolean {
  if (his === w) return true;
  return last && /[a-z]/.test(w) && his.startsWith(w) && TR_SUFFIX.has(his.slice(w.length));
}

/** Two or more of his words side by side, each a word of the model's name in that order, one of
 *  them its family or brand word ("DeepSeek V4.1 Flash", "deepseek flash", "qwen coder"). */
function runNames(run: readonly string[], m: ModelWords): boolean {
  const fam = (x: string): boolean => x === m.family || (m.base.length >= 3 && x === m.base);
  for (const seq of m.seqs) {
    let at = 0;
    let hasFam = false;
    let ok = true;
    for (let k = 0; k < run.length && ok; k++) {
      const last = k === run.length - 1;
      let hit = -1;
      for (let j = at; j < seq.length; j++) if (wordIs(run[k]!, seq[j]!, last)) { hit = j; break; }
      if (hit < 0) ok = false;
      else { if (fam(seq[hit]!)) hasFam = true; at = hit + 1; }
    }
    if (ok && hasFam) return true;
  }
  return false;
}

/** One word written compact: two or more id segments joined in order, one the family word
 *  (`deepseek1214`, `deepseekflash`), a Turkish ending allowed after it. */
function compactNames(word: string, id: string, family: string): boolean {
  const segs = idSegments(id.slice(id.indexOf('/') + 1)).filter((x) => x.length >= 2);
  const walk = (from: number, rest: string, fam: boolean, n: number): boolean => {
    if (n >= 2 && fam && (rest === '' || TR_SUFFIX.has(rest))) return true;
    for (let i = from; i < segs.length; i++) {
      const x = segs[i]!;
      if (rest.startsWith(x) && walk(i + 1, rest.slice(x.length), fam || x === family, n + 1)) return true;
    }
    return false;
  };
  return /[a-z]/.test(family) && walk(0, word.replace(/[^a-z0-9]/g, ''), false, 0);
}

/** His words, lower case, each cut at its first apostrophe and stripped of edge punctuation
 *  (a version's inner dot stays: `v4.1`). */
function hisWords(lower: string): string[] {
  return lower.split(/\s+/)
    .map((t) => t.split(/['\u2019]/)[0]!.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''))
    .filter(Boolean);
}

/**
 * The one rule for "his words name this model" (D8, review r1-r3 edge-cases): a naming is
 *  - never one word alone (`deepseek`, `DeepSeek'le`, `qwen`): one word never opens a paid model
 *    (owner decision lot3jr);
 *  - two or more of his words side by side that are words of the model's name in order, one of
 *    them its family or brand (`DeepSeek V4.1 Flash`, `deepseek flash'la`, `qwen coder`);
 *  - or one compact word of its id segments (`deepseek1214'e`).
 * Numbers, dates, times and pieces of words never match: every word must equal a name word.
 */
function namingIn(words: readonly string[], id: string, name: string): boolean {
  const m = modelWords(id, name);
  if (!m.family) return false;
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    // A compact word is two or more id segments; one name word alone is never a naming (lot3jr).
    if (compactNames(w, id, m.family)) return true;
    for (let j = i + 2; j <= words.length; j++) {
      if (runNames(words.slice(i, j), m)) return true;
    }
  }
  return false;
}

/** Whether the owner's words name this connected model (D8): its id or its display name, or a
 *  naming ({@link namingIn}) that names it and no other connected model.
 *  An OpenRouter copy of a family whose own tool is on this Mac (`ownToolHere`, the Super's
 *  model-route.ts: "google gemini", "claude sonnet") is named by its full OpenRouter id alone: any
 *  other talk of that family means the own tool. */
export function wordsNameModel(words: string, id: string, home: string = homedir(), ownToolHere: (id: string) => boolean = () => false): boolean {
  const lower = words.toLowerCase();
  const connected = connectedModels(home);
  const row = connected.find((m) => m.id === id);
  if (!row) return false;
  if (ownToolHere(id)) {
    const esc = id.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?<![\\p{L}\\p{N}/])${esc}(?![\\p{L}\\p{N}])`, 'u').test(lower);
  }
  // Its id or its whole name, as whole words ("Command A" is not in "command again"); a longer
  // connected name that holds this one ("… Flash 1214" holds "… Flash") is the one he named.
  const whole = (m: ConnectedModel): boolean => [m.id, m.name].some((t) => {
    const esc = t.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?<![\\p{L}\\p{N}])${esc}(?![\\p{L}\\p{N}])`, 'u').test(lower);
  });
  if (whole(row)) {
    const name = row.name.toLowerCase();
    return !connected.some((o) => o.id !== id && o.name.length > row.name.length && o.name.toLowerCase().includes(name) && whole(o));
  }
  const his = hisWords(lower);
  if (!namingIn(his, id, row.name)) return false;
  // Unique: the same words must not also name another connected model (two DeepSeeks: "deepseek"
  // alone names neither; "deepseek flash 1214" names one).
  const others = connected.filter((m) => m.id !== id && namingIn(his, m.id, m.name));
  if (!others.length) return true;
  // Both named: his words are more of this one's name than of any other's.
  const score = (mid: string, mname: string): number => {
    const mw = modelWords(mid, mname);
    const all = new Set([...mw.seqs[0]!, ...mw.seqs[1]!]);
    return his.filter((w) => all.has(w)).length;
  };
  const mine = score(id, row.name);
  return others.every((o) => score(o.id, o.name) < mine);
}

