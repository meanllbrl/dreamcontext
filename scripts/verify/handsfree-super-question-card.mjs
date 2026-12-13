#!/usr/bin/env node
/**
 * Hands-free PHONE: a child's question the Super Agent escalated is a card with its options
 * (owner 2026-10-24, 0.34.5: a child's 4-question AskUserQuestion escalated with `super queue ask`
 * reached the phone as a push and the Super's prose, never as a card; he answered by voice).
 *
 *   npm run build && node scripts/verify/handsfree-super-question-card.mjs
 *
 * The real dashboard server (scratch HOME, DREAMCONTEXT_DESKTOP=1, Mac mode over the loopback
 * stand-in for cloudflared, the power runner that only logs), the real desktop window in Chromium
 * (it holds the Super's and the child's sockets, the bridge), and a phone (iPhone 13, 390x844,
 * touch) signed in through the phone listener with the one-time link. `claude` is a scripted
 * stand-in; the CLI runs from inside the spawned chats with the env the server gave them.
 *
 *   1. hand over one chat on the desktop; the phone opens the Super Agent's mirror;
 *   2. the child asks FOUR questions (one multi-select); the Super escalates with `queue ask`;
 *   3. the phone draws the child's own card in the Super chat: four pages, every option;
 *   4. the owner answers on the phone (a pick, two picks, a pick, Other with words): the CHILD
 *      gets one answer with all four, the Super gets none; the card leaves on both surfaces.
 *
 *   HF_NO_WINDOW=1 closes the desktop window after step 3 (owner 2026-12-13: Super and children
 *   headless, every phone answer came back 409): the server itself must deliver the answer. The
 *   asking child is one the Super delegated, or (HF_CHILD=adopted) the hand-over's adopted chat;
 *   step 5 answers the Super's OWN question (`super ask`) on the phone, window still closed; step 6
 *   the Super's OWN Bash permission (on the phone within one read, Allow reaches it), step 7 a
 *   delegated child's permission (names its job, Deny reaches it).
 *
 * Collect, don't fail fast: every check prints ✓/✗. Exit 0 iff all pass.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { chmodSync, createWriteStream, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices } from 'playwright';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { openSuper, submit, superRows } from './lib/phone-shell.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(tmpdir(), `dc-verify-hf-super-card-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const PROJ = join(SCRATCH, 'acme-app');
const CLI = join(REPO, 'dist', 'index.js');
/** `HF_NO_WINDOW=1`: the desktop window closes after the card reaches the phone (step 3b). */
const NO_WINDOW = process.env.HF_NO_WINDOW === '1';
/** With no window: the asking child is one the Super delegated (a crew process, the field case),
 *  or with `HF_CHILD=adopted` the chat the hand-over adopted (spawned before it was crew). */
const DELEGATED = NO_WINDOW && process.env.HF_CHILD !== 'adopted';
const OUT = join(REPO, 'tmp', `verify-handsfree-super-question-card${NO_WINDOW ? (DELEGATED ? '-no-window' : '-no-window-adopted') : ''}`);
const FRAMES = join(SCRATCH, 'frames.ndjson');
const REPORTS = join(SCRATCH, 'reports.ndjson');
const POWER_LOG = join(SCRATCH, 'power.log');

const STANDIN = `#!${process.execPath}
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
const argv = process.argv.slice(2);
const at = (flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : ''; };
let brief = '';
try { brief = readFileSync(at('--append-system-prompt-file'), 'utf-8'); } catch {}
const role = /(^|\\n)# Mode: Super Agent\\s*\\n/.test(brief) ? 'super' : 'child';
const sid = 'verify-oq-' + process.pid;
const cli = (...args) => {
  const r = spawnSync(${JSON.stringify(process.execPath)}, [${JSON.stringify(CLI)}, ...args], { env: process.env, encoding: 'utf-8', timeout: 60000 });
  let json = null; try { json = JSON.parse(r.stdout || r.stderr); } catch {}
  return { args: args.join(' '), status: r.status, json, out: (r.stdout || '') + (r.stderr || '') };
};
const report = (o) => appendFileSync(${JSON.stringify(REPORTS)}, JSON.stringify({ role, pid: process.pid, t: Date.now(), ...o }) + '\\n');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let awaiting = null;
let seq = 0;
const ask = (request) => new Promise((resolve) => {
  const id = 'toolu_' + (++seq) + '_' + process.pid;
  out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: request.tool_name, input: request.input }] } });
  out({ type: 'control_request', request_id: 'req-' + process.pid + '-' + seq, request: { subtype: 'can_use_tool', ...request, tool_use_id: id, requires_user_interaction: true } });
  awaiting = (r) => { out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text: 'answered' }] }] } }); resolve(r); };
});
// A CLI call the way claude makes it: a Bash tool_use the transcript shows, then its result.
const shq = (a) => /^[A-Za-z0-9_.\/:=-]+$/.test(a) ? a : "'" + a.replace(/'/g, "'\\''") + "'";
const bashCall = (...args) => {
  const id = 'toolu_' + (++seq) + '_' + process.pid;
  out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: { command: ['dreamcontext', ...args].map(shq).join(' '), description: 'Ask the owner' } }] } });
  const r = cli(...args);
  out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text: r.out.trim() }], is_error: r.status !== 0 }] } });
  return r;
};
async function superTurn(text) {
  if (text.startsWith('[super handover]')) { report({ kind: 'handover', children: Object.keys(cli('super', 'state').json?.children ?? {}) }); return 'arranged'; }
  if (text.startsWith('[super event')) {
    const q = cli('super', 'queue', 'list');
    const items = q.json?.queue ?? [];
    const question = items.find((i) => i.kind === 'question' && i.state !== 'done' && i.state !== 'escalated');
    // The harness says when the owner has gone: it removes the presence first.
    
    const esc = question ? bashCall('super', 'queue', 'ask', question.id, 'The settings page: four choices for you') : null;
    report({ kind: 'escalated', esc });
    return 'The child has four questions about the settings page; the card is in this chat.';
  }
  if (text.includes('GO-ASKOWNER')) { const r = bashCall('super', 'ask', 'Ship the login fix now?', '--options', 'Ship it|Wait'); report({ kind: 'asked', r }); return 'Ship the login fix now?'; }
  // Asked with no tool row the chat can read (the tail must still draw it).
  if (text.includes('GO-ASKQUIET')) { const r = cli('super', 'ask', 'Rename the app to Acme Go?', '--options', 'Yes|No'); report({ kind: 'askedQuiet', r }); return 'One more question for you.'; }
  // Its OWN permission (owner 2026-12-13: the phone said "Waiting on you · Bash" and drew no card).
  // His own message, never a server reminder ([super owed], [super event]) that quotes it.
  const own = (k) => text.includes(k) && !/^\[super /.test(text.trim());
  if (own('GO-OWNPERM')) { const r = await ask({ tool_name: 'Bash', display_name: 'Bash', input: { command: 'sed -n 1,50p ~/.dreamcontext/brief.txt' }, description: 'Read Super state brief' }); report({ kind: 'ownPerm', response: r }); return 'read it'; }
  if (own('GO-CHILDPERM')) {
    const kids = Object.values(cli('super', 'state').json?.children ?? {}).filter((c) => !c.adopted);
    const target = kids[kids.length - 1]?.sessionId;
    report({ kind: 'sentPerm', target, r: target ? cli('super', 'send', target, 'PERM-Q') : null });
    return 'asked the child to write its packets';
  }
  if (text.includes('GO-DELEGATE')) { report({ kind: 'delegated', r: cli('super', 'delegate', '--model', 'sonnet', '--prompt', 'ASK-Q about the settings page') }); return 'started a child'; }
  const go = text.match(/GO-CHILDASK (\\S+)/);
  if (go) { report({ kind: 'sent', r: cli('super', 'send', go[1], 'ASK-Q') }); return 'asked the child'; }
  if (text.startsWith('[super answer]')) { report({ kind: 'answer', text }); return 'noted'; }
  report({ kind: 'owner', text });
  return 'ok';
}
async function childTurn(text) {
  if (text.includes('PERM-Q')) {
    const r = await ask({ tool_name: 'Bash', display_name: 'Bash', input: { command: 'dreamcontext builder review packet x --lens reviewer' }, description: 'Write round 2 packets for the fix' });
    report({ kind: 'childPerm', response: r });
    return 'packets written';
  }
  if (text.includes('ASK-Q')) {
    const r = await ask({ tool_name: 'AskUserQuestion', display_name: 'AskUserQuestion', input: { questions: [
      { question: 'Which layout for the settings page?', header: 'Layout', multiSelect: false, options: [{ label: 'Grid', description: 'cards in rows' }, { label: 'List', description: 'one column' }] },
      { question: 'Which accent colours?', header: 'Colours', multiSelect: true, options: [{ label: 'Red' }, { label: 'Blue' }, { label: 'Green' }] },
      { question: 'Ship it today?', header: 'Ship', multiSelect: false, options: [{ label: 'Yes' }, { label: 'No' }] },
      { question: 'Who reviews it?', header: 'Review', multiSelect: false, options: [{ label: 'Me' }, { label: 'The team' }] },
    ] } });
    report({ kind: 'answered', response: r });
    return 'got answer';
  }
  return 'ok';
}
let running = false;
let chain = Promise.resolve();
async function turn(blocks) {
  out({ type: 'system', subtype: 'init', session_id: sid, model: 'claude-opus-5', cwd: process.cwd(), permissionMode: 'auto', slash_commands: [] });
  let said = 'ok';
  try { said = role === 'super' ? await superTurn(blocks[0] ?? '') : await childTurn(blocks.join('')); } catch (e) { said = 'error ' + e; }
  out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: said }] } });
  out({ type: 'result', subtype: 'success', is_error: false, result: said, num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1 }, session_id: sid });
  report({ kind: 'turn-end', said });
}
let buf = '';
process.stdin.on('data', (c) => {
  buf += c.toString('utf-8');
  let nl;
  while ((nl = buf.indexOf('\\n')) !== -1) {
    const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
    if (!line) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (o.type === 'control_response') { if (awaiting) { const r = awaiting; awaiting = null; r(o.response && o.response.response); } continue; }
    if (o.type === 'control_request') { out({ type: 'control_response', response: { subtype: 'success', request_id: o.request_id, response: {} } }); continue; }
    if (o.type !== 'user') continue;
    const content = (o.message && o.message.content) || [];
    const blocks = typeof content === 'string' ? [content] : content.filter((b) => b.type === 'text').map((b) => b.text);
    if (!blocks.length) continue;
    appendFileSync(${JSON.stringify(FRAMES)}, JSON.stringify({ role, pid: process.pid, t: Date.now(), blocks, folded: running }) + '\\n');
    if (running) continue;
    running = true;
    chain = chain.then(() => turn(blocks)).finally(() => { running = false; });
  }
});
process.stdin.on('end', () => chain.then(() => process.exit(0)));
`;

const env = () => ({ ...process.env, HOME, DREAMCONTEXT_DESKTOP: '1' });
function setupScratch() {
  rmSync(SCRATCH, { recursive: true, force: true });
  rmSync(OUT, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(HOME, '.local', 'bin'), join(PROJ, '_dream_context', 'state'), OUT]) mkdirSync(d, { recursive: true });
  // The Mac's window hands over with the CLASSIC shell's Super tab (the new shell's desktop has no
  // such button); the phone is a device shell and opens the new shell whatever this says.
  writeFileSync(join(HOME, '.dreamcontext', 'launcher-ui.json'), JSON.stringify({ view: 'list', shell: 'classic' }));
  writeFileSync(join(HOME, '.dreamcontext', 'agent-ui.json'), `${JSON.stringify({
    enabled: true, restoreTabs: true, defaultAgent: 'claude', autoTitle: false, hotkey: 'Ctrl+A', renderer: 'dom',
    chatView: true, screenMigrated: true, chatPermissionMode: 'auto', chatDefaultModel: '', chatDefaultEffort: '', lightMode: 'off', superAgent: true,
  }, null, 2)}\n`);
  spawnSync('git', ['-C', PROJ, 'init', '-q']);
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, STANDIN);
  chmodSync(bin, 0o755);
  const r = spawnSync(process.execPath, [CLI, 'vaults', 'add', 'acme-app', PROJ], { env: env(), encoding: 'utf-8' });
  if (r.status !== 0) throw new Error(`vaults add failed: ${r.stderr || r.stdout}`);
}
const freePort = () => new Promise((res, rej) => { const s = createServer(); s.on('error', rej); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); });
async function startServer(port) {
  const PATH = [join(HOME, '.local', 'bin'), '/usr/bin', '/bin', '/usr/sbin', '/sbin', dirname(process.execPath)].join(':');
  const srv = spawn(process.execPath, [CLI, 'dashboard', '--no-open', '-p', String(port)], {
    cwd: PROJ, env: { ...env(), PATH, DREAMCONTEXT_MAC_VERIFY_POWER_LOG: POWER_LOG, DREAMCONTEXT_MAC_VERIFY_FAKE_TUNNEL: '1' }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const log = createWriteStream(join(OUT, 'server.log'));
  srv.stdout.pipe(log); srv.stderr.pipe(log);
  for (const end = Date.now() + 30_000; Date.now() < end;) {
    try { if ((await fetch(`http://127.0.0.1:${port}/`)).ok) return srv; } catch { /* not up */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  srv.kill();
  throw new Error('dashboard server did not come up');
}
const readNd = (p) => { try { return readFileSync(p, 'utf-8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const reports = () => readNd(REPORTS);
const frames = () => readNd(FRAMES);
const fails = [];
const ok = (label, cond, detail) => { console.log(`  ${cond ? '✓' : '✗'} ${label}${!cond && detail ? `\n      ${String(detail).slice(0, 900)}` : ''}`); if (!cond) fails.push(label); return !!cond; };
const until = async (page, fn, ms = 20000) => { for (const end = Date.now() + ms; Date.now() < end;) { if (await fn().catch(() => false)) return true; await page.waitForTimeout(200); } return false; };
async function say(page, text) {
  const input = page.locator('.chat-cmp-input:visible').first();
  await input.click();
  await input.fill(text);
  await submit(page);
}
const result = (r) => r?.json?.result ?? r?.json ?? {};

async function main() {
  setupScratch();
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const srv = await startServer(port);
  const api = async (method, path, body) => {
    const res = await fetch(`${base}${path}`, { method, headers: { 'x-dreamcontext-vault': 'acme-app', ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, json: await res.json().catch(() => ({})) };
  };
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, colorScheme: 'dark' });
  const page = await context.newPage();
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`[desktop] ${m.text()}`); });
  page.on('pageerror', (e) => errors.push(`[desktop] ${String(e)}`));
  let phoneCtx = null;
  try {
    console.log('\n── 1. the desktop hands one chat over; the phone opens the Super Agent');
    await page.goto(`${base}/?vault=acme-app`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(3000);
    for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(150); }
    if (!(await page.locator('.agent-surface.expanded').count())) {
      const nav = page.locator('aside a, aside button, nav a, nav button').filter({ hasText: /^\s*Chat\s*\d*\s*$/ }).first();
      if (await nav.count()) { await nav.click().catch(() => {}); await page.waitForTimeout(1500); }
    }
    if (!(await page.locator('.chat-cmp-input:visible').count())) await page.getByRole('button', { name: /Start chat/ }).click().catch(() => {});
    ok('a chat opens on the desktop', await until(page, async () => (await page.locator('.chat-cmp-input:visible').count()) > 0));
    await say(page, 'hello');
    await until(page, async () => frames().some((f) => f.role === 'child'), 30000);
    await page.waitForTimeout(1500);
    await page.locator('[data-testid="super-handover-btn"]:visible').first().click();
    ok('the super agent took the hand-over', await until(page, async () => reports().some((r) => r.kind === 'handover'), 60000));
    const child = reports().find((r) => r.kind === 'handover')?.children?.[0];
    ok('one child adopted', !!child, JSON.stringify(reports()));
    await until(page, async () => (await page.locator('[data-super-slot="centre"] .chat-cmp-input').count()) > 0, 20000);
    const superSession = (await api('GET', '/api/super/state')).json.session;

    const setup = await api('POST', '/api/handsfree/mac/setup', {});
    const started = await api('POST', '/api/handsfree/mac/start', { vaults: ['acme-app'] });
    ok('Mac mode starts for the project', setup.status === 200 && started.status === 200, JSON.stringify(started.json).slice(0, 200));
    const qr = (await api('POST', '/api/handsfree/mac/qr')).json.url;
    phoneCtx = await browser.newContext({ ...devices['iPhone 13'], viewport: { width: 390, height: 844 }, colorScheme: 'dark' });
    await markAnnouncementsSeen(phoneCtx, base);
    const phone = await phoneCtx.newPage();
    const forbidden = [];
    phone.on('console', (m) => { if (m.type() === 'error') errors.push(`[phone] ${m.text()}`); });
    phone.on('pageerror', (e) => errors.push(`[phone] ${String(e)}`));
    phone.on('response', (r) => { if (r.status() === 403) forbidden.push(`${r.request().method()} ${r.url().replace(/^https?:\/\/[^/]+/, '')}`); });
    await phone.goto(qr, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    ok('the phone signed in through the phone listener', await until(phone, async () => phone.url().includes('vault=acme-app'), 25000), phone.url());
    for (let i = 0; i < 3; i++) { const x = phone.locator('.announcements-modal-close'); if (!(await x.count())) break; await x.first().click().catch(() => {}); await phone.waitForTimeout(300); }
    ok('the phone lists ONE row, the Super Agent', await until(phone, async () => (await superRows(phone, 'acme-app')) === 1, 25000));
    await openSuper(phone, 'acme-app');
    ok('the Super Agent\'s chat opens on the phone', await until(phone, async () => (await phone.locator('.chat-cmp-input:visible').count()) > 0, 15000));

    console.log('\n── 2. the child asks four questions; the Super escalates them (queue ask)');
    await page.locator('[data-super-slot="centre"] .chat-cmp-input').first().click();
    // NO_WINDOW: a child the Super STARTS (`super delegate`, a crew process, as in the field) asks;
    // the hand-over's adopted chat is not one the server can answer once the window is gone.
    await page.locator('[data-super-slot="centre"] .chat-cmp-input').first().fill(DELEGATED ? 'GO-DELEGATE' : `GO-CHILDASK ${child}`);
    await submit(page);
    ok('the child asked (AskUserQuestion, 4 questions)', await until(page, async () => frames().some((f) => f.role === 'child' && (DELEGATED ? f.blocks.join('').includes('ASK-Q') : f.blocks[0] === 'ASK-Q')), 60000), JSON.stringify(reports().slice(-3)));
    ok('the super agent escalated it (queue ask, exit 0)', await until(page, async () => reports().some((r) => r.kind === 'escalated' && r.esc?.status === 0), 60000), JSON.stringify(reports().slice(-3)));
    const esc = reports().find((r) => r.kind === 'escalated')?.esc;
    console.log(`      reply: ${JSON.stringify(result(esc))}`);

    console.log('\n── 3. the phone draws the child\'s own card, every question and option');
    const card = phone.locator('[data-testid="super-question-card"][data-kind="question"]:visible');
    const titles = () => card.locator('.chat-surveycard-page').evaluateAll((ps) => ps.map((p) => ({
      q: p.querySelector('.chat-surveycard-title')?.textContent?.trim(),
      opts: [...p.querySelectorAll('.chat-surveycard-opt-title')].map((o) => o.textContent.trim()).filter((x) => x !== 'Other'),
      multi: !!p.querySelector('.chat-surveycard-key.multi'),
    })));
    let seen = [];
    ok('a question card on the phone with FOUR pages and all their options', await until(phone, async () => {
      if ((await card.count()) !== 1) return false;
      seen = await titles();
      return seen.length === 4 && seen.map((s) => s.opts.join('|')).join(' / ') === 'Grid|List / Red|Blue|Green / Yes|No / Me|The team';
    }, 20000), JSON.stringify(seen));
    ok('…the second question is multi-select (boxes), the others single', JSON.stringify(seen.map((s) => s.multi)) === '[false,true,false,false]', JSON.stringify(seen));
    ok('…the Super\'s words lead as the context strip', /four choices for you/.test(await card.locator('.chat-surveycard-about').innerText().catch(() => '')));
    const cardBox = await card.boundingBox();
    ok(`…it fits the phone's width (${Math.round(cardBox?.width ?? 0)} px <= 390, no sideways scroll)`, !!cardBox && cardBox.x >= 0 && cardBox.x + cardBox.width <= 391
      && !(await phone.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)));
    await card.scrollIntoViewIfNeeded();
    await phone.screenshot({ path: join(OUT, '01-phone-card-390.png') });

    if (NO_WINDOW) {
      // The field case (owner 2026-12-13): the app's window is closed, the Super and its child run
      // without it; every phone answer came back 409 (`no_window`). The server must deliver it.
      console.log('\n── 3b. NO WINDOW: the desktop window closes; Super and child keep running');
      await page.close();
      await new Promise((r) => setTimeout(r, 3000));
      ok('…the card is still on the phone with the window gone', (await card.count()) === 1);
    }
    const answerCalls = [];
    phone.on('response', (r) => {
      if (!/\/api\/agent\/super-answer/.test(r.url())) return;
      answerCalls.push(r.status());
      if (r.status() !== 200) void r.text().then((t) => console.log(`      super-answer ${r.status()}: ${t.slice(0, 300)}`)).catch(() => {});
    });

    console.log('\n── 4. the owner answers on the phone; the CHILD gets it');
    const pageAt = (i) => card.locator('.chat-surveycard-page').nth(i);
    const goTo = async (i) => { await card.locator('.chat-surveycard-dot').nth(i).click(); await phone.waitForTimeout(350); };
    await goTo(0); await pageAt(0).locator('.chat-surveycard-opt').filter({ hasText: 'Grid' }).click();
    await goTo(1); await pageAt(1).locator('.chat-surveycard-opt').filter({ hasText: 'Red' }).click(); await pageAt(1).locator('.chat-surveycard-opt').filter({ hasText: 'Blue' }).click();
    await goTo(2); await pageAt(2).locator('.chat-surveycard-opt').filter({ hasText: 'Yes' }).click();
    await goTo(3);   // an own answer: nothing picked, the free field is the answer
    await pageAt(3).locator('input, textarea').last().fill('Ayşe from design');
    await phone.waitForTimeout(300);
    await phone.screenshot({ path: join(OUT, '02-phone-card-answered-390.png') });
    ok('Submit is enabled once all four are answered', await card.locator('.chat-btn.primary').isEnabled());
    await card.locator('.chat-btn.primary').click();
    let answered = null;
    ok('the CHILD gets ONE answer with all four', await until(phone, async () => {
      answered = reports().find((r) => r.role === 'child' && r.kind === 'answered')?.response ?? null;
      return !!answered;
    }, 20000), JSON.stringify(reports().slice(-4)));
    const answers = answered?.updatedInput?.answers ?? {};
    console.log(`      answers: ${JSON.stringify(answers)}`);
    ok('…Grid, Red+Blue, Yes and the written Other', answers['Which layout for the settings page?'] === 'Grid'
      && /Red/.test(answers['Which accent colours?'] ?? '') && /Blue/.test(answers['Which accent colours?'] ?? '')
      && answers['Ship it today?'] === 'Yes' && /Ayşe from design/.test(answers['Who reviews it?'] ?? ''), JSON.stringify(answered));
    ok('…once (one answered report)', reports().filter((r) => r.role === 'child' && r.kind === 'answered').length === 1);
    ok('…never the Super (no [super answer] message)', !reports().some((r) => r.role === 'super' && r.kind === 'answer'));
    // The card answers over HTTP (super-answer) or, when the phone holds the child's own chat open,
    // through that chat: either way no call may be refused.
    ok(`no refused answer call (super-answer: ${answerCalls.join(',') || 'not used, the child\'s own chat answered'})`, (!DELEGATED || answerCalls.length >= 1) && answerCalls.every((s) => s === 200));
    ok('the card leaves the phone', await until(phone, async () => (await card.count()) === 0, 15000));
    if (!NO_WINDOW) ok('…and the desktop\'s card and job bar head too', await until(page, async () => (await page.locator('[data-super-slot="centre"] [data-testid="super-question-card"][data-kind="question"]').count()) === 0
      && (await page.getByTestId('super-queue-head').count()) === 0, 15000));
    const left = (await api('GET', '/api/super/state')).json.queue?.filter((q) => q.kind === 'question' && q.state !== 'done') ?? [];
    ok('the record closed the question', left.length === 0, JSON.stringify(left));
    await phone.screenshot({ path: join(OUT, '03-phone-after-390.png') });
    if (!NO_WINDOW) await page.screenshot({ path: join(OUT, '04-desktop-after-1440.png') });

    if (NO_WINDOW) {
      console.log('\n── 5. NO WINDOW: the Super\'s OWN question (super ask) answered on the phone');
      const typed = phone.locator('.chat-cmp-input:visible').first();
      await typed.click();
      await typed.fill('GO-ASKOWNER');
      await submit(phone);
      ok('the Super asked its own question (super ask, exit 0)', await until(phone, async () => reports().some((r) => r.kind === 'asked' && r.r?.status === 0), 60000), JSON.stringify(reports().slice(-3)));
      const own = phone.locator('[data-testid="super-question-card"][data-kind="ask"]:visible');
      ok('…its card is on the phone', await until(phone, async () => (await own.count()) === 1, 20000));
      await own.scrollIntoViewIfNeeded();
      await own.locator('.chat-surveycard-opt').filter({ hasText: 'Ship it' }).first().click();
      await phone.waitForTimeout(300);
      await phone.screenshot({ path: join(OUT, '05-phone-own-ask-390.png') });
      const sentAt = Date.now();
      const submitOwn = own.locator('.chat-btn.primary');
      if (await submitOwn.count()) await submitOwn.first().click();
      ok('the Super got his pick "Ship it"', await until(phone, async () => frames().some((f) => f.role === 'super' && f.t >= sentAt && f.blocks.join('').includes('Ship it')), 20000), JSON.stringify(frames().slice(-2)));
      ok('…its card leaves the phone', await until(phone, async () => (await own.count()) === 0, 15000));
      ok('…no "not sent" line anywhere', (await phone.locator('.chat-surveycard-waiting').count()) === 0);
      await phone.screenshot({ path: join(OUT, '06-phone-own-after-390.png') });

      console.log('\n── 6. NO WINDOW: the Super\'s OWN permission is on the phone at once; Allow reaches it');
      const permCalls = [];
      phone.on('response', (r) => {
        if (!/\/api\/agent\/super-permission/.test(r.url())) return;
        permCalls.push(r.status());
        if (r.status() !== 200) void r.text().then((t) => console.log(`      super-permission ${r.status()}: ${t.slice(0, 300)}`)).catch(() => {});
      });
      await typed.click();
      await typed.fill('GO-OWNPERM');
      await submit(phone);
      const askedAt = Date.now();
      const perm = phone.locator('[data-testid="super-question-card"][data-kind="permission"]:visible');
      ok('the Super\'s own permission card is on the phone', await until(phone, async () => (await perm.count()) === 1, 20000));
      const lag = Date.now() - askedAt;
      ok(`…within the phone's read cadence (${lag} ms <= 6000)`, lag <= 6000);
      ok('…it shows its words and tool', /Read Super state brief/.test(await perm.innerText()) && /Bash/.test(await perm.innerText()));
      ok('…no job name: it is the Super\'s own', (await perm.getByTestId('permission-who').count()) === 0);
      await perm.scrollIntoViewIfNeeded();
      await phone.screenshot({ path: join(OUT, '07-phone-own-permission-390.png') });
      await perm.getByTestId('super-permission-allow').click();
      let ownResp = null;
      ok('Allow reaches the Super with the window closed', await until(phone, async () => {
        ownResp = reports().find((r) => r.kind === 'ownPerm')?.response ?? null;
        return !!ownResp;
      }, 20000), JSON.stringify(reports().slice(-3)));
      ok('…as an allow of that call', ownResp?.behavior === 'allow', JSON.stringify(ownResp));
      const left = await until(phone, async () => (await perm.count()) === 0, 15000);
      const wireNow = left ? null : await phone.evaluate(() => fetch('/api/agent/super-questions').then((r) => r.json()).catch((e) => String(e)));
      ok('…the card leaves the phone, no error line', left && (await phone.locator('.chat-permcard-explainer[role="alert"]').count()) === 0,
        `wire: ${JSON.stringify(wireNow)} alert: ${await phone.locator('.chat-permcard-explainer[role="alert"]').allInnerTexts().catch(() => [])} reports: ${JSON.stringify(reports().slice(-4))}`);
      await phone.screenshot({ path: join(OUT, '08-phone-own-permission-allowed-390.png') });

      if (DELEGATED) {
        console.log('\n── 7. NO WINDOW: a child\'s permission names its job; Deny reaches the child');
        await typed.click();
        await typed.fill('GO-CHILDPERM');
        await submit(phone);
        ok('the child asked for a permission', await until(phone, async () => frames().some((f) => f.role === 'child' && f.blocks.join('').includes('PERM-Q')), 60000), JSON.stringify(reports().slice(-3)));
        ok('…its card is on the phone', await until(phone, async () => (await perm.count()) === 1, 20000));
        const who = await perm.getByTestId('permission-who').innerText().catch(() => '');
        ok(`…it says whose it is ("${who}")`, /\S is waiting for your permission$/.test(who));
        await perm.scrollIntoViewIfNeeded();
        await phone.screenshot({ path: join(OUT, '09-phone-child-permission-390.png') });
        await perm.getByTestId('super-permission-deny').click();
        let childResp = null;
        ok('Deny reaches the child with the window closed', await until(phone, async () => {
          childResp = reports().find((r) => r.kind === 'childPerm')?.response ?? null;
          return !!childResp;
        }, 20000), JSON.stringify(reports().slice(-3)));
        ok('…as a deny', childResp?.behavior === 'deny', JSON.stringify(childResp));
        ok('…the card leaves the phone', await until(phone, async () => (await perm.count()) === 0, 15000));
      }
      ok(`no refused permission call (${permCalls.join(',')})`, permCalls.length >= 1 && permCalls.every((s) => s === 200));
    }
    ok('no 403 on any request the phone made', forbidden.length === 0, forbidden.join(' | '));
    const real = errors.filter((e) => !/favicon|ERR_CONNECTION|WebSocket|Failed to load resource/i.test(e));
    ok('no console errors', real.length === 0, real.join('\n'));
    void superSession;
  } catch (err) {
    ok('the run completed', false, String(err?.stack ?? err));
  } finally {
    await phoneCtx?.close().catch(() => {});
    await context.close();
    await browser.close();
    srv.kill('SIGTERM');
    spawnSync('pkill', ['-f', join(HOME, '.local', 'bin', 'claude')]);
  }
  console.log(`\n${fails.length ? `✗ ${fails.length} failed` : '✓ all passed'} — screenshots in ${OUT}`);
  process.exit(fails.length ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
