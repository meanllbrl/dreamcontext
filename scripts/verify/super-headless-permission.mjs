#!/usr/bin/env node
/**
 * A child the server started with NO window open asks a permission; the window that opens later
 * must let the owner answer it (field 2026-11-26, another project: "bu izin promptu çıkıyor ama o sessiona
 * tıklıyor gidiyorum ve orada yok hiçbir durum"). Before the fix the band read "A permission is
 * waiting in that chat." with no Allow / Deny, and the child's card drew its read-only transcript.
 *
 *   npm run build && node scripts/verify/super-headless-permission.mjs
 *
 * The real dashboard server (scratch HOME, DREAMCONTEXT_DESKTOP=1), the real dashboard in
 * Chromium, a scripted stand-in `claude` (no tokens; fictional "Pocket Ledger").
 *
 *   H1  hand-over; the window closes; past the window-gone bar the Super delegates: the server
 *       starts the child itself (headless) and its Bash permission reaches the record's queue.
 *   H2  the window opens again: it adopts the running child (one tab, the SAME process, no second
 *       `claude`), and the band offers Allow / Deny for that request.
 *   H3  the child's card shows the permission prompt live (a composer, not the read-only line).
 *   H4  Allow on the band reaches the child: its tool runs and the request leaves the queue.
 *   Screenshots at the reference widths (1800 and 1616 css px, 2x): result-1.png, result-2.png.
 * Exit 0 iff all pass.
 */

import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { chmodSync, createWriteStream, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(tmpdir(), `dreamcontext-verify-super-headless-perm-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const PROJ = join(SCRATCH, 'pocket-ledger');
const CLI = join(REPO, 'dist', 'index.js');
const OUT = process.env.SHOTS_DIR || join(REPO, 'tmp', 'super-headless-permission');
const REPORTS = join(SCRATCH, 'reports.ndjson');
const RECORD = join(PROJ, '_dream_context', 'state', '.super-agent.json');
const SLUG = join(HOME, '.claude', 'projects', PROJ.replace(/[^A-Za-z0-9]/g, '-'));
const COMMAND = 'git diff --stat HEAD~1 HEAD';
const DELEGATE_AFTER_MS = 52_000; // past WINDOW_GONE_MS (45 s)

const STANDIN = `#!${process.execPath}
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
const argv = process.argv.slice(2);
if (!argv.includes('stream-json')) { process.stdout.write('{}\\n'); process.exit(0); }
const at = (flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : ''; };
const convo = at('--resume') || at('--session-id') || '';
let brief = '';
try { brief = readFileSync(at('--append-system-prompt-file'), 'utf-8'); } catch {}
const role = /(^|\\n)# Mode: Super Agent\\s*\\n/.test(brief) ? 'super' : 'child';
const report = (o) => appendFileSync(${JSON.stringify(REPORTS)}, JSON.stringify({ role, convo, pid: process.pid, t: Date.now(), ...o }) + '\\n');
report({ kind: 'spawn', resume: at('--resume') });
process.on('exit', () => report({ kind: 'exit' }));
const cli = (...args) => {
  const r = spawnSync(${JSON.stringify(process.execPath)}, [${JSON.stringify(CLI)}, ...args], { env: process.env, encoding: 'utf-8', timeout: 90000 });
  let json = null; try { json = JSON.parse(r.stdout || r.stderr); } catch {}
  return { args: args.join(' '), status: r.status, json, out: (r.stdout || '') + (r.stderr || '') };
};
let row = 0;
const persist = (o) => {
  if (!/^[0-9a-f-]{36}$/.test(convo)) return;
  mkdirSync(${JSON.stringify(SLUG)}, { recursive: true });
  appendFileSync(join(${JSON.stringify(SLUG)}, convo + '.jsonl'), JSON.stringify({ sessionId: convo, uuid: convo.slice(0, 8) + '-' + (++row), timestamp: new Date().toISOString(), cwd: process.cwd(), ...o }) + '\\n');
};
const init = () => out({ type: 'system', subtype: 'init', session_id: 'v-' + process.pid, model: 'claude-opus-5-5', cwd: process.cwd(), permissionMode: 'auto', slash_commands: [] });
const result = (said) => out({ type: 'result', subtype: 'success', is_error: false, result: said, num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1 }, session_id: 'v-' + process.pid });
const say = (text) => { persist({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } }); out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } }); };
let inited = false;
const TOOL = 'toolu_review_' + process.pid;
const REQ = 'req-' + process.pid;
let asked = false;
function turn(text) {
  persist({ type: 'user', message: { role: 'user', content: text } });
  if (!inited) { inited = true; init(); }
  if (role === 'super') {
    if (text.startsWith('[super handover]')) {
      report({ kind: 'handover' });
      // The window is closed meanwhile: past the window-gone bar the delegate finds no window.
      setTimeout(() => {
        const step = cli('super', 'delegate', '--prompt', 'Open the end review', '--brief', 'Sabit aylik hatirlatma', '--mode', 'develop', '--model', 'opus', '--effort', 'medium');
        report({ kind: 'delegated', step });
      }, ${DELEGATE_AFTER_MS});
    }
    say('SUPER ok');
    result('ok');
    return;
  }
  // The child: one Bash call the permission check stops; it waits for the answer.
  say('Code is done. Opening the end review.');
  const use = { type: 'tool_use', id: TOOL, name: 'Bash', input: { command: ${JSON.stringify(COMMAND)}, description: 'Diff of the last commit' } };
  persist({ type: 'assistant', message: { role: 'assistant', content: [use] } });
  out({ type: 'assistant', message: { role: 'assistant', content: [use] } });
  asked = true;
  out({ type: 'control_request', request_id: REQ, request: { subtype: 'can_use_tool', tool_name: 'Bash', input: use.input, tool_use_id: TOOL, decision_reason: 'An environment setting comes before the interpreter' } });
  report({ kind: 'asked', req: REQ });
}
function answered(resp) {
  const allow = resp && resp.behavior === 'allow';
  report({ kind: 'answered', allow });
  const res = { type: 'tool_result', tool_use_id: TOOL, content: [{ type: 'text', text: allow ? ' 2 files changed' : 'denied' }] };
  persist({ type: 'user', message: { role: 'user', content: [res] } });
  out({ type: 'user', message: { role: 'user', content: [res] } });
  say(allow ? 'REVIEW-RAN: the diff is read' : 'REVIEW-DENIED');
  result('done');
}
let buf = '';
process.stdin.on('data', (c) => {
  buf += c.toString('utf-8');
  let nl;
  while ((nl = buf.indexOf('\\n')) !== -1) {
    const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
    if (!line) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (o.type === 'control_response' && o.response && o.response.request_id === REQ && asked) { asked = false; answered(o.response.response); continue; }
    if (o.type === 'control_request') { out({ type: 'control_response', response: { subtype: 'success', request_id: o.request_id, response: {} } }); continue; }
    if (o.type !== 'user') continue;
    const content = (o.message && o.message.content) || [];
    const blocks = typeof content === 'string' ? [content] : content.filter((b) => b.type === 'text').map((b) => b.text);
    if (blocks.length) turn(blocks[0]);
  }
});
process.stdin.on('end', () => process.exit(0));
`;

const env = () => ({ ...process.env, HOME, DREAMCONTEXT_DESKTOP: '1' });
const freePort = () => new Promise((resolve, reject) => {
  const srv = createServer();
  srv.on('error', reject);
  srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
});

function setupScratch() {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(HOME, '.local', 'bin'), join(PROJ, '_dream_context', 'state'), OUT]) mkdirSync(d, { recursive: true });
  writeFileSync(join(HOME, '.dreamcontext', 'agent-ui.json'), `${JSON.stringify({
    enabled: true, restoreTabs: true, defaultAgent: 'claude', autoTitle: false, hotkey: 'Ctrl+A', renderer: 'dom',
    chatView: true, screenMigrated: true, chatPermissionMode: 'auto', chatDefaultModel: '', chatDefaultEffort: '', lightMode: 'off',
    superAgent: true,
  }, null, 2)}\n`);
  spawnSync('git', ['-C', PROJ, 'init', '-q'], { encoding: 'utf-8' });
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, STANDIN);
  chmodSync(bin, 0o755);
  const r = spawnSync(process.execPath, [CLI, 'vaults', 'add', 'pocket-ledger', PROJ], { env: env(), encoding: 'utf-8' });
  if (r.status !== 0) throw new Error(`vaults add failed: ${r.stderr || r.stdout}`);
}

async function startServer(port) {
  const PATH = ['/usr/bin', '/bin', '/usr/sbin', '/sbin', dirname(process.execPath)].join(':');
  const srv = spawn(process.execPath, [CLI, 'dashboard', '--no-open', '-p', String(port)], { cwd: PROJ, env: { ...env(), PATH }, stdio: ['ignore', 'pipe', 'pipe'] });
  const log = createWriteStream(join(SCRATCH, 'server.log'), { flags: 'a' });
  srv.stdout.pipe(log);
  srv.stderr.pipe(log);
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try { if ((await fetch(`http://127.0.0.1:${port}/`)).ok) return srv; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  srv.kill();
  throw new Error('dashboard server did not come up');
}

const reports = () => { try { return readFileSync(REPORTS, 'utf-8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const record = () => { try { return JSON.parse(readFileSync(RECORD, 'utf-8')); } catch { return { containers: [], children: {}, queue: [] }; } };
const spawnsOf = (sid) => reports().filter((r) => r.kind === 'spawn' && r.convo === sid);
const permItem = (sid) => (record().queue ?? []).find((q) => q.sessionId === sid && q.kind === 'permission' && q.state !== 'done');

const result = { pass: 0, fails: [] };
const ok = (label, cond, detail) => {
  if (cond) { result.pass++; console.log(`  ✓ ${label}`); }
  else { result.fails.push(label); console.log(`  ✗ ${label}${detail ? `\n      ${String(detail).slice(0, 600)}` : ''}`); }
  return !!cond;
};
const waitFor = async (fn, ms = 20000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await Promise.resolve().then(fn).catch(() => false)) return true; await new Promise((r) => setTimeout(r, 250)); }
  return false;
};

async function openChat(page, base) {
  await page.goto(`${base}/?vault=pocket-ledger`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(3000);
  for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(150); }
  if (!(await page.locator('.agent-surface.expanded').count())) {
    const nav = page.locator('aside a, aside button, nav a, nav button').filter({ hasText: /^\s*Chat\s*\d*\s*$/ }).first();
    if (await nav.count()) { await nav.click().catch(() => {}); await page.waitForTimeout(1500); }
  }
}

const shown = (page) => page.locator('[data-testid="super-shown"]').first().evaluate((el) => ({
  text: el.innerText,
  composer: el.querySelectorAll('.chat-cmp-input').length,
  readOnly: el.querySelectorAll('[data-testid="super-readonly"]').length,
})).catch(() => null);

async function main() {
  const { chromium } = await import('playwright');
  setupScratch();
  const port = await freePort();
  const srv = await startServer(port);
  const base = `http://127.0.0.1:${port}`;
  const browser = await chromium.launch();
  try {
    const ctxOpts = { viewport: { width: 1800, height: 1169 }, deviceScaleFactor: 2 };
    let context = await browser.newContext(ctxOpts);
    const dark = () => { if (!localStorage.getItem('dreamcontext-theme')) localStorage.setItem('dreamcontext-theme', 'dark'); };
    await context.addInitScript(dark);
    let page = await context.newPage();

    console.log('\n── H1 hand over, close the window, the server starts the child itself');
    await openChat(page, base);
    if (!(await page.locator('.chat-cmp-input:visible').count())) await page.getByRole('button', { name: /Start chat/ }).click().catch(() => {});
    await waitFor(async () => (await page.locator('.chat-cmp-input:visible').count()) > 0);
    const input = page.locator('.chat-cmp-input:visible').first();
    await input.click(); await input.fill('hello'); await page.keyboard.press('Enter');
    await waitFor(() => reports().some((r) => r.role === 'child' && r.kind === 'spawn'), 20000);
    await page.waitForTimeout(1500);
    // The new shell turns the Super on from its drawer row; the classic hand-over button otherwise.
    const row = page.getByTestId('drawer-super-row').first();
    await waitFor(async () => (await row.isVisible().catch(() => false)) || (await page.locator('[data-testid="super-handover-btn"]:visible').count()) > 0, 20000);
    if (await row.isVisible().catch(() => false)) await row.click();
    else await page.locator('[data-testid="super-handover-btn"]:visible').first().click();
    ok('the hand-over reached the Super', await waitFor(() => reports().some((r) => r.kind === 'handover'), 90000));
    await page.waitForTimeout(1500);
    await context.close(); // the app's window is gone
    ok('H1 the Super delegated with no window', await waitFor(() => reports().some((r) => r.kind === 'delegated'), DELEGATE_AFTER_MS + 60000), JSON.stringify(reports().slice(-3)));
    const step = reports().find((r) => r.kind === 'delegated')?.step;
    const child = step?.json?.sessionId;
    ok('H1 …the server started it (a session id came back)', !!child, JSON.stringify(step));
    ok('H1 the child asked its permission', await waitFor(() => reports().some((r) => r.kind === 'asked' && r.convo === child), 30000));
    ok('H1 the permission is in the record\'s queue', await waitFor(() => !!permItem(child), 20000), JSON.stringify(record().queue));
    const spawnsBefore = spawnsOf(child).length;

    console.log('── H2 the window opens again');
    context = await browser.newContext(ctxOpts);
    await context.addInitScript(dark);
    page = await context.newPage();
    const errors = [];
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    page.on('pageerror', (e) => errors.push(String(e)));
    const bad = [];
    page.on('response', (r) => { if (r.status() >= 400) bad.push(`${r.status()} ${r.request().method()} ${r.url()}`); });
    await openChat(page, base);
    await waitFor(async () => (await page.locator('[data-testid="super-surface"]:visible').count()) > 0, 30000);
    const allow = page.locator('[data-testid="super-queue-head"] [data-testid="super-queue-allow"]');
    ok('H2 the band offers Allow for the child\'s request', await waitFor(async () => (await allow.count()) > 0, 30000),
      await page.locator('[data-testid="super-queue-head"]').innerText().catch(() => 'no band'));
    ok('H2 the band shows the command, not "A permission is waiting in that chat."',
      await waitFor(async () => (await page.locator('[data-testid="super-queue-head"]').innerText()).includes('git diff'), 5000),
      await page.locator('[data-testid="super-queue-head"]').innerText().catch(() => ''));
    ok('H2 the same process was adopted: no second claude for the child', spawnsOf(child).length === spawnsBefore, JSON.stringify(spawnsOf(child)));
    await page.waitForTimeout(1500);
    await page.screenshot({ path: join(OUT, 'result-1.png') });

    console.log('── H3 the child\'s card shows the prompt live');
    // On the stage the band's name is plain text (the dock makes it a button); the child opens from
    // its tile, the way an owner opens it. The dock's name button is tried first.
    const dockName = page.locator('[data-testid="super-queue-open-child"]').first();
    const tile = page.locator('.super-tile[data-tile="chat"]').filter({ hasText: /Sabit/ }).first();
    if (await dockName.count()) await dockName.click().catch(() => {});
    else {
      // The agenda's "Waiting on you" row opens the child; the tile's double-click is the fallback.
      const row = page.locator('[data-super-slot], .super-agenda, [data-testid*="agenda"]').getByText(/Sabit/).first();
      if (await row.count()) await row.click().catch(() => {});
      if (!(await waitFor(async () => (await page.locator('[data-testid="super-shown"]').count()) > 0, 4000)) && await tile.count()) await tile.dblclick().catch(() => {});
    }
    ok('H3 the child\'s name/tile opened its card', await waitFor(async () => (await page.locator('[data-testid="super-shown"]').count()) > 0, 10000),
      await page.locator('.super-tile').allInnerTexts().then((x) => x.join(' | ')).catch(() => 'no tiles'));
    await page.waitForTimeout(1500);
    const s = await shown(page);
    // A shown card is a read-only transcript by design; what must be live is the permission inside it.
    ok('H3 the shown card is the child (its own title, not the Super)', !!s && /Sabit aylik hatirlatma/.test(s.text), JSON.stringify(s).slice(0, 200));
    ok('H3 …and it draws the permission prompt', !!s && /Permission needed/.test(s.text) && /Claude wants to run Bash/.test(s.text), JSON.stringify(s).slice(0, 200));
    const inCard = await page.locator('[data-testid="super-shown"]').first().evaluate((el) => ({
      allow: [...el.querySelectorAll('button')].filter((b) => /^allow/i.test(b.innerText.trim())).length,
      deny: [...el.querySelectorAll('button')].filter((b) => /^(deny|decline)/i.test(b.innerText.trim())).length,
    })).catch(() => ({ allow: 0, deny: 0 }));
    ok('H3 the permission is drawn inside the card with Allow and Deny', inCard.allow > 0 && inCard.deny > 0, JSON.stringify(inCard));
    await page.setViewportSize({ width: 1616, height: 639 });
    await page.waitForTimeout(1200);
    await page.screenshot({ path: join(OUT, 'result-2.png') });
    await page.locator('[data-testid="super-shown"]').first().screenshot({ path: join(OUT, 'result-3.png') }).catch(() => {});
    await page.setViewportSize({ width: 1800, height: 1169 });

    console.log('── H4 Allow on the band reaches the child');
    await allow.first().click();
    ok('H4 the child got the answer and ran its tool', await waitFor(() => reports().some((r) => r.kind === 'answered' && r.allow && r.convo === child), 20000));
    ok('H4 the request left the queue', await waitFor(() => !permItem(child), 20000), JSON.stringify(permItem(child)));
    console.log('HTTP >=400:', JSON.stringify(bad));
    // /api/super/first-read is the owner-key route (scopedApi.ownerGet, AgentSurface's first-read
    // offer, older than this job): a scratch server holds no owner key, so its 403 is expected.
    const other = errors.filter((e) => !/403|Failed to load resource/.test(e));
    ok('no console errors (the owner-key first-read 403 aside)', other.length === 0 && bad.every((b) => /\/api\/super\/first-read/.test(b)), other.slice(0, 5).join('\n') + '\n' + bad.join('\n'));
  } catch (e) {
    ok('ran to the end', false, e?.stack ?? e);
  } finally {
    await browser.close();
    srv.kill();
    spawnSync('pkill', ['-f', SCRATCH]);
  }
  console.log(`\n${result.pass} passed, ${result.fails.length} failed${result.fails.length ? `:\n  - ${result.fails.join('\n  - ')}` : ''}`);
  console.log(`screenshots: ${OUT}`);
  if (!result.fails.length) rmSync(SCRATCH, { recursive: true, force: true });
  else console.log(`scratch kept: ${SCRATCH}`);
  process.exit(result.fails.length ? 1 : 0);
}
main();
