/**
 * GET /api/agent-runtime/tools (plan gemini-esitlik C5, D2): every registered adapter as data,
 * so the dashboard lists tools, labels, capability states, accounts and models without knowing
 * any tool by name. A third adapter appears here (and so in every picker) with no dashboard edit.
 *
 * Response, per C5:
 *   { tools: [ { id, label, ready, blocker?, capabilities: { <name>: { state, why? } },
 *                accounts: [ { id, label, current } ],
 *                models: [ { id, label, family, efforts: [ { id, capacityUntil? } ] } ] } ] }
 * plus two read-only facts the dashboard needs to stay tool-neutral: `vendor` (the grey
 * fallback line names whose servers had no capacity) and `storedIds` (the ids stored data and
 * the chat wire still hold, D2: a stored `antigravity` is the `gemini` row).
 *
 * Rules:
 *  - No emails, no tokens: an account is its id and its label, nothing else.
 *  - Capacity marks are per exact sent model id, effort included (C5), never collapsed per model.
 *  - An adapter whose accounts() or models() throws is listed `ready: false` with a blocker; it
 *    never breaks the route for the others.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { sendError, sendJson } from '../middleware.js';
import { codexHealth } from '../../lib/codex-bin.js';
import { connectedModels, refreshConnectedEfforts } from '../../lib/openrouter/catalog.js';
import { openRouterKey } from '../../lib/openrouter/key.js';
import { isOpenRouterEngine } from '../../lib/model-id.js';
import { isAgentHost, isAgentRequest, isDesktop } from '../desktop.js';
import {
  capacityUntil, defaultSentId, listAdapters,
  type AgentAdapter, type AccountInfo, type CapState, type ModelInfo,
} from '../../lib/agent-runtime/index.js';

export interface RuntimeCapWire { state: CapState['state']; why?: string }
export interface RuntimeModelWire { id: string; label: string; family: string; efforts: { id: string; capacityUntil?: number }[] }
export interface RuntimeAccountWire { id: string; label: string; current: boolean }
export interface RuntimeToolWire {
  id: string;
  label: string;
  vendor: string;
  storedIds: string[];
  ready: boolean;
  blocker?: string;
  capabilities: Record<string, RuntimeCapWire>;
  accounts: RuntimeAccountWire[];
  models: RuntimeModelWire[];
  /** The codex row only (plan openrouter-modeller C5): OpenRouter models run on Codex, apart from
   *  its accounts. `blocker` '' = ready; never the key itself. */
  providers?: { openrouter: OpenRouterProviderWire };
}
export interface OpenRouterProviderWire {
  ready: boolean;
  blocker: '' | 'no-key' | 'needs-codex';
  models: Array<{ id: string; name: string; contextLength: number | null; priceIn: number | null; priceOut: number | null; created: number | null; efforts?: string[]; defaultEffort?: string | null }>;
}
export interface RuntimeToolsResponse { tools: RuntimeToolWire[] }

/** How long the list waits for OpenRouter's levels of a model that has none yet; after it the
 *  answer lands in the file and the next read shows it. */
const LEVELS_LIMIT_MS = 2_500;

/** How long one adapter may take to list its accounts or models before it is reported not ready. */
const ADAPTER_LIMIT_MS = 4_000;

/** One capability as the wire carries it: the state, and the one reason a person reads. */
export function capWire(c: CapState): RuntimeCapWire {
  if (c.state === 'yes') return { state: 'yes' };
  if (c.state === 'emulated') return { state: 'emulated', why: c.how };
  return { state: c.state, why: c.why };
}

/** Both the capabilities and the surfaces of an adapter's file, flat: a surface is a capability too. */
export function capabilitiesWire(a: Pick<AgentAdapter, 'capabilities'>): Record<string, RuntimeCapWire> {
  const out: Record<string, RuntimeCapWire> = {};
  for (const [name, c] of Object.entries(a.capabilities.surfaces ?? {})) out[name] = capWire(c);
  for (const [name, c] of Object.entries(a.capabilities.capabilities ?? {})) out[name] = capWire(c);
  return out;
}

function withLimit<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('did not answer in time')), ms);
    timer.unref?.();
    p.then((v) => { clearTimeout(timer); resolve(v); }, (e: unknown) => { clearTimeout(timer); reject(e); });
  });
}

/** Account ids and labels only: an adapter that put an email in its label still sends none. */
const EMAIL = /[^\s@]+@[^\s@]+\.[^\s@]+/;
function accountWire(a: AccountInfo): RuntimeAccountWire {
  const label = EMAIL.test(a.label) ? a.id : a.label;
  return { id: a.id, label: EMAIL.test(label) ? '' : label, current: a.current === true };
}

export interface BuildOptions {
  /** Where the capacity marks live (tests). */
  home?: string;
  now?: number;
  limitMs?: number;
}

/** One model, its efforts' live marks merged in by the exact id sent (model and effort). */
export function modelWire(tool: string, account: string | null, m: ModelInfo, o: BuildOptions = {}): RuntimeModelWire {
  const now = o.now ?? Date.now();
  const opts = { now, ...(o.home ? { home: o.home } : {}) };
  return {
    id: m.id,
    label: m.label,
    family: m.family,
    efforts: m.efforts.map((e) => {
      const own = typeof e.capacityUntil === 'number' && e.capacityUntil > now ? e.capacityUntil : null;
      let until = own;
      if (until === null) {
        try { until = capacityUntil(tool, account, defaultSentId(m.id, e.id), opts); } catch { until = null; }
      }
      return until ? { id: e.id, capacityUntil: until } : { id: e.id };
    }),
  };
}

/** One adapter as the C5 row; a failure of its own is its blocker, never the route's. */
export async function toolWire(a: AgentAdapter, o: BuildOptions = {}): Promise<RuntimeToolWire> {
  const limit = o.limitMs ?? ADAPTER_LIMIT_MS;
  const base = { id: a.id, label: a.label, vendor: a.vendor, storedIds: [...a.storedIds], capabilities: capabilitiesWire(a) };
  let accounts: AccountInfo[];
  try {
    accounts = await withLimit(a.accounts(), limit);
  } catch (e) {
    return { ...base, ready: false, blocker: `accounts: ${e instanceof Error ? e.message : String(e)}`, accounts: [], models: [] };
  }
  const current = accounts.find((x) => x.current) ?? accounts[0] ?? null;
  let models: ModelInfo[];
  try {
    models = await withLimit(a.models(current?.id), limit);
  } catch (e) {
    return { ...base, ready: false, blocker: `models: ${e instanceof Error ? e.message : String(e)}`, accounts: accounts.map(accountWire), models: [] };
  }
  const signedIn = accounts.some((x) => x.signedIn);
  const blocker = !signedIn ? 'signed-out' : models.length === 0 ? 'no-models' : undefined;
  return {
    ...base,
    ready: !blocker,
    ...(blocker ? { blocker } : {}),
    accounts: accounts.map(accountWire),
    models: models.map((m) => modelWire(a.id, current?.id ?? null, m, o)),
  };
}

/** The OpenRouter block of the codex row (D6): its models by name, and what stops them. */
export function openRouterProvider(home?: string): OpenRouterProviderWire {
  const models = connectedModels(home).map(({ addedAt: _a, ...m }) => m);
  const installed = !!codexHealth(home ? { home } : {}).bin;
  const blocker = !installed ? 'needs-codex' : !openRouterKey(home) ? 'no-key' : '';
  return { ready: !blocker, blocker, models };
}

/** Every registered adapter, in registry order (the default tool first). */
export async function buildRuntimeTools(adapters: readonly AgentAdapter[] = listAdapters(), o: BuildOptions = {}): Promise<RuntimeToolsResponse> {
  const tools = await Promise.all(adapters.map(async (a) => {
    try {
      if (isOpenRouterEngine(a.id)) {
        const levels = refreshConnectedEfforts(o.home ? { home: o.home } : {}).catch(() => undefined);
        // Known levels never wait on the network; only a row with none yet does, briefly.
        const [row] = await Promise.all([toolWire(a, o), connectedModels(o.home).some((m) => !m.efforts) ? withLimit(levels, LEVELS_LIMIT_MS).catch(() => undefined) : undefined]);
        return { ...row, providers: { openrouter: openRouterProvider(o.home) } };
      }
      return await toolWire(a, o);
    } catch (e) {
      return {
        id: a.id, label: a.label, vendor: a.vendor, storedIds: [...(a.storedIds ?? [])], ready: false,
        blocker: e instanceof Error ? e.message : String(e), capabilities: {}, accounts: [], models: [],
      } satisfies RuntimeToolWire;
    }
  }));
  return { tools };
}

/** Same gate as `/api/agent/tools` beside it; the server's loopback, token and Origin checks run first. */
export async function handleAgentRuntimeTools(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!(isAgentHost() && (isDesktop() || isAgentRequest(req)))) {
    sendError(res, 403, 'desktop_only', 'Agent tools are desktop-only.');
    return;
  }
  sendJson(res, 200, await buildRuntimeTools());
}
