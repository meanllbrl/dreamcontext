/**
 * Is this MCP sign-in alive? Asked of the SERVER, with the account's own token
 * (task mcp-hesap-yeniden-baglan, item 2).
 *
 * The CLI's `mcp_status` says `connected` once its transport came up with a stored token, and a
 * stored token's `expiresAt` says nothing once the provider revoked it (PostHog revoked a token
 * 150 hours before its expiry when a new sign-in was issued). So the verdict here is a live,
 * read-only exchange: MCP `initialize`, then `tools/list`, and for a server known to check its
 * token only when a tool runs, one cheap read-only tool. A 401/403, or an auth error in a reply,
 * is `needs-auth`; a network or protocol failure is `null` (cannot tell: the caller keeps what it
 * had). The token goes to its entry's own `serverUrl`, or, for an entry without one, to the URL
 * of the store definition of the same name (never a team `.mcp.json`), over https (or loopback);
 * it is never logged or returned. A 403 alone is not a verdict (a WAF or a region block).
 */

export type TokenVerdict = { status: 'connected'; toolCount: number } | { status: 'needs-auth' } | null;

export type FetchFn = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{
  status: number; ok: boolean; headers: { get(name: string): string | null }; text(): Promise<string>;
}>;

/** A server that answers `initialize` and `tools/list` before it looks at the token: the one tool
 *  that makes it look, read-only, no arguments. Only by host; a missing tool changes nothing. */
const TOKEN_TOOL_BY_HOST: Record<string, string> = {
  'mcp.posthog.com': 'projects-get',
  'mcp-eu.posthog.com': 'projects-get',
};

const AUTH_TEXT = /invalid[ _-]?(access[ _-]?)?token|unauthori[sz]ed|token (is )?(expired|revoked)|not authenticated|authentication (failed|required)|\b401\b/i;
const PROTOCOL_VERSION = '2025-06-18';

/** May a token go to this URL? https anywhere, http only to this machine. */
export function isTokenUrl(url: unknown): url is string {
  if (typeof url !== 'string') return false;
  try {
    const u = new URL(url);
    if (u.username || u.password) return false;
    if (u.protocol === 'https:') return !!u.host;
    return u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname);
  } catch { return false; }
}

/** One JSON-RPC reply out of a JSON or an SSE body. */
function rpcReply(body: string, id: number): Record<string, unknown> | null {
  const pick = (v: unknown): Record<string, unknown> | null => {
    const r = v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
    return r && r.id === id ? r : null;
  };
  const t = body.trim();
  if (t.startsWith('{')) { try { return pick(JSON.parse(t)); } catch { return null; } }
  for (const line of body.split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue;
    try { const r = pick(JSON.parse(line.slice(5).trim())); if (r) return r; } catch { /* not this line */ }
  }
  return null;
}

function authish(reply: Record<string, unknown> | null): boolean {
  const err = reply?.error as { message?: unknown; code?: unknown } | undefined;
  if (err && (AUTH_TEXT.test(String(err.message ?? '')) || err.code === 401 || err.code === -32001)) return true;
  const result = reply?.result as { isError?: unknown; content?: unknown } | undefined;
  if (result?.isError === true && Array.isArray(result.content)) {
    return result.content.some((c) => c && typeof c === 'object' && AUTH_TEXT.test(String((c as { text?: unknown }).text ?? '')));
  }
  return false;
}

export async function probeMcpToken(
  url: string, token: string, o: { fetchImpl?: FetchFn; timeoutMs?: number } = {},
): Promise<TokenVerdict> {
  if (!isTokenUrl(url) || !token) return null;
  const doFetch = o.fetchImpl ?? (globalThis.fetch as unknown as FetchFn);
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), o.timeoutMs ?? 10_000);
  let session = '';
  const call = async (id: number | null, method: string, params: Record<string, unknown>) => {
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: `Bearer ${token}`,
      'mcp-protocol-version': PROTOCOL_VERSION,
      ...(session ? { 'mcp-session-id': session } : {}),
    };
    const body = JSON.stringify(id === null ? { jsonrpc: '2.0', method, params } : { jsonrpc: '2.0', id, method, params });
    const res = await doFetch(url, { method: 'POST', headers, body, signal: ctl.signal });
    const sid = res.headers.get('mcp-session-id');
    if (sid && !session) session = sid;
    return { status: res.status, ok: res.ok, reply: id === null ? null : rpcReply(await res.text(), id) };
  };
  try {
    const init = await call(1, 'initialize', { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'dreamcontext-probe', version: '1' } });
    if (init.status === 401) return { status: 'needs-auth' };
    if (authish(init.reply)) return { status: 'needs-auth' };
    if (!init.ok || !init.reply?.result) return null;
    try { await call(null, 'notifications/initialized', {}); } catch { /* optional */ }
    const list = await call(2, 'tools/list', {});
    if (list.status === 401 || authish(list.reply)) return { status: 'needs-auth' };
    const tools = (list.reply?.result as { tools?: unknown } | undefined)?.tools;
    if (!list.ok || !Array.isArray(tools)) return null;
    const tool = TOKEN_TOOL_BY_HOST[new URL(url).hostname];
    if (tool && tools.some((t) => (t as { name?: unknown })?.name === tool)) {
      const used = await call(3, 'tools/call', { name: tool, arguments: {} });
      if (used.status === 401 || authish(used.reply)) return { status: 'needs-auth' };
    }
    return { status: 'connected', toolCount: tools.length };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
