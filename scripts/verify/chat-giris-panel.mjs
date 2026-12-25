#!/usr/bin/env node
/**
 * A site login happens in the chat's OWN browser, in its Browser tab, never in a Chrome window
 * (owner 2026-11-29: "neden dışarda açıyorsun browser'u bu pencerede açabileceğim tool'lar yok mu").
 *
 *   npm run build && node scripts/verify/chat-giris-panel.mjs
 *   VERIFY_SHOTS=<dir> also writes result-1.png (the login page open on the right) and
 *   result-2.png (the owner logged in there), at 1800x1169 CSS pixels, 2x (the reference's width).
 *
 * WHAT IT PROVES, in the real app:
 *   1. The chat's first message carries the browser note whose login step is the panel one:
 *      open the page with `browser_navigate`, he logs in in the Browser tab, never a Chrome window.
 *   2. The agent opening the login page opens the Browser tab by itself, showing that page.
 *   3. The owner clicks and types in the Browser tab and logs in there (the real input route).
 *   4. The agent's next step, in the same browser, sees the login (its cookie reached the site).
 *   5. No Chrome window was opened: no `browser login` ran, no `run` card was drawn.
 *
 * WHAT IT DRIVES: the real dashboard server and `/ws/agent-chat`, the real React surface in
 * Chromium, a real headless Chrome on the chat's own profile and port, watched and driven by the
 * real mirror. Only `claude` is a stand-in (fake HOME), as in chat-sunum-tarayici.mjs: it plays
 * the agent following the note's login step; the note itself is the server's, read back here.
 * FAILURE POLICY: collect, don't fail fast. Exit 0 iff all checks pass.
 */

import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { createServer as createHttpServer } from 'node:http';
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(tmpdir(), 'dreamcontext-verify-chat-giris-panel');
const HOME = join(SCRATCH, 'home');
const PROJ = join(SCRATCH, 'proj');
const CLI = join(REPO, 'dist', 'index.js');
const MSGS = join(SCRATCH, 'standin-messages.jsonl');
const OWNER_KEY = 'verify-owner-key-0123456789abcdef0123456789abcdef';
const SHELL = `window.__TAURI_INTERNALS__ = { invoke: async (cmd) => (cmd === 'owner_key' ? ${JSON.stringify(OWNER_KEY)} : null), transformCallback: () => 0, metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } } }; window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };`;

// ─── a login site on this machine ───────────────────────────────────────────────────────
const LOGIN_PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>Giriş Yap</title>
<style>body{margin:0;font:16px -apple-system,sans-serif;background:#f6f6f6;color:#222}header{background:#fff;padding:18px 28px;border-bottom:1px solid #e5e5e5;font-weight:800;font-size:22px;color:#e8590c}
main{max-width:420px;margin:48px auto;background:#fff;border-radius:14px;padding:28px;box-shadow:0 2px 10px rgba(0,0,0,.06)}h1{font-size:22px;margin:0 0 6px}p{color:#666;margin:0 0 20px}
label{font-size:13px;color:#555}input{display:block;width:100%;box-sizing:border-box;font-size:20px;padding:14px;border:1px solid #ccc;border-radius:10px;margin:6px 0 18px}
button{width:100%;font-size:17px;font-weight:700;padding:14px;border:0;border-radius:10px;background:#e8590c;color:#fff}</style></head>
<body><header>market</header><main><h1>Giriş yap</h1><p>Telefon numaranla giriş yap, SMS ile gelen kodu gir.</p>
<form action="/giris-ok"><label>Telefon numarası</label><input id="tel" name="tel" autofocus inputmode="tel" placeholder="5XX XXX XX XX"><button>Devam et</button></form></main></body></html>`;
const site = createHttpServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/giris') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(LOGIN_PAGE); return; }
  if (url.pathname === '/giris-ok') {
    const tel = (url.searchParams.get('tel') ?? '').replace(/\D/g, '');
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'set-cookie': [`oturum=TEL${tel}; Max-Age=86400; Path=/; HttpOnly`] });
    res.end(`<!doctype html><meta charset="utf-8"><title>Hesabım</title><body style="margin:0;font:18px -apple-system,sans-serif;background:#f6f6f6"><header style="background:#fff;padding:18px 28px;border-bottom:1px solid #e5e5e5;font-weight:800;font-size:22px;color:#e8590c">market</header><main style="max-width:420px;margin:48px auto;background:#fff;border-radius:14px;padding:28px"><h1 style="font-size:22px;margin:0 0 8px">Hoş geldin</h1><p style="color:#2b8a3e;margin:0">Giriş yapıldı · ${tel.slice(-4).padStart(tel.length, '•')}</p></main></body>`);
    return;
  }
  if (url.pathname === '/hesap') {
    const c = /oturum=([A-Z0-9]+)/.exec(req.headers.cookie ?? '')?.[1] ?? '';
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><meta charset="utf-8"><title>Hesabım</title><body style="margin:0;font:18px -apple-system,sans-serif;background:#f6f6f6"><header style="background:#fff;padding:18px 28px;border-bottom:1px solid #e5e5e5;font-weight:800;font-size:22px;color:#e8590c">market</header><main style="max-width:420px;margin:48px auto;background:#fff;border-radius:14px;padding:28px"><h1 style="font-size:22px;margin:0 0 8px">Hesabım</h1><p style="color:${c ? '#2b8a3e' : '#c92a2a'};margin:0">${c ? 'Oturum açık' : 'Oturum yok'}</p><span id=o hidden>oturum=[${c}]</span></main></body>`);
    return;
  }
  res.writeHead(404); res.end();
});
await new Promise((r) => site.listen(0, '127.0.0.1', r));
const SITE = `http://127.0.0.1:${site.address().port}`;

// ─── the scripted `claude`: follows the note's login step ───────────────────────────────
const STANDIN = `#!${process.execPath}
const { readFileSync, appendFileSync } = require('node:fs');
const { randomUUID } = require('node:crypto');
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ARGV = process.argv.slice(2);
const flagValue = (name) => { const i = ARGV.indexOf(name); return i < 0 ? null : ARGV[i + 1]; };
const SID = flagValue('--resume') || flagValue('--session-id') || randomUUID();
function browserConfig() {
  const at = ARGV.indexOf('--mcp-config');
  for (const file of at < 0 ? [] : ARGV.slice(at + 1)) {
    let servers; try { servers = JSON.parse(readFileSync(file, 'utf-8')).mcpServers || {}; } catch { continue; }
    for (const def of Object.values(servers)) {
      const args = def.args || [];
      const c = args.indexOf('--config');
      if (c < 0) continue;
      const cfg = JSON.parse(readFileSync(args[c + 1], 'utf-8'));
      const launch = (cfg.browser.launchOptions.args || []);
      const flag = launch.find((a) => a.startsWith('--remote-debugging-port='));
      if (!flag) continue;
      const mark = launch.find((a) => a.startsWith('--dc-spawn='));
      return { port: Number(flag.split('=')[1]), marker: mark ? mark.split('=')[1] : null, userDataDir: cfg.browser.userDataDir || null };
    }
  }
  return null;
}
const pw = () => require(${JSON.stringify(join(REPO, 'node_modules', 'playwright'))}).chromium;
let ctx = null, page = null, seq = 0, busy = false;
const inbox = [];
async function tool(name, input, run) {
  const id = 'toolu_' + (++seq);
  out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } });
  const text = await run();
  out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text }] }] } });
  return text;
}
const say = (text) => out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } });
async function ensurePage() {
  if (page) return page;
  const c = browserConfig();
  const args = ['--remote-debugging-port=' + c.port, ...(c.marker ? ['--dc-spawn=' + c.marker] : [])];
  ctx = c.userDataDir
    ? await pw().launchPersistentContext(c.userDataDir, { channel: 'chrome', headless: true, args, viewport: { width: 900, height: 760 } })
    : await (await pw().launch({ channel: 'chrome', headless: true, args })).newContext({ viewport: { width: 900, height: 760 } });
  page = ctx.pages()[0] || await ctx.newPage();
  return page;
}
async function runTurn(prompt) {
  busy = true;
  out({ type: 'system', subtype: 'init', session_id: SID, model: 'claude-opus-5', cwd: process.cwd(), permissionMode: 'bypassPermissions', slash_commands: [] });
  if (/giri/i.test(prompt)) {
    await tool('mcp__playwright__browser_navigate', { url: ${JSON.stringify(`${SITE}/giris`)} }, async () => {
      const p = await ensurePage();
      await p.goto(${JSON.stringify(`${SITE}/giris`)});
      await sleep(1500);
      return 'Page URL: ' + p.url();
    });
    say('**Giriş sayfası sağdaki tarayıcıda açık.** Telefon numaranla ve SMS koduyla girişi orada yap, bitince yaz. Oturum bu tarayıcıda kalır, sonra kontrol edeceğim.');
  } else if (/tamam|bitti/i.test(prompt)) {
    const seen = await tool('mcp__playwright__browser_navigate', { url: ${JSON.stringify(`${SITE}/hesap`)} }, async () => {
      const p = await ensurePage();
      await p.goto(${JSON.stringify(`${SITE}/hesap`)});
      return await p.locator('#o').textContent();
    });
    say(/oturum=\\[TEL\\d+\\]/.test(seen) ? 'Giriş tamam, hesabın açık görünüyor. LOGGED-IN-SEEN' : 'Girişi göremedim: ' + seen);
  } else {
    say('ANSWER:' + prompt);
  }
  out({ type: 'result', subtype: 'success', is_error: false, result: 'DONE', num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 10, output_tokens: 10 }, session_id: SID });
  busy = false;
  pump();
}
let buf = '';
process.stdin.on('data', (c) => {
  buf += c.toString('utf-8');
  let nl;
  while ((nl = buf.indexOf('\\n')) !== -1) {
    const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
    if (!line) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (o.type === 'control_request' && o.request && o.request.subtype === 'interrupt') {
      out({ type: 'control_response', response: { subtype: 'success', request_id: o.request_id, response: {} } });
      continue;
    }
    if (o.type !== 'user') continue;
    const content = (o.message && o.message.content) || [];
    const texts = (typeof content === 'string' ? [content] : content.filter((b) => b.type === 'text').map((b) => b.text));
    if (!texts.length) continue;
    appendFileSync(${JSON.stringify(MSGS)}, JSON.stringify({ texts }) + '\\n');
    inbox.push(texts[0].trim()); pump();
  }
});
let pumping = false;
async function pump() {
  if (pumping || busy) return;
  const next = inbox.shift();
  if (next === undefined) return;
  pumping = true;
  try { await runTurn(next); } finally { pumping = false; }
}
process.stdin.on('end', async () => { try { if (ctx) await ctx.close(); } catch {} process.exit(0); });
`;

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
  });
}

function setupScratch() {
  rmSync(SCRATCH, { recursive: true, force: true });
  mkdirSync(join(HOME, '.dreamcontext'), { recursive: true });
  mkdirSync(join(HOME, '.local', 'bin'), { recursive: true });
  mkdirSync(join(PROJ, '_dream_context', 'state'), { recursive: true });
  writeFileSync(join(HOME, '.dreamcontext', '.secrets.json'), '{"github":{"token":"gho_fake_verify_token","login":"verify-user"}}');
  spawnSync('git', ['init', '-q'], { cwd: PROJ });
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, STANDIN);
  chmodSync(bin, 0o755);
  const add = spawnSync(process.execPath, [CLI, 'vaults', 'add', 'proj', PROJ], { env: { ...process.env, HOME }, encoding: 'utf-8' });
  if (add.status !== 0) throw new Error(`vaults add failed: ${add.stderr || add.stdout}`);
}

let SERVER_LOG_FD = 'ignore';
const serverEvents = [];
let stopping = false;
let currentServer = null;
function spawnServer(port) {
  const PATH = ['/usr/bin', '/bin', '/usr/sbin', '/sbin', dirname(process.execPath)].join(':');
  const srv = spawn(process.execPath, [CLI, 'dashboard', '--no-open', '-p', String(port)], {
    cwd: PROJ, env: { ...process.env, HOME, PATH, DREAMCONTEXT_DESKTOP: '1', DREAMCONTEXT_OWNER_KEY_STDIN: '1', DREAMCONTEXT_PARENT_PID: String(process.pid) }, stdio: ['pipe', SERVER_LOG_FD, SERVER_LOG_FD],
  });
  srv.stdin.write(`${OWNER_KEY}\n`);
  srv.stdin.on('error', () => {});
  srv.on('exit', (code, signal) => {
    serverEvents.push(`${new Date().toISOString()} server pid ${srv.pid} exited code=${code} signal=${signal}${stopping ? ' (we stopped it)' : ' (UNPLANNED: restarting)'}`);
    // Something else on this shared machine can stop a dashboard server; the check is about the
    // chat panel, so bring the same server (same port, same data) back and let the page reconnect.
    if (!stopping) setTimeout(() => { if (!stopping) currentServer = spawnServer(port); }, 500);
  });
  return srv;
}
async function startServer(port) {
  SERVER_LOG_FD = openSync(join(SCRATCH, 'server.log'), 'a');
  currentServer = spawnServer(port);
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try { const res = await fetch(`http://127.0.0.1:${port}/`); if (res.ok) return currentServer; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  stopping = true;
  currentServer.kill();
  throw new Error('dashboard server did not come up');
}

const results = [];
const ok = (label, cond, detail) => {
  results.push(!!cond);
  console.log(`${cond ? '✓' : '✗'} ${label}${!cond && detail !== undefined ? `\n    ${String(detail).slice(0, 600)}` : ''}`);
};

async function main() {
  if (!existsSync(CLI)) throw new Error('run `npm run build` first');
  const { chromium } = await import(join(REPO, 'node_modules', 'playwright', 'index.mjs'));
  setupScratch();
  const port = await freePort();
  const srv = await startServer(port);
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1800, height: 1169 }, deviceScaleFactor: 2 });
  await page.addInitScript(SHELL);
  const errors = [];
  const wsLog = [];
  page.on('websocket', (ws) => {
    const at = Date.now();
    const u = ws.url().replace(/key=[^&]+/, 'key=…');
    wsLog.push(`open ${u}`);
    ws.on('close', () => wsLog.push(`close ${u} after ${Date.now() - at}ms`));
    ws.on('socketerror', (e) => wsLog.push(`error ${u}: ${e}`));
    let n = 0;
    ws.on('framereceived', (f) => { if (n++ < 4 && /agent-chat/.test(u)) wsLog.push(`recv ${String(f.payload).slice(0, 140)}`); });
  });
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') wsLog.push(`console.${m.type()} ${m.text().slice(0, 200)}`); });
  page.on('pageerror', (e) => { errors.push(String(e)); console.log(`  [page error] ${String(e).slice(0, 160)}`); });
  const shots = process.env.VERIFY_SHOTS;
  const vis = (sel) => page.locator(`${sel}:visible`);
  const until = async (fn, ms = 20000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { if (await fn().catch(() => false)) return true; await page.waitForTimeout(150); }
    return false;
  };
  const paneText = async () => (await vis('.chat-pane').first().innerText()).replace(/\s+/g, ' ');
  const send = async (text) => {
    await vis('.chat-cmp-input').first().click();
    await vis('.chat-cmp-input').first().fill(text);
    await page.keyboard.press('Enter');
  };

  try {
    await page.goto(`http://127.0.0.1:${port}/?vault=proj`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(4000);
    for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(300); }
    if (!(await page.locator('.agent-surface.expanded').count())) {
      for (const sel of ['.agent-fab', '.agent-overlay-head', '.agent-surface']) {
        const el = page.locator(sel).first();
        if (await el.count()) { await el.click({ force: true }).catch(() => {}); await page.waitForTimeout(1500); }
        if (await page.locator('.agent-surface.expanded').count()) break;
      }
    }
    if (!(await vis('.chat-cmp-input').count())) await page.getByRole('button', { name: /Start chat/ }).click();
    ok('a chat session opens', await until(async () => (await vis('.chat-cmp-input').count()) > 0));

    console.log('── 1. the note and the login page');
    await send('artık kendi tarayıcın var, siteye girişi dener misin');
    // The session only starts with this first message, and on a loaded machine it connects late
    // (the message waits as "1 message held"); give the connection its time before judging the rest.
    await page.waitForTimeout(2500);
    const t0 = Date.now();
    const connected = await until(() => page.evaluate(() => !/Reconnecting|Connecting|message held/.test(document.body.innerText + [...document.querySelectorAll('[placeholder],[data-placeholder]')].map((e) => e.getAttribute('placeholder') ?? e.getAttribute('data-placeholder')).join(' '))), 300000);
    ok('the session connects and takes the message', connected, (await paneText()).slice(0, 300));
    console.log(`  (connected after ${Math.round((Date.now() - t0) / 1000)}s)`);
    await page.waitForTimeout(500);
    ok('the Browser tab opens by itself', await until(async () => (await vis('[data-testid="super-page-tab-browser"]').count()) === 1, 40000));
    ok('…showing the login page live', await until(async () => (await vis('[data-testid="panel-browser"] .panel-browser-picture').count()) === 1, 20000));
    const msgs = existsSync(MSGS) ? readFileSync(MSGS, 'utf-8').trim().split('\n').map((l) => JSON.parse(l)) : [];
    const note = (msgs[0]?.texts ?? []).find((t) => t.startsWith('<dc-browser')) ?? '';
    ok('the first message carries the browser note', /^<dc-browser variant=has>/.test(note), (msgs[0]?.texts ?? []).map((t) => t.slice(0, 80)).join(' | '));
    ok('…whose login step is the Browser tab, never a Chrome window first',
      note.includes('open its login page yourself with `browser_navigate`') && note.includes('Never open a Chrome window for it')
      && note.indexOf('browser_navigate` (his Browser tab') < note.indexOf('dreamcontext browser login'), note.slice(0, 1200));
    await until(async () => (await paneText()).includes('sağdaki tarayıcıda açık'));
    await page.waitForTimeout(2500);
    if (shots) await page.screenshot({ path: `${shots}/result-1.png` });

    console.log('── 2. the owner logs in in the Browser tab');
    const pic = vis('[data-testid="panel-browser"] .panel-browser-picture').first();
    const box = await pic.boundingBox();
    // The phone field sits in the card's upper half: click it, type, Enter submits.
    const frameW = 900;
    const scale = box.width / frameW;
    await page.mouse.click(box.x + (frameW / 2) * scale, box.y + 274 * scale);
    await page.waitForTimeout(400);
    await page.keyboard.type('5321234567', { delay: 40 });
    await page.waitForTimeout(400);
    await page.keyboard.press('Enter');
    const loggedIn = await until(async () => /Hesabım|Hoş geldin/.test(await pic.getAttribute('aria-label') ?? ''), 15000);
    ok('the owner\'s click, typing and Enter in the Browser tab log him in there', loggedIn, await pic.getAttribute('aria-label'));
    await send('tamam girdim');
    ok('the agent\'s next step in the same browser sees the login', await until(async () => (await paneText()).includes('LOGGED-IN-SEEN'), 30000), (await paneText()).slice(-400));
    await page.waitForTimeout(1500);
    if (shots) await page.screenshot({ path: `${shots}/result-2.png` });

    console.log('── 3. no window outside');
    const text = await paneText();
    ok('no `browser login` ran and no run card was drawn', !/browser login/.test(text) && (await vis('.chat-run-card, [data-testid="run-card"]').count()) === 0);
    ok('no page errors', errors.length === 0, errors.join(' | '));
  } catch (e) {
    console.log(`  [server events]\n${serverEvents.join('\n')}\n  [browser ws/console]\n${wsLog.slice(0, 40).join('\n')}`);
    console.log(`  [server log tail]\n${(existsSync(join(SCRATCH, 'server.log')) ? readFileSync(join(SCRATCH, 'server.log'), 'utf-8') : '').slice(-1500)}`);
    throw e;
  } finally {
    await browser.close();
    stopping = true;
    currentServer?.kill();
    site.close();
  }

  const failed = results.filter((r) => !r).length;
  if (failed) console.log(`  [server events]\n${serverEvents.join('\n')}\n  [browser ws/console]\n${wsLog.slice(0, 40).join('\n')}`);
  if (failed && existsSync(join(SCRATCH, 'server.log'))) console.log(`  [server log tail]\n${readFileSync(join(SCRATCH, 'server.log'), 'utf-8').slice(-1500)}`);
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  process.exit(failed ? 1 : 0);
}

main().catch((err) => { console.error(err); site.close(); process.exit(1); });
