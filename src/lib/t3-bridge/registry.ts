/**
 * Which tools a chat can run on, and whether each is ready (plan r5 §3 `registry.ts`, W1 scope).
 *
 * Readiness asks the one finder (`codex-bin.ts`), never this process's PATH: a Finder-started app
 * has none of the folders a Codex lands in. `codex --version` runs once per installed file, the
 * rest is read from disk with no model call: a sign-in record in `~/.codex` (its presence only,
 * never its content), the default model from `config.toml`, the model list Codex cached. T3's
 * provider snapshots (`ProviderInstanceRegistry`) take this over when accounts become instances
 * in W2. Never imports Effect: the dashboard server reads this on every Composer open.
 */
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { codexHealth, codexTooOld, type CodexRunner } from '../codex-bin.js';
import { antigravityInstalled } from '../antigravity-accounts.js';
import { isCatalogAccount, modelsFor, type CatalogEntry } from '../model-catalog.js';
import { listInstanceAccounts } from '../instance-accounts.js';
import { bridgeNode } from './node-floor.js';
import manifest from '../../vendor/t3/apps/server/src/provider/model-manifest.json' with { type: 'json' };

export type ToolId = 'claude' | 'codex' | 'antigravity';
export const BRIDGE_TOOLS: readonly ToolId[] = ['codex', 'antigravity'];
export const KNOWN_TOOLS: readonly ToolId[] = ['claude', 'codex', 'antigravity'];

export interface ToolModel {
  readonly id: string;
  readonly label: string;
  readonly efforts: readonly string[];
  readonly defaultEffort: string | null;
}

export interface ToolInfo {
  readonly tool: ToolId;
  readonly label: string;
  /** installed, starts, signed in, and a Node that can run the bridge */
  readonly ready: boolean;
  readonly installed: boolean;
  readonly signedIn: boolean;
  /** A Node at the bridge floor exists on this machine (always true for Claude). */
  readonly nodeOk: boolean;
  /** Absent on Claude. `installed` but false: the file is there and `--version` failed. */
  readonly runs?: boolean;
  /** Below the version dreamcontext was run against: the update comes first. */
  readonly outdated?: boolean;
  readonly version?: string;
  readonly defaultModel: string | null;
  readonly models: readonly ToolModel[];
  /** C4: the account this list is of, when the tool last named it (ms, null = offline list) and
   *  where it came from (`model-catalog.ts`). Absent on Claude, whose list is model-config's. */
  readonly account?: string;
  readonly asOf?: number | null;
  readonly source?: CatalogEntry['source'];
}

/** `?tool=` from a socket URL: a known tool, or null (absent = today's Claude path). */
export function sanitizeTool(v: string | null | undefined): ToolId | null {
  return (KNOWN_TOOLS as readonly (string | null | undefined)[]).includes(v) ? v as ToolId : null;
}

/** The default model in `~/.codex/config.toml` (a top-level `model = "…"` line). */
export function codexDefaultModel(home: string = homedir()): string | null {
  try {
    const text = readFileSync(join(home, '.codex', 'config.toml'), 'utf-8');
    for (const line of text.split('\n')) {
      if (/^\s*\[/.test(line)) break; // only the top-level table
      const m = /^\s*model\s*=\s*"([A-Za-z0-9._-]{1,64})"\s*$/.exec(line);
      if (m) return m[1]!;
    }
  } catch { /* no config */ }
  return null;
}

/** Codex's own model cache (`models_cache.json`): the models this account can use. */
export function codexCachedModels(home: string = homedir()): ToolModel[] {
  try {
    const j = JSON.parse(readFileSync(join(home, '.codex', 'models_cache.json'), 'utf-8')) as { models?: unknown };
    if (!Array.isArray(j.models)) return [];
    const out: ToolModel[] = [];
    for (const m of j.models as Array<Record<string, unknown>>) {
      const id = typeof m.slug === 'string' ? m.slug : '';
      if (!/^[A-Za-z0-9._-]{1,64}$/.test(id) || m.visibility === 'hide') continue;
      const levels = Array.isArray(m.supported_reasoning_levels)
        ? (m.supported_reasoning_levels as Array<{ effort?: unknown } | string>)
          .map((l) => (typeof l === 'string' ? l : typeof l.effort === 'string' ? l.effort : ''))
          .filter((l) => /^[a-z]{1,16}$/.test(l))
        : [];
      out.push({
        id,
        label: typeof m.display_name === 'string' ? m.display_name.slice(0, 64) : id,
        efforts: levels,
        defaultEffort: typeof m.default_reasoning_level === 'string' ? m.default_reasoning_level : null,
      });
    }
    return out;
  } catch {
    return [];
  }
}

/** The model a Codex chat started with no model really runs: the account's own default, else the
 *  first model Codex cached, else its known default. The bridge starts Codex on exactly this
 *  (main.ts), so a Super child's record can name it before its first turn. */
export function codexStartModel(home: string = homedir()): string {
  return codexDefaultModel(home) || codexCachedModels(home)[0]?.id || 'gpt-5.5';
}

export interface ToolLookup {
  home?: string;
  path?: string;
  node?: string | null;
  /** The login shell's PATH; `null` = do not ask. */
  loginPath?: (() => string | null) | null;
  system?: readonly string[];
  /** Tests stand in for `codex --version`. */
  run?: CodexRunner;
  /** C4: whose list (Codex and Antigravity); none = the account new chats start on. */
  account?: string;
}

/** One account's catalog entry as the tool list's rows, plus where and when it came from. */
function catalogRows(tool: 'codex' | 'antigravity', o: ToolLookup, home: string): { entry: CatalogEntry | null; models: ToolModel[] } {
  let entry: CatalogEntry | null = null;
  // `account` is one tool's id: the other tool serves its start account's list.
  const account = o.account && isCatalogAccount(tool, o.account, home) ? o.account : null;
  try { entry = modelsFor(tool, account, home); } catch { entry = null; }
  const models = (entry?.models ?? []).map((m) => ({ id: m.id, label: m.label, efforts: [...m.efforts], defaultEffort: m.defaultEffort }));
  return { entry, models };
}

function catalogMeta(entry: CatalogEntry | null): Pick<ToolInfo, 'account' | 'asOf' | 'source'> {
  if (!entry) return {};
  return { account: entry.accountId, asOf: entry.source === 'build' ? null : entry.checkedAt, source: entry.source };
}

export function codexInfo(o: ToolLookup = {}): ToolInfo {
  const home = o.home ?? homedir();
  const h = codexHealth(o);
  const installed = h.bin !== null;
  const signedIn = existsSync(join(home, '.codex', 'auth.json'));
  // The account's list as Codex itself names it (`model/list`, model-catalog.ts); offline, its
  // own `models_cache.json`; the build's one default only when neither exists.
  const { entry, models: listed } = catalogRows('codex', o, home);
  const cached = entry?.source === 'build' ? codexCachedModels(home) : [];
  const models = cached.length ? cached : listed;
  const own = codexDefaultModel(home);
  const defaultModel = (own && models.some((m) => m.id === own) ? own : null)
    ?? entry?.models.find((m) => m.isDefault)?.id ?? own ?? models[0]?.id ?? null;
  const nodeOk = (o.node === undefined ? bridgeNode() : o.node) !== null;
  return {
    tool: 'codex', label: 'Codex', installed, signedIn, nodeOk, ready: installed && h.runs && !codexTooOld(h) && signedIn && nodeOk, defaultModel, models,
    ...catalogMeta(entry),
    runs: h.runs,
    outdated: codexTooOld(h),
    ...(h.version ? { version: h.version } : {}),
  };
}

/** The models T3 ships for a driver, current ones first (`model-manifest.json`): the fallback
 *  before the runtime first answered (`antigravity-models.ts`). */
export function manifestModels(driver: 'antigravity'): ToolModel[] {
  const rows = (manifest as { providers: Record<string, { models: { slug: string; name: string; status: string }[] }> }).providers[driver]?.models ?? [];
  return [...rows]
    .sort((a, b) => Number(b.status === 'current') - Number(a.status === 'current'))
    .map((m) => ({ id: m.slug, label: m.name, efforts: [], defaultEffort: null }));
}

/**
 * Antigravity's readiness, from disk: T3 manages its install, the token file says signed in. Its
 * models are what the runtime last reported for the account (`model-catalog.ts`, refreshed in
 * the background); the bundled manifest only until the first answer ever lands.
 */
export function antigravityInfo(o: ToolLookup = {}): ToolInfo {
  const home = o.home ?? homedir();
  const installed = antigravityInstalled({ home, ...(o.path === undefined ? {} : { path: o.path }) });
  const signedIn = listInstanceAccounts('antigravity', home).some((a) => a.signedIn);
  const nodeOk = (o.node === undefined ? bridgeNode() : o.node) !== null;
  const { entry, models: listed } = catalogRows('antigravity', o, home);
  const models: ToolModel[] = listed.length ? listed : manifestModels('antigravity');
  const defaultModel = entry?.models.find((m) => m.isDefault)?.id ?? models[0]?.id ?? null;
  return { tool: 'antigravity', label: 'Antigravity', installed, signedIn, nodeOk, ready: installed && signedIn && nodeOk, defaultModel, models, ...catalogMeta(entry) };
}

export function listTools(o: ToolLookup = {}): ToolInfo[] {
  return [
    { tool: 'claude', label: 'Claude', installed: true, signedIn: true, nodeOk: true, ready: true, defaultModel: null, models: [] },
    codexInfo(o),
    antigravityInfo(o),
  ];
}
