#!/usr/bin/env node
/**
 * Each AI Team member's, and the project's, own logged-in browser (plan uye-kendi-tarayicisi),
 * proven with the REAL pieces: the real override and profile code, the real `@playwright/mcp`
 * server it emits (spawned exactly as its `--mcp-config` file says), real headless system Chrome,
 * and the real `dreamcontext browser login` verb, all on a scratch HOME.
 *
 *   npm run verify:browser-profiles
 *
 * WHAT IT PROVES
 *   ON   with no switch set, every identity is on its own kept profile (owner 2026-11-28).
 *   AC1  a login survives: identity A sets a lasting cookie and localStorage; a NEW process on A
 *        sees both; identity B and the project see neither; a project login is seen by the next
 *        project process.
 *   AC2  profiles live only under ~/.dreamcontext/browsers, 0700; the project folder gets no file.
 *   AC4  `browser login` closes A's running headless browser first and says so; returns within 5 s
 *        of the last page closing; the lock is gone; the next agent process sees the login; Chrome
 *        itself reports the five preferences off (chrome://prefs-internals); no password saved.
 *   AC6  a server that never browses starts no Chrome.
 *   AC7  the config carries the 10-minute idle; shortened, the browser is gone after it and the
 *        next call sees the login again.
 *   AC10 a routine-shaped override has no debugging port; a cookie set by one such process is seen
 *        by the next; dispose removes its files.
 *
 * No window opens: Chrome runs headless, the login window through a DREAMCONTEXT_CHROMIUM wrapper
 * that adds `--headless=new`. The test page logs in and closes itself, as the owner would.
 *
 * FAILURE POLICY: collect, don't fail fast. Exit 0 iff all checks pass.
 */
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import http from 'node:http';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

// The library is TypeScript: run under vite-node (as scripts/verify/apps.mjs runs the CLI).
if (!process.env.DC_VERIFY_UNDER_VITE_NODE) {
  const r = spawnSync(join(REPO, 'node_modules', '.bin', 'vite-node'), ['--root', REPO, fileURLToPath(import.meta.url)], {
    stdio: 'inherit', env: { ...process.env, DC_VERIFY_UNDER_VITE_NODE: '1' },
  });
  process.exit(r.status ?? 1);
}

const { prepareBrowserOverride, freeLoopbackPort, BROWSER_IDLE_MS } = await import(join(REPO, 'src', 'lib', 'browser-override.ts'));
const { browsersRoot, heldBy, isOn, prefsLocked, profileDir } = await import(join(REPO, 'src', 'lib', 'browser-profiles.ts'));
const { systemChrome } = await import(join(REPO, 'src', 'cli', 'commands', 'browser.ts'));
const { createBrowserMirror } = await import(join(REPO, 'src', 'server', 'browser-mirror.ts'));
const { registerChatBrowser, chatBrowserOp } = await import(join(REPO, 'src', 'server', 'chat-panel.ts'));
const WebSocket = createRequire(join(REPO, 'package.json'))('ws');

const SCRATCH = join(tmpdir(), 'dreamcontext-verify-browser-profiles');
const HOME = join(SCRATCH, 'home');
const PROJ = join(SCRATCH, 'proj');
const REAL_NPM_CACHE = process.env.npm_config_cache || join(homedir(), '.npm');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
const ok = (label, cond, detail) => {
  results.push(!!cond);
  console.log(`${cond ? '✓' : '✗'} ${label}${!cond && detail !== undefined ? `\n    ${String(detail).slice(0, 600)}` : ''}`);
};

/** The environment of the owner's own terminal: no agent-session marks, the scratch HOME. */
function ownerEnv(extra = {}) {
  const env = { ...process.env, HOME, npm_config_cache: REAL_NPM_CACHE, ...extra };
  for (const k of ['CLAUDE_CODE_SESSION_ID', 'DREAMCONTEXT_AGENT_TOOL', 'CODEX_THREAD_ID', 'CODEX_SESSION_ID', 'CLAUDECODE', 'DC_VERIFY_UNDER_VITE_NODE']) delete env[k];
  return env;
}

// ── a tiny site ─────────────────────────────────────────────────────────────────────────
const seen = { loginClosedAt: 0 };
const site = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const cookie = req.headers.cookie ?? '';
  if (url.pathname === '/set') {
    const v = url.searchParams.get('v') ?? 'X';
    res.writeHead(200, { 'content-type': 'text/html', 'set-cookie': [`sid=${v}; Max-Age=86400; Path=/; HttpOnly`] });
    res.end(`<title>set</title><script>localStorage.setItem("ls","LS-${v}")</script>set ${v}`);
    return;
  }
  if (url.pathname === '/whoami') {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<title>whoami</title><pre id=c>cookie=[${cookie}]</pre><pre id=l></pre><script>document.getElementById("l").textContent="ls=["+localStorage.getItem("ls")+"]"</script>`);
    return;
  }
  if (url.pathname === '/login') {
    // The owner logs in (a password form the browser could offer to save), then closes the window.
    res.writeHead(200, { 'content-type': 'text/html', 'set-cookie': ['sid=LOGIN; Max-Age=86400; Path=/; HttpOnly'] });
    res.end('<title>login</title><form><input name=u value=owner><input type=password name=p value=secret></form><script>setTimeout(()=>{fetch("/closing").finally(()=>window.close())},800)</script>');
    return;
  }
  if (url.pathname === '/closing') { seen.loginClosedAt = Date.now(); res.writeHead(200); res.end('ok'); return; }
  if (url.pathname === '/form') {
    // A login form the OWNER fills in the chat's Browser tab: one field, focused, Enter submits.
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<title>form</title><form action="/form-login"><input id=u name=u autofocus style="width:90vw;height:80vh;font-size:40px"></form>');
    return;
  }
  if (url.pathname === '/form-login') {
    const u = (url.searchParams.get('u') ?? '').replace(/[^a-z0-9]/gi, '');
    res.writeHead(200, { 'content-type': 'text/html', 'set-cookie': [`sid=PANEL-${u}; Max-Age=86400; Path=/; HttpOnly`] });
    res.end(`<title>in</title>logged in ${u}`);
    return;
  }
  res.writeHead(404); res.end();
});
await new Promise((r) => site.listen(0, '127.0.0.1', r));
const SITE = `http://127.0.0.1:${site.address().port}`;

// ── a minimal MCP stdio client, spawning the server exactly as the override file names it ───
class Mcp {
  constructor(override) {
    const defs = JSON.parse(readFileSync(override.configPath, 'utf-8')).mcpServers;
    const def = defs[override.server];
    this.def = def;
    this.p = spawn(def.command, def.args, { stdio: ['pipe', 'pipe', 'pipe'], cwd: PROJ, env: ownerEnv(def.env ?? {}) });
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
  async whoami() {
    const nav = await this.call('browser_navigate', { url: `${SITE}/whoami` });
    if (nav.isError) return { ...nav, cookie: null, ls: null };
    // The page prints what the server received and what localStorage holds; read it from the page.
    const r = await this.call('browser_evaluate', { function: '() => document.getElementById("c").textContent + " " + document.getElementById("l").textContent' });
    const cookie = /cookie=\[([^\]]*)\]/.exec(r.text)?.[1] ?? null;
    const ls = /ls=\[([^\]]*)\]/.exec(r.text)?.[1] ?? null;
    return { ...r, cookie, ls };
  }
  async close() {
    try { this.p.stdin.end(); } catch { /* gone */ }
    const done = await Promise.race([this.exited.then(() => true), sleep(10000).then(() => false)]);
    if (!done) { this.p.kill('SIGKILL'); await this.exited; }
  }
}

function chromePids(profile) {
  const out = execFileSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf-8', maxBuffer: 32 * 1024 * 1024 });
  return out.split('\n').filter((l) => l.includes(`--user-data-dir=${profile}`) && !l.includes('--type=')).map((l) => Number(l.trim().split(/\s+/)[0]));
}
async function untilFree(identity, ms = 10000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (!heldBy(identity, PROJ, HOME)) return true; await sleep(200); }
  return false;
}
const modeOf = (p) => statSync(p).mode & 0o777;

/** A child run WITHOUT blocking this process: the test site lives here and must keep answering. */
function runAsync(cmd, args, opts) {
  return new Promise((resolve) => {
    const c = spawn(cmd, args, { ...opts, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = ''; let stderr = '';
    c.stdout.on('data', (d) => { stdout += d; });
    c.stderr.on('data', (d) => { stderr += d; });
    const t = setTimeout(() => c.kill('SIGKILL'), opts.timeout ?? 90000);
    c.on('exit', (status) => { clearTimeout(t); resolve({ status, stdout, stderr }); });
  });
}
const cli = (args, env) => runAsync(join(REPO, 'node_modules', '.bin', 'vite-node'), ['--root', REPO, join(REPO, 'src', 'cli', 'index.ts'), ...args], { env, timeout: 90000 });

/** One agent process on an identity: navigate, return what it saw, close. */
async function agentRun(identity, fn, opts = {}) {
  const o = prepareBrowserOverride(PROJ, HOME, freeLoopbackPort, { identity, ...opts });
  if (!o) throw new Error('no override');
  const m = await new Mcp(o).init();
  try { return await fn(m, o); } finally { await m.close(); await untilFree(identity); o.dispose(); }
}

/** A value as chrome://prefs-internals shows it: nested objects whose leaves are `{ metadata, value }`. */
function livePref(tree, path) {
  let node = tree;
  for (const k of path) node = node?.[k];
  return node && typeof node === 'object' && 'value' in node ? node.value : node;
}

/** Chrome's own reading of the profile's preferences (chrome://prefs-internals), headless, via CDP:
 *  the five keys as plain values, or null when the page could not be read. */
async function chromePrefs(chrome, profile) {
  const port = freeLoopbackPort();
  const c = spawn(chrome, ['--headless=new', `--user-data-dir=${profile}`, `--remote-debugging-port=${port}`, '--use-mock-keychain', '--password-store=basic', '--no-first-run', 'about:blank'], { stdio: 'ignore' });
  try {
    let wsUrl = null;
    for (let i = 0; i < 50 && !wsUrl; i += 1) {
      try {
        const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
        wsUrl = list.find((t) => t.type === 'page')?.webSocketDebuggerUrl ?? null;
      } catch { /* not up */ }
      if (!wsUrl) await sleep(200);
    }
    if (!wsUrl) return null;
    const ws = new WebSocket(wsUrl, { perMessageDeflate: false });
    await new Promise((r, j) => { ws.on('open', r); ws.on('error', j); });
    let id = 0;
    const send = (method, params = {}) => new Promise((resolve) => {
      const i = ++id;
      const on = (raw) => { const m = JSON.parse(String(raw)); if (m.id === i) { ws.off('message', on); resolve(m.result); } };
      ws.on('message', on);
      ws.send(JSON.stringify({ id: i, method, params }));
    });
    await send('Page.navigate', { url: 'chrome://prefs-internals' });
    let tree = null;
    for (let i = 0; i < 20 && !tree; i += 1) {
      await sleep(300);
      const r = await send('Runtime.evaluate', { expression: 'document.body ? document.body.innerText : ""', returnByValue: true });
      try { tree = JSON.parse(r?.result?.value ?? ''); } catch { tree = null; }
    }
    ws.close();
    if (!tree) return null;
    return {
      signin: { allowed: livePref(tree, ['signin', 'allowed']), allowed_on_next_startup: livePref(tree, ['signin', 'allowed_on_next_startup']) },
      credentials_enable_service: livePref(tree, ['credentials_enable_service']),
      profile: { password_manager_enabled: livePref(tree, ['profile', 'password_manager_enabled']) },
      autofill: { profile_enabled: livePref(tree, ['autofill', 'profile_enabled']), credit_card_enabled: livePref(tree, ['autofill', 'credit_card_enabled']) },
    };
  } finally {
    c.kill('SIGTERM');
    await new Promise((r) => { c.on('exit', r); setTimeout(r, 5000); });
  }
}

async function main() {
  rmSync(SCRATCH, { recursive: true, force: true });
  mkdirSync(join(PROJ, '_dream_context', 'agents'), { recursive: true });
  mkdirSync(HOME, { recursive: true });
  for (const slug of ['ayse', 'bob']) writeFileSync(join(PROJ, '_dream_context', 'agents', `${slug}.md`), `---\nname: ${slug}\n---\n`);
  const projBefore = readdirSync(PROJ).sort();
  const chrome = systemChrome(process.env, process.platform, homedir());
  if (!chrome) throw new Error('Google Chrome not found (set DREAMCONTEXT_CHROMIUM)');

  const A = { kind: 'member', slug: 'ayse', scope: 'project' };
  const B = { kind: 'member', slug: 'bob', scope: 'project' };
  const P = { kind: 'project' };
  // No Playwright server in this project, and no switch ever set: every identity browses on its
  // own kept profile by DEFAULT (owner 2026-11-28, "cookie'leri de hatırlasın").
  ok('every identity is ON by default, before any profile exists', [A, B, P].every((id) => isOn(id, PROJ, HOME)) && !existsSync(browsersRoot(HOME)));

  console.log('── AC6: a server that never browses starts no Chrome');
  {
    const o = prepareBrowserOverride(PROJ, HOME, freeLoopbackPort, { identity: A });
    const m = await new Mcp(o).init();
    await sleep(1500);
    ok('no Chrome runs on the profile before the first browser call', chromePids(profileDir(A, PROJ, HOME)).length === 0);
    ok('the built-in is the canonical package, headless, with no env of its own',
      m.def.command === 'npx' && m.def.args[0] === '-y' && m.def.args[1] === '@playwright/mcp@latest' && m.def.args.includes('--headless') && !m.def.env, JSON.stringify(m.def));
    const cfg = JSON.parse(readFileSync(m.def.args[m.def.args.indexOf('--config') + 1], 'utf-8'));
    ok('AC7: the config carries the 10-minute idle and the profile', cfg.timeouts?.idle === 10 * 60 * 1000 && BROWSER_IDLE_MS === 600000 && cfg.browser.userDataDir === profileDir(A, PROJ, HOME), JSON.stringify(cfg));
    await m.close();
    o.dispose();
  }

  console.log('── AC1: a login survives, and stays with its identity');
  const setA = await agentRun(A, (m) => m.call('browser_navigate', { url: `${SITE}/set?v=AYSE` }));
  ok('identity A sets its cookie', !setA.isError, setA.text);
  const againA = await agentRun(A, (m) => m.whoami());
  ok('a NEW process on A sees the lasting cookie', againA.cookie === 'sid=AYSE', againA.text);
  ok('…and the localStorage', againA.ls === 'LS-AYSE', againA.text);
  const seenB = await agentRun(B, (m) => m.whoami());
  ok('identity B sees neither', seenB.cookie === '' && seenB.ls === 'null', `${seenB.cookie} ${seenB.ls}`);
  const seenP = await agentRun(P, (m) => m.whoami());
  ok('the project identity sees neither', seenP.cookie === '' && seenP.ls === 'null', `${seenP.cookie} ${seenP.ls}`);
  await agentRun(P, (m) => m.call('browser_navigate', { url: `${SITE}/set?v=PROJ` }));
  const againP = await agentRun(P, (m) => m.whoami());
  ok('a project login is seen by another project-identity process', againP.cookie === 'sid=PROJ', againP.text);

  console.log('── PANEL: the owner logs in in the chat\'s own Browser tab (no Chrome window)');
  {
    // The agent opens the login page with its own tool; the owner types into the panel, which
    // reaches the SAME headless browser through the chat's mirror (chat-panel.ts, the real code).
    const o = prepareBrowserOverride(PROJ, HOME, freeLoopbackPort, { identity: B });
    const m = await new Mcp(o).init();
    const mirror = createBrowserMirror({ port: o.port, server: o.server, marker: o.marker, send: () => {} });
    const unregister = registerChatBrowser('verify-panel', mirror, () => false);
    try {
      const nav = await m.call('browser_navigate', { url: `${SITE}/form` });
      ok('the agent opens the login page in its own browser', !nav.isError, nav.text);
      const typed = await chatBrowserOp('verify-panel', { op: 'input', events: [
        { t: 'mouse', kind: 'down', x: 60, y: 60, button: 'left', clicks: 1, mods: 0 },
        { t: 'mouse', kind: 'up', x: 60, y: 60, button: 'left', clicks: 1, mods: 0 },
        { t: 'text', text: 'ownerx' },
        { t: 'key', kind: 'down', key: 'Enter', code: 'Enter', mods: 0 },
        { t: 'key', kind: 'up', key: 'Enter', code: 'Enter', mods: 0 },
      ] });
      ok('the owner\'s click and typing reach it through the Browser tab', typed.status === 200, JSON.stringify(typed));
      await sleep(1500);
      const after = await m.whoami();
      ok('the agent sees the login the owner made in the panel', after.cookie === 'sid=PANEL-ownerx', after.text);
    } finally {
      unregister();
      mirror.dispose();
    }
    // The app quitting ends the chat without a tidy close: the MCP server is terminated.
    m.p.kill('SIGTERM');
    await Promise.race([m.exited, sleep(10000)]);
    await untilFree(B, 15000);
    o.dispose();
    const next = await agentRun(B, (mm) => mm.whoami());
    ok('the panel login survives the chat being ended (a new process on the same identity sees it)', next.cookie === 'sid=PANEL-ownerx', next.text);
    const other = await agentRun(A, (mm) => mm.whoami());
    ok('…and never reaches another identity\'s browser', !String(other.cookie).includes('PANEL'), other.text);
  }

  console.log('── AC2: where the profiles are');
  const root = browsersRoot(HOME);
  const dirs = [root, profileDir(A, PROJ, HOME), profileDir(B, PROJ, HOME), profileDir(P, PROJ, HOME)];
  ok('every profile is under ~/.dreamcontext/browsers, mode 0700', dirs.every((d) => d.startsWith(join(HOME, '.dreamcontext', 'browsers')) && existsSync(d) && modeOf(d) === 0o700),
    dirs.map((d) => `${d}:${existsSync(d) ? modeOf(d).toString(8) : 'missing'}`).join(' '));
  // `.playwright-mcp/` is the MCP's own output folder (page snapshots, console logs), written in
  // its working folder exactly as before this feature; it holds no profile, cookie or login.
  const projAfter = readdirSync(PROJ).filter((n) => n !== '.playwright-mcp').sort();
  ok('the project folder holds no new file (beyond Playwright\'s own output folder, as before)', JSON.stringify(projAfter) === JSON.stringify(projBefore), JSON.stringify(readdirSync(PROJ)));
  const outDir = join(PROJ, '.playwright-mcp');
  const outNames = existsSync(outDir) ? readdirSync(outDir) : [];
  ok('…and that folder holds no profile file', outNames.every((n) => /^(page|console)-.*\.(yml|log)$/.test(n)), JSON.stringify(outNames));

  console.log('── AC4: the owner logs a member in');
  const wrapper = join(SCRATCH, 'chrome-headless.sh');
  writeFileSync(wrapper, `#!/bin/sh\nexec "${chrome}" --headless=new "$@"\n`);
  chmodSync(wrapper, 0o755);
  // A's hidden browser is running when the owner presses the card.
  const oA = prepareBrowserOverride(PROJ, HOME, freeLoopbackPort, { identity: A });
  const live = await new Mcp(oA).init();
  await live.call('browser_navigate', { url: `${SITE}/whoami` });
  ok('A\'s headless browser holds the profile', !!heldBy(A, PROJ, HOME));
  const started = Date.now();
  const login = await cli(['browser', 'login', 'ayse', `${SITE}/login`, '--project-root', PROJ], ownerEnv({ DREAMCONTEXT_CHROMIUM: wrapper }));
  const ended = Date.now();
  const said = `${login.stdout}\n${login.stderr}`;
  ok('login exits 0', login.status === 0, said);
  ok('…closing A\'s running headless browser first, and saying so', /Closed ayse's hidden browser/.test(said), said);
  ok('…returning within 5 s of the last page closing', seen.loginClosedAt > started && ended - seen.loginClosedAt < 5000, `closed->exit ${ended - seen.loginClosedAt} ms`);
  ok('…with the lock gone', !heldBy(A, PROJ, HOME));
  const relaunched = await live.whoami();
  ok('its MCP relaunches cleanly and the agent sees the login', !relaunched.isError && relaunched.cookie === 'sid=LOGIN', relaunched.text);
  await live.close(); await untilFree(A); oA.dispose();
  const nextAgent = await agentRun(A, (m) => m.whoami());
  ok('the next agent process sees the login too', nextAgent.cookie === 'sid=LOGIN', nextAgent.text);
  const inAgent = await cli(['browser', 'login', 'ayse', `${SITE}/login`, '--project-root', PROJ], { ...ownerEnv({ DREAMCONTEXT_CHROMIUM: wrapper }), CLAUDE_CODE_SESSION_ID: 'verify' });
  ok('inside an agent session it refuses and prints the run card', inAgent.status === 1 && /"type":"run"/.test(inAgent.stdout), `${inAgent.status} ${inAgent.stdout} ${inAgent.stderr}`);

  const prefsFile = join(profileDir(A, PROJ, HOME), 'Default', 'Preferences');
  ok('the five preferences are still off in the file after the login and an agent launch', prefsLocked(JSON.parse(readFileSync(prefsFile, 'utf-8'))));
  const live2 = await chromePrefs(chrome, profileDir(A, PROJ, HOME));
  // Current Chrome no longer registers `profile.password_manager_enabled` (an old name kept in the
  // file for older Chromes); password saving is `credentials_enable_service` there.
  const liveOff = live2 && live2.signin.allowed === false && live2.signin.allowed_on_next_startup === false
    && live2.credentials_enable_service === false && live2.autofill.profile_enabled === false && live2.autofill.credit_card_enabled === false
    && (live2.profile.password_manager_enabled === false || live2.profile.password_manager_enabled === undefined);
  ok('Chrome itself reports sign-in, password saving and autofill off (chrome://prefs-internals)', liveOff, JSON.stringify(live2));
  if (live2 && live2.profile.password_manager_enabled === undefined) console.log('    (this Chrome does not register profile.password_manager_enabled; credentials_enable_service is its password switch)');
  const loginDb = join(profileDir(A, PROJ, HOME), 'Default', 'Login Data');
  const sq = existsSync(loginDb) ? spawnSync('sqlite3', [loginDb, 'select count(*) from logins'], { encoding: 'utf-8' }) : null;
  ok('no password was saved', !sq || sq.error || sq.status !== 0 || sq.stdout.trim() === '0', sq?.stdout);

  console.log('── AC7: the idle close');
  {
    const o = prepareBrowserOverride(PROJ, HOME, freeLoopbackPort, { identity: A });
    const def = JSON.parse(readFileSync(o.configPath, 'utf-8')).mcpServers[o.server];
    const cfgPath = def.args[def.args.indexOf('--config') + 1];
    const cfg = JSON.parse(readFileSync(cfgPath, 'utf-8'));
    cfg.timeouts.idle = 3000;
    writeFileSync(cfgPath, JSON.stringify(cfg));
    const m = await new Mcp(o).init();
    await m.whoami();
    ok('the browser runs after a call', !!heldBy(A, PROJ, HOME));
    await sleep(7000);
    ok('…and is gone after the (shortened) idle time', !heldBy(A, PROJ, HOME) && chromePids(profileDir(A, PROJ, HOME)).length === 0);
    const back = await m.whoami();
    ok('the next call relaunches it, logged in', !back.isError && back.cookie === 'sid=LOGIN', back.text);
    await m.close(); await untilFree(A); o.dispose();
  }

  console.log('── AC10: a routine-shaped run');
  {
    const o = prepareBrowserOverride(PROJ, HOME, () => { throw new Error('a run never picks a port'); }, { identity: B, port: false });
    const def = JSON.parse(readFileSync(o.configPath, 'utf-8')).mcpServers[o.server];
    const cfg = JSON.parse(readFileSync(def.args[def.args.indexOf('--config') + 1], 'utf-8'));
    ok('no debugging port and no marker', o.port === null && o.marker === null && !(cfg.browser.launchOptions.args ?? []).some((a) => a.startsWith('--remote-debugging')), JSON.stringify(cfg));
    const m = await new Mcp(o).init();
    await m.call('browser_navigate', { url: `${SITE}/set?v=RUN` });
    await m.close(); await untilFree(B);
    o.dispose();
    ok('dispose removes the run\'s files', !existsSync(o.configPath));
    const next = await agentRun(B, (mm) => mm.whoami(), { port: false });
    ok('a cookie set by one run is seen by the next', next.cookie === 'sid=RUN', next.text);
  }

  ok('every switch is still ON (no verb flipped it)', [A, B, P].every((id) => isOn(id, PROJ, HOME)));
}

try {
  await main();
} catch (err) {
  console.error(err);
  results.push(false);
} finally {
  site.close();
  // Nothing of ours keeps running.
  try {
    const out = execFileSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf-8', maxBuffer: 32 * 1024 * 1024 });
    for (const l of out.split('\n')) if (l.includes(SCRATCH)) { try { process.kill(Number(l.trim().split(/\s+/)[0]), 'SIGKILL'); } catch { /* gone */ } }
  } catch { /* ps */ }
}
const failed = results.filter((r) => !r).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
