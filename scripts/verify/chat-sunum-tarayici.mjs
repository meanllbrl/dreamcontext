#!/usr/bin/env node
/**
 * A normal chat's right panel: the agent presents, its live browser opens on the right
 * (task normal-sohbet-super-in-sag-panelini-paylasir-ajan-sunar-canli-tarayici-sagda-acilir).
 *
 *   npm run build && node scripts/verify/chat-sunum-tarayici.mjs
 *   VERIFY_SHOTS=<dir> also writes result-1..4.png (1280 desktop, 390 phone).
 *
 * WHAT IT PROVES, in the real app:
 *   1. `dreamcontext present <file>` from the chat's agent opens the right panel beside the chat:
 *      one tab named after the file, the file in it, the chat column narrower; the transcript
 *      keeps one quiet row "… · shown on the right · Show" (ekran-1).
 *   2. Closing the tab gives the chat its full width back; the row's Show brings it again (D7, D8).
 *   3. Three pictures present as ONE tab with a count, 1 / 3, ‹ ›, a strip, and Side by side
 *      shows two (ekran-3); the new presentation becomes the shown tab (D6).
 *   4. The agent's browser opens the Browser tab by itself and is live there; its step in the
 *      transcript keeps one line "Live on the right · Show", no picture inline (ekran-2, D4).
 *   5. On a phone the presentation is a full page with one ✕, 1 / 3, ‹ › and a strip (ekran-4),
 *      and the browser stays inside its step.
 *   6. Esc closes the shown tab.
 *
 * WHAT IT DRIVES: the real dashboard server and `/ws/agent-chat`, the real React surface in
 * Chromium, the real `dreamcontext present` CLI run by the agent with its window token, and a
 * real headless Chrome watched by the real mirror. Only `claude` is a stand-in (fake HOME), as in
 * chat-browser-live.mjs. FAILURE POLICY: collect, don't fail fast. Exit 0 iff all checks pass.
 */

import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(tmpdir(), 'dreamcontext-verify-chat-sunum-tarayici');
const HOME = join(SCRATCH, 'home');
const PROJ = join(SCRATCH, 'proj');
const CLI = join(REPO, 'dist', 'index.js');
const OWNER_KEY = 'verify-owner-key-0123456789abcdef0123456789abcdef';
// The desktop shell as the app's main window sees it: only the owner key (app-onay.mjs).
const SHELL = `window.__TAURI_INTERNALS__ = { invoke: async (cmd) => (cmd === 'owner_key' ? ${JSON.stringify(OWNER_KEY)} : null), transformCallback: () => 0, metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } } }; window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };`;

// ─── the scripted `claude` ────────────────────────────────────────────────────────────
const STANDIN = `#!${process.execPath}
const { readFileSync } = require('node:fs');
const { spawnSync } = require('node:child_process');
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
const page1 = 'data:text/html;charset=utf-8,' + encodeURIComponent('<title>kedi videoları - YouTube</title><body style="margin:0;font:28px sans-serif;background:#fff"><div style="padding:24px;border-bottom:1px solid #ddd">YouTube · kedi videoları</div><div style="display:flex;gap:16px;padding:24px"><div style="width:320px;height:180px;background:linear-gradient(135deg,#36c,#fc6)"></div><div>Kedi videoları derlemesi | 27 Kasım 2026</div></div></body>');

async function tool(name, input, run) {
  const id = 'toolu_' + (++seq);
  out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } });
  const text = await run();
  out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text }] }] } });
}
function present(args) {
  const r = spawnSync(process.execPath, [${JSON.stringify(CLI)}, 'present', ...args], { cwd: process.cwd(), env: process.env, encoding: 'utf-8' });
  const text = (r.stdout || '') + (r.stderr || '');
  require('node:fs').appendFileSync(${JSON.stringify(join(SCRATCH, 'present.log'))}, JSON.stringify({ args, status: r.status, text, url: process.env.DREAMCONTEXT_WINDOW_URL || null, token: !!process.env.DREAMCONTEXT_WINDOW_TOKEN }) + '\\n');
  return text;
}
const say = (text) => out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } });

async function runTurn(prompt) {
  busy = true;
  out({ type: 'system', subtype: 'init', session_id: SID, model: 'claude-opus-5', cwd: process.cwd(), permissionMode: 'bypassPermissions', slash_commands: [] });
  if (prompt === 'PRESENT1') {
    await tool('Bash', { command: 'dreamcontext present checkout-draft.html' }, async () => present(['checkout-draft.html']));
    say('Yeni ödeme sayfası sağda açık. PRESENTED-ONE');
  } else if (prompt === 'PRESENT3') {
    await tool('Bash', { command: 'dreamcontext present a-hero.png b-proof.png c-pricing.png --title "Homepage variants" --titles "A · Hero|B · Proof|C · Pricing"' },
      async () => present(['a-hero.png', 'b-proof.png', 'c-pricing.png', '--title', 'Homepage variants', '--titles', 'A · Hero|B · Proof|C · Pricing']));
    say('Üç varyant sağda. PRESENTED-THREE');
  } else if (prompt === 'BROWSE') {
    await tool('mcp__playwright__browser_navigate', { url: 'https://www.youtube.com/results?search_query=kedi+videoları' }, async () => {
      const c = browserConfig();
      const args = ['--remote-debugging-port=' + c.port, ...(c.marker ? ['--dc-spawn=' + c.marker] : [])];
      ctx = c.userDataDir
        ? await pw().launchPersistentContext(c.userDataDir, { channel: 'chrome', headless: true, args })
        : await (await pw().launch({ channel: 'chrome', headless: true, args })).newContext();
      const page = ctx.pages()[0] || await ctx.newPage();
      await page.goto(page1);
      await sleep(3000);
      return 'navigated';
    });
    say('YouTube sağda canlı. BROWSED');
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

const CHECKOUT = `<!doctype html><html><head><meta charset="utf-8"><title>Checkout</title>
<style>body{margin:0;font:14px -apple-system,sans-serif;color:#111;background:#fff}header{display:flex;justify-content:space-between;padding:16px 22px;border-bottom:1px solid #eee;font-weight:700}
main{display:flex;gap:22px;padding:22px}.plans{flex:1}.plan{border:1px solid #ddd;border-radius:10px;padding:14px;margin:10px 0;display:flex;justify-content:space-between}.plan.on{border-color:#6d5cf6;background:#f5f3ff}
.card{width:220px;border:1px solid #eee;border-radius:10px;padding:14px;background:#fafafa}.in{border:1px solid #ddd;border-radius:6px;padding:8px;margin:6px 0 12px;color:#999}.btn{background:#6d5cf6;color:#fff;border-radius:8px;padding:10px;text-align:center;font-weight:700}</style></head>
<body><header><span>kitUP</span><span style="font-weight:400">Plans · Help</span></header><main><div class="plans"><h2 style="margin:0">Choose your plan</h2><div style="color:#666">Cancel any time. 7-day free trial.</div>
<div class="plan on"><b>Yearly</b><b>₺74.99/mo</b></div><div class="plan"><b>Monthly</b><b>₺149.99/mo</b></div></div>
<div class="card">Card number<div class="in">1234 5678 9012 3456</div>Name on card<div class="in">Full name</div><div class="btn">Start free trial</div></div></main></body></html>`;

const variant = (title, accent, body) => `<body style="margin:0;width:1200px;height:800px;font:24px -apple-system,sans-serif;background:#fff">
<div style="display:flex;justify-content:space-between;padding:22px 34px;border-bottom:1px solid #eee"><b>kitUP</b><span>Stories · Pricing · Log in</span></div>
<div style="padding:50px 60px"><div style="font-size:54px;font-weight:800;max-width:560px">${title}</div>${body}
<div style="margin-top:30px;display:inline-block;background:${accent};color:#fff;padding:16px 26px;border-radius:12px;font-weight:700">Start free</div></div></body>`;

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
  });
}

async function setupScratch(chromium) {
  rmSync(SCRATCH, { recursive: true, force: true });
  mkdirSync(join(HOME, '.dreamcontext'), { recursive: true });
  mkdirSync(join(HOME, '.local', 'bin'), { recursive: true });
  mkdirSync(join(PROJ, '_dream_context', 'state'), { recursive: true });
  writeFileSync(join(HOME, '.dreamcontext', '.secrets.json'), '{"github":{"token":"gho_fake_verify_token","login":"verify-user"}}');
  spawnSync('git', ['init', '-q'], { cwd: PROJ });
  writeFileSync(join(PROJ, '.mcp.json'), JSON.stringify({ mcpServers: { playwright: { type: 'stdio', command: 'npx', args: ['-y', '@playwright/mcp@latest'] } } }));
  writeFileSync(join(PROJ, 'checkout-draft.html'), CHECKOUT);
  // Three real pictures, drawn by Chromium.
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1200, height: 800 } });
  const pics = [
    ['a-hero.png', variant('Bedtime stories your child stars in', '#6d5cf6', '<div style="margin-top:30px;width:420px;height:260px;border-radius:24px;background:linear-gradient(135deg,#fc6,#f6a,#86f);float:right;margin-top:-140px"></div>')],
    ['b-proof.png', variant('Loved by 40,000 parents', '#e0a100', '<div style="display:flex;gap:16px;margin-top:24px">' + '<div style="width:220px;height:110px;background:#f2f2f2;border-radius:12px"></div>'.repeat(3) + '</div>')],
    ['c-pricing.png', variant('One plan, every story', '#2a9d8f', '<div style="display:flex;gap:16px;margin-top:24px"><div style="width:300px;height:160px;border:3px solid #6d5cf6;border-radius:12px"></div><div style="width:300px;height:160px;border:1px solid #ccc;border-radius:12px"></div></div>')],
  ];
  for (const [name, html] of pics) { await p.setContent(html); await p.screenshot({ path: join(PROJ, name) }); }
  // The second is a SMALL file (300x200 px): a presented picture fills its slide whatever its
  // pixels (owner 2026-12-03, a 90x200 phone screen stayed 90x200 in a presentation).
  await p.setViewportSize({ width: 300, height: 200 });
  await p.setContent(pics[1][1].replace('<body style="', '<body style="zoom:0.25;'));
  await p.screenshot({ path: join(PROJ, pics[1][0]) });
  await b.close();

  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, STANDIN);
  chmodSync(bin, 0o755);
  const add = spawnSync(process.execPath, [CLI, 'vaults', 'add', 'proj', PROJ], { env: { ...process.env, HOME }, encoding: 'utf-8' });
  if (add.status !== 0) throw new Error(`vaults add failed: ${add.stderr || add.stdout}`);
}

async function startServer(port) {
  const PATH = ['/usr/bin', '/bin', '/usr/sbin', '/sbin', dirname(process.execPath)].join(':');
  const srv = spawn(process.execPath, [CLI, 'dashboard', '--no-open', '-p', String(port)], {
    cwd: PROJ, env: { ...process.env, HOME, PATH, DREAMCONTEXT_DESKTOP: '1', DREAMCONTEXT_OWNER_KEY_STDIN: '1' }, stdio: ['pipe', 'ignore', 'ignore'],
  });
  // The owner key, as the desktop shell hands it: the Browser tab's calls are the owner's own.
  srv.stdin.write(`${OWNER_KEY}\n`);
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try { const res = await fetch(`http://127.0.0.1:${port}/`); if (res.ok) return srv; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  srv.kill();
  throw new Error('dashboard server did not come up');
}

const results = [];
const ok = (label, cond, detail) => {
  results.push(!!cond);
  console.log(`${cond ? '✓' : '✗'} ${label}${!cond && detail !== undefined ? `\n    ${String(detail).slice(0, 400)}` : ''}`);
};

async function main() {
  if (!existsSync(CLI)) throw new Error('run `npm run build` first');
  const { chromium } = await import(join(REPO, 'node_modules', 'playwright', 'index.mjs'));
  await setupScratch(chromium);
  const port = await freePort();
  const srv = await startServer(port);
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 832 } });
  await page.addInitScript(SHELL);
  const errors = [];
  page.on('pageerror', (e) => { errors.push(String(e)); console.log(`  [page error] ${String(e).slice(0, 160)}`); });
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
  const width = (sel) => vis(sel).first().evaluate((e) => Math.round(e.getBoundingClientRect().width));
  const tabNames = () => page.locator('[data-testid="super-page-tab"]:visible .super-page-tab-name').allInnerTexts();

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
    ok('no panel before anything is presented', (await vis('[data-testid="super-page-panel"]').count()) === 0);
    const fullW = await width('.chat-side-column');

    console.log('── 1. one file');
    // The slide must be in the DOM in the same commit that opens the panel (a push from the
    // stream, no click): record each change of the host's open/motion attributes as it lands.
    await page.evaluate(() => {
      window.__panelMoves = [];
      // The whole page: the chat's host may be mounted again when its session starts.
      new MutationObserver((records) => {
        for (const host of new Set(records.map((r) => r.target))) {
          if (!host.matches?.('.chat-side-host[data-chat-side-panel]') || host.getBoundingClientRect().width === 0) continue;
          const col = host.querySelector('.chat-side-column');
          window.__panelMoves.push({ open: host.getAttribute('data-panel-open'), motion: host.getAttribute('data-motion'), slide: !!host.querySelector('.chat-side-slide'), transition: col ? getComputedStyle(col).transitionDuration : '' });
        }
      }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['data-panel-open', 'data-motion'] });
    });
    await send('PRESENT1');
    const opened = await until(async () => (await vis('[data-testid="super-page-panel"]').count()) === 1, 20000);
    if (!opened) {
      // What the agent's present answered, from the step itself.
      await vis('.chat-toolcard, .super-steps-line:not(.super-steps-line--static), .chat-tool-row').first().click().catch(() => {});
      console.log(`  [pane] ${(await paneText()).slice(-900)}`);
    }
    ok('the panel opens beside the chat', opened);
    const firstOpen = await page.evaluate(() => window.__panelMoves.find((m) => m.open === 'true'));
    ok('…sliding in from the same commit that opens it (a push, no click)', !!firstOpen && firstOpen.motion === 'in' && firstOpen.slide && firstOpen.transition !== '0s', JSON.stringify(await page.evaluate(() => window.__panelMoves)));
    ok('…with one tab named after the file', await until(async () => JSON.stringify(await tabNames()) === JSON.stringify(['checkout-draft.html'])), JSON.stringify(await tabNames()));
    ok('…and no Today tab', (await vis('[data-testid="super-page-tab-today"]').count()) === 0);
    ok('…showing the file', await until(async () => (await vis('[data-testid="chat-panel-slide"][data-path="checkout-draft.html"]').count()) === 1));
    const narrowW = await width('.chat-side-column');
    ok('…and the chat column narrower, at least 440 px', narrowW < fullW && narrowW >= 440, `${fullW} → ${narrowW}`);
    ok('the transcript keeps one row: name · shown on the right · Show',
      await until(async () => (await vis('[data-testid="chat-present-row"]').count()) === 1 && /checkout-draft\.html.*shown on the right/.test(await vis('[data-testid="chat-present-row"]').first().innerText().then((s) => s.replace(/\s+/g, ' ')))),
      await vis('[data-testid="chat-present-row"]').first().innerText().catch(() => ''));
    ok('…and the step is not drawn as a tool card', (await page.locator('.chat-toolcard[data-tool="Bash"]:visible').count()) === 0);
    await until(async () => (await paneText()).includes('PRESENTED-ONE'));
    await page.waitForTimeout(1200);
    // The slide-in must not scroll anything sideways (a tab brought into view once scrolled the
    // clipped host, cutting the chat's left edge and leaving a gap on the right).
    const shifted = await page.evaluate(() => {
      const out = [];
      for (let n = document.querySelector('.chat-side-column'); n; n = n.parentElement) if (n.scrollLeft) out.push(`${n.className}:${n.scrollLeft}`);
      const host = document.querySelector('.chat-side-host')?.getBoundingClientRect();
      const col = document.querySelector('.chat-side-column')?.getBoundingClientRect();
      if (host && col && Math.abs(host.left - col.left) > 1) out.push(`column ${col.left} vs host ${host.left}`);
      return out;
    });
    ok('…and nothing is scrolled sideways once it has slid in', shifted.length === 0, shifted.join(', '));
    if (shots) await page.screenshot({ path: `${shots}/result-1.png` });

    console.log('── 2. close and Show');
    await vis('[data-testid="super-page-tab-close"]').first().click();
    ok('closing the tab gives the chat its full width back', await until(async () => (await vis('[data-testid="super-page-panel"]').count()) === 0 && (await width('.chat-side-column')) === fullW));
    const firstClose = await page.evaluate(() => { const m = window.__panelMoves; const at = m.findIndex((x) => x.open === 'true'); return m.slice(at + 1).find((x) => x.open === null); });
    ok('…sliding out as it closes, the panel still drawn', !!firstClose && firstClose.motion === 'out' && firstClose.slide, JSON.stringify(firstClose));
    await vis('[data-testid="chat-present-show"]').first().click();
    ok('the row\'s Show brings it back', await until(async () => JSON.stringify(await tabNames()) === JSON.stringify(['checkout-draft.html'])));

    console.log('── 3. three pictures');
    await send('PRESENT3');
    ok('three pictures are one more tab, shown, with a count of 3',
      await until(async () => (await tabNames()).length === 2 && (await vis('[data-testid="super-page-tab"][aria-selected="true"] [data-testid="super-page-tab-count"]').innerText()) === '3'),
      JSON.stringify(await tabNames()));
    ok('…1 / 3 with ‹ › and a strip of three', await until(async () => (await vis('[data-testid="present-pos"]').innerText()).replace(/\s/g, '') === '1/3' && (await vis('[data-testid="present-thumb"]').count()) === 3));
    await vis('[data-testid="present-next"]').first().click();
    ok('› steps to the second picture', await until(async () => (await vis('[data-testid="present-pos"]').innerText()).replace(/\s/g, '') === '2/3' && (await vis('[data-testid="chat-panel-slide"][data-path="b-proof.png"]').count()) === 1));
    // A picture's drawn size against its slide (object-fit contain letterboxes inside the element).
    const fills = () => vis('[data-testid="chat-panel-slide"] img.viewer-media').evaluateAll((els) => els.map((img) => {
      const r = img.getBoundingClientRect();
      const box = img.closest('[data-testid="chat-panel-slide"]').getBoundingClientRect();
      const k = getComputedStyle(img).objectFit === 'contain' ? Math.min(r.width / img.naturalWidth, r.height / img.naturalHeight) : r.width / img.naturalWidth;
      const w = img.naturalWidth * k;
      const h = img.naturalHeight * k;
      return { natural: `${img.naturalWidth}x${img.naturalHeight}`, fill: Math.max(w / box.width, h / box.height), inside: w <= box.width + 1 && h <= box.height + 1 };
    }));
    let small = [];
    ok('…the small 300x200 picture fills its slide, whole', await until(async () => { small = await fills(); return small.length === 1 && small[0].natural === '300x200' && small[0].fill > 0.97 && small[0].inside; }), JSON.stringify(small));
    await vis('[data-testid="present-prev"]').first().click();
    await vis('[data-testid="present-pair"]').first().click();
    ok('Side by side shows two', await until(async () => (await vis('[data-testid="chat-panel-slide"]').count()) === 2));
    let two = [];
    ok('…both pictures fill their halves, whole', await until(async () => { two = await fills(); return two.length === 2 && two.every((d) => d.fill > 0.97 && d.inside); }), JSON.stringify(two));
    await vis('[data-testid="present-single"]').first().click();
    ok('the row reads 3 images · shown on the right', await until(async () => /Homepage variants.*3 images.*shown on the right/.test((await vis('[data-testid="chat-present-row"]').nth(1).innerText()).replace(/\s+/g, ' '))));
    await until(async () => (await paneText()).includes('PRESENTED-THREE'));
    await page.waitForTimeout(1500);
    if (shots) await page.screenshot({ path: `${shots}/result-3.png` });

    console.log('── 4. the live browser');
    await send('BROWSE');
    ok('the Browser tab opens by itself', await until(async () => (await vis('[data-testid="super-page-tab-browser"]').count()) === 1, 30000));
    ok('…and shows the page live on the right', await until(async () => (await vis('[data-testid="panel-browser"] .panel-browser-picture').count()) === 1, 20000));
    ok('the step keeps one line: Live on the right · Show', await until(async () => (await vis('[data-testid="chat-live-right"]').count()) === 1, 10000));
    ok('…and draws no picture inline', (await vis('.chat-browser').count()) === 0);
    await until(async () => (await paneText()).includes('BROWSED'));
    await page.waitForTimeout(1500);
    if (shots) await page.screenshot({ path: `${shots}/result-2.png` });
    await vis('[data-testid="super-page-tab"]').nth(1).click();
    await vis('[data-testid="chat-live-right-show"]').first().click();
    ok('…its Show brings the Browser tab forward', await until(async () => (await vis('[data-testid="super-page-tab-browser"][aria-selected="true"]').count()) === 1));

    await vis('[data-testid="super-page-tab"]').nth(0).click();
    ok('the composer\'s globe is there', (await vis('[data-testid="chat-cmp-browser"]').count()) === 1);
    await vis('[data-testid="chat-cmp-browser"]').first().click();
    ok('…and brings the Browser tab forward', await until(async () => (await vis('[data-testid="super-page-tab-browser"][aria-selected="true"]').count()) === 1));
    await vis('[data-testid="super-page-tab"]').nth(0).click();
    await vis('.chat-cmp-input').first().click();
    await page.keyboard.press('Meta+Shift+KeyB');
    ok('⇧⌘B brings the Browser tab forward', await until(async () => (await vis('[data-testid="super-page-tab-browser"][aria-selected="true"]').count()) === 1));

    console.log('── 6. the panel\'s keys');
    await vis('[data-testid="super-page-tab"]').nth(1).click();
    await vis('[data-testid="present-next"]').first().focus();
    await page.keyboard.press('ArrowLeft');
    ok('← moves through the pictures', await until(async () => (await vis('[data-testid="present-pos"]').innerText()).replace(/\s/g, '') === '3/3'));
    const before = (await tabNames()).length;
    await page.keyboard.press('Escape');
    ok('Esc in the panel closes the shown tab', await until(async () => (await tabNames()).length === before - 1), JSON.stringify(await tabNames()));
    await vis('[data-testid="super-page-tab"]').nth(0).click();
    await vis('[data-testid="super-page-tab"]').nth(0).focus();
    await page.keyboard.press('Meta+KeyW');
    ok('⌘W in the panel closes its tab, never the chat', await until(async () => (await tabNames()).length === 0 && (await vis('.chat-cmp-input').count()) === 1), JSON.stringify(await tabNames()));
    ok('…the panel then shows its Browser tab, never an empty body', await until(async () => (await vis('[data-testid="super-page-tab-browser"][aria-selected="true"]').count()) === 1 && (await vis('[data-testid="panel-browser"]').count()) === 1));
    await vis('[data-testid="super-page-tab-browser"]').first().focus();
    await page.keyboard.press('Meta+Shift+KeyT');
    ok('⇧⌘T reopens the last one closed', await until(async () => JSON.stringify(await tabNames()) === JSON.stringify(['checkout-draft.html'])), JSON.stringify(await tabNames()));

    console.log('── 5. the phone');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(1500);
    ok('no side panel on a phone', (await vis('[data-testid="super-page-panel"]').count()) === 0);
    ok('…the browser stays inside its step', await until(async () => (await vis('.chat-browser').count()) === 1, 10000));
    const rows = vis('[data-testid="chat-present-show"]');
    await rows.nth((await rows.count()) - 1).click();
    ok('Show opens the presentation as a full page', await until(async () => (await vis('[data-testid="chat-panel-sheet"]').count()) === 1));
    ok('…with one ✕, its name, 1 / 3, ‹ › and a strip',
      (await vis('[data-testid="chat-panel-sheet"] [data-testid="present-close"]').count()) === 1
      && /Homepage variants/.test(await vis('[data-testid="chat-panel-sheet"]').innerText())
      && (await vis('[data-testid="chat-panel-sheet"] [data-testid="present-thumb"]').count()) === 3
      && (await vis('[data-testid="chat-panel-sheet"] [data-testid="present-next"]').count()) >= 1);
    await page.waitForTimeout(1200);
    if (shots) await page.screenshot({ path: `${shots}/result-4.png` });
    await vis('[data-testid="chat-panel-sheet"] [data-testid="present-close"]').first().click();
    ok('✕ closes it', await until(async () => (await vis('[data-testid="chat-panel-sheet"]').count()) === 0));
    ok('no page errors', errors.length === 0, errors.join(' | '));
  } finally {
    await browser.close();
    srv.kill();
  }

  const failed = results.filter((r) => !r).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  process.exit(failed ? 1 : 0);
}

main().catch((err) => { console.error(err); process.exit(1); });
