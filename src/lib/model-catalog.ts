/**
 * EACH TOOL'S MODELS, AS THE TOOL ITSELF NAMES THEM FOR EACH SIGNED-IN ACCOUNT.
 *
 * Owner, 2026-11-29: "bunların modellerini claude code da dahil olmak üzere dinamik olarak gelmeli
 * bazen aboneliğe göre model çeşitliliği değişiyor ama dreamcontext bunu göstermeyebiliyor". The
 * list used to be a COPY (a build-time table, or the default account's cache file). Now each tool
 * is asked, per account, with a call that runs no model and costs nothing:
 *   - Claude Code: `initialize` over stream-json (`model-probes/claude.ts`);
 *   - Codex: `model/list` over `codex app-server` (`model-probes/codex.ts`);
 *   - Antigravity: `session/new`'s catalogue (`antigravity-models.ts`).
 * Their answers land in ONE file, `~/.dreamcontext/model-catalog.json`, keyed tool -> account id.
 *
 * Availability (owner input, 29 Nov): a model is available to an account ONLY when the tool
 * listed it for that account in its last good answer. A failed probe (timeout, exit, a bad or
 * empty answer, "No capacity available", a rate limit, signed out) changes nothing but
 * `lastError`. With no good answer yet, the offline floor (build table or the tool's own cache)
 * is served and labelled as such, never presented as the tool's word.
 *
 * Tool specifics stay in one module per tool (adapter table below), so a later adapter contract
 * can take them over without touching this file's rules.
 */
import { randomBytes } from 'node:crypto';
import { settledMtime } from './file-identity.js';
import { lstatSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { parseClaudeModelId } from './model-list.js';
import { isOpenRouterId } from './model-id.js';
import { openRouterModel } from './openrouter/catalog.js';
import { claudeAccountsForCatalog, claudeFloor, claudeInstalledVersion, probeClaudeModels } from './model-probes/claude.js';
import { codexHealth } from './codex-bin.js';
import { codexAccountsForCatalog, codexFloor, codexKnownIds, probeCodexModels } from './model-probes/codex.js';
import { antigravityAccountsForCatalog, antigravityFloor, managedRuntime, probeAntigravityModels } from './antigravity-models.js';

// ─── Shape ──────────────────────────────────────────────────────────────────────────────

export type CatalogTool = 'claude' | 'codex' | 'antigravity';
export const CATALOG_TOOLS: readonly CatalogTool[] = ['claude', 'codex', 'antigravity'];
export type CatalogSource = 'tool' | 'tool-cache' | 'build';
export type CatalogError = 'timeout' | 'capacity' | 'signed-out' | 'bad-answer' | 'exit';

export interface CatalogModel {
  id: string;
  label: string;
  resolvedId: string | null;
  efforts: string[];
  defaultEffort: string | null;
  isDefault: boolean;
  legacy: boolean;
}

export interface CatalogEntry {
  tool: CatalogTool;
  accountId: string;
  checkedAt: number | null;
  source: CatalogSource;
  toolVersion: string | null;
  subscription: string | null;
  models: CatalogModel[];
  lastError: CatalogError | null;
  lastErrorAt: number | null;
}

/** What a probe hands back: a good answer, or a short failure code. Never raw stderr. */
export type ProbeResult =
  | { ok: true; models: CatalogModel[]; toolVersion: string | null; subscription: string | null }
  | { ok: false; error: CatalogError };

/** One tool's account as the catalog sees it. */
export interface CatalogAccount { id: string; signedIn: boolean; start: boolean }

/** Per-tool adapter: its accounts, its probe and its offline floor. One module per tool. */
export interface ToolAdapter {
  accounts(home: string): CatalogAccount[];
  probe(accountId: string, home: string): Promise<ProbeResult>;
  floor(accountId: string, home: string): Omit<CatalogEntry, 'lastError' | 'lastErrorAt'>;
  ttlMs: number;
  /** The model ids the tool's OWN list file names now (Codex's `models_cache.json`), when it keeps
   *  one: an id our answer lacks means the tool learned of it (an update, a release) since we asked. */
  toolKnows?(accountId: string, home: string): readonly string[];
  /** The installed tool's version now (cheap: remembered per binary file): another version than
   *  the one that answered means the tool was updated, and an update can change the list. */
  toolVersion?(home: string): string | null;
}

// ─── Timing ─────────────────────────────────────────────────────────────────────────────

/** The old trust window of Antigravity's answer (its probe starts the runtime, ~8 s); the catalog now
 *  re-asks it hourly like the others, since Google adds a model with no file here saying so. */
export const CATALOG_TTL_MS = 6 * 60 * 60 * 1000;
/** Claude Code and Codex answer in ~2 s at no cost: a subscription change shows within the hour. */
export const FAST_TTL_MS = 60 * 60 * 1000;
/** A probe that failed is not retried before this. */
export const RETRY_MS = 30 * 60 * 1000;
/** At most this many probes run at once in one process. */
export const MAX_PARALLEL_PROBES = 2;

// ─── The one sanitiser (G4) ─────────────────────────────────────────────────────────────

/** A model id that may be spawned and may reach a prompt: one token, never a line of text.
 *  The same shape `sanitizeModel` accepts, so every row shown can be run. */
export const SAFE_ID = /^[A-Za-z0-9._-]{1,64}$/;
/** An effort level a tool may list (Codex's `ultra` included). */
export const EFFORT_RE = /^[a-z]{1,16}$/;
const VERSION_RE = /^[0-9A-Za-z.+-]{1,32}$/;
export const MAX_MODELS = 64;
const MAX_EFFORTS = 16;

export const clean = (s: unknown, max: number): string => (typeof s === 'string' ? s.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : '');

/** Any model row from an untrusted answer, or null. */
export function cleanModel(raw: unknown): CatalogModel | null {
  const m = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const id = typeof m.id === 'string' ? m.id.trim() : '';
  if (!SAFE_ID.test(id)) return null;
  const resolved = typeof m.resolvedId === 'string' && SAFE_ID.test(m.resolvedId) ? m.resolvedId : null;
  const efforts = Array.isArray(m.efforts)
    ? [...new Set((m.efforts as unknown[]).filter((e): e is string => typeof e === 'string' && EFFORT_RE.test(e)))].slice(0, MAX_EFFORTS)
    : [];
  const dEff = typeof m.defaultEffort === 'string' && EFFORT_RE.test(m.defaultEffort) ? m.defaultEffort : null;
  return {
    id,
    label: clean(m.label, 80) || id,
    resolvedId: resolved,
    efforts,
    defaultEffort: dEff,
    isDefault: m.isDefault === true,
    legacy: m.legacy === true,
  };
}

export function cleanModels(raw: unknown): CatalogModel[] {
  const out: CatalogModel[] = [];
  const seen = new Set<string>();
  for (const r of Array.isArray(raw) ? raw : []) {
    const m = cleanModel(r);
    if (!m || seen.has(m.id) || out.length >= MAX_MODELS) continue;
    seen.add(m.id);
    out.push(m);
  }
  return out;
}

export const cleanVersion = (v: unknown): string | null => (typeof v === 'string' && VERSION_RE.test(v.trim()) ? v.trim() : null);
export const cleanSubscription = (v: unknown): string | null => clean(v, 40) || null;

const ERRORS: readonly CatalogError[] = ['timeout', 'capacity', 'signed-out', 'bad-answer', 'exit'];
const SOURCES: readonly CatalogSource[] = ['tool', 'tool-cache', 'build'];

function cleanEntry(tool: CatalogTool, accountId: string, raw: unknown): CatalogEntry | null {
  const e = (raw && typeof raw === 'object' ? raw : null) as Record<string, unknown> | null;
  if (!e) return null;
  return {
    tool,
    accountId,
    checkedAt: typeof e.checkedAt === 'number' && Number.isFinite(e.checkedAt) ? e.checkedAt : null,
    source: SOURCES.includes(e.source as CatalogSource) ? e.source as CatalogSource : 'build',
    toolVersion: cleanVersion(e.toolVersion),
    subscription: cleanSubscription(e.subscription),
    models: cleanModels(e.models),
    lastError: ERRORS.includes(e.lastError as CatalogError) ? e.lastError as CatalogError : null,
    lastErrorAt: typeof e.lastErrorAt === 'number' && Number.isFinite(e.lastErrorAt) ? e.lastErrorAt : null,
  };
}

// ─── Failure classification (D5) ───────────────────────────────────────────────────────

const CAPACITY = /no capacity available|\b429\b|\b529\b|rate[ _-]?limit|usage limit|quota|overloaded/i;
const SIGNED_OUT = /not logged in|\/login\b|please log ?in|not signed in/i;

/** The failure code for an error frame, a non-success response or stderr. Never reads a success payload. */
export function classifyFailure(text: string, otherwise: CatalogError): CatalogError {
  if (CAPACITY.test(text)) return 'capacity';
  if (SIGNED_OUT.test(text)) return 'signed-out';
  return otherwise;
}

// ─── The store (G6) ─────────────────────────────────────────────────────────────────────

export const catalogPath = (home: string = homedir()): string => join(home, '.dreamcontext', 'model-catalog.json');

type Store = Partial<Record<CatalogTool, Record<string, CatalogEntry>>>;

let memo: { file: string; mtime: number; size: number; store: Store } | null = null;

function readStore(home: string): Store {
  const file = catalogPath(home);
  let st;
  try { st = statSync(file); } catch { return {}; }
  if (memo && memo.file === file && memo.mtime === st.mtimeMs && memo.size === st.size) return memo.store;
  const mtime = settledMtime(st.mtimeMs);
  const store: Store = {};
  try {
    if (lstatSync(file).isSymbolicLink()) return {};
    const raw = JSON.parse(readFileSync(file, 'utf-8')) as { tools?: Record<string, Record<string, unknown>> };
    for (const tool of CATALOG_TOOLS) {
      const byAcct = raw.tools?.[tool];
      if (!byAcct || typeof byAcct !== 'object') continue;
      for (const [acct, e] of Object.entries(byAcct)) {
        if (!SAFE_ID.test(acct)) continue;
        const c = cleanEntry(tool, acct, e);
        if (c) (store[tool] ??= {})[acct] = c;
      }
    }
  } catch { /* unreadable: nothing cached */ }
  memo = { file, mtime, size: st.size, store };
  return store;
}

/** Merge one entry into the file: read, newer `checkedAt` wins, temp + rename, 0600. */
function writeEntry(home: string, next: CatalogEntry): void {
  const file = catalogPath(home);
  const dir = dirname(file);
  try { if (lstatSync(dir).isSymbolicLink()) return; } catch { mkdirSync(dir, { recursive: true, mode: 0o700 }); }
  try { if (lstatSync(file).isSymbolicLink()) return; } catch { /* not there yet */ }
  memo = null;
  const store = readStore(home);
  const cur = store[next.tool]?.[next.accountId];
  // Another writer (the server and the CLI both write) landed a newer good answer meanwhile: it wins.
  if (cur && (cur.checkedAt ?? 0) > (next.checkedAt ?? 0)) return;
  (store[next.tool] ??= {})[next.accountId] = next;
  const tools: Record<string, Record<string, CatalogEntry>> = {};
  for (const t of CATALOG_TOOLS) if (store[t]) tools[t] = store[t]!;
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ version: 1, tools }, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, file);
  memo = null;
}

/** Tests only. */
export function _resetCatalog(): void {
  memo = null;
  inFlight.clear();
  failedAt.clear();
  askedFor.clear();
  running = 0;
  queue.length = 0;
  adapterOverride = null;
}

// ─── Adapters ───────────────────────────────────────────────────────────────────────────

let adapterOverride: Partial<Record<CatalogTool, ToolAdapter>> | null = null;
/** Tests: stand in for a tool's accounts, probe and floor. */
export function setCatalogAdaptersForTests(a: Partial<Record<CatalogTool, ToolAdapter>> | null): void { adapterOverride = a; }

function adapter(tool: CatalogTool): ToolAdapter {
  const o = adapterOverride?.[tool];
  if (o) return o;
  switch (tool) {
    case 'claude': return { accounts: claudeAccountsForCatalog, probe: probeClaudeModels, floor: claudeFloor, ttlMs: FAST_TTL_MS, toolVersion: claudeInstalledVersion };
    case 'codex': return { accounts: codexAccountsForCatalog, probe: probeCodexModels, floor: codexFloor, ttlMs: FAST_TTL_MS, toolKnows: codexKnownIds, toolVersion: () => codexHealth().version };
    // Google adds a model with no file on this Mac saying so: the hour is the only signal then.
    default: return { accounts: antigravityAccountsForCatalog, probe: probeAntigravityModels, floor: antigravityFloor, ttlMs: FAST_TTL_MS, toolVersion: (home) => managedRuntime(home)?.version ?? null };
  }
}

/** The tool's accounts (signed in or not), the start account flagged. Never throws. */
export function catalogAccounts(tool: CatalogTool, home: string = homedir()): CatalogAccount[] {
  try { return adapter(tool).accounts(home); } catch { return []; }
}

/** The account a new chat of this tool starts on now. */
export function startAccount(tool: CatalogTool, home: string = homedir()): string | null {
  const accts = catalogAccounts(tool, home);
  return (accts.find((a) => a.start) ?? accts.find((a) => a.signedIn) ?? accts[0])?.id ?? null;
}

/** Is `id` one of this tool's listed accounts? (`?account=` and `--account` must be.) */
export function isCatalogAccount(tool: CatalogTool, id: string, home: string = homedir()): boolean {
  return catalogAccounts(tool, home).some((a) => a.id === id);
}

// ─── Reads (C1) ─────────────────────────────────────────────────────────────────────────

function floorEntry(tool: CatalogTool, accountId: string, home: string, cached: CatalogEntry | undefined): CatalogEntry {
  let f: Omit<CatalogEntry, 'lastError' | 'lastErrorAt'>;
  try { f = adapter(tool).floor(accountId, home); } catch { f = { tool, accountId, checkedAt: null, source: 'build', toolVersion: null, subscription: null, models: [] }; }
  return { ...f, tool, accountId, models: cleanModels(f.models), lastError: cached?.lastError ?? null, lastErrorAt: cached?.lastErrorAt ?? null };
}

/**
 * The models `accountId` (none = the start account) is offered: the tool's last good answer, else
 * the offline floor. Sync, never throws, never empty when the floor has rows.
 */
export function modelsFor(tool: CatalogTool, accountId?: string | null, home: string = homedir()): CatalogEntry {
  const acct = accountId || startAccount(tool, home) || 'default';
  let cached: CatalogEntry | undefined;
  try { cached = readStore(home)[tool]?.[acct]; } catch { cached = undefined; }
  if (cached && cached.source === 'tool' && cached.models.length) return cached;
  return floorEntry(tool, acct, home, cached);
}

/** Every listed account's entry, in the tool's own account order. */
export function allEntries(tool: CatalogTool, home: string = homedir()): CatalogEntry[] {
  const accts = catalogAccounts(tool, home).filter((a) => a.signedIn);
  return accts.map((a) => modelsFor(tool, a.id, home));
}

/** Drop the `[1m]` tag and a date stamp; a Claude id reduces to its canonical form. */
function canonical(v: string): string {
  const bare = v.trim().toLowerCase().replace(/\[[^\]]*\]$/, '');
  return parseClaudeModelId(bare)?.id ?? bare.replace(/-\d{8}$/, '');
}

/** C2: `value` matches a row by its id, its resolved id, or the same canonical Claude id. */
export function matchesRow(value: string, row: Pick<CatalogModel, 'id' | 'resolvedId'>): boolean {
  if (!value) return false;
  const v = value.trim();
  if (v === row.id || (row.resolvedId !== null && v === row.resolvedId)) return true;
  const c = canonical(v);
  return c === canonical(row.id) || (row.resolvedId !== null && c === canonical(row.resolvedId));
}

/** The row `value` names in this account's list, or null. Exact id first, then C2. */
export function findModel(tool: CatalogTool, value: string, accountId?: string | null, home: string = homedir()): CatalogModel | null {
  const models = modelsFor(tool, accountId, home).models;
  return models.find((m) => m.id === value) ?? models.find((m) => matchesRow(value, m)) ?? null;
}

/**
 * Does ANY signed-in account of this tool offer `value`? `null` = nobody has a good answer yet
 * (every entry is the floor): validators then run their shape check only.
 */
export function offeredByAny(tool: CatalogTool, value: string, home: string = homedir()): boolean | null {
  const live = allEntries(tool, home).filter((e) => e.source === 'tool');
  if (!live.length) return null;
  return live.some((e) => e.models.some((m) => matchesRow(value, m)));
}

/** The ids every live account of the tool offers (for a refusal message). */
export function offeredIds(tool: CatalogTool, home: string = homedir()): string[] {
  const ids = new Set<string>();
  for (const e of allEntries(tool, home)) if (e.source === 'tool') for (const m of e.models) ids.add(m.id);
  return [...ids];
}

/**
 * D6/C2, the one model check every validator runs (super delegate, pool add, update, resume):
 * null = accepted (some signed-in account offers it, `default`, or no good answer yet so only the
 * shape check ran), else the refusal naming the ids that are offered.
 */
export function modelRefusal(tool: CatalogTool, value: string, home: string = homedir()): string | null {
  if (!value || value === 'default') return null;
  // An OpenRouter id (plan openrouter-modeller D9): accepted on Codex when connected on this Mac,
  // refused naming how to connect it; never on another tool.
  if (isOpenRouterId(value)) {
    if (tool !== 'codex') return `"${value}" is an OpenRouter model: it runs on its own, never on ${tool}.`;
    return openRouterModel(value, home) ? null : `"${value}" is not connected (model_not_connected): connect it with \`dreamcontext openrouter connect ${value}\` or in the model picker.`;
  }
  let offered: boolean | null;
  try { offered = offeredByAny(tool, value, home); } catch { offered = null; }
  if (offered !== false) return null;
  const ids = offeredIds(tool, home);
  return `no signed-in ${tool} account offers "${value}"; offered: ${ids.join(', ')} (see \`dreamcontext models --tool ${tool}\`)`;
}

/** The effort levels the tool lists for this model (empty = it reports none). */
export function effortsFor(tool: CatalogTool, value: string, accountId?: string | null, home: string = homedir()): string[] {
  return findModel(tool, value, accountId, home)?.efforts ?? [];
}

/** Any account's listed efforts for this model: the effort gate's allow-list (D10). */
export function effortsAnyAccount(tool: CatalogTool, value: string, home: string = homedir()): string[] {
  // An OpenRouter model's levels are its connected row's, never a Codex account's list.
  if (isOpenRouterId(value)) return tool === 'codex' ? openRouterModel(value, home)?.efforts ?? [] : [];
  const out = new Set<string>();
  for (const e of allEntries(tool, home)) for (const m of e.models) if (matchesRow(value, m)) for (const x of m.efforts) out.add(x);
  return [...out];
}

// ─── Refresh (D4) ───────────────────────────────────────────────────────────────────────

const inFlight = new Map<string, Promise<CatalogEntry>>();
const failedAt = new Map<string, number>();
let running = 0;
const queue: (() => void)[] = [];

function slot<T>(run: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const go = (): void => {
      running++;
      run().then(resolve, reject).finally(() => {
        running--;
        queue.shift()?.();
      });
    };
    if (running < MAX_PARALLEL_PROBES) go();
    else queue.push(go);
  });
}

function stale(e: CatalogEntry | undefined, ttl: number, now: number): boolean {
  return !e || e.source !== 'tool' || e.checkedAt === null || now - e.checkedAt >= ttl;
}

/** The change each tool+account was last re-asked for: one ask per change, so a tool whose own
 *  file names a model its answer never carries is not asked again on every read. */
const askedFor = new Map<string, string>();

const xyz = (v: string | null | undefined): string => /(\d+\.\d+\.\d+)/.exec(v ?? '')?.[1] ?? '';

/** The tool moved past this answer: it was updated, or its own list names a model the answer
 *  lacks (a release). Asked again AT ONCE, never held back by the TTL, once per such change. */
function behindTool(e: CatalogEntry, ad: ToolAdapter, key: string, acct: string, home: string): boolean {
  if (!ad.toolKnows && !ad.toolVersion) return false;
  let version = '';
  let known: readonly string[] = [];
  try { version = xyz(ad.toolVersion?.(home)); } catch { /* unknown */ }
  try { known = ad.toolKnows?.(acct, home) ?? []; } catch { /* unknown */ }
  const have = new Set(e.models.map((m) => m.id));
  const missing = known.filter((id) => !have.has(id)).sort();
  const updated = !!version && !!xyz(e.toolVersion) && version !== xyz(e.toolVersion);
  if (!missing.length && !updated) return false;
  const change = `${updated ? version : ''}|${missing.join(',')}`;
  if (askedFor.get(key) === change) return false;
  askedFor.set(key, change);
  return true;
}

/**
 * Ask the tool for one account (none = the start account) when its answer is missing or older
 * than the TTL, or `force`. One probe per tool+account, at most {@link MAX_PARALLEL_PROBES} at
 * once, none within {@link RETRY_MS} of a failure unless forced. Only a good answer writes the
 * list (C3); a failure writes `lastError` only. Never throws; resolves the entry after.
 */
export function refreshModels(tool: CatalogTool, accountId?: string | null, o: { force?: boolean; home?: string; now?: number } = {}): Promise<CatalogEntry> {
  const home = o.home ?? homedir();
  const now = o.now ?? Date.now();
  const acct = accountId || startAccount(tool, home);
  if (!acct) return Promise.resolve(modelsFor(tool, null, home));
  const key = `${tool}:${acct}`;
  const account = catalogAccounts(tool, home).find((a) => a.id === acct);
  const cached = readStore(home)[tool]?.[acct];
  if (!account || !account.signedIn) return Promise.resolve(modelsFor(tool, acct, home));
  const ad = adapter(tool);
  if (!o.force && !stale(cached, ad.ttlMs, now) && !behindTool(cached!, ad, key, acct, home)) return Promise.resolve(cached!);
  const existing = inFlight.get(key);
  if (existing) return existing;
  const lastFail = Math.max(failedAt.get(key) ?? 0, cached?.lastErrorAt ?? 0);
  if (!o.force && lastFail && now - lastFail < RETRY_MS) return Promise.resolve(modelsFor(tool, acct, home));
  const p = slot(async () => {
    let r: ProbeResult;
    try { r = await ad.probe(acct, home); } catch { r = { ok: false, error: 'exit' }; }
    const prev = readStore(home)[tool]?.[acct];
    const models = r.ok ? cleanModels(r.models) : [];
    const at = o.now ?? Date.now();
    if (r.ok && models.length) {
      failedAt.delete(key);
      writeEntry(home, {
        tool, accountId: acct, checkedAt: at, source: 'tool',
        toolVersion: cleanVersion(r.toolVersion), subscription: cleanSubscription(r.subscription),
        models, lastError: null, lastErrorAt: null,
      });
    } else {
      const error: CatalogError = r.ok ? 'bad-answer' : r.error;
      failedAt.set(key, at);
      // C3: the entry stays exactly as it was, only the error is noted.
      writeEntry(home, prev
        ? { ...prev, lastError: error, lastErrorAt: at }
        : { tool, accountId: acct, checkedAt: null, source: 'build', toolVersion: null, subscription: null, models: [], lastError: error, lastErrorAt: at });
    }
    return modelsFor(tool, acct, home);
  }).catch(() => modelsFor(tool, acct, home)).finally(() => { inFlight.delete(key); });
  inFlight.set(key, p);
  return p;
}

/** Start a background refresh of every stale signed-in account (server kick points). Never throws. */
export function kickStale(tools: readonly CatalogTool[] = CATALOG_TOOLS, home: string = homedir()): void {
  for (const tool of tools) {
    try {
      for (const a of catalogAccounts(tool, home)) {
        if (a.signedIn) refreshModels(tool, a.id, { home }).catch(() => { /* the cached list stands */ });
      }
    } catch { /* next tool */ }
  }
}

/** Force every signed-in account of the given tools; resolves when all have answered or failed. */
export async function refreshAll(tools: readonly CatalogTool[] = CATALOG_TOOLS, o: { home?: string; account?: string } = {}): Promise<void> {
  const home = o.home ?? homedir();
  const jobs: Promise<unknown>[] = [];
  for (const tool of tools) {
    for (const a of catalogAccounts(tool, home)) {
      if (!a.signedIn || (o.account && a.id !== o.account)) continue;
      jobs.push(refreshModels(tool, a.id, { force: true, home }));
    }
  }
  await Promise.allSettled(jobs);
}

/** Map a tool id from anywhere to a catalog tool, or null. */
export function asCatalogTool(v: unknown): CatalogTool | null {
  return (CATALOG_TOOLS as readonly unknown[]).includes(v) ? v as CatalogTool : null;
}
