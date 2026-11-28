#!/usr/bin/env node
/**
 * Inspect in the right panel's Browser tab (owner 2026-11-28: "eski web embed kutucuğunda vardı").
 *
 *   npm run build && node scripts/verify/panel-browser-inspect.mjs [--out <dir>] [--scene chat|super|both]
 *
 * WHAT IT PROVES, in the real app (real dashboard server and sockets, the real React surface in
 * Chromium, a real headless Chrome watched by the real mirror; only `claude` is a scripted
 * stand-in, fake HOME):
 *   chat:  a normal chat's agent opens its browser; the Browser tab's "Pick element" turns
 *          Inspect on; hovering outlines the element IN the live page (the shared inspect core);
 *          a click puts ONE element chip at the composer's caret with the page, selector and text
 *          and a picture; sent, the agent receives that block (its answer quotes it); Esc leaves.
 *   super: the same in the main Super's panel browser, the chip in the Super's composer.
 * Shots at 1800x1169 @2x (3600 px, the reference's width): <out>/result-<n>.png.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { superStandin, toMainStage } from './lib/super-scratch.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const { values } = parseArgs({ options: { out: { type: 'string', default: join(REPO, 'tmp', 'panel-browser-inspect') }, scene: { type: 'string', default: 'both' } } });
const OUT = resolve(values.out);
const CLI = join(REPO, 'dist', 'index.js');
const OWNER_KEY = 'verify-owner-key-0123456789abcdef0123456789abcdef';
const SHELL = `window.__TAURI_INTERNALS__ = { invoke: async (cmd) => (cmd === 'owner_key' ? ${JSON.stringify(OWNER_KEY)} : cmd === 'confirm_dialog' ? true : null), transformCallback: () => 0, metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } } }; window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };`;
const VIEW = { width: 1800, height: 1169 };

/** The page the agent's browser shows: one big button in the middle, so the picture's centre is it. */
const PAGE = '<!doctype html><html><head><meta charset="utf-8"><title>kitUP · Plans</title><style>'
  + 'html,body{margin:0;height:100%;font:16px -apple-system,sans-serif;color:#111;background:#fff}'
  + 'header{position:fixed;top:0;left:0;right:0;display:flex;justify-content:space-between;padding:16px 22px;border-bottom:1px solid #eee;font-weight:700;background:#fff}'
  + 'main{height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px}'
  + 'h1{margin:0;font-size:30px}p{margin:0;color:#666}'
  + '.cta{width:70%;height:260px;border:0;border-radius:12px;background:#6d5cf6;color:#fff;font:700 18px -apple-system,sans-serif}'
  + '</style></head><body><header><span>kitUP</span><span style="font-weight:400">Plans · Help</span></header>'
  + '<main><h1>Choose your plan</h1><p>7-day free trial, cancel any time.</p><button class="cta" data-testid="start-trial">Start free trial</button><p>₺74.99 / month, billed yearly</p></main></body></html>';

// ─── the scripted `claude` ────────────────────────────────────────────────────────────
function standin(scratch) {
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
  require('node:fs').appendFileSync(${JSON.stringify(join(scratch, 'prompts.log'))}, JSON.stringify(prompt) + '\\n');
  out({ type: 'system', subtype: 'init', session_id: SID, model: 'claude-opus-5-5', cwd: process.cwd(), permissionMode: 'bypassPermissions', slash_commands: [] });
  if (prompt.startsWith('BROWSE')) {
    await tool('mcp__playwright__browser_navigate', { url: 'https://kitup.example/plans' }, async () => {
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
    say('Plan sayfası sağda açık. BROWSED');
  } else if (prompt.includes('[Selected element')) {
    const sel = (/selector: (.*)/.exec(prompt) || [])[1] || '?';
    const text = (/text: (.*)/.exec(prompt) || [])[1] || '';
    say('Seçtiğin öğeyi aldım: \`' + sel + '\` (' + text + '). Bu, tarayıcımda açık sayfadaki ana düğme; istersen rengini ya da metnini orada değiştirip sana gösteririm. ELEMENT-ANSWER');
  } else {
    say('ANSWER:' + prompt.slice(0, 40));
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

function setup(scratch, superOn) {
  const home = join(scratch, 'home');
  const proj = join(scratch, 'proj');
  rmSync(scratch, { recursive: true, force: true });
  for (const d of [join(home, '.dreamcontext'), join(home, '.local', 'bin'), join(proj, '_dream_context', 'state')]) mkdirSync(d, { recursive: true });
  writeFileSync(join(home, '.dreamcontext', '.secrets.json'), '{"github":{"token":"gho_fake_verify_token","login":"verify-user"}}');
  if (superOn) {
    writeFileSync(join(home, '.dreamcontext', 'agent-ui.json'), `${JSON.stringify({
      enabled: true, restoreTabs: true, defaultAgent: 'claude', autoTitle: false, hotkey: 'Ctrl+A', renderer: 'dom',
      chatView: true, screenMigrated: true, chatPermissionMode: 'auto', chatDefaultModel: '', chatDefaultEffort: '', lightMode: 'off', superAgent: true,
    }, null, 2)}\n`);
  }
  spawnSync('git', ['init', '-q'], { cwd: proj });
  writeFileSync(join(proj, '.mcp.json'), JSON.stringify({ mcpServers: { playwright: { type: 'stdio', command: 'npx', args: ['-y', '@playwright/mcp@latest'] } } }));
  const bin = join(home, '.local', 'bin', 'claude');
  // The Super scene's `claude` is the shared Super stand-in; its answer quotes the element block it got.
  writeFileSync(bin, superOn
    ? superStandin({ reports: join(scratch, 'reports.ndjson'), cli: CLI, main: "const m = /selector: (.*)/.exec(text); const tx = /text: (.*)/.exec(text); return m ? 'Seçtiğin öğeyi aldım: ' + m[1] + (tx ? ' (' + tx[1] + ')' : '') + '. Tarayıcımda açık, istersen onunla devam ederim. ELEMENT-ANSWER' : 'Tamam.';" })
    : standin(scratch));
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

/** Inspect on, hover the picture's centre (the button), pick it; the chip and the answer. */
async function inspectFlow(page, vis, until, { composer, scene }) {
  const btn = vis('[data-testid="panel-browser-inspect"]').first();
  ok(`${scene}: the Browser toolbar has "Pick element"`, await until(async () => (await btn.count()) === 1 && !(await btn.isDisabled()), 20000));
  await btn.click();
  ok(`${scene}: …pressed, Inspect is on`, (await btn.getAttribute('aria-pressed')) === 'true');
  const pic = vis('.panel-browser-picture').first();
  const box = await pic.boundingBox();
  const before = await pic.getAttribute('src');
  // The button's middle, found on the page's own layout: the drawn picture is the page scaled
  // into the img box (letterboxed), so aim at its fraction of the drawn content.
  const target = await pic.evaluate((img) => {
    const r = img.getBoundingClientRect();
    const s = Math.min(r.width / img.naturalWidth, r.height / img.naturalHeight);
    const w = img.naturalWidth * s, h = img.naturalHeight * s;
    const left = r.left + (r.width - w) / 2, top = r.top + (r.height - h) / 2;
    // Page: content column centred in the viewport; the button's centre sits 25 CSS px below it.
    return { x: left + w / 2, y: top + h / 2 + 0.12 * h, w, h };
  });
  await page.mouse.move(target.x - 40, target.y - 20);
  await page.mouse.move(target.x, target.y, { steps: 4 });
  // The outline is drawn IN the page: a new frame comes with it.
  ok(`${scene}: hovering draws the outline in the live page (a new frame arrives)`, await until(async () => (await pic.getAttribute('src')) !== before, 10000));
  await page.waitForTimeout(1500);
  await shot(page, `${scene}: Inspect on, the button outlined`);
  const chips = page.locator(`${composer} mark[data-ref-id]`);
  const n0 = await chips.count();
  await page.mouse.down();
  await page.mouse.up();
  ok(`${scene}: a click puts one element chip in the composer`, await until(async () => (await chips.count()) === n0 + 1, 15000), await chips.count());
  const chipText = (await chips.last().innerText().catch(() => '')).replace(/\s+/g, ' ');
  ok(`${scene}: …named by the element's text`, /button · “Start free/.test(chipText), chipText);
  await page.waitForTimeout(1200);
  await shot(page, `${scene}: the chip at the caret, the button flashed green`);
  // Esc leaves Inspect.
  await page.keyboard.press('Escape');
  ok(`${scene}: Esc leaves Inspect`, await until(async () => (await btn.getAttribute('aria-pressed')) === 'false', 5000));
}

async function scene(chromium, which) {
  const scratch = join(tmpdir(), `dc-verify-inspect-${which}-${process.pid}`);
  const { home, proj } = setup(scratch, which === 'super');
  const port = await freePort();
  const srv = await startServer(port, home, proj);
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: VIEW, deviceScaleFactor: 2 });
    await context.addInitScript(SHELL);
    const page = await context.newPage();
    page.on('pageerror', (e) => console.log(`  [page error] ${String(e).slice(0, 160)}`));
    const vis = (sel) => page.locator(`${sel}:visible`);
    const until = async (fn, ms = 20000) => {
      const end = Date.now() + ms;
      while (Date.now() < end) { if (await fn().catch(() => false)) return true; await page.waitForTimeout(150); }
      return false;
    };
    await page.goto(`http://127.0.0.1:${port}/?vault=proj`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(4000);
    for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(300); }

    if (which === 'chat') {
      if (!(await page.locator('.agent-surface.expanded').count())) {
        for (const sel of ['.agent-fab', '.agent-overlay-head', '.agent-surface']) {
          const el = page.locator(sel).first();
          if (await el.count()) { await el.click({ force: true }).catch(() => {}); await page.waitForTimeout(1500); }
          if (await page.locator('.agent-surface.expanded').count()) break;
        }
      }
      if (!(await vis('.chat-cmp-input').count())) await page.getByRole('button', { name: /Start chat/ }).click().catch(() => {});
      ok('chat: a chat session opens', await until(async () => (await vis('.chat-cmp-input').count()) > 0));
      const input = vis('.chat-cmp-input').first();
      await input.click(); await input.fill('BROWSE'); await page.keyboard.press('Enter');
      const live = await until(async () => (await vis('[data-testid="panel-browser"] .panel-browser-picture').count()) === 1, 60000);
      if (!live) {
        console.log(`  [pane] ${(await vis('.chat-pane').first().innerText().catch(() => '')).replace(/\s+/g, ' ').slice(-600)}`);
        console.log(`  [prompts] ${existsSync(join(scratch, 'prompts.log')) ? readFileSync(join(scratch, 'prompts.log'), 'utf-8').slice(-400) : '(none)'}`);
        await shot(page, 'chat: DEBUG browser not live');
      }
      ok('chat: the agent\'s browser is live in the Browser tab', live);
      await page.waitForTimeout(2500);
      await inspectFlow(page, vis, until, { composer: '.chat-side-column', scene: 'chat' });
      await input.click();
      await page.keyboard.type(' bunun rengi ne olmalı?');
      await page.keyboard.press('Enter');
      ok('chat: the agent receives the element block and answers about it', await until(async () => /ELEMENT-ANSWER/.test(await vis('.chat-pane').first().innerText()), 30000));
      const prompts = readFileSync(join(scratch, 'prompts.log'), 'utf-8');
      ok('chat: …the block names the browser, the page, the selector and the text',
        /Selected element in your browser/.test(prompts) && /selector: button\[data-testid=\\"start-trial\\"\]|selector: button\[data-testid=\\\\"start-trial\\\\"\]|start-trial/.test(prompts) && /Start free trial/.test(prompts), prompts.slice(-600));
      await page.waitForTimeout(1200);
      await shot(page, 'chat: the agent\'s answer about the picked element');
    } else {
      const toStage = (await toMainStage(page)) && await until(async () => (await page.locator('[data-testid="super-page-tabs-browser"]').count()) > 0, 30000);
      ok('super: the main Super page is up', toStage);
      await page.locator('[data-testid="super-page-tabs-browser"]').first().click();
      const addr = vis('[data-testid="panel-browser-address"]').first();
      ok('super: the Browser tab opens', await until(async () => (await addr.count()) === 1));
      await addr.fill('https://example.com');
      await page.keyboard.press('Enter');
      ok('super: the page is live in the panel browser', await until(async () => (await vis('.panel-browser-picture').count()) === 1 && (await vis('.panel-browser-picture').first().evaluate((i) => i.naturalWidth > 0)), 60000));
      await page.waitForTimeout(3000);
      const btn = vis('[data-testid="panel-browser-inspect"]').first();
      ok('super: the toolbar has "Pick element"', (await btn.count()) === 1);
      await btn.click();
      const pic = vis('.panel-browser-picture').first();
      const box = await pic.boundingBox();
      const before = await pic.getAttribute('src');
      // example.com: the heading sits near the top, centred.
      await page.mouse.move(box.x + box.width / 2, box.y + 150, { steps: 4 });
      ok('super: hovering draws the outline in the live page', await until(async () => (await pic.getAttribute('src')) !== before, 10000));
      await page.waitForTimeout(1500);
      await shot(page, 'super: Inspect on in the Super panel browser');
      const chips = page.locator('mark[data-ref-id]');
      const n0 = await chips.count();
      await page.mouse.down(); await page.mouse.up();
      ok('super: a click puts the element chip in the Super\'s composer', await until(async () => (await chips.count()) === n0 + 1, 15000));
      await page.waitForTimeout(1200);
      await shot(page, 'super: the chip in the Super composer');
      await page.keyboard.press('Escape');
      ok('super: Esc leaves Inspect', await until(async () => (await btn.getAttribute('aria-pressed')) === 'false', 5000));
      const input = vis('.chat-cmp-input').last();
      await input.click();
      await page.keyboard.press('End');
      await page.keyboard.type(' bu başlık ne diyor?');
      await page.keyboard.press('Enter');
      ok('super: the Super receives the element block and answers about it', await until(async () => /ELEMENT-ANSWER/.test(await page.locator('body').innerText()), 30000));
      await page.waitForTimeout(1200);
      await shot(page, 'super: the Super\'s answer about the picked element');
    }
  } finally {
    await browser.close().catch(() => {});
    srv.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 1500));
    spawnSync('pkill', ['-f', scratch]);
    rmSync(scratch, { recursive: true, force: true });
  }
}

async function main() {
  if (!existsSync(CLI)) throw new Error('run `npm run build` first');
  mkdirSync(OUT, { recursive: true });
  const { chromium } = await import(join(REPO, 'node_modules', 'playwright', 'index.mjs'));
  if (values.scene !== 'super') await scene(chromium, 'chat');
  if (values.scene !== 'chat') await scene(chromium, 'super');
  const failed = results.filter((r) => !r).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  process.exit(failed ? 1 : 0);
}

main().catch((err) => { console.error(err); process.exit(1); });
