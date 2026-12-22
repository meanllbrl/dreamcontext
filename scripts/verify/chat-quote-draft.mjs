#!/usr/bin/env node
/**
 * A long draft survives a quote, and the caret stays where he types (user report 2026-12-21:
 * "I write for an hour, add a quote, and only the quote is left; ⌘Z does not bring it back",
 * and "new words land between earlier lines, not at the end").
 *
 *   npm run build && node scripts/verify/chat-quote-draft.mjs
 *
 * The case that lost the draft: a message waits in the queue (⌥⏎) while a turn runs, he goes on
 * writing the next long one, the queued message leaves by itself at the turn's end, and he then
 * quotes an answer (↩) or comments on selected words. Each step checks the whole draft is still
 * in the box, the quote chip after it, and typing at the end lands at the end. Run at the
 * desktop width and at 390 px (the phone web app shares the composer).
 *
 * Isolated scratch HOME, scripted `claude` (the chat-send-clears.mjs harness). Screenshots go to
 * VERIFY_SHOTS (default tmp/verify-shots/chat-quote-draft).
 */
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(tmpdir(), 'dreamcontext-verify-chat-quote-draft');
const HOME = join(SCRATCH, 'home');
const PROJ = join(SCRATCH, 'proj');
const DIST = process.env.DC_VERIFY_DIST || join(REPO, 'dist');

// The stand-in: every turn starts after 1.5 s, runs one 2.5 s tool step and answers.
const STANDIN = `#!${process.execPath}
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const inbox = [];
let busy = false;
let n = 0;
async function runTurn(prompt) {
  busy = true;
  n++;
  await sleep(1500);
  out({ type: 'system', subtype: 'init', session_id: 'verify-session', model: 'claude-opus-5', cwd: process.cwd(), permissionMode: 'default', slash_commands: [] });
  const id = 'tu' + n;
  out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: { command: 'echo step', description: 'step' } }] } });
  await sleep(2500);
  out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text: 'step' }] }] } });
  const answer = { role: 'assistant', content: [{ type: 'text', text: 'ANSWER ' + n + ' to: ' + prompt.slice(0, 40) + '\\n\\nQUOTABLE line of answer ' + n + '.' }] };
  out({ type: 'assistant', message: answer });
  out({ type: 'result', subtype: 'success', is_error: false, result: 'DONE', num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 10, output_tokens: 10 }, session_id: 'verify-session' });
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
    if (o.type === 'control_request') { out({ type: 'control_response', response: { subtype: 'success', request_id: o.request_id, response: {} } }); continue; }
    if (o.type !== 'user') continue;
    const text = ((o.message && o.message.content) || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
    if (text) { inbox.push(text); pump(); }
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
process.stdin.on('end', () => process.exit(0));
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
  writeFileSync(join(HOME, '.dreamcontext', 'agent-ui.json'), `${JSON.stringify({
    enabled: true, restoreTabs: true, defaultAgent: 'claude', autoTitle: false,
    hotkey: 'Ctrl+A', renderer: 'dom', chatView: true, screenMigrated: true,
    chatPermissionMode: 'bypass', chatDefaultModel: '', chatDefaultEffort: '',
  }, null, 2)}\n`);
  spawnSync('git', ['init', '-q'], { cwd: PROJ });
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, STANDIN);
  chmodSync(bin, 0o755);
  const add = spawnSync(process.execPath, [join(DIST, 'index.js'), 'vaults', 'add', 'proj', PROJ],
    { env: { ...process.env, HOME }, encoding: 'utf-8' });
  if (add.status !== 0) throw new Error(`vaults add failed: ${add.stderr || add.stdout}`);
}

async function startServer(port) {
  const PATH = ['/usr/bin', '/bin', '/usr/sbin', '/sbin', dirname(process.execPath)].join(':');
  const srv = spawn(process.execPath, [join(DIST, 'index.js'), 'dashboard', '--no-open', '-p', String(port)], {
    cwd: PROJ, env: { ...process.env, HOME, PATH, DREAMCONTEXT_DESKTOP: '1' }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try { const res = await fetch(`http://127.0.0.1:${port}/`); if (res.ok) return srv; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  srv.kill();
  throw new Error('dashboard server did not come up');
}

const SHOTS = process.env.VERIFY_SHOTS || join(REPO, 'tmp', 'verify-shots', 'chat-quote-draft');
/** A long draft: hundreds of lines, as written over an hour. */
const LONG = Array.from({ length: 300 }, (_, i) => `line ${i + 1} of the long draft, some words to read`).join('\n');

async function run(chromium, base, report, width) {
  const tag = `w${width}`;
  mkdirSync(SHOTS, { recursive: true });
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width, height: width < 500 ? 844 : 900 } });
  page.on('pageerror', (e) => report.note(`[page error] ${String(e).slice(0, 160)}`));
  const vis = (sel) => page.locator(`${sel}:visible`);
  const ok = (label, cond, detail) => report.check(`[${tag}] ${label}`, cond, detail);
  const until = async (fn, ms = 20000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { if (await fn().catch(() => false)) return true; await page.waitForTimeout(120); }
    return false;
  };
  const openSurface = async () => {
    for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(250); }
    if (!(await page.locator('.agent-surface.expanded').count())) {
      for (const sel of ['.agent-fab', '.agent-overlay-head', '.agent-surface']) {
        const el = page.locator(sel).first();
        if (await el.count()) { await el.click({ force: true }).catch(() => {}); await page.waitForTimeout(1200); }
        if (await page.locator('.agent-surface.expanded').count()) break;
      }
    }
    if (!(await vis('.chat-cmp-input').count())) {
      for (const loc of [page.locator('nav, aside').getByText('Chat', { exact: true }).first(), page.getByText('Chat 1', { exact: true }).first()]) {
        if (await vis('.chat-cmp-input').count()) break;
        await loc.click({ force: true }).catch(() => {});
        await page.waitForTimeout(2000);
      }
    }
  };
  const input = () => vis('.chat-cmp-input').first();
  const box = () => input().inputValue().catch(() => '?');
  const paneText = () => vis('.chat-pane').first().innerText().catch(() => '');
  const shot = async (name) => { const p = join(SHOTS, `${tag}-${name}`); await page.screenshot({ path: p }); report.note(`📸 ${p}`); };
  const idle = () => until(async () => { const t = await paneText(); return !t.includes('Working') && !t.includes('Starting Claude'); }, 30000);
  const answers = () => page.locator('.chat-pane:visible').getByText(/QUOTABLE line of answer \d+/);
  /** Type at the END of the box (Ctrl/Cmd+End) and check the words land at the end. */
  const typeAtEnd = async (words, label) => {
    await input().focus();
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End');
    await input().pressSequentially(words, { delay: 15 });
    const v = await box();
    ok(`${label}: typed words land at the end`, v.endsWith(words), v.slice(-120));
  };
  /** The whole long draft is still in the box, in order. */
  const draftKept = async (label) => {
    const v = await box();
    ok(`${label}: the whole draft is still in the box`, v.includes(LONG), `${v.length} chars: ${v.slice(0, 80)}…${v.slice(-80)}`);
  };

  await page.goto(`${base}/?vault=proj`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(3500);
  await openSurface();
  if (!(await vis('.chat-cmp-input').count())) await page.getByRole('button', { name: /Start chat/ }).click().catch(() => {});
  ok('a chat session opens', await until(async () => (await vis('.chat-cmp-input').count()) > 0, 20000));

  // 1. A turn runs; a second message is QUEUED (⌥⏎) behind it.
  await input().click();
  await input().pressSequentially('FIRST message', { delay: 3 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(600);
  await input().pressSequentially('QUEUED message', { delay: 3 });
  await page.keyboard.press('Alt+Enter');
  await page.waitForTimeout(400);
  ok('the queued message left the box', (await box()) === '', await box());

  // 2. He writes the next long message while the queue waits (paste-sized, then a few keys).
  await input().fill(LONG);
  await page.waitForTimeout(200);
  await typeAtEnd(' TAIL-A', 'while the turn runs');

  // 3. The turn ends; the queued message leaves by itself and its own turn runs. He does not type.
  ok('the queued message was sent by itself', await until(async () => (await paneText()).includes('ANSWER 2'), 30000));
  await idle();
  await page.waitForTimeout(500);
  await draftKept('after the queue drained');

  // 4. He quotes an answer with ↩ (hover the answer, its Quote-reply button).
  const ans = answers().last();
  await ans.hover();
  await page.waitForTimeout(300);
  const quoteBtn = vis('button[aria-label="Quote-reply"]').last();
  if (await quoteBtn.count()) await quoteBtn.click({ force: true });
  else report.note(`[${tag}] no Quote-reply button visible`);
  await page.waitForTimeout(700);
  await shot('after-quote.png');
  await draftKept('after ↩ Quote-reply');
  const afterQuote = await box();
  ok('after ↩ Quote-reply: the quote chip is in the box', afterQuote.length > LONG.length + 8, afterQuote.slice(-60));
  await typeAtEnd(' TAIL-B', 'after the quote');

  // 5. ⌘Z after a quote never leaves less than his draft.
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
  await page.waitForTimeout(300);
  await draftKept('after undo');

  // 6. Another queued message drains, then he comments on selected words of an answer.
  await input().focus();
  await input().evaluate((el) => { const v = el.value; el.setSelectionRange(v.length, v.length); });
  const before = await box();
  // Send something queued from a second box state: put it through the queue by ⌥⏎ while busy.
  await input().fill('');
  await input().pressSequentially('SECOND turn', { delay: 3 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(500);
  await input().pressSequentially('QUEUED again', { delay: 3 });
  await page.keyboard.press('Alt+Enter');
  await page.waitForTimeout(300);
  await input().fill(before);
  await page.waitForTimeout(200);
  await typeAtEnd(' TAIL-C', 'while the second turn runs');
  ok('the second queued message was sent', await until(async () => (await paneText()).includes('QUEUED again'), 30000));
  await idle();
  await page.waitForTimeout(600);
  // Select words inside the last answer and use the selection's Comment action.
  const target = answers().last();
  await target.scrollIntoViewIfNeeded();
  const bb = await target.boundingBox();
  if (bb) {
    // A real mouse drag over the first words of the answer: the selection bar opens on pointerup.
    await page.mouse.move(bb.x + 2, bb.y + bb.height / 2);
    await page.mouse.down();
    await page.mouse.move(bb.x + Math.min(120, bb.width - 4), bb.y + bb.height / 2, { steps: 8 });
    await page.mouse.up();
  }
  await page.waitForTimeout(600);
  const comment = vis('[data-testid="selection-comment"]').first();
  if (await comment.count()) { await comment.click(); await page.waitForTimeout(700); await draftKept('after a selection comment'); }
  else ok("the selection bar offers Comment", false, "no [data-testid=selection-comment] on screen");
  await shot('after-selection.png');
  await typeAtEnd(' TAIL-D', 'after the selection quote');

  // 7. The caret while a turn streams in: lines typed one after another, with Shift+⏎, each
  // landing at the end, the box holding the long draft and its chips.
  const kept = await box();
  await input().fill('');
  await input().pressSequentially('THIRD turn', { delay: 3 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
  await input().fill(kept);
  for (let i = 1; i <= 6; i++) {
    await input().focus();
    if (i === 1) await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End');
    await page.keyboard.press('Shift+Enter');
    await page.keyboard.type(`streamed line ${i}`, { delay: 25 });
    const v = await box();
    ok(`while the turn streams, line ${i} lands at the end`, v.endsWith(`\nstreamed line ${i}`), v.slice(-80));
    await page.waitForTimeout(500);
  }
  await idle();
  await page.waitForTimeout(500);
  await page.keyboard.type(' after-turn', { delay: 25 });
  ok('after the turn ended, typing still lands at the end', (await box()).endsWith('streamed line 6 after-turn'), (await box()).slice(-80));
  await shot('after-streaming.png');
  await browser.close();
}

const report = {
  pass: 0, fails: [], notes: [],
  check(label, cond, detail) {
    if (cond) { this.pass++; console.log(`  ✓ ${label}`); }
    else { this.fails.push(label); console.log(`  ✗ ${label}${detail !== undefined ? `\n      ${JSON.stringify(detail)}` : ''}`); }
  },
  note(msg) { this.notes.push(msg); console.log(`  ${msg}`); },
};

let server = null;
try {
  const pw = await import('@playwright/test');
  const chromium = pw[process.env.ENGINE || 'chromium'];
  for (const width of (process.env.WIDTHS || '1440,390').split(',').map(Number)) {
    setupScratch();
    const port = await freePort();
    server = await startServer(port);
    await run(chromium, `http://127.0.0.1:${port}`, report, width);
    server.kill();
    server = null;
  }
} catch (err) {
  report.fails.push(`harness: ${err instanceof Error ? err.message : String(err)}`);
  console.error(err);
} finally {
  if (server) server.kill();
}
console.log(`\n${report.fails.length === 0 ? '✅' : '❌'} ${report.pass} passed, ${report.fails.length} failed`);
report.fails.forEach((f) => console.log('   ✗', f));
process.exit(report.fails.length ? 1 : 0);
