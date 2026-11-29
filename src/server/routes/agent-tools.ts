import type { IncomingMessage, ServerResponse } from 'node:http';
import { sendError, sendJson } from '../middleware.js';
import { isAgentHost, isAgentRequest, isDesktop } from '../desktop.js';
import { refreshCodexHealth } from '../../lib/codex-bin.js';
import { listTools } from '../../lib/t3-bridge/registry.js';
import { allEntries, CATALOG_TOOLS, isCatalogAccount, kickStale, type CatalogTool } from '../../lib/model-catalog.js';

/**
 * GET /api/agent/tools[?account=<id>] — the tools a chat can run on with their readiness and
 * models (registry.ts): no model call, no credential content, and the same finder a chat starts
 * Codex with. `account` (C4) picks whose Codex and Antigravity lists are served; it must be one
 * of that tool's listed accounts, else 400.
 */
export async function handleAgentTools(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!(isAgentHost() && (isDesktop() || isAgentRequest(req)))) {
    sendError(res, 403, 'desktop_only', 'Agent tools are desktop-only.');
    return;
  }
  const url = new URL(req.url || '/', `http://${req.headers.host ?? 'localhost'}`);
  const account = url.searchParams.get('account') ?? '';
  if (account && !isCatalogAccount('codex', account) && !isCatalogAccount('antigravity', account)) {
    sendError(res, 400, 'unknown_account', 'No such account.');
    return;
  }
  await refreshCodexHealth();
  // Each list is the tool's last answer; a stale one is re-asked in the background (D4).
  kickStale(['codex', 'antigravity']);
  sendJson(res, 200, { tools: listTools(account ? { account } : {}) });
}

/** One account's list as Settings > Models reads it (C4). Ids and labels only: no email, no
 *  organisation, no raw error text (G5). */
export interface CatalogAccountView {
  accountId: string;
  asOf: number | null;
  source: 'tool' | 'tool-cache' | 'build';
  subscription: string | null;
  models: { id: string; label: string; legacy: boolean; isDefault: boolean }[];
  lastError: boolean;
  lastErrorAt: number | null;
}

/** Every signed-in account's entry of every tool, as served. Exported for the test. */
export function modelCatalogView(): { tools: Record<CatalogTool, CatalogAccountView[]> } {
  const tools = {} as Record<CatalogTool, CatalogAccountView[]>;
  for (const tool of CATALOG_TOOLS) {
    let entries: ReturnType<typeof allEntries> = [];
    try { entries = allEntries(tool); } catch { entries = []; }
    tools[tool] = entries.map((e) => ({
      accountId: e.accountId,
      asOf: e.source === 'build' ? null : e.checkedAt,
      source: e.source,
      subscription: e.subscription,
      models: e.models.map((m) => ({ id: m.id, label: m.label, legacy: m.legacy, isDefault: m.isDefault })),
      lastError: e.lastError !== null,
      lastErrorAt: e.lastErrorAt,
    }));
  }
  return { tools };
}

/**
 * GET /api/agent/model-catalog — each tool's models per signed-in account, for the one muted line
 * on every account card in Settings > Models. Reads the catalog only and kicks a background
 * refresh of stale entries (D4); no HTTP route can force one.
 */
export async function handleAgentModelCatalog(req: IncomingMessage, res: ServerResponse): Promise<void> {
  // The same gate as the agent reads beside it (`servesAgentReads` in agent-terminal.ts).
  if (!(isAgentHost() && (isDesktop() || isAgentRequest(req)))) { sendError(res, 403, 'desktop_only', 'Agent model catalog is desktop-only.'); return; }
  kickStale();
  sendJson(res, 200, modelCatalogView());
}
