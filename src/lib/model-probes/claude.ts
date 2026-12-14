/**
 * CLAUDE CODE'S MODELS FOR ONE ACCOUNT, AS THE CLI ITSELF LISTS THEM (its `/model` menu).
 *
 * `claude -p --input-format stream-json` answers a `control_request {subtype:"initialize"}` with
 * `models[]` for the signed-in account: `value` (`default`, an alias, or an exact id),
 * `resolvedModel`, `displayName`, `supportedEffortLevels`, plus `account.subscriptionType` and
 * `claude_code_version`. Verified 2026-11-29 on Claude Code 2.1.332: ~1.5 s, no model call, no
 * hook, no transcript.
 *
 * G1: exactly one stdin line, the initialize request, with no hooks, MCP servers or system prompt.
 * G2: `--no-session-persistence --setting-sources local --strict-mcp-config`, no `--mcp-config`,
 *     cwd a fresh temp folder; own process group, killed on answer and on timeout.
 * G3: the account's env comes from `accountEnvFor(resolveConfigDir(id))`, the launcher every
 *     Claude spawn uses (account #0 CLEARS an inherited `CLAUDE_CONFIG_DIR`).
 * G5: the answer's email and organisation are never kept.
 */
import { readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { accountEnvFor, isRealHomeConfigDir, listClaudeAccounts, preferredClaudeAccount, resolveConfigDir } from '../claude-accounts.js';
import { claudeAwarePath } from '../claude-path.js';
import { claudeBinForDisplay } from '../claude-launch.js';
import { LEGACY_MODEL_FACTS, MODEL_FACTS } from '../model-facts.js';
import { modelLabelFromId } from '../model-list.js';
import { classifyFailure, cleanModels, cleanSubscription, cleanVersion, type CatalogAccount, type CatalogEntry, type CatalogModel, type ProbeResult } from '../model-catalog.js';
import { definedEnv, runJsonLines } from './proc.js';

export const CLAUDE_PROBE_TIMEOUT_MS = 15_000;
/** The catalog key of the machine's own account when the register is empty. */
export const CLAUDE_DEFAULT_KEY = 'default';
const REQUEST_ID = 'dc-models-1';

/** The argv the probe runs `claude` with (G2). Exported for the test. */
export const CLAUDE_PROBE_ARGS: readonly string[] = Object.freeze([
  '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
  '--no-session-persistence', '--setting-sources', 'local', '--strict-mcp-config',
]);

/** The one line the probe writes (G1). */
export const CLAUDE_INIT_LINE = Object.freeze({ type: 'control_request', request_id: REQUEST_ID, request: Object.freeze({ subtype: 'initialize' }) });

const ALIASES = new Set(MODEL_FACTS.map((m) => m.alias));

/**
 * The CLI's `models[]` as catalog rows (C1): alias rows are current (label from `displayName`,
 * `resolvedId` from `resolvedModel`); the `default` row is not a row, it marks the row with the
 * same resolved model; exact-id rows are Legacy.
 */
export function claudeRowsFromInit(models: unknown): CatalogModel[] {
  const list = (Array.isArray(models) ? models : []) as Array<Record<string, unknown>>;
  const dflt = list.find((m) => m?.value === 'default');
  const defaultResolved = typeof dflt?.resolvedModel === 'string' ? dflt.resolvedModel : null;
  const rows: CatalogModel[] = [];
  for (const m of list) {
    const value = typeof m?.value === 'string' ? m.value.trim() : '';
    if (!value || value === 'default') continue;
    const resolved = typeof m.resolvedModel === 'string' ? m.resolvedModel.trim() : null;
    const efforts = Array.isArray(m.supportedEffortLevels) ? (m.supportedEffortLevels as unknown[]).filter((e): e is string => typeof e === 'string') : [];
    const label = typeof m.displayName === 'string' && m.displayName.trim() ? m.displayName : (modelLabelFromId(value) ?? value);
    rows.push({
      id: value,
      label,
      resolvedId: resolved && resolved !== value ? resolved : null,
      efforts,
      defaultEffort: null,
      isDefault: defaultResolved !== null && (resolved ?? value) === defaultResolved && ALIASES.has(value as never),
      legacy: !ALIASES.has(value as never),
    });
  }
  // No alias row carried the default (it named an exact id): mark that row instead.
  if (defaultResolved && !rows.some((r) => r.isDefault)) {
    const r = rows.find((x) => (x.resolvedId ?? x.id) === defaultResolved);
    if (r) r.isDefault = true;
  }
  return cleanModels(rows);
}

/** The control_response for our request out of one parsed line, or null. */
function responseOf(msg: Record<string, unknown>): Record<string, unknown> | null {
  if (msg.type !== 'control_response') return null;
  const r = msg.response as Record<string, unknown> | undefined;
  if (!r || r.request_id !== REQUEST_ID) return null;
  return r;
}

/** The env a probe of this account runs with (G3). Exported for the test. */
export function claudeProbeEnv(accountId: string, home: string, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const configDir = accountId === CLAUDE_DEFAULT_KEY ? home : resolveConfigDir(accountId, home);
  const merged: Record<string, string | undefined> = { ...base, PATH: claudeAwarePath(base.PATH ?? ''), ...accountEnvFor(configDir, home) };
  return definedEnv(merged);
}


/** The installed Claude Code's version, from where its binary really lives (the native installer
 *  keeps each one in `versions/<x.y.z>`): a path read, nothing started. Null when the path does
 *  not say (an npm install), and the TTL alone refreshes then. */
export function claudeInstalledVersion(): string | null {
  try {
    const bin = claudeBinForDisplay();
    return bin ? /versions[\\/](\d+\.\d+\.\d+)/.exec(realpathSync(bin))?.[1] ?? null : null;
  } catch {
    return null;
  }
}

/** Ask Claude Code which models this account can use. Never throws. */
export async function probeClaudeModels(accountId: string, home: string = homedir(), o: { timeoutMs?: number } = {}): Promise<ProbeResult> {
  let env: NodeJS.ProcessEnv;
  try { env = claudeProbeEnv(accountId, home); } catch { return { ok: false, error: 'exit' }; }
  let answer: Record<string, unknown> | null = null;
  let failure = '';
  const errorFrames: string[] = [];
  const r = await runJsonLines({
    cmd: claudeBinForDisplay() ?? 'claude',
    args: [...CLAUDE_PROBE_ARGS],
    env,
    timeoutMs: o.timeoutMs ?? CLAUDE_PROBE_TIMEOUT_MS,
    prefix: 'dc-claude-models-',
    start: (s) => s.send(CLAUDE_INIT_LINE),
    onLine: (msg, s) => {
      const resp = responseOf(msg);
      if (resp) {
        if (resp.subtype === 'success') answer = (resp.response as Record<string, unknown> | undefined) ?? resp;
        else failure = JSON.stringify(resp).slice(0, 4000);
        s.done();
        return;
      }
      // An error frame (a `result` that failed, a system error): kept for the failure scan only.
      if (msg.is_error === true || msg.subtype === 'error' || typeof msg.error === 'string' || (msg.error && typeof msg.error === 'object')) {
        errorFrames.push(JSON.stringify(msg).slice(0, 4000));
      }
    },
  });
  if (answer) {
    const a = answer as Record<string, unknown>;
    const models = claudeRowsFromInit(a.models ?? (a.response as Record<string, unknown> | undefined)?.models);
    if (!models.length) return { ok: false, error: 'bad-answer' };
    const acct = (a.account && typeof a.account === 'object' ? a.account : {}) as Record<string, unknown>;
    return { ok: true, models, toolVersion: cleanVersion(a.claude_code_version), subscription: cleanSubscription(acct.subscriptionType) };
  }
  const text = [failure, ...errorFrames, r.stderr].join('\n');
  if (failure) return { ok: false, error: classifyFailure(text, 'bad-answer') };
  return { ok: false, error: classifyFailure(text, r.end === 'timeout' ? 'timeout' : 'exit') };
}

// ─── Accounts and the offline floor ─────────────────────────────────────────────────────

/** Claude accounts as catalog keys. An empty register = the machine's own account, `default`. */
export function claudeAccountsForCatalog(home: string = homedir()): CatalogAccount[] {
  const accounts = listClaudeAccounts(home);
  if (!accounts.length) return [{ id: CLAUDE_DEFAULT_KEY, signedIn: true, start: true }];
  const start = preferredClaudeAccount(home)?.id ?? null;
  return accounts.map((a) => ({ id: a.id, signedIn: true, start: a.id === start }));
}

/** The account's own `.claude.json` (the real one for #0). */
function accountJson(accountId: string, home: string): Record<string, unknown> | null {
  try {
    const dir = accountId === CLAUDE_DEFAULT_KEY ? home : resolveConfigDir(accountId, home);
    const file = isRealHomeConfigDir(dir, home) ? join(home, '.claude.json') : join(dir, '.claude.json');
    return JSON.parse(readFileSync(file, 'utf-8')) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/**
 * D7: no good answer yet. The build's table (current aliases + Legacy ids) plus the extra models
 * this account's own CLI cached (`additionalModelOptionsCache`).
 */
export function claudeFloor(accountId: string, home: string = homedir()): Omit<CatalogEntry, 'lastError' | 'lastErrorAt'> {
  const rows: CatalogModel[] = MODEL_FACTS.map((m) => ({
    id: m.alias, label: m.label, resolvedId: m.id, efforts: ['low', 'medium', 'high', 'xhigh', 'max'], defaultEffort: null,
    isDefault: m.alias === 'opus', legacy: false,
  }));
  const cache = accountJson(accountId, home)?.additionalModelOptionsCache;
  if (Array.isArray(cache)) {
    for (const o of cache as Array<Record<string, unknown>>) {
      const v = typeof o?.value === 'string' ? o.value : '';
      if (!v || rows.some((r) => r.id === v || r.resolvedId === v)) continue;
      rows.push({ id: v, label: typeof o.label === 'string' ? o.label : (modelLabelFromId(v) ?? v), resolvedId: null, efforts: [], defaultEffort: null, isDefault: false, legacy: !ALIASES.has(v as never) });
    }
  }
  for (const m of LEGACY_MODEL_FACTS) {
    if (!rows.some((r) => r.id === m.id)) rows.push({ id: m.id, label: m.label, resolvedId: null, efforts: [...m.efforts], defaultEffort: null, isDefault: false, legacy: true });
  }
  return { tool: 'claude', accountId, checkedAt: null, source: 'build', toolVersion: null, subscription: null, models: cleanModels(rows) };
}
