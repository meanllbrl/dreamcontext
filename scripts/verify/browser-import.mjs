#!/usr/bin/env node
/**
 * "Girişleri al" (plan chrome-cookie-aktar, criterion 9), proven with the REAL pieces: the real
 * import routes, the real chat registry and browser mirror, the real Super panel browser, the
 * real `@playwright/mcp` server a chat spawns, and real headless system Chrome, on a scratch HOME.
 * The shell's part (Keychain, decryption) is stood in by this script: it posts plaintext rows
 * exactly as `browser_import` does after its checks.
 *
 *   npm run verify:browser-import      (through `dreamcontext builder heavy`)
 *
 * WHAT IT PROVES
 *   C1  import into an attached chat-shaped browser (the project's kept profile): the site sees
 *       the login with no restart, and the shown tab is reloaded.
 *   C2  after the agent's browser closes and a new process opens the same profile: still signed in
 *       (a session cookie too: it is kept as a 7-day cookie, D8).
 *   C3  Remove: signed out, and the record forgets the site.
 *   C4  a request carrying another site's row is refused whole; that site never gets a cookie.
 *   C5  the Super panel closed: the import opens it, writes, and the page there is signed in.
 *   G3  no imported value appears in any answer.
 *
 * FAILURE POLICY: collect, don't fail fast. Exit 0 iff all checks pass. Skips (exit 0 with the
 * reason) off macOS, with no system Chrome, or with the pinned MCP not in the npx cache.
 */
import { spawn, spawnSync } from 'node:child_process';
import http from 'node:http';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(tmpdir(), 'dreamcontext-verify-browser-import');
const HOME = join(SCRATCH, 'home');

// The library is TypeScript: run under vite-node, with the scratch HOME as this process's home
// (the routes find the kept profiles under homedir()).
if (!process.env.DC_VERIFY_UNDER_VITE_NODE) {
  rmSync(SCRATCH, { recursive: true, force: true });
  mkdirSync(HOME, { recursive: true });
  const env = { ...process.env, DC_VERIFY_UNDER_VITE_NODE: '1', HOME, npm_config_cache: process.env.npm_config_cache || join(homedir(), '.npm') };
  for (const k of ['CLAUDE_CODE_SESSION_ID', 'DREAMCONTEXT_AGENT_TOOL', 'CODEX_THREAD_ID', 'CODEX_SESSION_ID', 'CLAUDECODE', 'DREAMCONTEXT_PANEL_CHROME']) delete env[k];
  const r = spawnSync(join(REPO, 'node_modules', '.bin', 'vite-node'), ['--root', REPO, fileURLToPath(import.meta.url)], { stdio: 'inherit', env });
  process.exit(r.status ?? 1);
}

const { systemChrome } = await import(join(REPO, 'src', 'cli', 'commands', 'browser.ts'));
const CHROME = systemChrome(process.env, process.platform, homedir());
const MCP_PKG = '@playwright/mcp@0.0.86';
function skipReason() {
  if (process.platform !== 'darwin') return 'the import is Mac only';
  if (!CHROME) return 'no system Chrome';
  const r = spawnSync('npx', ['--no', '--', MCP_PKG, '--help'], { encoding: 'utf8', timeout: 60_000 });
  if (r.status !== 0) return `${MCP_PKG} is not in the npx cache`;
  return null;
}
const SKIP = skipReason();
if (SKIP) { console.log(`verify:browser-import skipped: ${SKIP}`); process.exit(0); }

const { prepareBrowserOverride, freeLoopbackPort } = await import(join(REPO, 'src', 'lib', 'browser-override.ts'));
const { existingProfile, heldBy } = await import(join(REPO, 'src', 'lib', 'browser-profiles.ts'));
const { createBrowserMirror } = await import(join(REPO, 'src', 'server', 'browser-mirror.ts'));
const { registerChatBrowser } = await import(join(REPO, 'src', 'server', 'chat-panel.ts'));
const { OWNER_KEY_HEADER, setOwnerKey } = await import(join(REPO, 'src', 'server', 'owner-key.ts'));
const panel = await import(join(REPO, 'src', 'server', 'panel-browser.ts'));
const routes = await import(join(REPO, 'src', 'server', 'routes', 'browser-import.ts'));
const { readImports } = await import(join(REPO, 'src', 'lib', 'browser-import', 'imports-record.ts'));

const PROJ = join(SCRATCH, 'proj');
const CTX = join(PROJ, '_dream_context');
mkdirSync(CTX, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const ok = (label, cond, detail) => {
  results.push(!!cond);
  console.log(`${cond ? '✓' : '✗'} ${label}${!cond && detail !== undefined ? `\n    ${String(detail).slice(0, 600)}` : ''}`);
};

// ── a tiny site that says whether the request carried the login ───────────────────────────
const seen = [];
const site = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const cookie = req.headers.cookie ?? '';
  if (url.pathname === '/whoami') {
    const signedIn = /(^|;\s*)sid=VERIFY-SID(;|$)/.test(cookie);
    seen.push({ host: String(req.headers.host).split(':')[0], signedIn, cookie, at: Date.now() });
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<title>who</title><p id=s>${signedIn ? 'SIGNED_IN' : 'SIGNED_OUT'}</p><p id=c>cookie=[${cookie.replace(/[<>&]/g, '')}]</p>`);
    return;
  }
  res.writeHead(404); res.end();
});
await new Promise((r) => site.listen(0, '127.0.0.1', r));
const PORT = site.address().port;
const A_URL = `http://127.0.0.1:${PORT}/whoami`; // site "127.0.0.1"
const B_URL = `http://localhost:${PORT}/whoami`; // site "localhost": never imported

// ── the owner page's request, as the app sends it ─────────────────────────────────────────
const KEY = 'v'.repeat(64);
setOwnerKey(KEY);
const PAGE = { host: '127.0.0.1:4173', origin: 'http://127.0.0.1:4173', 'sec-fetch-site': 'same-origin', 'content-type': 'application/json', [OWNER_KEY_HEADER]: KEY };
async function call(handler, body, method = 'POST', url = '/') {
  const r = new PassThrough();
  Object.assign(r, { headers: { ...PAGE }, socket: { remoteAddress: '127.0.0.1' }, method, url });
  setImmediate(() => r.end(body === undefined ? '' : JSON.stringify(body)));
  const out = { status: 0, raw: '' };
  const done = new Promise((resolve) => {
    Object.assign(out, {
      writeHead: (s) => { out.status = s; },
      setHeader: () => {},
      end: (b) => { out.raw = b ?? ''; resolve(); },
    });
  });
  await handler(r, out, {}, CTX);
  await done;
  return { status: out.status, raw: out.raw, json: out.raw ? JSON.parse(out.raw) : {} };
}

const VALUE = 'VERIFY-SID';
const future = (s) => (Math.floor(Date.now() / 1000) + s + 11_644_473_600) * 1e6;
const row = (host, name, value, o = {}) => ({ host_key: host, name, value, path: '/', expires_utc: future(86_400), has_expires: 1, is_secure: 0, is_httponly: 1, samesite: 1, ...o });
const from = { source: 'chrome', profile: 'Default' };
const answersHoldValue = [];

// ── a minimal MCP stdio client (the chat agent's browser) ──────────────────────────────────
class Mcp {
  constructor(override) {
    const def = JSON.parse(readFileSync(override.configPath, 'utf-8')).mcpServers[override.server];
    this.p = spawn(def.command, def.args, { stdio: ['pipe', 'pipe', 'pipe'], cwd: PROJ, env: { ...process.env, ...(def.env ?? {}) } });
    this.id = 1; this.pending = new Map(); this.buf = ''; this.err = '';
    this.p.stdout.on('data', (d) => {
      this.buf += d.toString();
      let i;
      while ((i = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, i); this.buf = this.buf.slice(i + 1);
        if (!line.trim()) continue;
        let msg; try { msg = JSON.parse(line); } catch { continue; }
        if (msg.id !== undefined && this.pending.has(msg.id)) { this.pending.get(msg.id)(msg); this.pending.delete(msg.id); }
        else if (msg.method && msg.id !== undefined) this.p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} })}\n`);
      }
    });
    this.p.stderr.on('data', (d) => { this.err += d.toString(); });
    this.exited = new Promise((r) => this.p.on('exit', r));
  }
  req(method, params, timeout = 120000) {
    const id = this.id++;
    return new Promise((resolve) => {
      const t = setTimeout(() => { this.pending.delete(id); resolve({ error: { message: `timeout ${method}` } }); }, timeout);
      this.pending.set(id, (m) => { clearTimeout(t); resolve(m); });
      this.p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }
  async init() {
    const r = await this.req('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'verify', version: '0' } });
    if (r.error) throw new Error(`MCP init failed: ${r.error.message}\n${this.err.slice(-800)}`);
    this.p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
    return this;
  }
  async call(name, args = {}) {
    const m = await this.req('tools/call', { name, arguments: args });
    if (m.error) return { isError: true, text: m.error.message };
    return { isError: !!m.result?.isError, text: (m.result?.content ?? []).map((c) => c.text ?? '').join('\n') };
  }
  async state(url) {
    const nav = await this.call('browser_navigate', { url });
    if (nav.isError) return `nav failed: ${nav.text}`;
    const r = await this.call('browser_evaluate', { function: '() => document.getElementById("s").textContent' });
    return /SIGNED_IN|SIGNED_OUT/.exec(r.text)?.[0] ?? r.text;
  }
  async close() {
    try { this.p.stdin.end(); } catch { /* gone */ }
    const done = await Promise.race([this.exited.then(() => true), sleep(10000).then(() => false)]);
    if (!done) { this.p.kill('SIGKILL'); await this.exited; }
  }
}
async function untilFree(identity, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (!heldBy(identity, PROJ, HOME)) return true; await sleep(200); }
  return false;
}
const lastSeen = (host, after) => seen.filter((s) => s.host === host && s.at >= after).at(-1) ?? null;

const P = { kind: 'project' };
const CHAT = 'verify-chat-1';

try {
  console.log('── C1-C4: a chat\'s browser on the project\'s kept profile');
  {
    const o = prepareBrowserOverride(PROJ, HOME, freeLoopbackPort, { identity: P });
    ok('the chat browser runs on the project\'s kept profile', o && o.mode === 'profile', JSON.stringify(o && { mode: o.mode }));
    const m = await new Mcp(o).init();
    const mirror = createBrowserMirror({ port: o.port, server: o.server, marker: o.marker, send: () => {} });
    const profile = existingProfile(P, PROJ);
    const unregister = registerChatBrowser(CHAT, mirror, () => false, { identity: P, mode: 'profile', profile });
    try {
      ok('before: the agent\'s page is signed out', (await m.state(A_URL)) === 'SIGNED_OUT');
      await mirror.attachNow();

      // C4 first: one row of another site refuses the whole request.
      const mixed = await call(routes.handleBrowserImportImport, { target: { kind: 'chat', chat: CHAT }, sites: ['127.0.0.1'], from,
        cookies: [row('127.0.0.1', 'sid', VALUE), row('localhost', 'sid', VALUE)] });
      ok('C4 a request with another site\'s row is refused whole', mixed.json.ok === false, mixed.raw);
      answersHoldValue.push(mixed.raw.includes(VALUE));
      ok('C4 …and nothing was written (still signed out)', (await m.state(A_URL)) === 'SIGNED_OUT');

      const t0 = Date.now();
      const imp = await call(routes.handleBrowserImportImport, { target: { kind: 'chat', chat: CHAT }, sites: ['127.0.0.1'], from,
        cookies: [row('127.0.0.1', 'sid', VALUE), row('127.0.0.1', 'tmp', 'SESSION-ONLY', { has_expires: 0, expires_utc: 0 })] });
      answersHoldValue.push(imp.raw.includes(VALUE) || imp.raw.includes('SESSION-ONLY'));
      ok('C1 the import answers ok with the site and its count', imp.json.ok === true && imp.json.imported?.[0]?.site === '127.0.0.1' && imp.json.imported?.[0]?.count === 2, imp.raw);
      ok('C1 the shown tab was reloaded', imp.json.reloaded === true, imp.raw);
      await sleep(800);
      ok('C1 …and the reload reached the site signed in (no restart)', lastSeen('127.0.0.1', t0)?.signedIn === true, JSON.stringify(lastSeen('127.0.0.1', t0)));
      ok('C1 the agent\'s own tool sees it signed in', (await m.state(A_URL)) === 'SIGNED_IN');
      ok('C4 the other site got no cookie', (await m.state(B_URL)) === 'SIGNED_OUT');
      const rec = readImports(profile);
      ok('the record names the site and source, never a value', rec.some((e) => e.site === '127.0.0.1' && e.from) && !JSON.stringify(rec).includes(VALUE), JSON.stringify(rec));
      const st = await call(routes.handleBrowserImportState, undefined, 'GET', `/api/browser-import/state?chat=${CHAT}`);
      ok('the state route lists the import for the sheet', st.json.imported?.some?.((e) => e.site === '127.0.0.1'), st.raw);
    } finally {
      unregister();
      mirror.dispose();
    }
    await m.close();
    await untilFree(P);
    o.dispose();
  }

  console.log('── C2-C3: a new process on the same profile');
  {
    const o = prepareBrowserOverride(PROJ, HOME, freeLoopbackPort, { identity: P });
    const m = await new Mcp(o).init();
    const mirror = createBrowserMirror({ port: o.port, server: o.server, marker: o.marker, send: () => {} });
    const profile = existingProfile(P, PROJ);
    const unregister = registerChatBrowser(CHAT, mirror, () => false, { identity: P, mode: 'profile', profile });
    try {
      ok('C2 after the browser closed and reopened: still signed in', (await m.state(A_URL)) === 'SIGNED_IN');
      const cookieLine = seen.filter((s) => s.host === '127.0.0.1').at(-1)?.cookie ?? '';
      ok('C2 the session cookie was kept too (as a 7-day cookie)', /(^|;\s*)tmp=SESSION-ONLY(;|$)/.test(cookieLine), cookieLine.replace(VALUE, '<v>'));
      await mirror.attachNow();
      const t0 = Date.now();
      const rm = await call(routes.handleBrowserImportRemove, { target: { kind: 'chat', chat: CHAT }, site: '127.0.0.1' });
      ok('C3 Remove answers ok with what it expired', rm.json.ok === true && rm.json.removed >= 2, rm.raw);
      answersHoldValue.push(rm.raw.includes(VALUE));
      await sleep(800);
      ok('C3 the reloaded page is signed out', lastSeen('127.0.0.1', t0)?.signedIn === false, JSON.stringify(lastSeen('127.0.0.1', t0)));
      ok('C3 the agent\'s tool sees it signed out', (await m.state(A_URL)) === 'SIGNED_OUT');
      ok('C3 the record forgot the site', !readImports(profile).some((e) => e.site === '127.0.0.1'), JSON.stringify(readImports(profile)));
    } finally {
      unregister();
      mirror.dispose();
    }
    await m.close();
    await untilFree(P);
    o.dispose();
  }

  console.log('── C5: the Super panel closed: opened, written, signed in');
  {
    ok('the Super panel starts closed', panel.panelState(PROJ) !== 'live', panel.panelState(PROJ));
    const imp = await call(routes.handleBrowserImportImport, { target: { kind: 'super' }, sites: ['127.0.0.1'], from, cookies: [row('127.0.0.1', 'sid', VALUE)] });
    answersHoldValue.push(imp.raw.includes(VALUE));
    ok('C5 the import opened the panel and wrote', imp.json.ok === true && panel.panelState(PROJ) === 'live', `${imp.raw} state=${panel.panelState(PROJ)}`);
    const t0 = Date.now();
    const nav = await panel.navigatePanel(PROJ, A_URL);
    ok('the panel opens the site', nav.ok, JSON.stringify(nav));
    for (let i = 0; i < 30 && !lastSeen('127.0.0.1', t0); i += 1) await sleep(200);
    ok('C5 the page in the Super panel is signed in', lastSeen('127.0.0.1', t0)?.signedIn === true, JSON.stringify(lastSeen('127.0.0.1', t0)));
    const superProfile = existingProfile({ kind: 'super' }, PROJ);
    ok('C5 the record is in the Super\'s own profile', !!superProfile && readImports(superProfile).some((e) => e.site === '127.0.0.1'));
    const rm = await call(routes.handleBrowserImportRemove, { target: { kind: 'super' }, site: '127.0.0.1' });
    ok('C5 Remove in the Super panel answers ok', rm.json.ok === true, rm.raw);
    panel.closePanelBrowser(PROJ, 'verify done');
  }

  ok('G3 no answer carried an imported value', answersHoldValue.length > 0 && answersHoldValue.every((x) => !x), JSON.stringify(answersHoldValue));
} catch (e) {
  ok('the run finished without throwing', false, e?.stack ?? e);
} finally {
  try { panel.closePanelBrowser(PROJ, 'verify end'); } catch { /* closed */ }
  await sleep(1500);
  site.close();
  setOwnerKey(null);
  if (existsSync(SCRATCH) && !process.env.KEEP) rmSync(SCRATCH, { recursive: true, force: true });
}

const failed = results.filter((x) => !x).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
