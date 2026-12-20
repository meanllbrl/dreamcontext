/**
 * The People & permissions page's tool list (slack-izin-profili C2): `initialize` + `tools/list`
 * over stdio and streamable HTTP, 10 s, a server that fails shows as not listed, a tool Claude
 * Code could not allow by its full name is never offered. Fake servers only.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _resetMcpListCache, listMcpTools, rpcOf, toolsOf } from '../../src/lib/access/mcp-list.js';

let dir: string;
let script: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'dc-mcp-list-'));
  script = join(dir, 'server.cjs');
  // A minimal stdio MCP server: answers initialize, then tools/list.
  writeFileSync(script, [
    "let buf = '';",
    "process.stdin.on('data', (c) => { buf += c; let i; while ((i = buf.indexOf('\\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); if (!line.trim()) continue; const m = JSON.parse(line);",
    "  if (m.method === 'initialize') process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'f', version: '1' } } }) + '\\n');",
    "  if (m.method === 'tools/list') process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { tools: [{ name: 'get_app_metrics', description: 'App metrics\\n by day' }, { name: 'get revenue' }, { name: 'list_apps' }] } }) + '\\n');",
    '} });',
  ].join('\n'));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
beforeEach(() => _resetMcpListCache());

describe('stdio', () => {
  it('lists the tools by full name; a name Claude Code could not allow is left out', async () => {
    const rows = await listMcpTools('k', new Map([['neonbi', { command: process.execPath, args: [script] }]]), { timeoutMs: 5000 });
    expect(rows).toEqual([{ server: 'neonbi', ok: true, tools: [
      { name: 'get_app_metrics', full: 'mcp__neonbi__get_app_metrics', description: 'App metrics by day' },
      { name: 'list_apps', full: 'mcp__neonbi__list_apps', description: '' },
    ] }]);
  });

  it('a server that cannot start, exits or hangs is not listed, and offers nothing', async () => {
    const rows = await listMcpTools('k2', new Map<string, Record<string, unknown>>([
      ['broken', { command: join(dir, 'nope') }],
      ['quits', { command: process.execPath, args: ['-e', 'process.exit(0)'] }],
      ['hangs', { command: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'] }],
    ]), { timeoutMs: 400 });
    expect(rows.map((r) => [r.server, r.ok])).toEqual([['broken', false], ['hangs', false], ['quits', false]]);
    expect(rows.find((r) => r.server === 'hangs')).toMatchObject({ error: 'timeout' });
  });
});

describe('streamable HTTP', () => {
  it('initialize keeps the session id; tools/list answered as an event stream is read', async () => {
    const seen: { headers: Record<string, string>; body: { method: string } }[] = [];
    const fetchImpl = (async (_u: string, init: { headers: Record<string, string>; body: string }) => {
      const body = JSON.parse(init.body) as { method: string; id?: number };
      seen.push({ headers: init.headers, body });
      if (body.method === 'initialize') return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: {} }), { headers: { 'mcp-session-id': 'sess-1', 'content-type': 'application/json' } });
      if (body.method === 'tools/list') return new Response(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: 2, result: { tools: [{ name: 'search' }] } })}\n\n`, { headers: { 'content-type': 'text/event-stream' } });
      return new Response('', { status: 202 });
    }) as unknown as typeof fetch;
    const rows = await listMcpTools('k3', new Map([['docs', { type: 'http', url: 'https://mcp.example.test/mcp', headers: { authorization: 'Bearer x' } }]]), { fetchImpl });
    expect(rows).toEqual([{ server: 'docs', ok: true, tools: [{ name: 'search', full: 'mcp__docs__search', description: '' }] }]);
    expect(seen.map((s) => s.body.method)).toEqual(['initialize', 'notifications/initialized', 'tools/list']);
    expect(seen[2].headers['mcp-session-id']).toBe('sess-1');
    expect(seen[0].headers.authorization).toBe('Bearer x');
  });

  it('an HTTP error, an unreachable host or an sse server is not listed', async () => {
    const fail = (async () => new Response('no', { status: 401 })) as unknown as typeof fetch;
    const rows = await listMcpTools('k4', new Map<string, Record<string, unknown>>([['a', { type: 'http', url: 'https://x.test' }], ['b', { type: 'sse', url: 'https://y.test' }], ['c', { type: 'http', url: 'file:///etc/passwd' }]]), { fetchImpl: fail });
    expect(rows).toEqual([
      { server: 'a', ok: false, error: 'HTTP 401' },
      { server: 'b', ok: false, error: 'sse is not listed' },
      { server: 'c', ok: false, error: 'no url' },
    ]);
  });
});

describe('the cache', () => {
  it('a second open within 10 minutes reads the cache; a new server set or `fresh` lists again', async () => {
    let n = 0;
    let now = 1_000;
    const fetchImpl = (async (_u: string, init: { body: string }) => {
      const m = JSON.parse(init.body) as { method: string };
      if (m.method === 'initialize') { n += 1; return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: {} })); }
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: 2, result: { tools: [] } }));
    }) as unknown as typeof fetch;
    const servers = new Map([['a', { url: 'https://x.test' }]]);
    await listMcpTools('k5', servers, { fetchImpl, now: () => now });
    await listMcpTools('k5', servers, { fetchImpl, now: () => now });
    expect(n).toBe(1);
    now += 11 * 60_000;
    await listMcpTools('k5', servers, { fetchImpl, now: () => now });
    expect(n).toBe(2);
    await listMcpTools('k5', servers, { fetchImpl, now: () => now }, true);
    expect(n).toBe(3);
  });
});

describe('the pure parts', () => {
  it('toolsOf and rpcOf', () => {
    expect(toolsOf('s', { tools: [{ name: 'a*' }, { name: 'ok' }, {}] })).toEqual([{ name: 'ok', full: 'mcp__s__ok', description: '' }]);
    expect(toolsOf('s', null)).toEqual([]);
    expect(rpcOf('[{"id":1,"result":1},{"id":2,"result":2}]', 2)).toEqual({ id: 2, result: 2 });
    expect(rpcOf('garbage', 1)).toBeNull();
  });
});
