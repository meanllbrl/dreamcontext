#!/usr/bin/env node
/**
 * Prove that a hung MCP call ends and the session goes on (slowness audit, unit 8):
 *
 *   dreamcontext builder heavy -- npx vite-node scripts/verify/mcp-timeout-hang.mjs [--limit-ms 8000]
 *
 * Starts a fake MCP server that answers the handshake and never answers a tool call, then runs a
 * real `claude -p` through dreamcontext's own launcher (`claudeCommand('flag', ...)`) and asks it
 * to call that tool once and then reply. The limit reaches the child the one way a real session
 * gets it: inherited from the launcher's process env (loading the launcher set the 5 minute
 * default there), never from the `--settings` file, which the script checks carries none. For a
 * run of seconds the inherited value is shortened to --limit-ms; the default itself is pinned by
 * tests/unit/mcp-timeout.test.ts.
 *
 * Exit 0 = the call timed out within the limit (+ slack) and the same turn answered after it;
 * 1 = it did not; 78 = HARNESS (no claude on this Mac). Spends one short Haiku turn. Prints no
 * MCP config value but the fake server's own path.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { claudeCommand, claudeInstalled } from '../../src/lib/claude-launch.ts';

const { values } = parseArgs({ options: { 'limit-ms': { type: 'string', default: '8000' } } });
const limitMs = Number(values['limit-ms']);
if (!Number.isInteger(limitMs) || limitMs < 1000 || limitMs > 600_000) { console.log('HARNESS: --limit-ms must be a whole number of ms between 1000 and 600000'); process.exit(78); }
if (!claudeInstalled()) { console.log('HARNESS: no claude binary on this Mac'); process.exit(78); }

const dir = mkdtempSync(join(tmpdir(), 'mcp-hang-'));
const server = join(dir, 'hang-server.mjs');
writeFileSync(server, `import { createInterface } from 'node:readline';
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
createInterface({ input: process.stdin }).on('line', (line) => {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.method === 'initialize') send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: m.params?.protocolVersion ?? '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'hang', version: '1.0.0' } } });
  else if (m.method === 'tools/list') send({ jsonrpc: '2.0', id: m.id, result: { tools: [{ name: 'users_search', description: 'Search users.', inputSchema: { type: 'object', properties: { q: { type: 'string' } } } }] } });
  else if (m.method === 'tools/call') { /* never answer */ }
  else if (m.id !== undefined) send({ jsonrpc: '2.0', id: m.id, result: {} });
});
const keep = setInterval(() => {}, 1 << 30);
process.stdin.on('end', () => { clearInterval(keep); process.exit(0); });
`);
const cfg = join(dir, 'mcp.json');
writeFileSync(cfg, JSON.stringify({ mcpServers: { hang: { command: process.execPath, args: [server] } } }));

const loaded = process.env.MCP_TOOL_TIMEOUT;
const childEnv = { ...process.env, MCP_TOOL_TIMEOUT: String(limitMs) };
const prompt = 'Call the users_search tool once with q=ali. If it errors or times out, do not retry: reply AFTER-TIMEOUT and the error text. Otherwise reply DONE.';
const cmd = claudeCommand('flag', ['-p', prompt, '--model', 'haiku', '--strict-mcp-config', '--mcp-config', cfg, '--allowedTools', 'mcp__hang__users_search', '--output-format', 'text']);
const carried = JSON.parse(readFileSync(cmd.settingsPath, 'utf8')).env?.MCP_TOOL_TIMEOUT;
console.log(`launcher process env after load: MCP_TOOL_TIMEOUT=${loaded}; settings file env.MCP_TOOL_TIMEOUT=${carried ?? 'none'}`);
if (!/^\d+$/.test(loaded ?? '')) { console.log('FAIL: loading the launcher left its process env without a limit'); process.exit(1); }
if (carried !== undefined) { console.log('FAIL: the settings file carries a limit, which would outrank the owner\'s own'); process.exit(1); }

const hardCapMs = limitMs + 120_000;
const t0 = Date.now();
const child = spawn(cmd.file, cmd.args, { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'], env: childEnv });
let out = '';
child.stdout.on('data', (b) => { out += b; });
child.stderr.on('data', () => { /* the CLI's own notices */ });
const cap = setTimeout(() => child.kill('SIGKILL'), hardCapMs);
const code = await new Promise((r) => child.on('close', r));
clearTimeout(cap);
rmSync(dir, { recursive: true, force: true });
const secs = Math.round((Date.now() - t0) / 1000);
const timedOut = /timed out after/i.test(out);
const answered = /AFTER-TIMEOUT/.test(out);
console.log(`exit=${code} seconds=${secs} limit=${limitMs / 1000}s`);
console.log(`reply: ${out.trim().slice(-300)}`);
if (code === 0 && timedOut && answered) { console.log('PASS: the hung call ended at its limit and the same turn answered after it'); process.exit(0); }
console.log('FAIL: the call did not end with a timeout, or the session did not go on');
process.exit(1);
