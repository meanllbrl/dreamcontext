/**
 * CODEX'S MODELS FOR ONE ACCOUNT, AS `codex app-server` LISTS THEM (`model/list`).
 *
 * G1: exactly `initialize`, `initialized`, `model/list` (+ its pages); no thread, no turn.
 * G2: argv array, no shell, a fresh temp folder as cwd, its own process group, killed on answer
 *     and on timeout; `-c mcp_servers={}` so no configured MCP server can start.
 * G3: env and leading argv from `codexArgsEnv(id)` through `codexChildEnv`, the launcher every
 *     Codex spawn uses (#0 clears an inherited `CODEX_HOME`; others get the file credential store).
 * A signed-out answer only records `lastError: 'signed-out'`: never a re-login, never a sign-out.
 */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { CODEX_PRIMARY_ID, codexAccountDir, codexArgsEnv, listCodexAccounts } from '../codex-accounts.js';
import { codexChildEnv, codexCommand } from '../codex-bin.js';
import { classifyFailure, cleanModels, cleanVersion, EFFORT_RE, SAFE_ID, type CatalogAccount, type CatalogEntry, type CatalogModel, type ProbeResult } from '../model-catalog.js';
import { runJsonLines } from './proc.js';

export const CODEX_PROBE_TIMEOUT_MS = 15_000;
const MAX_PAGES = 5;

/** The argv after `codex` (G2, G3). Exported for the test. */
export function codexProbeArgs(pre: readonly string[]): string[] {
  return [...pre, '-c', 'mcp_servers={}', 'app-server'];
}

/** The env and leading argv a probe of this account runs with (G3). */
export function codexProbeLaunch(accountId: string, home: string, base: NodeJS.ProcessEnv = process.env): { env: NodeJS.ProcessEnv; args: string[] } {
  const { env, pre } = codexArgsEnv(accountId, { home, env: base });
  return { env: codexChildEnv(env), args: codexProbeArgs(pre) };
}

/** `model/list` rows as catalog rows: hidden dropped, default and per-model efforts kept. */
export function codexRowsFromList(data: unknown): CatalogModel[] {
  const rows: CatalogModel[] = [];
  for (const m of (Array.isArray(data) ? data : []) as Array<Record<string, unknown>>) {
    if (!m || m.hidden === true) continue;
    const id = typeof m.model === 'string' && m.model ? m.model : typeof m.id === 'string' ? m.id : '';
    const efforts = Array.isArray(m.supportedReasoningEfforts)
      ? (m.supportedReasoningEfforts as Array<Record<string, unknown> | string>)
        .map((e) => (typeof e === 'string' ? e : typeof e?.reasoningEffort === 'string' ? e.reasoningEffort : ''))
        .filter(Boolean)
      : [];
    rows.push({
      id,
      label: typeof m.displayName === 'string' && m.displayName.trim() ? m.displayName : id,
      resolvedId: null,
      efforts,
      defaultEffort: typeof m.defaultReasoningEffort === 'string' ? m.defaultReasoningEffort : null,
      isDefault: m.isDefault === true,
      legacy: false,
    });
  }
  return cleanModels(rows);
}

/** Ask Codex which models this account can use. Never throws. */
export async function probeCodexModels(accountId: string, home: string = homedir(), o: { timeoutMs?: number } = {}): Promise<ProbeResult> {
  let launch: { env: NodeJS.ProcessEnv; args: string[] };
  try { launch = codexProbeLaunch(accountId, home); } catch { return { ok: false, error: 'exit' }; }
  const data: unknown[] = [];
  let version: string | null = null;
  let errorText = '';
  let ok = false;
  let next = 0;
  let pages = 0;
  const pending = new Map<number, string>();
  const call = (s: { send(o: unknown): void }, method: string, params: unknown): void => {
    const id = ++next;
    pending.set(id, method);
    s.send({ jsonrpc: '2.0', id, method, params });
  };
  const r = await runJsonLines({
    cmd: codexCommand(),
    args: launch.args,
    env: launch.env,
    timeoutMs: o.timeoutMs ?? CODEX_PROBE_TIMEOUT_MS,
    prefix: 'dc-codex-models-',
    start: (s) => call(s, 'initialize', { clientInfo: { name: 'dreamcontext', title: 'dreamcontext', version: '0.0.0' } }),
    onLine: (msg, s) => {
      if (typeof msg.id !== 'number' || !pending.has(msg.id) || msg.method !== undefined) return;
      const method = pending.get(msg.id)!;
      pending.delete(msg.id);
      if (msg.error) { errorText = JSON.stringify(msg.error).slice(0, 4000); s.done(); return; }
      const res = (msg.result && typeof msg.result === 'object' ? msg.result : {}) as Record<string, unknown>;
      if (method === 'initialize') {
        const ua = typeof res.userAgent === 'string' ? res.userAgent : '';
        version = cleanVersion(/\/(\d+\.\d+\.\d+[0-9A-Za-z.+-]*)/.exec(ua)?.[1] ?? null);
        s.send({ jsonrpc: '2.0', method: 'initialized' });
        call(s, 'model/list', { limit: 100 });
        return;
      }
      if (Array.isArray(res.data)) data.push(...res.data);
      pages++;
      const cursor = typeof res.nextCursor === 'string' && res.nextCursor ? res.nextCursor : null;
      if (cursor && pages < MAX_PAGES) { call(s, 'model/list', { limit: 100, cursor }); return; }
      ok = true;
      s.done();
    },
  });
  if (ok) {
    const models = codexRowsFromList(data);
    return models.length ? { ok: true, models, toolVersion: version, subscription: null } : { ok: false, error: 'bad-answer' };
  }
  const text = `${errorText}\n${r.stderr}`;
  if (errorText) return { ok: false, error: classifyFailure(text, 'bad-answer') };
  return { ok: false, error: classifyFailure(text, r.end === 'timeout' ? 'timeout' : 'exit') };
}

// ─── Accounts and the offline floor ─────────────────────────────────────────────────────

export function codexAccountsForCatalog(home: string = homedir()): CatalogAccount[] {
  return listCodexAccounts(home).map((a) => ({ id: a.id, signedIn: a.signedIn, start: a.preferred }));
}

/** This account's own `models_cache.json` (Codex's last copy), with the time Codex fetched it. */
export function codexCacheRows(dir: string): { models: CatalogModel[]; fetchedAt: number | null } {
  try {
    const j = JSON.parse(readFileSync(join(dir, 'models_cache.json'), 'utf-8')) as { models?: unknown; fetched_at?: unknown };
    const rows: CatalogModel[] = [];
    for (const m of (Array.isArray(j.models) ? j.models : []) as Array<Record<string, unknown>>) {
      const id = typeof m.slug === 'string' ? m.slug : '';
      if (!SAFE_ID.test(id) || m.visibility === 'hide') continue;
      const efforts = Array.isArray(m.supported_reasoning_levels)
        ? (m.supported_reasoning_levels as Array<{ effort?: unknown } | string>)
          .map((l) => (typeof l === 'string' ? l : typeof l?.effort === 'string' ? l.effort : ''))
          .filter((l) => EFFORT_RE.test(l))
        : [];
      rows.push({
        id,
        label: typeof m.display_name === 'string' ? m.display_name : id,
        resolvedId: null,
        efforts,
        defaultEffort: typeof m.default_reasoning_level === 'string' ? m.default_reasoning_level : null,
        isDefault: false,
        legacy: false,
      });
    }
    const t = typeof j.fetched_at === 'string' ? Date.parse(j.fetched_at) : typeof j.fetched_at === 'number' ? j.fetched_at : NaN;
    return { models: cleanModels(rows), fetchedAt: Number.isFinite(t) ? t : null };
  } catch {
    return { models: [], fetchedAt: null };
  }
}

/**
 * The window Codex gives a run of `model`, from its own cache: `context_window` less the share it
 * keeps back (`effective_context_window_percent`), which is the number the run then reports
 * (272,000 at 95% = 258,400). Hidden models count too: a chat can still be on one. null = the
 * cache does not name the model.
 */
export function codexCachedWindow(model: string, dir?: string, home: string = homedir()): number | null {
  try {
    const j = JSON.parse(readFileSync(join(dir || codexAccountDir(CODEX_PRIMARY_ID, home), 'models_cache.json'), 'utf-8')) as { models?: unknown };
    const row = (Array.isArray(j.models) ? j.models as Array<Record<string, unknown>> : []).find((m) => m?.slug === model);
    const size = row?.context_window;
    if (typeof size !== 'number' || !Number.isFinite(size) || size <= 0) return null;
    const share = row!.effective_context_window_percent;
    return Math.floor(size * (typeof share === 'number' && share > 0 && share <= 100 ? share : 100) / 100);
  } catch { return null; }
}

/** The ids this account's own `models_cache.json` lists now (Codex rewrites it when it learns of
 *  a model): the catalog re-asks when one is missing from its answer (`toolKnows`). */
export function codexKnownIds(accountId: string, home: string = homedir()): string[] {
  let dir: string;
  try { dir = codexAccountDir(accountId, home); } catch { return []; }
  return codexCacheRows(dir).models.map((m) => m.id);
}

/** D7: this account's own `models_cache.json`; else #0's; else Codex's known default only. */
export function codexFloor(accountId: string, home: string = homedir()): Omit<CatalogEntry, 'lastError' | 'lastErrorAt'> {
  let dir: string;
  try { dir = codexAccountDir(accountId, home); } catch { dir = codexAccountDir(CODEX_PRIMARY_ID, home); }
  let c = codexCacheRows(dir);
  if (!c.models.length && accountId !== CODEX_PRIMARY_ID) c = codexCacheRows(codexAccountDir(CODEX_PRIMARY_ID, home));
  if (c.models.length) {
    return { tool: 'codex', accountId, checkedAt: c.fetchedAt, source: 'tool-cache', toolVersion: null, subscription: null, models: c.models };
  }
  return {
    tool: 'codex', accountId, checkedAt: null, source: 'build', toolVersion: null, subscription: null,
    models: [{ id: 'gpt-5.5', label: 'gpt-5.5', resolvedId: null, efforts: [], defaultEffort: null, isDefault: true, legacy: false }],
  };
}
