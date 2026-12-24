#!/usr/bin/env node
/**
 * A project's Super chat stands whole while the server has not confirmed its record yet
 * (sohbet-yarim, owner 2026-12-24: "yüklenene kadar sohbet bu şekilde yarım kalıyor").
 *
 * Two handed-over scratch projects, the real server, a scripted `claude`. The window opens acme;
 * globex's Super row is clicked while every `/super/state` answer of globex is HELD, then let go:
 *   - held: the list reaches the composer, the composer stands at the pane's foot and takes text;
 *   - a message sent meanwhile shows as his bubble and goes out once, after the answer;
 *   - at the answer: the draft, the caret and the row he reads stay where they were;
 *   - sent while its picture still uploads, the answer first: it goes out once, with the picture.
 *
 *   npm run build && node scripts/verify/super-held-full.mjs   (CLI_PATH=<other dist/index.js>, ENGINES=chromium,webkit, UPLOAD_ONLY=1)
 */
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import playwright from 'playwright';
import { cleanEnv, freePort, reporter } from './lib/super-scratch.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const CLI = process.env.CLI_PATH || join(REPO, 'dist', 'index.js');
const SHOTS = process.env.SHOTS_DIR || join(REPO, 'tmp', 'verify-super-held-full');
const ENGINES = (process.env.ENGINES || 'chromium').split(',');
const { ok, result, summary } = reporter();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 20_000) => { for (const end = Date.now() + ms; Date.now() < end;) { try { if (await fn()) return true; } catch { /* again */ } await sleep(100); } return false; };

async function run(engine, upload = false) {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'dc-held-')));
  const home = join(scratch, 'home');
  const frames = join(scratch, 'frames.ndjson');
  for (const d of [join(home, '.dreamcontext'), join(home, '.local', 'bin'), join(scratch, 'cwd'), SHOTS]) mkdirSync(d, { recursive: true });
  writeFileSync(join(home, '.local', 'bin', 'claude'), `#!${process.execPath}
const { appendFileSync } = require('node:fs');
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
let buf = '';
process.stdin.on('data', (c) => { buf += c; let nl; while ((nl = buf.indexOf('\\n')) !== -1) {
  const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1); if (!line) continue;
  const o = JSON.parse(line);
  if (o.type === 'control_request') { out({ type: 'control_response', response: { subtype: 'success', request_id: o.request_id, response: {} } }); continue; }
  if (o.type !== 'user') continue;
  const content = o.message.content; const text = typeof content === 'string' ? content : content.filter((b) => b.type === 'text').map((b) => b.text).join('\\n');
  appendFileSync(${JSON.stringify(frames)}, JSON.stringify({ cwd: process.cwd(), text }) + '\\n');
  out({ type: 'system', subtype: 'init', session_id: 's', model: 'claude-opus-5', cwd: process.cwd(), permissionMode: 'auto', slash_commands: [] });
  // Answered in words: a silent turn would make the server ask again, quoting his message.
  out({ type: 'assistant', message: { id: 'm' + Date.now(), role: 'assistant', content: [{ type: 'text', text: 'Noted.' }] }, session_id: 's' });
  out({ type: 'result', subtype: 'success', is_error: false, result: '', num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1 }, session_id: 's' });
} });
process.stdin.on('end', () => process.exit(0));
`);
  chmodSync(join(home, '.local', 'bin', 'claude'), 0o755);
  writeFileSync(join(home, '.dreamcontext', 'agent-ui.json'), JSON.stringify({ enabled: true, restoreTabs: true, defaultAgent: 'claude', autoTitle: false, renderer: 'dom', chatView: true, screenMigrated: true, chatPermissionMode: 'auto' }));
  const sid = {};
  for (const name of ['acme', 'globex']) {
    const p = join(scratch, name);
    sid[name] = crypto.randomUUID();
    mkdirSync(join(p, '_dream_context', 'state'), { recursive: true });
    spawnSync('git', ['-C', p, 'init', '-q']);
    const added = spawnSync(process.execPath, [CLI, 'vaults', 'add', name, p], { cwd: p, env: cleanEnv(home), encoding: 'utf-8' });
    if (added.status !== 0) throw new Error(added.stderr || added.stdout);
    writeFileSync(join(p, '_dream_context', 'state', '.super-agent.json'), JSON.stringify({ v: 1, session: sid[name], enabled: true, containers: [], groups: [], view: { mode: 'float' }, children: {}, queue: [], notes: {}, away: { since: null, events: 0 }, dismissed: [], pool: [], ownerBatches: [], team: [] }));
    const dir = join(home, '.claude', 'projects', p.replace(/[^a-zA-Z0-9]/g, '-'));
    mkdirSync(dir, { recursive: true });
    const row = (type, text, i) => JSON.stringify({ type, cwd: p, uuid: crypto.randomUUID(), sessionId: sid[name], timestamp: new Date(Date.now() - 3600_000 + i * 20_000).toISOString(), message: { role: type, content: [{ type: 'text', text }] } });
    const rows = [];
    for (let i = 1; i <= 24; i++) rows.push(row('user', `Question ${i}: how is the weekly report?`, i * 2), row('assistant', `**Report ${i} is ready.** Sales are up on last week and refunds are flat. The two open points are the checkout page and the price test.\n\n- Checkout: three steps, live since Monday.\n- Price test: 676 visits, no decision yet.\n\nNext I will compare it with the week before and write the result here.`, i * 2 + 1));
    writeFileSync(join(dir, `${sid[name]}.jsonl`), `${rows.join('\n')}\n`);
  }
  writeFileSync(join(home, '.dreamcontext', 'launcher-ui.json'), JSON.stringify({ view: 'list', shell: 'new', drawerOpen: true, drawerExpanded: ['acme', 'globex'], projectOrder: ['acme', 'globex'], lastVault: 'acme' }));
  const port = await freePort();
  const PATH = [join(home, '.local', 'bin'), '/usr/bin', '/bin', '/usr/sbin', '/sbin', dirname(process.execPath)].join(':');
  const srv = spawn(process.execPath, [CLI, 'dashboard', '--launcher', '--no-open', '-p', String(port)], { cwd: join(scratch, 'cwd'), env: { ...cleanEnv(home), PATH }, stdio: 'ignore' });
  let browser;
  try {
    if (!(await until(async () => (await fetch(`http://127.0.0.1:${port}/`)).ok, 40_000))) throw new Error('server did not come up');
    browser = await playwright[engine].launch();
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: 'light' });
    await ctx.addInitScript(`Object.defineProperty(window, '__TAURI_INTERNALS__', { value: {}, configurable: true });`);
    const page = await ctx.newPage();
    const crashes = [];
    page.on('pageerror', (e) => { if (!/tauri|invoke/i.test(String(e))) crashes.push(String(e).slice(0, 200)); });
    await page.route('**/api/onboarding/readiness**', async (r) => { const res = await r.fetch(); await r.fulfill({ json: { ...(await res.json()), ready: true } }); });
    let hold = false; let release = () => {}; let gate = Promise.resolve(); let prefetched = false;
    await page.route('**/api/super/state**', async (r) => { if (hold && r.request().headers()['x-dreamcontext-vault'] === 'globex') await gate; await r.continue().catch(() => {}); });
    page.on('response', (r) => { if (r.url().includes(`chat-history?claudeId=${sid.globex}`)) prefetched = true; });
    await page.goto(`http://127.0.0.1:${port}/?vault=acme`, { waitUntil: 'domcontentloaded' });
    await sleep(2500);
    for (let i = 0; i < 3; i++) { const x = page.locator('.announcements-modal-close, button:has-text("Got it")').first(); if (await x.isVisible().catch(() => false)) { await x.click(); await sleep(300); } }
    if (!(await until(async () => prefetched, 30_000))) throw new Error('globex was never read ahead');
    await sleep(500);

    hold = true; gate = new Promise((r) => { release = r; });
    await page.locator('[data-drawer-project="globex"] [data-testid="drawer-super-row"]').click();
    const box = () => page.evaluate(() => {
      const inst = document.querySelector('.project-instance:not([hidden])');
      const clip = inst?.querySelector('.super-centre-clip');
      if (!clip) return null;
      const r = (el) => { if (!el || !el.getClientRects().length) return null; const b = el.getBoundingClientRect(); return { top: Math.round(b.top), bottom: Math.round(b.bottom) }; };
      const list = clip.querySelector('.chat-transcript');
      const scroll = list?.querySelector('.chat-scroll');
      const input = clip.querySelector('.chat-cmp-input');
      const fold = scroll?.getBoundingClientRect().top ?? 0;
      const first = [...(scroll?.querySelectorAll('[data-item-id]') ?? [])].find((e) => e.getBoundingClientRect().bottom > fold + 1);
      return { clip: r(clip), list: r(list), cmp: r(clip.querySelector('.chat-cmp')), writable: !!input && !input.disabled, value: input?.value ?? null, focused: !!input && document.activeElement === input, caret: input?.selectionStart ?? null,
        rows: scroll?.querySelectorAll('[data-item-id]').length ?? 0, first: first?.textContent?.slice(0, 40) ?? null, at: first ? Math.round(first.getBoundingClientRect().top - fold) : null, end: scroll ? Math.round(scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight) : null };
    });
    ok(`${engine}: the kept conversation is on screen while the answer is held`, await until(async () => (await box())?.rows > 5), JSON.stringify(await box()));
    if (upload) {
      let uploaded = () => {}; const dropGate = new Promise((r) => { uploaded = r; }); let dropping = false;
      await page.route('**/api/agent/drop**', async (r) => { dropping = true; await dropGate; await r.continue().catch(() => {}); });
      const input = page.locator('.project-instance:not([hidden]) .super-centre-clip .chat-cmp-input');
      await input.click();
      await input.evaluate((el) => {
        const bytes = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));
        const dt = new DataTransfer();
        dt.items.add(new File([bytes], 'shot.png', { type: 'image/png' }));
        el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      });
      ok(`${engine}: upload: the picture is on its way`, await until(async () => dropping, 5000));
      await page.keyboard.type('Look at this picture');
      await page.keyboard.press('Enter');
      release();
      await sleep(2500);
      const got = () => (existsSync(frames) ? readFileSync(frames, 'utf-8').split('\n') : []).filter((l) => l.includes('Look at this picture') && !/\bowed=\S+ kind=/.test(l));
      ok(`${engine}: upload: nothing goes out without its picture`, got().length === 0, got().join('\n').slice(0, 1000));
      uploaded();
      ok(`${engine}: upload: the message reaches the Super by itself`, await until(async () => got().length > 0, 12_000), JSON.stringify(await box()));
      await sleep(2000);
      ok(`${engine}: upload: once, with its picture`, got().length === 1 && got()[0].includes('shot'), got().join('\n').slice(0, 1000));
      ok(`${engine}: upload: the box is empty after it`, await until(async () => (await box())?.value === '', 5000), JSON.stringify(await box()));
      ok(`${engine}: upload: no page crash`, crashes.length === 0, crashes.join('\n'));
      return;
    }
    await sleep(1200);
    const held = await box();
    await page.screenshot({ path: join(SHOTS, `${engine}-loading.png`) });
    ok(`${engine}: held: the composer stands at the foot`, held.cmp && Math.abs(held.cmp.bottom - held.clip.bottom) <= 1, JSON.stringify(held));
    ok(`${engine}: held: the list reaches the composer`, held.cmp && Math.abs(held.list.bottom - held.cmp.top) <= 1, JSON.stringify(held));
    ok(`${engine}: held: the composer takes text`, held.writable);
    if (held.writable) {
      const input = page.locator('.project-instance:not([hidden]) .super-centre-clip .chat-cmp-input');
      await input.click();
      await page.keyboard.type('Sent while it loads');
      await page.keyboard.press('Enter');
      ok(`${engine}: held: his message is drawn at once as his bubble`, await until(async () => (await page.locator('[data-testid="chat-outbox"]').count()) === 1, 3000));
      await page.mouse.move(700, 400);
      for (let i = 0; i < 6; i++) { await page.mouse.wheel(0, -260); await sleep(60); }
      await sleep(900);
      await input.click();
      await page.keyboard.type('half a thought');
      for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowLeft');
      const before = await box();
      await page.evaluate(() => { window.__jump = []; const t0 = performance.now(); const go = () => {
        const clip = document.querySelector('.project-instance:not([hidden]) .super-centre-clip'); const s = clip?.querySelector('.chat-scroll'); const c = clip?.querySelector('.chat-cmp');
        const fold = s?.getBoundingClientRect().top ?? 0; const f = [...(s?.querySelectorAll('[data-item-id]') ?? [])].find((e) => e.getBoundingClientRect().bottom > fold + 1);
        window.__jump.push([Math.round(c?.getBoundingClientRect().top ?? -1), Math.round(c?.getBoundingClientRect().bottom ?? -1), f?.textContent?.slice(0, 24) ?? '', f ? Math.round(f.getBoundingClientRect().top - fold) : -1]);
        if (performance.now() - t0 < 4000) requestAnimationFrame(go); }; go(); });
      release();
      ok(`${engine}: the message he sent reaches the Super once`, await until(async () => existsSync(frames) && readFileSync(frames, 'utf-8').includes('Sent while it loads'), 20_000));
      await page.keyboard.type('X');
      await sleep(3000);
      const after = await box();
      // The scripted agent answers without a reply mark, so the server reminds it, quoting his message
      // (an `owed=` line, lib/super/inbox.ts): that is no second send.
      const sent = readFileSync(frames, 'utf-8').split('\n').filter((l) => l.includes('Sent while it loads') && !/\bowed=\S+ kind=/.test(l));
      ok(`${engine}: never twice`, sent.length === 1, sent.join('\n').slice(0, 4000));
      ok(`${engine}: the draft, the focus and the caret stay`, after.value === 'half a thouXght' && after.focused, JSON.stringify(after));
      ok(`${engine}: the row he reads stays`, after.first === before.first && Math.abs(after.at - before.at) <= 1, JSON.stringify({ before, after }));
      const seen = [...new Set((await page.evaluate(() => window.__jump)).map((f) => JSON.stringify(f)))];
      ok(`${engine}: no frame moved the composer or the list`, seen.length === 1, seen.slice(0, 8).join(' '));
    } else { release(); await sleep(4000); }
    await until(async () => (await box())?.writable, 15_000);
    await page.screenshot({ path: join(SHOTS, `${engine}-loaded.png`) });
    ok(`${engine}: no page crash`, crashes.length === 0, crashes.join('\n'));
  } finally {
    await browser?.close().catch(() => {});
    srv.kill();
    await sleep(300);
    rmSync(scratch, { recursive: true, force: true });
  }
}
for (const engine of ENGINES) { console.log(`· ${engine} · ${CLI}`); for (const upload of process.env.UPLOAD_ONLY ? [true] : [false, true]) await run(engine, upload).catch((e) => ok(`${engine}: ran to the end`, false, e.stack)); }
console.log(summary());
process.exit(result.fails.length ? 1 : 0);
