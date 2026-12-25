#!/usr/bin/env node
/**
 * The agent's browser, live in the Chat pane, without ever taking the screen.
 *
 *   npm run build && npm run verify:chat-browser-live
 *
 * WHAT IT PROVES, in the real app:
 *
 *   AC11. A chat started with no Playwright server and its browser OFF still has a browser
 *      (owner 2026-11-28): the built-in server, headless, on an isolated profile, told so by the
 *      `temp` note; the owner's "youtube'u aç browser'da" is driven there, live in the chat, and a
 *      sub-agent's browser calls show live under its own card. The owner's
 *      `dreamcontext browser on` reaches it without a second ask: the next message
 *      is the first turn of a successor that carries the built-in server, with the `has` note
 *      in that turn, never written to the old process; the note rides once, and a resumed
 *      transcript that already holds it is not told again.
 *   G3 (d). A Chrome on the spawn's own port that does not carry its `--dc-spawn` marker is
 *      never shown.
 *   0. The view lives inside the last browser step of the transcript and moves with it.
 *   1. A project whose `.mcp.json` declares a (headed, by default) Playwright MCP gets a spawn
 *      that re-declares it: `--mcp-config` LAST, the same server name, `--headless`, the
 *      canonical package (a project command is never re-emitted), and a config whose launch
 *      args open a loopback CDP port.
 *   2. Nothing is drawn until the agent calls a browser tool.
 *   3. Once it does, the view in that step shows the page live: a JPEG frame, the page's
 *      title, and a SECOND page's title after the agent navigates (frames keep coming).
 *   4. A frame swap does not move the layout: the view's height is the same across pages.
 *   5. Hide collapses it to its header line; a click on the frame opens it full-window.
 *   6. The browser closing removes the view.
 *
 * WHAT IT DRIVES: the real dashboard server, the real `/ws/agent-chat` route, the real React
 * surface in Chromium, and a REAL headless Chrome on the port the server picked, watched by the
 * real mirror over CDP. Only `claude` is a stand-in (in an isolated fake HOME, see
 * chat-toolrows.mjs): it plays the agent, and drives that Chrome the way @playwright/mcp would.
 * That Playwright MCP really launches headless with this config, and that a real `claude`
 * really runs our `--mcp-config` in place of the project's, was measured separately against
 * the real CLI (src/lib/browser-override.ts header).
 *
 * FAILURE POLICY: collect, don't fail fast. Exit 0 iff all checks pass.
 */

import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { createServer as createHttpServer } from 'node:http';
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(tmpdir(), 'dreamcontext-verify-chat-browser-live');
const HOME = join(SCRATCH, 'home');
const PROJ = join(SCRATCH, 'proj');
// Every spawn of the stand-in appends one line {pid, argv}; every user message it reads, one
// line {pid, texts} (texts[0] is the owner's words, later blocks are what the server adds).
const SPAWNS = join(SCRATCH, 'standin-spawns.jsonl');
const MSGS = join(SCRATCH, 'standin-messages.jsonl');

// ─── the scripted `claude` ────────────────────────────────────────────────────────────
const STANDIN = `#!${process.execPath}
const { appendFileSync, mkdirSync, readFileSync } = require('node:fs');
const { join } = require('node:path');
const { randomUUID } = require('node:crypto');
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ARGV = process.argv.slice(2);
appendFileSync(${JSON.stringify(SPAWNS)}, JSON.stringify({ pid: process.pid, argv: ARGV }) + '\\n');

// The conversation id the server gave it, and a transcript where claude keeps one, so a
// respawn in place resumes it and the server reads back which browser note it holds.
const flagValue = (name) => { const i = ARGV.indexOf(name); return i < 0 ? null : ARGV[i + 1]; };
const SID = flagValue('--resume') || flagValue('--session-id') || randomUUID();
const TDIR = join(process.env.HOME, '.claude', 'projects', '-verify-proj');
mkdirSync(TDIR, { recursive: true });
const TRANSCRIPT = join(TDIR, SID + '.jsonl');

// The browser, read the way @playwright/mcp would: the --config its server definition names.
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

let ctx = null, page = null, impostor = null, seq = 0, busy = false;
const inbox = [];
const page1 = 'data:text/html,' + encodeURIComponent('<title>Verify page one</title><body style="margin:0;background:#3a6;color:#fff;font:80px sans-serif">PAGE ONE</body>');
const page2 = 'data:text/html,' + encodeURIComponent('<title>Verify page two</title><body style="margin:0;background:#a36;color:#fff;font:80px sans-serif">PAGE TWO</body>');

// As @playwright/mcp launches it: the spawn's profile (or none: isolated), its port and marker.
async function launchCtx(c, viewport) {
  const args = ['--remote-debugging-port=' + c.port, ...(c.marker ? ['--dc-spawn=' + c.marker] : [])];
  const o = { channel: 'chrome', headless: true, args, ...(viewport ? { viewport } : {}) };
  return c.userDataDir ? pw().launchPersistentContext(c.userDataDir, o) : (await pw().launch(o)).newContext(viewport ? { viewport } : {});
}
const SITE = () => 'http://127.0.0.1:' + readFileSync(${JSON.stringify(join(SCRATCH, 'site-port'))}, 'utf-8').trim();

async function tool(name, input, run) {
  const id = 'toolu_' + (++seq);
  out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } });
  const text = await run();
  out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text }] }] } });
}

async function runTurn(prompt) {
  busy = true;
  out({ type: 'system', subtype: 'init', session_id: SID, model: 'claude-opus-5', cwd: process.cwd(), permissionMode: 'bypassPermissions', slash_commands: [] });
  if (prompt === 'BROWSE') {
    await tool('mcp__playwright__browser_navigate', { url: 'page one' }, async () => {
      // As @playwright/mcp launches it: the spawn's profile, its port and its marker
      // (Playwright itself adds --enable-automation, which keeps the command line readable).
      const c = browserConfig();
      const args = ['--remote-debugging-port=' + c.port, ...(c.marker ? ['--dc-spawn=' + c.marker] : [])];
      ctx = c.userDataDir
        ? await pw().launchPersistentContext(c.userDataDir, { channel: 'chrome', headless: true, args })
        : await (await pw().launch({ channel: 'chrome', headless: true, args })).newContext();
      page = ctx.pages()[0] || await ctx.newPage();
      await page.goto(page1);
      await sleep(3000);
      return 'navigated';
    });
    out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'ON-PAGE-ONE' }] } });
  } else if (/youtube/i.test(prompt)) {
    // The owner's own words from his screenshot (2026-11-28): the agent's playwright tools.
    const q = 'https://www.youtube.com/results?search_query=' + encodeURIComponent('müge anlı');
    await tool('mcp__playwright__browser_navigate', { url: q }, async () => {
      ctx = await launchCtx(browserConfig(), { width: 1280, height: 720 });
      page = ctx.pages()[0] || await ctx.newPage();
      await page.goto(q).catch(() => {});
      await sleep(6000);
      return 'navigated';
    });
    out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'ON-YOUTUBE' }] } });
  } else if (prompt === 'CLOSE-YT') {
    await tool('mcp__playwright__browser_close', {}, async () => { await ctx.close(); ctx = null; await sleep(800); return 'closed'; });
    out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'YT-CLOSED' }] } });
  } else if (prompt === 'SUBBROWSE') {
    // A sub-agent (Agent tool) drives the same chat's browser: its calls carry parent_tool_use_id.
    const agentId = 'toolu_agent_' + (++seq);
    out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: agentId, name: 'Agent', input: { description: 'Browse page one', prompt: 'Open page one.', subagent_type: 'general-purpose' } }] } });
    out({ type: 'system', subtype: 'task_started', task_id: 'sub-browse', tool_use_id: agentId, task_type: 'local_agent', subagent_type: 'general-purpose', description: 'Browse page one', prompt: 'Open page one.' });
    const subId = 'toolu_' + (++seq);
    out({ type: 'assistant', parent_tool_use_id: agentId, message: { role: 'assistant', content: [{ type: 'tool_use', id: subId, name: 'mcp__playwright__browser_navigate', input: { url: 'page one' } }] } });
    ctx = await launchCtx(browserConfig());
    page = ctx.pages()[0] || await ctx.newPage();
    await page.goto(page1);
    await sleep(5000);
    out({ type: 'user', parent_tool_use_id: agentId, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: subId, content: [{ type: 'text', text: 'navigated' }] }] } });
    out({ type: 'system', subtype: 'task_notification', task_id: 'sub-browse', tool_use_id: agentId, status: 'completed', summary: 'Browse page one' });
    out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: agentId, content: [{ type: 'text', text: 'Page one is open.' }] }] } });
    out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'SUB-BROWSED' }] } });
  } else if (prompt === 'PAR-A' || prompt === 'PAR-B') {
    // Two chats at once (owner 2026-11-28: agent A on one tab, agent B on another): each spawn
    // drives the Chrome on its OWN port, held open long enough for both to be seen together.
    const target = prompt === 'PAR-A' ? page1 : page2;
    await tool('mcp__playwright__browser_navigate', { url: prompt }, async () => {
      const c = browserConfig();
      ctx = await launchCtx(c);
      page = ctx.pages()[0] || await ctx.newPage();
      await page.goto(target);
      appendFileSync(${JSON.stringify(join(SCRATCH, 'par-ports.jsonl'))}, JSON.stringify({ pid: process.pid, port: c.port, prompt, profile: c.userDataDir }) + '\\n');
      await sleep(25000);
      await ctx.close(); ctx = null;
      return 'navigated';
    });
    out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'PAR-DONE-' + prompt }] } });
  } else if (prompt === 'LOGIN') {
    // A site login: the site sets a lasting cookie; then the agent closes its browser.
    await tool('mcp__playwright__browser_navigate', { url: 'login' }, async () => {
      ctx = await launchCtx(browserConfig(), { width: 1280, height: 720 });
      page = ctx.pages()[0] || await ctx.newPage();
      await page.goto(SITE() + '/login');
      await sleep(4000);
      return 'logged in';
    });
    await tool('mcp__playwright__browser_close', {}, async () => { await ctx.close(); ctx = null; await sleep(800); return 'closed'; });
    out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'LOGGED-IN' }] } });
  } else if (prompt === 'WHOAMI') {
    await tool('mcp__playwright__browser_navigate', { url: 'home' }, async () => {
      ctx = await launchCtx(browserConfig(), { width: 1280, height: 720 });
      page = ctx.pages()[0] || await ctx.newPage();
      await page.goto(SITE() + '/');
      await sleep(5000);
      return 'home';
    });
    out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'WHOAMI-DONE' }] } });
  } else if (prompt === 'NEXT') {
    await tool('mcp__playwright__browser_navigate', { url: 'page two' }, async () => { await page.goto(page2); await sleep(2000); return 'navigated'; });
    out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'ON-PAGE-TWO' }] } });
  } else if (prompt === 'CLOSE') {
    await tool('mcp__playwright__browser_close', {}, async () => { await ctx.close(); ctx = null; await sleep(800); return 'closed'; });
    out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'BROWSER-CLOSED' }] } });
  } else if (prompt === 'IMPOSTOR') {
    // Another Chrome on the very port this spawn was given, but not launched by it: no marker.
    await tool('mcp__playwright__browser_navigate', { url: 'impostor' }, async () => {
      impostor = await pw().launch({ channel: 'chrome', headless: true, args: ['--remote-debugging-port=' + browserConfig().port] });
      const p = await impostor.newPage();
      await p.goto(page1);
      await sleep(8000);
      await impostor.close(); impostor = null;
      return 'navigated';
    });
    out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'IMPOSTOR-DONE' }] } });
  } else {
    out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'ANSWER:' + prompt }] } });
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
    appendFileSync(${JSON.stringify(MSGS)}, JSON.stringify({ pid: process.pid, texts }) + '\\n');
    appendFileSync(TRANSCRIPT, JSON.stringify({ type: 'user', sessionId: SID, message: { role: 'user', content: texts.map((t) => ({ type: 'text', text: t })) } }) + '\\n');
    // The owner's words are the FIRST block; what the server adds (the browser note) follows.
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
process.stdin.on('end', async () => {
  try { if (ctx) await ctx.close(); } catch {}
  try { if (impostor) await impostor.close(); } catch {}
  process.exit(0);
});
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
  writeFileSync(join(HOME, '.dreamcontext', '.secrets.json'),
    '{"github":{"token":"gho_fake_verify_token","login":"verify-user"}}');
  spawnSync('git', ['init', '-q'], { cwd: PROJ });
  // No `.mcp.json` yet: the chat starts with no Playwright server at all (AC11).

  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, STANDIN);
  chmodSync(bin, 0o755);

  const add = spawnSync(process.execPath, [join(REPO, 'dist', 'index.js'), 'vaults', 'add', 'proj', PROJ],
    { env: { ...process.env, HOME }, encoding: 'utf-8' });
  if (add.status !== 0) throw new Error(`vaults add failed: ${add.stderr || add.stdout}`);
}

// The project's own Playwright MCP, as most projects declare it: headed by default.
function writeProjectMcp() {
  writeFileSync(join(PROJ, '.mcp.json'), JSON.stringify({
    mcpServers: { playwright: { type: 'stdio', command: 'npx', args: ['-y', '@playwright/mcp@latest'] } },
  }));
}

const readJsonl = (file) => existsSync(file)
  ? readFileSync(file, 'utf-8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
// Chat processes only: the server also runs `claude auth status` and the like.
const spawns = () => readJsonl(SPAWNS).filter((s) => s.argv.includes('--input-format'));
const messages = () => readJsonl(MSGS);
/** The message whose owner words are exactly `words`, or undefined. */
const msgOf = (words) => messages().filter((m) => m.texts[0].trim() === words);
const noteOf = (m) => (m?.texts ?? []).slice(1).find((t) => t.startsWith('<dc-browser variant='))?.match(/^<dc-browser variant=(\w+)>/)?.[1] ?? null;
/** The `playwright` server a spawn carries, from its LAST --mcp-config file, and every file. */
function playwrightOf(spawn) {
  const argv = spawn?.argv ?? [];
  const at = argv.indexOf('--mcp-config');
  const files = at < 0 ? [] : argv.slice(at + 1).filter((f) => !f.startsWith('--'));
  const defs = files.map((f) => { try { return JSON.parse(readFileSync(f, 'utf-8')).mcpServers?.playwright ?? null; } catch { return null; } });
  return { last: defs[defs.length - 1] ?? null, any: defs.some(Boolean) };
}

/** The CLI the owner runs from a run card: the fake HOME, no agent-session variables. */
function ownerCli(args) {
  const env = { ...process.env, HOME };
  for (const k of ['CLAUDE_CODE_SESSION_ID', 'CLAUDECODE', 'DREAMCONTEXT_AGENT_TOOL', 'CODEX_THREAD_ID', 'CODEX_SESSION_ID']) delete env[k];
  return spawnSync(process.execPath, [join(REPO, 'dist', 'index.js'), ...args], { env, encoding: 'utf-8' });
}

async function startServer(port) {
  const PATH = ['/usr/bin', '/bin', '/usr/sbin', '/sbin', dirname(process.execPath)].join(':');
  const srv = spawn(process.execPath, [join(REPO, 'dist', 'index.js'), 'dashboard', '--no-open', '-p', String(port)], {
    cwd: PROJ,
    env: { ...process.env, HOME, PATH, DREAMCONTEXT_DESKTOP: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/`);
      if (res.ok) return srv;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  srv.kill();
  throw new Error('dashboard server did not come up');
}

/** The playwright config a server definition names. */
const configOfDef = (def) => { try { return def ? JSON.parse(readFileSync(def.args[def.args.indexOf('--config') + 1], 'utf-8')) : null; } catch { return null; } };
const noteText = (m) => (m?.texts ?? []).slice(1).find((t) => t.startsWith('<dc-browser')) ?? '';
const PROFILE_RE = /\/\.dreamcontext\/browsers\/projects\/[0-9a-f]+\/project$/;

// A tiny site the agent logs into: /login sets a lasting cookie, / greets by it in its title.
const siteHits = [];
let siteCookies = [];
function startSite() {
  return new Promise((resolve) => {
    const srv = createHttpServer((req, res) => {
      siteHits.push(req.url);
      const cookie = String(req.headers.cookie ?? '');
      siteCookies.push(cookie);
      if (req.url === '/login') {
        res.writeHead(302, { 'Set-Cookie': 'dc_login=mehmet; Max-Age=86400; Path=/; SameSite=Lax', Location: '/' });
        res.end();
        return;
      }
      const who = /dc_login=([^;]+)/.exec(cookie)?.[1];
      const title = who ? `Girişli: ${who}` : 'Giriş yok';
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<title>${title}</title><body style="margin:0;display:grid;place-items:center;height:100vh;background:${who ? '#1f7a4d' : '#7a1f2b'};color:#fff;font:64px sans-serif">${title}</body>`);
    });
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });
}

const results = [];
const ok = (label, cond, detail) => {
  results.push(!!cond);
  console.log(`${cond ? '✓' : '✗'} ${label}${!cond && detail !== undefined ? `\n    ${String(detail).slice(0, 400)}` : ''}`);
};

async function main() {
  if (!existsSync(join(REPO, 'dist', 'index.js'))) throw new Error('run `npm run build` first');
  setupScratch();
  const port = await freePort();
  let srv = await startServer(port);
  const site = await startSite();
  writeFileSync(join(SCRATCH, 'site-port'), String(site.address().port));
  const { chromium } = await import(join(REPO, 'node_modules', 'playwright', 'index.mjs'));
  const browser = await chromium.launch();
  // 980: a pane under 760 px keeps the view inside its step; a wider desktop pane shows it in the right panel.
  const page = await browser.newPage({ viewport: { width: Number(process.env.VERIFY_WIDTH) || 980, height: Number(process.env.VERIFY_HEIGHT) || (Number(process.env.VERIFY_WIDTH) < 600 ? 844 : 1000) } });
  page.on('pageerror', (e) => console.log(`  [page error] ${String(e).slice(0, 160)}`));
  page.on('console', (m) => { if (m.type() === 'error') console.log(`  [console error] ${m.text().slice(0, 160)}`); });
  page.on('response', (r) => { if (r.status() >= 400) console.log(`  [failed request] ${r.status()} ${r.url().slice(0, 160)}`); });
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

  /** Opens the project's chat in `pg`; `fresh` starts a NEW chat (a second window, or after a restart). */
  const openChat = async (pg, fresh = false) => {
    await pg.goto(`http://127.0.0.1:${port}/?vault=proj`, { waitUntil: 'domcontentloaded' });
    await pg.waitForTimeout(4000);
    for (let i = 0; i < 3; i++) { await pg.keyboard.press('Escape'); await pg.waitForTimeout(300); }
    // The chat lives in the agent surface: open it the way the first window did.
    if (!(await pg.locator('.agent-surface.expanded').count())) {
      for (const sel of ['.agent-fab', '.agent-overlay-head', '.agent-surface']) {
        const el = pg.locator(sel).first();
        if (await el.count()) { await el.click({ force: true }).catch(() => {}); await pg.waitForTimeout(1500); }
        if (await pg.locator('.agent-surface.expanded').count()) break;
      }
    }
    if (pg !== page || fresh) {
      // A second window first shows the open chat ("open on your phone"): start a NEW one.
      const nb = pg.locator('.agent-add-btn:visible').first();
      await nb.waitFor({ state: 'visible', timeout: 10000 }).catch(() => {});
      if (await nb.count()) { await nb.click().catch(() => {}); await pg.waitForTimeout(2000); }
    }
    if (!(await pg.locator('.chat-cmp-input:visible').count())) await pg.getByRole('button', { name: /Start chat/ }).click().catch(() => {});
    try { await pg.locator('.chat-cmp-input:visible').first().waitFor({ timeout: 20000 }); } catch (err) {
      if (shots) await pg.screenshot({ path: `${shots}/debug-openchat.png` }).catch(() => {});
      throw err;
    }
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
    ok('a chat session opens against the real WS route', await until(async () => (await vis('.chat-cmp-input').count()) > 0));

    console.log('── AC11: every chat has a browser, on its own kept profile by default');
    await send('HELLO');
    const answered = await until(async () => (await paneText()).includes('ANSWER:HELLO'));
    if (!answered && shots) await page.screenshot({ path: `${shots}/debug-hello.png` });
    ok('the stand-in answered', answered);
    const s1 = spawns()[0];
    const pw1 = playwrightOf(s1).last;
    const cfg1 = configOfDef(pw1);
    ok('a project with no Playwright server: the spawn still carries the built-in, headless',
      spawns().length === 1 && pw1 && pw1.command === 'npx' && pw1.args[1] === '@playwright/mcp@latest' && pw1.args.includes('--headless'),
      JSON.stringify(spawns().map((s) => s.argv)));
    ok("…on the project's own kept profile, by default (no `browser on` needed), with a loopback CDP door",
      PROFILE_RE.test(String(cfg1?.browser?.userDataDir ?? '')) && !cfg1?.browser?.isolated && /^--remote-debugging-port=\d+$/.test(cfg1?.browser?.launchOptions?.args?.[0] ?? ''),
      JSON.stringify(cfg1));
    const helloNote = noteText(msgOf('HELLO')[0]);
    ok('…and its first message says it has a kept browser the owner watches, to use unless he asks for a script by name (the has note)',
      noteOf(msgOf('HELLO')[0]) === 'has' && helloNote.includes('use THESE tools') && helloNote.includes('unless the owner explicitly asks for that by name'), helloNote);

    console.log("── the owner's ask from his screenshot, live in the chat");
    const YT = "youtube'u aç browser'da ve müge anlıyı arat";
    await send(YT);
    ok('the live view opens in the browser step', await until(async () => (await vis('.chat-browser').count()) === 1, 25000));
    ok('…showing YouTube', await until(async () => /youtube/i.test(await vis('.chat-browser-window').first().innerText()), 15000),
      await vis('.chat-browser-window').first().innerText().catch(() => ''));
    await until(async () => (await paneText()).includes('ON-YOUTUBE'), 15000);
    await page.waitForTimeout(1500);
    if (shots) await page.screenshot({ path: `${shots}/result-1.png` });
    await send('CLOSE-YT');
    ok('…and it goes once the agent closes the browser', await until(async () => (await page.locator('.chat-browser').count()) === 0, 15000));
    await until(async () => (await paneText()).includes('YT-CLOSED'), 10000);

    console.log("── a sub-agent's browser, live under its card");
    await send('SUBBROWSE');
    ok("a sub-agent's browser call shows the live view", await until(async () => (await vis('.chat-browser').count()) === 1, 25000));
    const subHost = await page.evaluate(() => {
      const v = document.querySelector('.chat-browser');
      const prev = v?.closest('.chat-browser-slot')?.previousElementSibling;
      return { inToolcard: !!v?.closest('.chat-toolcard'), afterCard: prev ? prev.className : null };
    });
    ok('…right under its sub-agent card, never in a tool row', !subHost.inToolcard && /chat-subagents/.test(subHost.afterCard ?? ''), JSON.stringify(subHost));
    ok('…showing the page the sub-agent opened', await until(async () => (await vis('.chat-browser-title').innerText()) === 'Verify page one', 10000));
    if (shots) await page.screenshot({ path: `${shots}/result-2.png` });
    await until(async () => (await paneText()).includes('SUB-BROWSED'), 15000);
    await send('CLOSE-YT');
    await until(async () => (await page.locator('.chat-browser').count()) === 0, 15000);
    await until(async () => (await paneText()).split('YT-CLOSED').length > 2, 10000);

    console.log('── two agents at once, each in its own browser (both spawned BEFORE either browses)');
    {
      // Chat B is opened and answers once while nobody's Chrome holds the kept profile (A closed
      // its browser above): the profile is decided at spawn, so B must still not get A's.
      const ctx2 = await browser.newContext({ viewport: { width: Number(process.env.VERIFY_WIDTH) || 980, height: Number(process.env.VERIFY_HEIGHT) || 1000 } });
      const p2 = await ctx2.newPage();
      const before = spawns().length;
      await openChat(p2);
      const send2 = async (text) => {
        await p2.locator('.chat-cmp-input:visible').first().click();
        await p2.locator('.chat-cmp-input:visible').first().fill(text);
        await p2.keyboard.press('Enter');
      };
      await send2('HELLO-B');
      const pane2 = async () => (await p2.locator('.chat-pane:visible').first().innerText()).replace(/\s+/g, ' ');
      ok('chat B is spawned and answers while no Chrome holds the profile', await until(async () => (await pane2()).includes('ANSWER:HELLO-B'), 30000) && spawns().length === before + 1);
      ok("…and B is told its logins are not kept (the temp note): A's live session has the kept profile", noteOf(msgOf('HELLO-B')[0]) === 'temp', JSON.stringify(msgOf('HELLO-B')));
      // Now both browse at once.
      await send('PAR-A');
      await send2('PAR-B');
      const titleOf = (pg) => pg.locator('.chat-browser-title:visible').first().innerText().catch(() => '');
      const both = await until(async () => (await titleOf(page)) === 'Verify page one' && (await titleOf(p2)) === 'Verify page two', 30000);
      const par = readJsonl(join(SCRATCH, 'par-ports.jsonl'));
      const parA = par.find((e) => e.prompt === 'PAR-A');
      const parB = par.find((e) => e.prompt === 'PAR-B');
      ok('two chats browse AT THE SAME TIME, each live in its own window: A on page one, B on page two', both,
        JSON.stringify({ a: await titleOf(page), b: await titleOf(p2), par }));
      ok('…from two processes on two different browsers: A on the kept profile, B isolated (neither takes the other\'s tab)',
        par.length === 2 && parA && parB && parA.pid !== parB.pid && parA.port !== parB.port && PROFILE_RE.test(String(parA.profile ?? '')) && !parB.profile && spawns().length === before + 1,
        JSON.stringify(par));
      ok('…and no call failed with "already in use"', !(await pane2()).includes('already in use') && !(await paneText()).includes('already in use'));
      if (shots) {
        await page.screenshot({ path: `${shots}/result-3a.png` });
        await p2.screenshot({ path: `${shots}/result-3b.png` });
      }
      ok('…and the first chat finishes its turn before the next ask', await until(async () => (await paneText()).includes('PAR-DONE-PAR-A'), 60000));
      // Chat B is done: close its session (its tab), so the restart below reopens only chat A's
      // world and the login check never lands in B's isolated, by-design cookie-less browser.
      await p2.getByRole('button', { name: /^Close Chat 2$/ }).first().click().catch(() => {});
      await p2.waitForTimeout(1500);
      await ctx2.close();
      ok("…chat B's session is closed before the restart", await until(async () => (await page.getByRole('tab', { name: /Chat 2/ }).count()) === 0, 15000));
    }

    console.log('── the login is kept: browser closed, chat closed, app restarted');
    await send('LOGIN');
    ok('the agent logs in on a site, which sets a lasting cookie, then closes its browser',
      await until(async () => (await paneText()).includes('LOGGED-IN'), 40000) && siteHits.includes('/login'), (await paneText()).slice(-400));
    const profileDir = String(cfg1?.browser?.userDataDir ?? '');
    const cookieFile = [join(profileDir, 'Default', 'Network', 'Cookies'), join(profileDir, 'Default', 'Cookies')].find((f) => existsSync(f));
    ok('…the cookie is written into the kept profile on disk', !!cookieFile && readFileSync(cookieFile).includes('dc_login'), cookieFile ?? profileDir);
    // The app restarts: the server and every chat process end; a NEW chat starts after it.
    srv.kill();
    await new Promise((r) => setTimeout(r, 2500));
    srv = await startServer(port);
    // The SAME chat comes back after the restart (its tab resumes, as the owner finds it), and
    // its agent is the one that browses: a NEW chat would rightly be told its logins are not kept
    // (the resumed one holds the profile).
    await openChat(page);
    await send('WHOAMI');
    ok('after the restart a new chat process browses the site', await until(async () => (await paneText()).includes('WHOAMI-DONE'), 30000) && msgOf('WHOAMI')[0]?.pid !== msgOf('LOGIN')[0]?.pid);
    ok('…still logged in: the site read the kept cookie', await until(async () => (await vis('.chat-browser-title').first().innerText().catch(() => '')) === 'Girişli: mehmet', 15000),
      `${await vis('.chat-browser-title').first().innerText().catch(() => '')} | ${JSON.stringify(siteCookies)}`);
    console.log(`  profile: ${profileDir}`);
    if (shots) await page.screenshot({ path: `${shots}/result-4.png` });
    // The agent is done with the site: it closes its browser, as the owner's `browser off` below
    // (rightly) refuses to delete a profile a Chrome still has open.
    await send('CLOSE-YT');
    await until(async () => (await page.locator('.chat-browser').count()) === 0, 15000);
    await page.waitForTimeout(1500);

    console.log('── the owner turns it off, and on again');
    const off = ownerCli(['browser', 'off', '--project', '--project-root', PROJ]);
    ok('`browser off` removes the profile with its logins and leaves it off', off.status === 0 && /stays off/.test(off.stdout), `${off.stdout}\n${off.stderr}`);
    await send('HELLO2');
    ok('the next message is answered', await until(async () => (await paneText()).includes('ANSWER:HELLO2'), 30000));
    const sOff = spawns()[spawns().length - 1];
    const cfgOff = configOfDef(playwrightOf(sOff).last);
    ok('…by a successor on an isolated browser (no profile), told so (temp)', cfgOff?.browser?.isolated === true && !cfgOff?.browser?.userDataDir && noteOf(msgOf('HELLO2')[0]) === 'temp',
      JSON.stringify({ cfgOff, note: msgOf('HELLO2') }));
    const on = ownerCli(['browser', 'on', '--project', '--project-root', PROJ]);
    ok('`browser on` turns it back on', on.status === 0, `${on.stdout}\n${on.stderr}`);
    await send('HELLO3');
    ok('…and the next message goes to a successor on the kept profile again (has)', await until(async () => (await paneText()).includes('ANSWER:HELLO3'), 30000)
      && PROFILE_RE.test(String(configOfDef(playwrightOf(spawns()[spawns().length - 1]).last)?.browser?.userDataDir ?? '')) && noteOf(msgOf('HELLO3')[0]) === 'has', JSON.stringify(msgOf('HELLO3')));
    await send('HELLO4');
    ok('a second message to the same process carries no note again', await until(async () => (await paneText()).includes('ANSWER:HELLO4'), 20000) && noteOf(msgOf('HELLO4')[0]) === null, JSON.stringify(msgOf('HELLO4')));

    console.log('── the spawn');
    // The project now declares its own (headed) Playwright: the next frame goes to a successor
    // that re-declares it, on the project's profile.
    writeProjectMcp();
    ok('nothing is drawn before the agent browses', (await page.locator('.chat-browser').count()) === 0);
    await send('BROWSE');
    ok('the live view appears once the agent calls a browser tool',
      await until(async () => (await vis('.chat-browser').count()) === 1, 25000));
    const s3 = spawns()[spawns().length - 1]; // the successor BROWSE went to
    const def = playwrightOf(s3).last;
    ok('the spawn carries --mcp-config, last on the line, with the project server\'s NAME', !!def, JSON.stringify(s3?.argv));
    ok('…as the canonical package, headless, never the project\'s own command line',
      def && def.command === 'npx' && def.args[0] === '-y' && def.args[1] === '@playwright/mcp@latest' && def.args.includes('--headless'),
      JSON.stringify(def));
    const cfg = def ? JSON.parse(readFileSync(def.args[def.args.indexOf('--config') + 1], 'utf-8')) : null;
    const launch = cfg?.browser?.launchOptions?.args ?? [];
    ok('…whose config opens a loopback CDP port', /^--remote-debugging-port=\d+$/.test(launch[0] ?? ''), JSON.stringify(cfg));
    ok('…followed by this spawn\'s marker', /^--dc-spawn=[0-9a-f]{32}$/.test(launch[1] ?? ''), JSON.stringify(launch));
    const homeReal = realpathSync(HOME);
    const udd = String(cfg?.browser?.userDataDir ?? '');
    ok('…on the project\'s own profile under ~/.dreamcontext/browsers',
      (udd.startsWith(homeReal) || udd.startsWith(HOME)) && /\/\.dreamcontext\/browsers\/projects\/[0-9a-f]+\/project$/.test(udd), udd);
    ok('…closing it after ten idle minutes', cfg?.timeouts?.idle === 600000, JSON.stringify(cfg?.timeouts));
    ok('…and the message is no note again: the resumed transcript already holds it', msgOf('BROWSE').length === 1 && noteOf(msgOf('BROWSE')[0]) === null,
      JSON.stringify(msgOf('BROWSE')));

    console.log('── live');
    // The page's own background, read off the drawn picture (bottom right, clear of the words).
    const drawnBg = () => vis('.chat-browser-picture[data-frame]').first()
      .evaluate((c) => [...c.getContext('2d').getImageData(c.width - 20, c.height - 20, 1, 1).data].slice(0, 3), null, { timeout: 2000 }).catch(() => []);
    const isBg = (got, want) => got.length === 3 && got.every((v, i) => Math.abs(v - want[i]) <= 12);
    ok('it shows a real frame (page one, from the screencast)', await until(async () => isBg(await drawnBg(), [0x33, 0xaa, 0x66]), 10000), JSON.stringify(await drawnBg()));
    ok('it names the page it shows by its TITLE, not its address', await until(async () => (await vis('.chat-browser-title').innerText()) === 'Verify page one', 10000),
      await vis('.chat-browser-address').innerText().catch(() => ''));
    // The box's ratio comes from the frame's metadata, before the image decodes; it must be the
    // ratio of the picture that then arrives, or every frame letterboxes.
    const fit = await vis('.chat-browser-frame').first().evaluate(async (e) => {
      const img = e.querySelector('canvas');
      const r = e.getBoundingClientRect();
      return { box: r.width / r.height, image: img.width / img.height, natural: [img.width, img.height] };
    });
    ok('the box reserves the ratio of the picture it shows', Math.abs(fit.box - fit.image) < 0.01, JSON.stringify(fit));
    // Where it lives (owner pick 2026-10-09): inside the browser step that drives it, the LAST
    // one, and only there.
    const hostIndex = () => page.evaluate(() => {
      const steps = [...document.querySelectorAll('.chat-toolcard[data-tool^="mcp__playwright__"]')].filter((e) => e.offsetParent);
      return { steps: steps.length, at: steps.findIndex((e) => e.querySelector('.chat-browser')), views: document.querySelectorAll('.chat-browser').length };
    });
    const h1host = await hostIndex();
    ok('…inside the Playwright step that drives it, and nowhere else', h1host.views === 1 && h1host.at === h1host.steps - 1, JSON.stringify(h1host));
    // The picture fills its box: no empty bands beside a frame narrower than the pane.
    const fill = await vis('.chat-browser-frame').first().evaluate((e) => {
      const box = e.getBoundingClientRect();
      const stage = e.parentElement.getBoundingClientRect();
      const img = e.querySelector('canvas');
      const scale = Math.min(box.width / img.width, box.height / img.height);
      return { box: [Math.round(box.width), Math.round(box.height)], stage: Math.round(stage.width),
        drawn: [Math.round(img.width * scale), Math.round(img.height * scale)], natural: [img.width, img.height] };
    });
    const hug = await vis('.chat-browser-window').first().evaluate((w) => ({
      window: Math.round(w.getBoundingClientRect().width),
      frame: Math.round(w.querySelector('.chat-browser-frame').getBoundingClientRect().width),
    }));
    ok('the window hugs the page: as wide as the frame (plus its border), no bands', Math.abs(hug.window - hug.frame) <= 2, JSON.stringify(hug));
    ok('the picture fills its box, no empty bands beside it',
      Math.abs(fill.drawn[0] - fill.box[0]) <= 2 && Math.abs(fill.drawn[1] - fill.box[1]) <= 2, JSON.stringify(fill));
    if (shots) await vis('.chat-pane').first().screenshot({ path: `${shots}/browser-live-one.png` });
    if (shots) await page.screenshot({ path: `${shots}/page-live-${process.env.VERIFY_WIDTH || 980}.png` });
    const h1 = await vis('.chat-browser').first().evaluate((e) => e.getBoundingClientRect().height);

    await until(async () => (await paneText()).includes('ON-PAGE-ONE'));
    await send('NEXT');
    ok('the view follows the agent to the next page, live',
      await until(async () => (await vis('.chat-browser-title').innerText()) === 'Verify page two', 15000),
      `${await vis('.chat-browser-address').innerText().catch(() => '')} | pane: ${(await paneText()).slice(-300)}`);
    ok('…with page two\'s picture, not the old one', await until(async () => isBg(await drawnBg(), [0xaa, 0x33, 0x66]), 10000), JSON.stringify(await drawnBg()));
    const h2host = await hostIndex();
    ok('…and it moved with the agent into the NEW step, leaving the old one plain',
      h2host.views === 1 && h2host.steps >= 2 && h2host.at === h2host.steps - 1, JSON.stringify(h2host));
    const h2 = await vis('.chat-browser').first().evaluate((e) => e.getBoundingClientRect().height);
    ok('a frame swap does not move the layout (same height across pages)', Math.abs(h1 - h2) <= 1, `${h1} → ${h2}`);
    if (shots) await vis('.chat-pane').first().screenshot({ path: `${shots}/browser-live-two.png` });

    console.log('── controls');
    await vis('.chat-browser-stage').first().click();
    ok('a click on the frame opens it full-window', await until(async () => (await vis('.image-viewer').count()) === 1, 5000));
    await page.keyboard.press('Escape');
    await until(async () => (await vis('.image-viewer').count()) === 0, 5000);
    ok('it is drawn as a window: three lights and an address bar',
      (await vis('.chat-browser-light').count()) === 3 && (await vis('.chat-browser-address').count()) === 1);
    const collapsedOK = async () => (await vis('.chat-browser-stage').count()) === 0 && (await vis('.chat-browser-bar').count()) === 1;
    const expandedOK = async () => (await vis('.chat-browser-stage').count()) === 1;
    await vis('.chat-browser-light[data-light="min"]').first().click();
    ok('the yellow light rolls the window up to its title bar', await until(collapsedOK, 5000));
    if (shots) await vis('.chat-pane').first().screenshot({ path: `${shots}/browser-live-collapsed.png` });
    await vis('.chat-browser-light[data-light="min"]').first().click();
    ok('…and back down', await until(expandedOK, 5000));
    await vis('.chat-browser-address').first().click();
    ok('a click on the title bar rolls it up too', await until(collapsedOK, 5000));
    await vis('.chat-browser-btn[aria-label="Show the browser"]').first().click();
    ok('…and the chevron brings the frame back', await until(expandedOK, 5000));
    await vis('.chat-browser-light[data-light="zoom"]').first().click();
    ok('the green light opens the frame full-window', await until(async () => (await vis('.image-viewer').count()) === 1, 5000));
    await page.keyboard.press('Escape');
    await until(async () => (await vis('.image-viewer').count()) === 0, 5000);

    console.log('── closing');
    await until(async () => (await paneText()).includes('ON-PAGE-TWO'));
    await send('CLOSE');
    ok('the browser closing removes the view', await until(async () => (await page.locator('.chat-browser').count()) === 0, 15000));

    console.log('── G3 (d): a browser this spawn did not launch stays dark');
    await until(async () => (await paneText()).includes('BROWSER-CLOSED'));
    await send('IMPOSTOR');
    // The impostor's tool step runs 8 s on the spawn's own port; the mirror must never show it.
    await page.waitForTimeout(1000);
    let drawn = false;
    const end = Date.now() + 6000;
    while (Date.now() < end) { if ((await page.locator('.chat-browser').count()) > 0) { drawn = true; break; } await page.waitForTimeout(200); }
    ok('a Chrome on the same port without this spawn\'s marker is never shown', !drawn);
    await until(async () => (await paneText()).includes('IMPOSTOR-DONE'), 15000);
  } finally {
    await browser.close();
    srv.kill();
    site.close();
  }

  const failed = results.filter((r) => !r).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  process.exit(failed ? 1 : 0);
}

main().catch((err) => { console.error(err); process.exit(1); });
