/**
 * Sağ panel browser, criterion 9 (plan super-sag-panel C8/C16/C17): the main Super's Playwright,
 * attached through the lazy endpoint the real panel-browser module serves, reads the page the
 * owner opened; its first call after an idle close works (mode `recovers`); a fresh Super whose
 * Chrome never started starts it through the endpoint.
 *
 * Real system Chrome and a pinned @playwright/mcp (never @latest), already in the npx cache.
 * Skipped with the reason printed when either is missing (a CI box, a fresh Mac).
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemChrome } from '../../src/cli/commands/browser.js';
import {
  PANEL_IDLE_MODE,
  closePanelBrowser,
  mintPanelToken,
  navigatePanel,
  openPanelBrowser,
  panelState,
  resetPanelForTests,
  setPanelDepsForTests,
  startPanelEndpoint,
} from '../../src/server/panel-browser.js';

const MCP_PKG = '@playwright/mcp@0.0.86';
const CHROME = systemChrome(process.env, process.platform, homedir());

function skipReason(): string | null {
  if (process.platform !== 'darwin') return 'the panel browser is Mac only';
  if (!CHROME) return 'no system Chrome';
  const r = spawnSync('npx', ['--no', '--', MCP_PKG, '--help'], { encoding: 'utf8', timeout: 60_000 });
  if (r.status !== 0) return `${MCP_PKG} is not in the npx cache (run it once with network)`;
  return null;
}
const SKIP = skipReason();
if (SKIP) console.log(`panel-browser-attach skipped: ${SKIP}`);

interface Mcp {
  init: () => Promise<void>;
  tool: (name: string, args?: Record<string, unknown>, ms?: number) => Promise<{ isError: boolean; text: string }>;
  kill: () => void;
  stderr: () => string;
}

function mcp(endpoint: string): Mcp {
  const p: ChildProcess = spawn('npx', ['--no', '--', MCP_PKG, '--cdp-endpoint', endpoint], { stdio: ['pipe', 'pipe', 'pipe'], env: process.env });
  let buf = '';
  let id = 0;
  const wait = new Map<number, (o: Record<string, unknown>) => void>();
  p.stdout!.on('data', (c: Buffer) => {
    buf += c.toString();
    let nl: number;
    while ((nl = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      try {
        const o = JSON.parse(line) as Record<string, unknown>;
        const k = o.id as number;
        if (k && wait.has(k)) { wait.get(k)!(o); wait.delete(k); }
      } catch { /* a log line */ }
    }
  });
  let err = '';
  p.stderr!.on('data', (c: Buffer) => { err = (err + c.toString()).slice(-4000); });
  const call = (method: string, params: unknown, ms: number) => new Promise<Record<string, unknown>>((resolve) => {
    id += 1;
    const my = id;
    const t = setTimeout(() => { wait.delete(my); resolve({ timeout: true }); }, ms);
    wait.set(my, (o) => { clearTimeout(t); resolve(o); });
    p.stdin!.write(JSON.stringify({ jsonrpc: '2.0', id: my, method, params }) + '\n');
  });
  return {
    init: async () => {
      await call('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'panel-attach-test', version: '0' } }, 120_000);
      p.stdin!.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    },
    tool: async (name, args = {}, ms = 60_000) => {
      const r = await call('tools/call', { name, arguments: args }, ms);
      const result = r.result as { isError?: boolean; content?: { text?: string }[] } | undefined;
      const text = (result?.content ?? []).map((x) => x.text ?? '').join('\n');
      return { isError: !!result?.isError || !!r.error || !!r.timeout, text: text || JSON.stringify(r.error ?? r).slice(0, 400) };
    },
    kill: () => { try { p.kill(); } catch { /* gone */ } },
    stderr: () => err,
  };
}

describe.skipIf(!!SKIP)('panel browser: the main Super attaches to the owner\'s Chrome', () => {
  let scratch = '';
  let root = '';
  let pages: Server;
  let pagePort = 0;
  const live: Mcp[] = [];
  const page = (n: string) => `http://127.0.0.1:${pagePort}/${n}`;

  const hadOff = process.env.DREAMCONTEXT_PANEL_CHROME;
  beforeAll(async () => {
    // The suite's setup turns the panel Chrome off (tests/setup/isolate-spawn-env.ts, item 8); this test is the one that needs the real one.
    delete process.env.DREAMCONTEXT_PANEL_CHROME;
    scratch = mkdtempSync(join(tmpdir(), 'panel-attach-'));
    root = join(scratch, 'project');
    const profile = join(scratch, 'profile');
    setPanelDepsForTests({ profileDir: () => profile });
    pages = createServer((req, res) => {
      const name = (req.url || '/').replace(/[^a-z0-9]/gi, '') || 'home';
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><title>Owner ${name}</title><h1>Owner page ${name}</h1>`);
    });
    pagePort = await new Promise<number>((r) => pages.listen(0, '127.0.0.1', () => r((pages.address() as { port: number }).port)));
    expect(await startPanelEndpoint()).not.toBeNull();
  }, 30_000);

  afterAll(async () => {
    if (hadOff !== undefined) process.env.DREAMCONTEXT_PANEL_CHROME = hadOff;
    for (const m of live) m.kill();
    resetPanelForTests();
    setPanelDepsForTests(null);
    pages?.close();
    await new Promise((r) => setTimeout(r, 500));
    try { rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* Chrome may still hold it */ }
  });

  it('reads the page the owner opened, and its next call after an idle close works', async () => {
    expect((await openPanelBrowser(root)).ok).toBe(true);
    expect((await navigatePanel(root, page('mine'))).ok).toBe(true);
    const door = mintPanelToken(root)!;
    const probe = await fetch(`${door.endpoint}/json/version`);
    expect(probe.status, await probe.clone().text()).toBe(200);
    const m = mcp(door.endpoint);
    live.push(m);
    await m.init();
    const s = await m.tool('browser_snapshot');
    expect(s.isError, `${s.text}\n${m.stderr()}`).toBe(false);
    expect(s.text).toContain('Owner page mine');

    // The idle close (C17), Playwright still attached: in mode `recovers` the next call starts Chrome again.
    expect(PANEL_IDLE_MODE).toBe('recovers');
    closePanelBrowser(root, 'idle');
    expect(panelState(root)).toBe('closed');
    await new Promise((r) => setTimeout(r, 800));
    let n = await m.tool('browser_navigate', { url: page('after') }, 45_000);
    if (n.isError) n = await m.tool('browser_navigate', { url: page('after') }, 45_000);
    expect(n.isError, n.text).toBe(false);
    const after = await m.tool('browser_snapshot');
    expect(after.isError, after.text).toBe(false);
    expect(after.text).toContain('Owner page after');
    expect(panelState(root)).toBe('live');
    m.kill();
    door.retire();
  }, 240_000);

  it('a Super whose Chrome never started starts it with its first call', async () => {
    closePanelBrowser(root, 'test');
    expect(panelState(root)).not.toBe('live');
    const door = mintPanelToken(root)!;
    const m = mcp(door.endpoint);
    live.push(m);
    await m.init();
    const s = await m.tool('browser_snapshot', {}, 60_000);
    expect(s.isError, s.text).toBe(false);
    expect(panelState(root)).toBe('live');
    m.kill();
    door.retire();
  }, 180_000);
});
