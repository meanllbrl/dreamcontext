/**
 * The tools of the owner's MCP servers, for the People & permissions page (slack-izin-profili C2):
 * a minimal `tools/list` client, stdio and streamable HTTP, `initialize` then `tools/list`, 10 s
 * per server. Listed on page open and kept 10 minutes; a server that fails to list shows
 * "listelenemedi" and none of its tools is offerable. Nothing here runs a tool.
 */
import { spawn } from 'node:child_process';
import { TOOL_NAME_RE } from './profiles.js';

export const MCP_LIST_TIMEOUT_MS = 10_000;
export const MCP_LIST_CACHE_MS = 10 * 60_000;
/** The most tools one server may offer here, and the most bytes its answers may take. */
const TOOLS_MAX = 200;
const OUT_MAX = 2 * 1024 * 1024;

export interface ListedTool { name: string; full: string; description: string }
export type ServerTools = { server: string; ok: true; tools: ListedTool[] } | { server: string; ok: false; error: string };

const PROTOCOL = '2025-06-18';
const CLIENT = { name: 'dreamcontext-access', version: '1' };

type Rpc = { jsonrpc: '2.0'; id?: number; method: string; params?: unknown };
const initialize: Rpc = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: CLIENT } };
const initialized: Rpc = { jsonrpc: '2.0', method: 'notifications/initialized' };
const listTools = (cursor?: string): Rpc => ({ jsonrpc: '2.0', id: 2, method: 'tools/list', ...(cursor ? { params: { cursor } } : {}) });

/** The tools of a `tools/list` result, as the page offers them (a name Claude Code could not allow
 *  by its full name is left out). */
export function toolsOf(server: string, result: unknown): ListedTool[] {
  const tools = (result as { tools?: unknown } | null)?.tools;
  if (!Array.isArray(tools)) return [];
  const out: ListedTool[] = [];
  for (const t of tools.slice(0, TOOLS_MAX)) {
    const name = (t as { name?: unknown })?.name;
    if (typeof name !== 'string') continue;
    const full = `mcp__${server}__${name}`;
    if (!TOOL_NAME_RE.test(full)) continue;
    const d = (t as { description?: unknown }).description;
    out.push({ name, full, description: typeof d === 'string' ? d.replace(/\s+/g, ' ').trim().slice(0, 200) : '' });
  }
  return out;
}

/** One stdio server: spawn, initialize, list, kill. */
function listStdio(server: string, cfg: Record<string, unknown>, timeoutMs: number): Promise<ServerTools> {
  const command = typeof cfg.command === 'string' ? cfg.command : '';
  const args = Array.isArray(cfg.args) ? (cfg.args as unknown[]).filter((a): a is string => typeof a === 'string') : [];
  const env = cfg.env && typeof cfg.env === 'object' ? Object.fromEntries(Object.entries(cfg.env as Record<string, unknown>).filter(([, v]) => typeof v === 'string')) as Record<string, string> : {};
  if (!command) return Promise.resolve({ server, ok: false, error: 'no command' });
  return new Promise((resolve) => {
    let done = false;
    let buf = '';
    let size = 0;
    const child = spawn(command, args, { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'ignore'] });
    const finish = (r: ServerTools) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { child.kill('SIGTERM'); } catch { /* gone */ }
      resolve(r);
    };
    const timer = setTimeout(() => finish({ server, ok: false, error: 'timeout' }), timeoutMs);
    timer.unref?.();
    const send = (m: Rpc) => { try { child.stdin.write(`${JSON.stringify(m)}\n`); } catch { /* closed */ } };
    child.on('error', () => finish({ server, ok: false, error: 'could not start' }));
    child.on('exit', () => finish({ server, ok: false, error: 'exited' }));
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      size += chunk.length;
      if (size > OUT_MAX) { finish({ server, ok: false, error: 'too large' }); return; }
      buf += chunk;
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        let msg: { id?: unknown; result?: unknown; error?: unknown };
        try { msg = JSON.parse(line) as typeof msg; } catch { continue; }
        if (msg.id === 1) {
          if (msg.error) { finish({ server, ok: false, error: 'initialize failed' }); return; }
          send(initialized);
          send(listTools());
        } else if (msg.id === 2) {
          if (msg.error) { finish({ server, ok: false, error: 'tools/list failed' }); return; }
          finish({ server, ok: true, tools: toolsOf(server, msg.result) });
          return;
        }
      }
    });
    send(initialize);
  });
}

/** The JSON-RPC answer in an HTTP body: plain JSON, or the `data:` lines of an event stream. */
export function rpcOf(body: string, id: number): { result?: unknown; error?: unknown } | null {
  const tryOne = (s: string) => {
    try {
      const v = JSON.parse(s) as unknown;
      const all = Array.isArray(v) ? v : [v];
      return (all.find((m) => (m as { id?: unknown })?.id === id) as { result?: unknown; error?: unknown } | undefined) ?? null;
    } catch { return null; }
  };
  const direct = tryOne(body.trim());
  if (direct) return direct;
  for (const line of body.split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue;
    const hit = tryOne(line.slice(5).trim());
    if (hit) return hit;
  }
  return null;
}

/** One streamable HTTP server: POST initialize (keeping its session id), then tools/list. */
async function listHttp(server: string, cfg: Record<string, unknown>, timeoutMs: number, fetchImpl: typeof fetch): Promise<ServerTools> {
  const url = typeof cfg.url === 'string' ? cfg.url : '';
  if (!/^https?:\/\//i.test(url)) return { server, ok: false, error: 'no url' };
  const headers: Record<string, string> = {};
  if (cfg.headers && typeof cfg.headers === 'object') for (const [k, v] of Object.entries(cfg.headers as Record<string, unknown>)) if (typeof v === 'string') headers[k] = v;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  timer.unref?.();
  const post = async (m: Rpc, session: string | null): Promise<{ text: string; session: string | null; status: number }> => {
    const r = await fetchImpl(url, {
      method: 'POST', signal: ctl.signal, redirect: 'error',
      headers: { ...headers, 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': PROTOCOL, ...(session ? { 'mcp-session-id': session } : {}) },
      body: JSON.stringify(m),
    });
    const text = (await r.text()).slice(0, OUT_MAX);
    return { text, session: r.headers.get('mcp-session-id') ?? session, status: r.status };
  };
  try {
    const init = await post(initialize, null);
    if (init.status >= 400) return { server, ok: false, error: `HTTP ${init.status}` };
    const ir = rpcOf(init.text, 1);
    if (!ir || ir.error) return { server, ok: false, error: 'initialize failed' };
    await post(initialized, init.session).catch(() => undefined);
    const list = await post(listTools(), init.session);
    if (list.status >= 400) return { server, ok: false, error: `HTTP ${list.status}` };
    const lr = rpcOf(list.text, 2);
    if (!lr || lr.error) return { server, ok: false, error: 'tools/list failed' };
    return { server, ok: true, tools: toolsOf(server, lr.result) };
  } catch (err) {
    return { server, ok: false, error: ctl.signal.aborted ? 'timeout' : (err as Error).name === 'TypeError' ? 'unreachable' : 'failed' };
  } finally { clearTimeout(timer); }
}

export interface McpListDeps { timeoutMs?: number; fetchImpl?: typeof fetch; now?: () => number }

const cache = new Map<string, { at: number; rows: ServerTools[] }>();

/** Every server's tools (in name order), from the cache when listed in the last 10 minutes. */
export async function listMcpTools(key: string, servers: Map<string, Record<string, unknown>>, deps: McpListDeps = {}, fresh = false): Promise<ServerTools[]> {
  const now = (deps.now ?? Date.now)();
  const hit = cache.get(key);
  const names = [...servers.keys()].sort();
  if (!fresh && hit && now - hit.at < MCP_LIST_CACHE_MS && hit.rows.map((r) => r.server).join('\n') === names.join('\n')) return hit.rows;
  const timeoutMs = deps.timeoutMs ?? MCP_LIST_TIMEOUT_MS;
  const rows = await Promise.all(names.map((name) => {
    const cfg = servers.get(name)!;
    const type = typeof cfg.type === 'string' ? cfg.type : (typeof cfg.url === 'string' ? 'http' : 'stdio');
    if (type === 'stdio') return listStdio(name, cfg, timeoutMs);
    if (type === 'http') return listHttp(name, cfg, timeoutMs, deps.fetchImpl ?? fetch);
    return Promise.resolve<ServerTools>({ server: name, ok: false, error: `${type} is not listed` });
  }));
  cache.set(key, { at: now, rows });
  return rows;
}

/** Tests only. */
export function _resetMcpListCache(): void { cache.clear(); }
