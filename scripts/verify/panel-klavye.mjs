#!/usr/bin/env node
/**
 * Every key layout types in the right panel's Browser tab (owner 2026-11-30: "option q'ya
 * bastığımda @ işareti yapmıyor, aynı şekilde . falan da koyulmuyor").
 *
 *   npm run build && node scripts/verify/panel-klavye.mjs [--out <dir>]
 *
 * WHAT IT PROVES, in the real app (real dashboard server and sockets, the real React surface in
 * Chromium, a real headless Chrome watched by the real mirror; only `claude` is a scripted
 * stand-in, fake HOME): a chat's agent opens a sign-in page; the owner clicks its field in the
 * Browser tab and types on a Turkish Q Mac keyboard, each key arriving as that layout sends it
 * (⌥Q = @, the `.` key, ⇧ and ⌥⇧ for : ; ' { }, the Turkish letters). The agent reads the field
 * back: every character is there. Then ⌘A + Backspace empties it and ⌘Z brings it back
 * (shortcuts still work). The sender here is Chromium: that the owner's WKWebView reports ⌥Q as
 * key '@' with ⌥ is checked by him in the installed app.
 * Shots at 1280x831 (the owner's screenshot width): <out>/result-<n>.png.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const { values } = parseArgs({ options: { out: { type: 'string', default: join(REPO, 'tmp', 'panel-klavye') } } });
const OUT = resolve(values.out);
const CLI = join(REPO, 'dist', 'index.js');
const OWNER_KEY = 'verify-owner-key-0123456789abcdef0123456789abcdef';
const SHELL = `window.__TAURI_INTERNALS__ = { invoke: async (cmd) => (cmd === 'owner_key' ? ${JSON.stringify(OWNER_KEY)} : cmd === 'confirm_dialog' ? true : null), transformCallback: () => 0, metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } } }; window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };`;
const VIEW = { width: 1280, height: 831 };

/** A plain sign-in page: one big field in the middle, so the picture's centre is it. */
const PAGE = '<!doctype html><html><head><meta charset="utf-8"><title>Sign in</title><style>'
  + 'html,body{margin:0;height:100%;font:16px -apple-system,sans-serif;color:#111;background:#fff}'
  + 'main{height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px}'
  + 'h1{margin:0;font-size:28px;font-weight:400}label{color:#555;font-size:14px}'
  + 'input{width:90%;height:60vh;box-sizing:border-box;border:2px solid #1a73e8;border-radius:8px;padding:0 14px;font:22px -apple-system,sans-serif}'
  + '</style></head><body><main><h1>Sign in</h1><label for="f">Email or phone</label><input id="f" autocomplete="off"></main></body></html>';

const KEYS = [
  // [key, code, modifiers (⌥=1, ⇧=8)] exactly as a Mac with the Turkish Q layout sends them.
  ...'deneme'.split('').map((c) => [c, `Key${c.toUpperCase()}`, 0]),
  ['@', 'KeyQ', 1],
  ...'example'.split('').map((c) => [c, `Key${c.toUpperCase()}`, 0]),
  ['.', 'Slash', 0],
  ...'com'.split('').map((c) => [c, `Key${c.toUpperCase()}`, 0]),
  [' ', 'Space', 0], [',', 'Backslash', 0], [':', 'Slash', 8], [';', 'Backslash', 8], ["'", 'Digit2', 8], ['"', 'Backquote', 0],
  ['{', 'Digit8', 9], ['}', 'Digit9', 9], ['[', 'Digit8', 1], [']', 'Digit9', 1], [' ', 'Space', 0],
  ['ğ', 'BracketLeft', 0], ['ü', 'BracketRight', 0], ['ş', 'Semicolon', 0], ['ı', 'KeyI', 0], ['ö', 'Comma', 0], ['ç', 'Period', 0],
  ['İ', 'Quote', 8], ['Ğ', 'BracketLeft', 8], ['Ü', 'BracketRight', 8], ['Ş', 'Semicolon', 8], ['Ö', 'Comma', 8], ['Ç', 'Period', 8],
];
const WANT = KEYS.map((k) => k[0]).join('');

// ─── the scripted `claude` ────────────────────────────────────────────────────────────
function standin() {
  return `#!${process.execPath}
const { readFileSync } = require('node:fs');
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
let ctx = null, seq = 0, busy = false;
const inbox = [];
async function tool(name, input, run) {
  const id = 'toolu_' + (++seq);
  out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } });
  const text = await run();
  out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text }] }] } });
}
const say = (text) => out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } });
async function runTurn(prompt) {
  busy = true;
  out({ type: 'system', subtype: 'init', session_id: SID, model: 'claude-opus-5-5', cwd: process.cwd(), permissionMode: 'bypassPermissions', slash_commands: [] });
  if (prompt.startsWith('BROWSE')) {
    await tool('mcp__playwright__browser_navigate', { url: 'https://accounts.example/signin' }, async () => {
      const c = browserConfig();
      const args = ['--remote-debugging-port=' + c.port, ...(c.marker ? ['--dc-spawn=' + c.marker] : [])];
      ctx = c.userDataDir
        ? await pw().launchPersistentContext(c.userDataDir, { channel: 'chrome', headless: true, args })
        : await (await pw().launch({ channel: 'chrome', headless: true, args })).newContext();
      const page = ctx.pages()[0] || await ctx.newPage();
      await page.goto('data:text/html;charset=utf-8,' + encodeURIComponent(${JSON.stringify(PAGE)}));
      await sleep(2000);
      return 'navigated';
    });
    say('Giriş sayfası sağda açık. BROWSED');
  } else if (prompt.startsWith('READ')) {
    let v = '';
    await tool('mcp__playwright__browser_evaluate', { function: '() => document.querySelector("#f").value' }, async () => {
      v = await ctx.pages()[0].inputValue('#f');
      return JSON.stringify(v);
    });
    say('Alanda yazan: VALUE<' + v + '>');
  } else {
    say('Tamam.');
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
    inbox.push(texts.join('\\n').trim()); pump();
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
}

function freePort() {
  return new Promise((res, rej) => {
    const srv = createServer();
    srv.on('error', rej);
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => res(port)); });
  });
}

const results = [];
const ok = (label, cond, detail) => {
  results.push(!!cond);
  console.log(`${cond ? '✓' : '✗'} ${label}${!cond && detail !== undefined ? `\n    ${String(detail).slice(0, 400)}` : ''}`);
};

function setup(scratch) {
  const home = join(scratch, 'home');
  const proj = join(scratch, 'proj');
  rmSync(scratch, { recursive: true, force: true });
  for (const d of [join(home, '.dreamcontext'), join(home, '.local', 'bin'), join(proj, '_dream_context', 'state')]) mkdirSync(d, { recursive: true });
  writeFileSync(join(home, '.dreamcontext', '.secrets.json'), '{"github":{"token":"gho_fake_verify_token","login":"verify-user"}}');
  spawnSync('git', ['init', '-q'], { cwd: proj });
  writeFileSync(join(proj, '.mcp.json'), JSON.stringify({ mcpServers: { playwright: { type: 'stdio', command: 'npx', args: ['-y', '@playwright/mcp@latest'] } } }));
  const bin = join(home, '.local', 'bin', 'claude');
  writeFileSync(bin, standin());
  chmodSync(bin, 0o755);
  const add = spawnSync(process.execPath, [CLI, 'vaults', 'add', 'proj', proj], { env: { ...process.env, HOME: home }, encoding: 'utf-8' });
  if (add.status !== 0) throw new Error(`vaults add failed: ${add.stderr || add.stdout}`);
  return { home, proj };
}

async function startServer(port, home, proj) {
  const PATH = [join(home, '.local', 'bin'), '/usr/bin', '/bin', '/usr/sbin', '/sbin', dirname(process.execPath)].join(':');
  const srv = spawn(process.execPath, [CLI, 'dashboard', '--no-open', '-p', String(port)], {
    cwd: proj, env: { ...process.env, HOME: home, PATH, DREAMCONTEXT_DESKTOP: '1', DREAMCONTEXT_OWNER_KEY_STDIN: '1' }, stdio: ['pipe', 'ignore', 'ignore'],
  });
  srv.stdin.write(`${OWNER_KEY}\n`);
  for (const end = Date.now() + 30_000; Date.now() < end;) {
    try { if ((await fetch(`http://127.0.0.1:${port}/`)).ok) return srv; } catch { /* not up */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  srv.kill();
  throw new Error('dashboard server did not come up');
}

let shotN = 0;
async function shot(page, label) {
  shotN += 1;
  await page.screenshot({ path: join(OUT, `result-${shotN}.png`) });
  console.log(`  shot result-${shotN}.png: ${label}`);
}

async function main() {
  if (!existsSync(CLI)) throw new Error('run `npm run build` first');
  mkdirSync(OUT, { recursive: true });
  const { chromium } = await import(join(REPO, 'node_modules', 'playwright', 'index.mjs'));
  const scratch = join(tmpdir(), `dc-verify-klavye-${process.pid}`);
  const { home, proj } = setup(scratch);
  const port = await freePort();
  const srv = await startServer(port, home, proj);
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: VIEW, deviceScaleFactor: 1 });
    await context.addInitScript(SHELL);
    const page = await context.newPage();
    page.on('pageerror', (e) => console.log(`  [page error] ${String(e).slice(0, 160)}`));
    if (process.env.KLAVYE_DEBUG) page.on('request', (r) => { if (r.method() === 'POST' && /browser|panel/.test(r.url())) r.response().then(async (res) => console.log(`  [net] ${r.url().slice(-60)} ${r.postData()?.slice(0, 140)} -> ${res?.status()} ${(await res?.text().catch(() => ''))?.slice(0, 120)}`)).catch(() => {}); });
    const vis = (sel) => page.locator(`${sel}:visible`);
    const until = async (fn, ms = 20000) => {
      const end = Date.now() + ms;
      while (Date.now() < end) { if (await fn().catch(() => false)) return true; await page.waitForTimeout(150); }
      return false;
    };
    const paneText = async () => vis('.chat-pane').first().innerText().catch(() => '');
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
    if (!(await vis('.chat-cmp-input').count())) await page.getByRole('button', { name: /Start chat/ }).click().catch(() => {});
    ok('a chat session opens', await until(async () => (await vis('.chat-cmp-input').count()) > 0));
    const input = vis('.chat-cmp-input').first();
    const send = async (text) => { await input.click(); await input.fill(text); await page.keyboard.press('Enter'); };
    await send('BROWSE');
    ok('the agent\'s browser is live in the Browser tab', await until(async () => (await vis('[data-testid="panel-browser"] .panel-browser-picture').count()) === 1, 60000));
    await page.waitForTimeout(2500);

    // His click on the field, in the picture: the page gets it and the field takes the caret.
    const pic = vis('.panel-browser-picture').first();
    // The page is resized to the panel; a picture from before that is drawn at the old size, so
    // wait for one at the panel's shape (a reload makes Chrome paint one).
    // The shape to match is the view box the page was resized to, not the img (sized to its picture).
    const shaped = async () => pic.evaluate((img) => { const v = img.closest('[data-testid="panel-browser-view"]').getBoundingClientRect(); return img.naturalWidth > 0 && Math.abs(img.naturalWidth / img.naturalHeight - v.width / v.height) < 0.05; });
    await page.waitForTimeout(1500);
    if (!(await shaped())) { await vis('[aria-label="Reload"]').first().click().catch(() => {}); }
    ok('the picture shows the page at the panel\'s size', await until(shaped, 15000), await pic.evaluate((img) => `${img.naturalWidth}x${img.naturalHeight} in ${img.getBoundingClientRect().width}x${img.getBoundingClientRect().height}`));
    await page.waitForTimeout(800);
    const target = await pic.evaluate((img) => {
      const r = img.getBoundingClientRect();
      const s = Math.min(r.width / img.naturalWidth, r.height / img.naturalHeight);
      const w = img.naturalWidth * s, h = img.naturalHeight * s;
      return { x: r.left + (r.width - w) / 2 + w / 2, y: r.top + (r.height - h) / 2 + h / 2 };
    });
    await page.mouse.click(target.x, target.y);
    await page.waitForTimeout(600);

    // The keys, each as the Turkish Q Mac layout delivers it to the window (key + code + ⌥/⇧).
    const cdp = await context.newCDPSession(page);
    const press = async (key, code, modifiers, opts = {}) => {
      const text = opts.noText ? undefined : key;
      await cdp.send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key, code, modifiers, ...(text ? { text, unmodifiedText: text } : {}) });
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, modifiers });
      await page.waitForTimeout(25);
    };
    for (const [key, code, mods] of KEYS) await press(key, code, mods);
    await page.waitForTimeout(1500);
    await shot(page, 'typed on Turkish Q in the Browser tab: @ . , : ; \' " { } [ ] and the Turkish letters');

    await send('READ');
    const read = async () => {
      let v = null;
      await until(async () => { const all = [...(await paneText()).matchAll(/VALUE<([^>]*)>/g)]; v = all.length ? all[all.length - 1][1] : null; return v !== null; }, 30000);
      return v;
    };
    const v1 = await read();
    ok('the field holds every character exactly as typed', v1 === WANT, `got ${JSON.stringify(v1)}\n    want ${JSON.stringify(WANT)}`);
    await page.waitForTimeout(800);
    await shot(page, 'the agent reads the field back: every character is there');

    // Shortcuts still work: ⌘A + Backspace empties the field, ⌘Z brings it back.
    await page.mouse.click(target.x, target.y);
    await page.waitForTimeout(400);
    await press('a', 'KeyA', 4, { noText: true });
    await press('Backspace', 'Backspace', 0, { noText: true });
    await page.waitForTimeout(500);
    const n0 = (await paneText()).match(/VALUE</g)?.length ?? 0;
    await send('READ');
    await until(async () => ((await paneText()).match(/VALUE</g)?.length ?? 0) > n0, 30000);
    const afterSelect = [...(await paneText()).matchAll(/VALUE<([^>]*)>/g)].map((m) => m[1]);
    ok('⌘A then Backspace empties the field (shortcuts still reach the page)', afterSelect.length > n0 && afterSelect[afterSelect.length - 1] === '', afterSelect.join(' | '));
    await page.mouse.click(target.x, target.y);
    await page.waitForTimeout(400);
    await press('z', 'KeyZ', 4, { noText: true });
    await page.waitForTimeout(1200);
    await shot(page, '⌘Z brings the text back');
    const n1 = (await paneText()).match(/VALUE</g)?.length ?? 0;
    await send('READ');
    await until(async () => ((await paneText()).match(/VALUE</g)?.length ?? 0) > n1, 30000);
    const all = [...(await paneText()).matchAll(/VALUE<([^>]*)>/g)];
    ok('⌘Z restores it', all.length && all[all.length - 1][1] === WANT, all.length ? all[all.length - 1][1] : '(none)');
  } finally {
    await browser.close().catch(() => {});
    srv.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 1500));
    spawnSync('pkill', ['-f', scratch]);
    rmSync(scratch, { recursive: true, force: true });
  }
  const failed = results.filter((r) => !r).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  process.exit(failed ? 1 : 0);
}

main().catch((err) => { console.error(err); process.exit(1); });
