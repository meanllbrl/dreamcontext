#!/usr/bin/env node
/**
 * ⌘C, ⌘X and ⌘V in the right panel's Browser tab use HIS clipboard, never the headless Chrome's
 * own (owner 2026-12-02: "⌘C ve ⌘X hiçbir şey yapmıyor ... metin kaybı olmasın").
 *
 *   npm run build && node scripts/verify/panel-pano.mjs [--out <dir>]
 *
 * WHAT IT PROVES, in the real app (real dashboard server and sockets, the real React surface in
 * Chromium, a real headless Chrome watched by the real mirror; only `claude` is a scripted
 * stand-in, fake HOME): a chat's agent opens a page with a filled field, an empty one and a
 * paragraph. In the Browser tab the owner selects the field (⌘A) and presses ⌘C: the window's
 * clipboard holds the Turkish text and the field is unchanged. ⌘V in the empty field pastes it.
 * ⌘X cuts it: on the clipboard, gone from the field. A triple click on the paragraph + ⌘C copies
 * page text; ⌘X there copies and deletes nothing. With the clipboard write made to fail, ⌘X
 * leaves the field whole (no text lost). The clipboard here is Chromium's; on the desktop the
 * same call writes through the native clipboard (copyPreservingUnicode), checked in the app.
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
const { values } = parseArgs({ options: { out: { type: 'string', default: join(REPO, 'tmp', 'panel-pano') } } });
const OUT = resolve(values.out);
const CLI = join(REPO, 'dist', 'index.js');
const OWNER_KEY = 'verify-owner-key-0123456789abcdef0123456789abcdef';
// The desktop shell, with its native clipboard write standing in as the page's clipboard (the
// path copyPreservingUnicode takes on the desktop); `__clipFail` makes that write fail.
const SHELL = `window.__clipWrite = navigator.clipboard && navigator.clipboard.writeText.bind(navigator.clipboard); window.__TAURI_INTERNALS__ = { invoke: async (cmd, args) => (cmd === 'owner_key' ? ${JSON.stringify(OWNER_KEY)} : cmd === 'confirm_dialog' ? true : cmd === 'plugin:clipboard-manager|write_text' ? (window.__clipFail ? Promise.reject(new Error('clipboard refused')) : window.__clipWrite(args.text).then(() => null)) : null), transformCallback: () => 0, metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } } }; window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };`;
const VIEW = { width: 1280, height: 831 };

const FIELD = 'Şimdi düzenli güncelleme: İĞÜŞÖÇ ığüşöç → tamam';
const PARA = 'Kopyalanacak paragraf: çalışkan öğrenci ışığı söndürdü.';
/** Three bands, each a third of the page: a paragraph, a filled field, an empty field. */
const PAGE = '<!doctype html><html><head><meta charset="utf-8"><title>Pano</title><style>'
  + 'html,body{margin:0;height:100%;font:16px -apple-system,sans-serif;color:#111;background:#fff}'
  + 'main{height:100%;display:grid;grid-template-rows:1fr 1fr 1fr;gap:0}'
  + 'p{margin:0;display:flex;align-items:center;padding:0 2% 0 15%;font-size:15px;white-space:nowrap}'
  + 'input{margin:8px 5%;box-sizing:border-box;border:2px solid #1a73e8;border-radius:8px;padding:0 14px;font:22px -apple-system,sans-serif}'
  + `</style></head><body><main><p id="p">${PARA}</p><input id="f" autocomplete="off" value="${FIELD}"><input id="g" autocomplete="off" placeholder="paste here"></main></body></html>`;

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
    await tool('mcp__playwright__browser_evaluate', { function: '() => ({ f, g, p })' }, async () => {
      const pg = ctx.pages()[0];
      v = encodeURIComponent(JSON.stringify({ f: await pg.inputValue('#f'), g: await pg.inputValue('#g'), p: await pg.textContent('#p') }));
      return v;
    });
    say('Alanlar: VALUE<' + v + '>');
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
  const scratch = join(tmpdir(), `dc-verify-pano-${process.pid}`);
  const { home, proj } = setup(scratch);
  const port = await freePort();
  const srv = await startServer(port, home, proj);
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: VIEW, deviceScaleFactor: 1 });
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: `http://127.0.0.1:${port}` });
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
    /** A point on the drawn page, as fractions across and down it. */
    const at = (fx, fy) => pic.evaluate((img, f) => {
      const r = img.getBoundingClientRect();
      const s = Math.min(r.width / img.naturalWidth, r.height / img.naturalHeight);
      const w = img.naturalWidth * s, h = img.naturalHeight * s;
      return { x: r.left + (r.width - w) / 2 + w * f.fx, y: r.top + (r.height - h) / 2 + h * f.fy };
    }, { fx, fy });
    const paraAt = await at(0.5, 1 / 6);
    // Inside the paragraph's left padding, well off the panel's resize edge (a drag from the
    // picture's very edge resized the panel instead of selecting).
    const paraStart = await at(0.08, 1 / 6);
    const fieldAt = await at(0.5, 0.5);
    const emptyAt = await at(0.5, 5 / 6);

    const cdp = await context.newCDPSession(page);
    /** A ⌘ shortcut as a Mac sends it to the window; `command` is the editing command a real Mac Chrome attaches (paste). */
    const cmd = async (key, command) => {
      const code = `Key${key.toUpperCase()}`;
      await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code, modifiers: 4, ...(command ? { commands: [command] } : {}) });
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, modifiers: 4 });
      await page.waitForTimeout(50);
    };
    const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
    const setClipboard = (t) => page.evaluate((x) => navigator.clipboard.writeText(x), t);
    const read = async () => {
      const n = (await paneText()).match(/VALUE</g)?.length ?? 0;
      await send('READ');
      await until(async () => ((await paneText()).match(/VALUE</g)?.length ?? 0) > n, 30000);
      const all = [...(await paneText()).matchAll(/VALUE<([^>]*)>/g)];
      return JSON.parse(decodeURIComponent(all[all.length - 1][1]));
    };
    const waitClipboard = (want) => until(async () => (await clipboard()) === want, 8000);

    // 1. ⌘A ⌘C in the filled field: his clipboard holds it, the field is whole.
    await setClipboard('ESKİ PANO');
    await page.mouse.click(fieldAt.x, fieldAt.y);
    await page.waitForTimeout(500);
    await cmd('a', 'selectAll');
    await cmd('c');
    ok('⌘C puts the field\'s selected text on his clipboard, Turkish intact', await waitClipboard(FIELD), await clipboard());
    await shot(page, '⌘A ⌘C in the field');
    let v = await read();
    ok('⌘C leaves the field as it was', v.f === FIELD, JSON.stringify(v));

    // 2. ⌘V in the empty field pastes his clipboard.
    await page.mouse.click(emptyAt.x, emptyAt.y);
    await page.waitForTimeout(500);
    await cmd('v', 'paste');
    await page.waitForTimeout(1200);
    await shot(page, '⌘V in the empty field');
    v = await read();
    ok('⌘V pastes his clipboard into the page', v.g === FIELD, JSON.stringify(v));

    // 3. ⌘X in the filled field: on his clipboard, gone from the field.
    await setClipboard('ESKİ PANO');
    await page.mouse.click(fieldAt.x, fieldAt.y);
    await page.waitForTimeout(500);
    await cmd('a', 'selectAll');
    await cmd('x');
    ok('⌘X puts the cut text on his clipboard', await waitClipboard(FIELD), await clipboard());
    await page.waitForTimeout(800);
    await shot(page, '⌘A ⌘X in the field');
    v = await read();
    ok('⌘X removes it from the field', v.f === '', JSON.stringify(v));

    // 4. Page text: a drag across the paragraph selects it, ⌘C copies it, ⌘X deletes nothing.
    // (A drag, not a triple click: Chromium's pointer events carry no click count, WebKit's do.)
    await setClipboard('ESKİ PANO');
    const paraEnd = await at(0.99, 1 / 6);
    await page.mouse.move(paraStart.x, paraStart.y);
    await page.mouse.down();
    for (let s = 1; s <= 12; s++) { await page.mouse.move(paraStart.x + ((paraEnd.x - paraStart.x) * s) / 12, paraAt.y); await page.waitForTimeout(30); }
    await page.mouse.up();
    await page.waitForTimeout(600);
    await cmd('c');
    const paraCopied = await until(async () => (await clipboard()).trim() === PARA, 8000);
    ok('⌘C on selected page text copies it', paraCopied, await clipboard());
    await setClipboard('ESKİ PANO');
    await cmd('x');
    ok('⌘X on page text copies it too', await until(async () => (await clipboard()).trim() === PARA, 8000), await clipboard());
    v = await read();
    ok('⌘X never deletes page text', v.p === PARA, JSON.stringify(v));
    await shot(page, 'the paragraph selected and copied');

    // 5. No text lost: with every clipboard write failing, ⌘X leaves the field whole.
    await page.mouse.click(emptyAt.x, emptyAt.y);
    await page.waitForTimeout(400);
    await page.evaluate(() => { window.__clipFail = true; document.execCommand = () => false; navigator.clipboard.writeText = () => Promise.reject(new Error('refused')); });
    await cmd('a', 'selectAll');
    await cmd('x');
    await page.waitForTimeout(2000);
    v = await read();
    ok('a failed clipboard write never deletes the text it was cutting', v.g === FIELD, JSON.stringify(v));
    await shot(page, 'the clipboard refused: the field keeps its text');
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
