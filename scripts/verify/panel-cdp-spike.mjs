#!/usr/bin/env node
/**
 * C16 attach spike (plan super-sag-panel): can the main Super's Playwright MCP server attach to
 * ONE server-owned headless Chrome through a lazy loopback endpoint, survive browser_close, start
 * Chrome cold, and recover when Chrome is closed under it?
 *
 *   node scripts/verify/panel-cdp-spike.mjs
 *
 * Real system Chrome, a pinned @playwright/mcp over stdio, a scratch profile. Prints one line per
 * step and a JSON summary (pass for C8 = steps 1, 2 and 5 true and all six answered; step 6 picks
 * C17's mode: true = recovers, false = holds).
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

const MCP_PKG = '@playwright/mcp@0.0.86';
const CHROMES = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', join(homedir(), 'Applications', 'Google Chrome.app', 'Contents', 'MacOS', 'Google Chrome')];
const CHROME = CHROMES.find((p) => existsSync(p));
if (!CHROME) { console.log('HARNESS: no system Chrome'); process.exit(78); }
const SCRATCH = mkdtempSync(join(tmpdir(), 'panel-cdp-spike-'));
const PROFILE = join(SCRATCH, 'profile');
const TOKEN = randomBytes(32).toString('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = {};
const step = (n, answered, value, note) => { results[n] = { answered, value, note }; console.log(`  step ${n}: ${answered ? (value ? 'TRUE' : 'FALSE') : 'NOT ANSWERED'}${note ? ` (${note})` : ''}`); };

const listen = (srv) => new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv.address().port)));
const freePort = async () => { const s = createServer(); const p = await listen(s); await new Promise((r) => s.close(r)); return p; };

// Test pages.
const pages = createServer((req, res) => {
  const name = (req.url || '/').replace(/[^a-z0-9]/gi, '') || 'home';
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(`<!doctype html><title>Spike ${name}</title><h1>Spike page ${name}</h1><a href="/two">two</a>`);
});
const PAGE_PORT = await listen(pages);
const PAGE = (n) => `http://127.0.0.1:${PAGE_PORT}/${n}`;

// Chrome, started on demand.
let chrome = null;
let cdpPort = 0;
let starting = null;
let starts = 0;
async function chromeUp() {
  // A killed Chrome keeps exitCode null and sets signalCode: both are checked (chromeAlive).
  if (chromeAlive()) return;
  if (starting) return starting;
  starting = (async () => {
    cdpPort = await freePort();
    chrome = spawn(CHROME, ['--headless=new', `--user-data-dir=${PROFILE}`, `--remote-debugging-port=${cdpPort}`, '--no-first-run', '--no-default-browser-check', '--dc-spawn=spike', 'about:blank'], { stdio: 'ignore', detached: true });
    starts += 1;
    for (const end = Date.now() + 15000; Date.now() < end;) {
      try { if ((await fetch(`http://127.0.0.1:${cdpPort}/json/version`)).ok) return; } catch { /* not yet */ }
      await sleep(150);
    }
    throw new Error('chrome did not come up');
  })().finally(() => { starting = null; });
  return starting;
}
async function chromeDown() {
  if (!chromeAlive()) return;
  const gone = new Promise((r) => chrome.once('exit', r));
  try { process.kill(-chrome.pid, 'SIGKILL'); } catch { try { chrome.kill('SIGKILL'); } catch { /* gone */ } }
  await Promise.race([gone, sleep(3000)]);
}
const chromeAlive = () => !!chrome && chrome.exitCode === null && chrome.signalCode === null;

// The lazy endpoint: /<token>/json/version(/) only, Host checked, starts Chrome on a hit.
let hits = 0;
const lazy = createServer(async (req, res) => {
  const path = (req.url || '').split('?')[0].replace(/\/+/g, '/');
  if (req.headers.host !== `127.0.0.1:${LAZY_PORT}` || !new RegExp(`^/${TOKEN}/json/version/?$`).test(path)) { res.writeHead(404); res.end(); return; }
  hits += 1;
  try {
    await chromeUp();
    const body = await (await fetch(`http://127.0.0.1:${cdpPort}/json/version`)).text();
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(body);
  } catch (e) { res.writeHead(503); res.end(String(e)); }
});
const LAZY_PORT = await listen(lazy);
const ENDPOINT = `http://127.0.0.1:${LAZY_PORT}/${TOKEN}`;

// Our own CDP side (the mirror's stand-in), through Playwright's library.
const pw = await import('playwright');
async function cdp() {
  const b = await pw.chromium.connectOverCDP(`http://127.0.0.1:${cdpPort}`);
  return b;
}
async function pageUrls() {
  const r = await fetch(`http://127.0.0.1:${cdpPort}/json/list`);
  return (await r.json()).filter((t) => t.type === 'page').map((t) => t.url);
}

// The MCP server over stdio.
function mcp() {
  const p = spawn('npx', ['-y', MCP_PKG, '--cdp-endpoint', ENDPOINT], { stdio: ['pipe', 'pipe', 'pipe'], env: process.env });
  let buf = ''; let id = 0; const wait = new Map(); let err = '';
  p.stdout.on('data', (c) => {
    buf += c.toString();
    let nl;
    while ((nl = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
      try { const o = JSON.parse(line); if (o.id && wait.has(o.id)) { wait.get(o.id)(o); wait.delete(o.id); } } catch { /* log line */ }
    }
  });
  p.stderr.on('data', (c) => { err += c.toString(); });
  const call = (method, params, ms = 60000) => new Promise((resolve) => {
    id += 1; const my = id;
    const t = setTimeout(() => { wait.delete(my); resolve({ timeout: true }); }, ms);
    wait.set(my, (o) => { clearTimeout(t); resolve(o); });
    p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: my, method, params }) + '\n');
  });
  const tool = async (name, args = {}, ms) => {
    const t0 = Date.now();
    const r = await call('tools/call', { name, arguments: args }, ms);
    const text = (r.result?.content ?? []).map((x) => x.text ?? '').join('\n');
    return { ms: Date.now() - t0, isError: !!r.result?.isError || !!r.error || !!r.timeout, text: text || JSON.stringify(r.error ?? r).slice(0, 400) };
  };
  const init = async () => {
    await call('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'spike', version: '0' } }, 180000);
    p.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  };
  return { p, init, tool, stderr: () => err, kill: () => { try { p.kill(); } catch { /* gone */ } } };
}

const summary = { chrome: CHROME, mcp: MCP_PKG };
let m = null;
try {
  // 1. Chrome up (through the endpoint, as the Super's first hit would), navigate over CDP, snapshot names it.
  await fetch(`${ENDPOINT}/json/version`);
  {
    const b = await cdp();
    const ctx = b.contexts()[0];
    const pg = ctx.pages()[0] ?? await ctx.newPage();
    await pg.goto(PAGE('one'));
    await b.close().catch(() => {});
  }
  m = mcp();
  await m.init();
  const s1 = await m.tool('browser_snapshot');
  step(1, true,!s1.isError && s1.text.includes(PAGE('one')), s1.isError ? s1.text.slice(0, 200) : `${s1.ms} ms`);

  // 2. browser_navigate from Playwright shows in Chrome's page list (the mirror's view).
  const n2 = await m.tool('browser_navigate', { url: PAGE('two') });
  await sleep(500);
  const urls2 = await pageUrls().catch(() => []);
  step(2, true, !n2.isError && urls2.includes(PAGE('two')), JSON.stringify(urls2));

  // 3. browser_close: does Chrome survive with a page, or do we reopen one within 2 s?
  const c3 = await m.tool('browser_close');
  await sleep(800);
  const alive3 = chromeAlive();
  let urls3 = alive3 ? await pageUrls().catch(() => []) : [];
  let reopened = false;
  if (alive3 && urls3.length === 0) {
    const t0 = Date.now();
    await fetch(`http://127.0.0.1:${cdpPort}/json/new?about:blank`, { method: 'PUT' }).catch(() => {});
    urls3 = await pageUrls().catch(() => []);
    reopened = urls3.length > 0 && Date.now() - t0 < 2000;
  }
  step(3, true, alive3 && urls3.length > 0, `close: ${c3.isError ? c3.text.slice(0, 120) : 'ok'}; chrome alive ${alive3}; pages ${JSON.stringify(urls3)}${reopened ? '; reopened by us' : ''}`);
  const after3 = await m.tool('browser_navigate', { url: PAGE('three') });
  summary.navigateAfterClose = after3.isError ? after3.text.slice(0, 200) : 'ok';

  // 4. Viewport: our setDeviceMetricsOverride vs Playwright's; downloads after attach.
  let vp = null;
  {
    const b = await cdp();
    const pg = b.contexts()[0].pages().find((x) => x.url().includes('/three')) ?? b.contexts()[0].pages()[0];
    const s = await b.contexts()[0].newCDPSession(pg);
    await s.send('Emulation.setDeviceMetricsOverride', { width: 777, height: 555, deviceScaleFactor: 1, mobile: false });
    await s.send('Browser.setDownloadBehavior', { behavior: 'deny' }).catch((e) => { summary.downloadSet = String(e).slice(0, 120); });
    await m.tool('browser_navigate', { url: PAGE('four') });
    await sleep(500);
    const pg2 = b.contexts()[0].pages().find((x) => x.url().includes('/four')) ?? pg;
    vp = await pg2.evaluate(() => [window.innerWidth, window.innerHeight]).catch((e) => String(e));
    await b.close().catch(() => {});
  }
  step(4, true, Array.isArray(vp) && vp[0] === 777, `inner after Playwright navigate: ${JSON.stringify(vp)}; download behaviour has no CDP getter: re-set deny on every attach`);

  // 6 before 5 (same MCP process): close Chrome under the attached Playwright, then navigate.
  await chromeDown();
  await sleep(800);
  const n6a = await m.tool('browser_navigate', { url: PAGE('six') }, 45000);
  let n6b = null;
  if (n6a.isError) n6b = await m.tool('browser_navigate', { url: PAGE('six') }, 45000);
  const ok6 = !n6a.isError || (n6b && !n6b.isError);
  step(6, true, ok6, `first: ${n6a.isError ? n6a.text.slice(0, 160) : 'ok'}${n6b ? `; second: ${n6b.isError ? n6b.text.slice(0, 160) : 'ok'}` : ''}; chrome starts so far ${starts}`);
  m.kill();
  m = null;

  // 5. Cold start: Chrome not running, a fresh MCP; its first browser_snapshot must start it through the endpoint.
  await chromeDown();
  await sleep(800);
  const before5 = starts;
  m = mcp();
  await m.init();
  const s5 = await m.tool('browser_snapshot', {}, 60000);
  step(5, true, !s5.isError && starts > before5, `${s5.ms} ms, chrome starts ${before5} -> ${starts}, endpoint hits ${hits}${s5.isError ? `; ${s5.text.slice(0, 160)}` : ''}`);
} catch (e) {
  summary.error = String(e?.stack ?? e).slice(0, 600);
  if (m) summary.mcpStderr = m.stderr().slice(-600);
} finally {
  m?.kill();
  await chromeDown();
  lazy.close(); pages.close();
  await sleep(500);
  try { rmSync(SCRATCH, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* chrome may still hold it */ }
}
const answered = [1, 2, 3, 4, 5, 6].every((n) => results[n]?.answered);
summary.steps = results;
summary.passC8 = answered && results[1]?.value && results[2]?.value && results[5]?.value;
summary.c17Mode = results[6]?.answered ? (results[6].value ? 'recovers' : 'holds') : 'unknown';
console.log(JSON.stringify(summary, null, 2));
process.exit(summary.error ? 1 : 0);
