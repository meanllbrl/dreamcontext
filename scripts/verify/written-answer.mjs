#!/usr/bin/env node
/**
 * A written answer closes the question (owner 2026-12-09: "super bana bir soru soruyor, ben yazili
 * cevap veriyorum, super o sorunun cevaplandigini anlayip soruyu kapatsin; normal chat'teki agent
 * icin de gecerli").
 *
 *   npm run build && node scripts/verify/written-answer.mjs
 *
 * The real dashboard server (scratch HOME), the real desktop window in Chromium and a phone
 * (iPhone 13, 390x844) over the loopback stand-in for the tunnel. `claude` is a scripted stand-in;
 * the Super stand-in reads the `<super-ask-still-open>` block beside his message and runs the CLI
 * it names (`queue answer` / `queue keep`) with the env the server gave it.
 *
 *   d. normal Chat tab: AskUserQuestion card open, he types, card closes, the agent gets his words;
 *   a. `super ask` open, he types on the phone, the Super answers it, card/bar/record close;
 *   e. a message about something else: `queue keep`, the card stays open (a real answer then closes it);
 *   c. a child's question the Super escalated, answered in text: closed, the child gets his words.
 *   b. (Telegram ingress) is scripts/verify/written-answer-telegram.mjs.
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
const SCRATCH = join(tmpdir(), `dc-verify-written-answer-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const PROJ = join(SCRATCH, 'acme-app');
const CLI = join(REPO, 'dist', 'index.js');
const OUT = join(REPO, 'tmp', 'verify-written-answer');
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
async function superTurn(blocks) {
  const text = blocks[0] ?? '';
  const all = blocks.join('\\n');
  if (text.startsWith('[super handover]')) { report({ kind: 'handover', children: Object.keys(cli('super', 'state').json?.children ?? {}) }); return 'arranged'; }
  if (text.startsWith('[super event')) {
    const q = cli('super', 'queue', 'list');
    const items = q.json?.queue ?? [];
    const question = items.find((i) => i.kind === 'question' && i.state !== 'done' && i.state !== 'escalated');
    const esc = question ? bashCall('super', 'queue', 'ask', question.id, 'The settings page: four choices for you') : null;
    report({ kind: 'escalated', esc });
    return 'The child has four questions about the settings page; the card is in this chat.';
  }
  // An owed/continue turn quotes his earlier message: never a new command.
  if (text.startsWith('[super')) { report({ kind: 'owner', text }); return 'ok'; }
  if (text.includes('GO-ASKOWNER')) { const r = bashCall('super', 'ask', 'Ship the login fix now?', '--options', 'Ship it|Wait'); report({ kind: 'asked', r }); return 'Ship the login fix now?'; }
  if (text.includes('GO-ASKRENAME')) { const r = bashCall('super', 'ask', 'Rename the app to Acme Go?', '--options', 'Yes|No'); report({ kind: 'asked', r }); return 'Rename the app to Acme Go?'; }
  const go = text.match(/GO-CHILDASK ([0-9a-f-]{36})/);
  if (go) { report({ kind: 'sent', r: cli('super', 'send', go[1], 'ASK-Q') }); return 'asked the child'; }
  if (text.startsWith('[super answer]')) { report({ kind: 'answer', text }); return 'noted'; }
  // The block the server puts beside his message while a question to him is open: read his words
  // against each item. ABOUT-ELSE in his words = about something else (keep); otherwise it answers.
  const still = all.match(/<super-ask-still-open items=([^ >]+)/);
  if (still) {
    const decided = [];
    for (const item of still[1].split(',')) {
      const r = /ABOUT-ELSE/.test(text) ? bashCall('super', 'queue', 'keep', item) : bashCall('super', 'queue', 'answer', item, text.trim());
      decided.push({ item, verb: /ABOUT-ELSE/.test(text) ? 'keep' : 'answer', status: r.status, out: r.out.trim().slice(0, 300) });
    }
    report({ kind: 'decided', text, decided, blocks });
    return /ABOUT-ELSE/.test(text) ? 'It is sunny. Your question stays open.' : 'Got it, closed your question.';
  }
  report({ kind: 'owner', text, blocks });
  return 'ok';
}
async function childTurn(text) {
  if (text.includes('ASK-NORMAL')) {
    const r = await ask({ tool_name: 'AskUserQuestion', display_name: 'AskUserQuestion', input: { questions: [
      { question: 'Which header should the settings page use?', header: 'Header', multiSelect: false, options: [{ label: 'Compact bar', description: 'one line' }, { label: 'Hero', description: 'a third of the screen' }] },
    ] } });
    report({ kind: 'normal-answered', response: r });
    return 'got the normal answer';
  }
  if (text.includes('ASK-Q')) {
    const r = await ask({ tool_name: 'AskUserQuestion', display_name: 'AskUserQuestion', input: { questions: [
      { question: 'Which layout for the settings page?', header: 'Layout', multiSelect: false, options: [{ label: 'Grid', description: 'cards in rows' }, { label: 'List', description: 'one column' }] },
      { question: 'Ship it today?', header: 'Ship', multiSelect: false, options: [{ label: 'Yes' }, { label: 'No' }] },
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
  try { said = role === 'super' ? await superTurn(blocks) : await childTurn(blocks.join('')); } catch (e) { said = 'error ' + e; }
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
  const openQuestions = async () => ((await api('GET', '/api/super/state')).json.queue ?? []).filter((q) => (q.kind === 'question' || q.kind === 'ask') && q.state !== 'done');
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, colorScheme: 'dark' });
  const page = await context.newPage();
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`[desktop] ${m.text()}`); });
  page.on('pageerror', (e) => errors.push(`[desktop] ${String(e)}`));
  let phoneCtx = null;
  const shot = async (p, name) => p.screenshot({ path: join(OUT, name) });
  const centre = '[data-super-slot="centre"]';
  const anyCard = `${centre} [data-testid="super-question-card"]:visible`;
  try {
    // ── d. a normal chat tab (no Super): the card waits, he types, the card closes with his words
    console.log('\n── d. a normal Chat tab: the card waits, he types the answer');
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
    await page.waitForTimeout(1000);
    await say(page, 'ASK-NORMAL');
    const surveyCard = page.locator('.chat-surveycard:visible').first();
    ok('d: the question card is open in the normal chat', await until(page, async () => (await surveyCard.count()) > 0, 30000));
    await page.waitForTimeout(500);
    await shot(page, 'd-1-card-open-1440.png');
    await say(page, 'Go with the Hero one, but keep it short');
    let normal = null;
    ok('d: the agent got ONE answer', await until(page, async () => {
      normal = reports().find((r) => r.role === 'child' && r.kind === 'normal-answered')?.response ?? null;
      return !!normal;
    }, 20000), JSON.stringify(reports().slice(-3)));
    console.log(`      response: ${JSON.stringify(normal).slice(0, 400)}`);
    ok('d: …and the answer is his sentence', /Hero one, but keep it short/.test(JSON.stringify(normal ?? {})), JSON.stringify(normal));
    ok('d: the card closes', await until(page, async () => (await page.locator('.chat-surveycard:visible').count()) === 0, 15000));
    ok('d: his words were not sent as a second message behind the card', !frames().some((f) => f.role === 'child' && f.blocks.join('').includes('Go with the Hero')), JSON.stringify(frames().slice(-3)));
    await shot(page, 'd-2-card-closed-1440.png');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(600);
    await shot(page, 'd-3-card-closed-390.png');
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.waitForTimeout(600);

    console.log('\n── hand over to the Super Agent; the phone opens its chat');
    await page.locator('[data-testid="super-handover-btn"]:visible').first().click();
    ok('the super agent took the hand-over', await until(page, async () => reports().some((r) => r.kind === 'handover'), 60000));
    const child = reports().find((r) => r.kind === 'handover')?.children?.[0];
    ok('one child adopted', !!child, JSON.stringify(reports()));
    await until(page, async () => (await page.locator(`${centre} .chat-cmp-input`).count()) > 0, 20000);
    const setup = await api('POST', '/api/handsfree/mac/setup', {});
    const started = await api('POST', '/api/handsfree/mac/start', { vaults: ['acme-app'] });
    ok('Mac mode starts for the project', setup.status === 200 && started.status === 200, JSON.stringify(started.json).slice(0, 200));
    const qr = (await api('POST', '/api/handsfree/mac/qr')).json.url;
    phoneCtx = await browser.newContext({ ...devices['iPhone 13'], viewport: { width: 390, height: 844 }, colorScheme: 'dark' });
    await markAnnouncementsSeen(phoneCtx, base);
    const phone = await phoneCtx.newPage();
    phone.on('console', (m) => { if (m.type() === 'error') errors.push(`[phone] ${m.text()}`); });
    phone.on('pageerror', (e) => errors.push(`[phone] ${String(e)}`));
    await phone.goto(qr, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    ok('the phone signed in', await until(phone, async () => phone.url().includes('vault=acme-app'), 25000), phone.url());
    for (let i = 0; i < 3; i++) { const x = phone.locator('.announcements-modal-close'); if (!(await x.count())) break; await x.first().click().catch(() => {}); await phone.waitForTimeout(300); }
    await until(phone, async () => (await superRows(phone, 'acme-app')) === 1, 25000);
    await openSuper(phone, 'acme-app');
    ok('the Super Agent\'s chat opens on the phone', await until(phone, async () => (await phone.locator('.chat-cmp-input:visible').count()) > 0, 15000));
    const superSays = async (text) => { await page.locator(`${centre} .chat-cmp-input`).first().click(); await page.locator(`${centre} .chat-cmp-input`).first().fill(text); await submit(page); };
    const phoneCard = phone.locator('[data-testid="super-question-card"]:visible');

    // ── a. the Super's own `super ask`, answered in writing (typed on the PHONE)
    console.log('\n── a. super ask open; he types the answer on his phone; the Super closes it');
    await superSays('GO-ASKOWNER');
    ok('a: the Super asked (super ask, exit 0)', await until(page, async () => reports().some((r) => r.kind === 'asked' && r.r?.status === 0), 60000), JSON.stringify(reports().slice(-3)));
    ok('a: the card is open on the phone', await until(phone, async () => (await phoneCard.count()) >= 1, 20000));
    ok('a: …and on the desktop', await until(page, async () => (await page.locator(anyCard).count()) >= 1, 20000));
    ok('a: the record holds one open question', (await openQuestions()).length === 1, JSON.stringify(await openQuestions()));
    await shot(page, 'a-1-card-open-1440.png');
    await shot(phone, 'a-2-card-open-390.png');
    const beforeA = reports().length;
    await say(phone, 'Yes, ship it tonight but tell QA first');
    let decA = null;
    ok('a: the Super read the block beside his message and ran `queue answer` (exit 0)', await until(page, async () => {
      decA = reports().slice(beforeA).find((r) => r.kind === 'decided');
      return !!decA && decA.decided.every((d) => d.verb === 'answer' && d.status === 0);
    }, 60000), JSON.stringify(decA ?? reports().slice(-3)));
    console.log(`      stand-in decided: ${JSON.stringify(decA?.decided)}`);
    ok('a: the card leaves the phone', await until(phone, async () => (await phoneCard.count()) === 0, 20000));
    ok('a: …the desktop chat card and the job bar head too', await until(page, async () => (await page.locator(anyCard).count()) === 0 && (await page.getByTestId('super-queue-head').count()) === 0, 20000));
    ok('a: …the record closed it (agenda)', await until(page, async () => (await openQuestions()).length === 0, 15000), JSON.stringify(await openQuestions()));
    await shot(page, 'a-3-closed-1440.png');
    await shot(phone, 'a-4-closed-390.png');

    // ── e. a message about something else leaves the card open
    console.log('\n── e. a message about something else leaves the card open');
    await superSays('GO-ASKRENAME');
    ok('e: a second question is open', await until(page, async () => (await openQuestions()).length === 1 && (await page.locator(anyCard).count()) >= 1, 60000), JSON.stringify(await openQuestions()));
    const beforeE = reports().length;
    await superSays('What is the weather like ABOUT-ELSE');
    let decE = null;
    ok('e: the Super decided `queue keep`', await until(page, async () => {
      decE = reports().slice(beforeE).find((r) => r.kind === 'decided');
      return !!decE && decE.decided.every((d) => d.verb === 'keep' && d.status === 0);
    }, 60000), JSON.stringify(decE ?? reports().slice(-3)));
    await page.waitForTimeout(2500);
    ok('e: the card is STILL open (chat and record)', (await page.locator(anyCard).count()) >= 1 && (await openQuestions()).length === 1, JSON.stringify(await openQuestions()));
    ok('e: …the phone card too', (await phoneCard.count()) >= 1);
    await shot(page, 'e-1-still-open-1440.png');
    await shot(phone, 'e-2-still-open-390.png');
    await superSays('No, keep the old name');
    ok('e: his next message, an answer, closes it', await until(page, async () => (await openQuestions()).length === 0, 60000), JSON.stringify(await openQuestions()));

    // ── c. a child's question the Super escalated, answered in text
    console.log('\n── c. a child question the Super escalated; he answers in text; the child gets his words');
    await superSays(`GO-CHILDASK ${child}`);
    ok('c: the child asked', await until(page, async () => frames().some((f) => f.role === 'child' && f.blocks[0] === 'ASK-Q'), 30000));
    ok('c: the Super escalated it (queue ask)', await until(page, async () => reports().some((r) => r.kind === 'escalated' && r.esc?.status === 0), 60000), JSON.stringify(reports().slice(-3)));
    const cCard = phone.locator('[data-testid="super-question-card"][data-kind="question"]:visible');
    ok('c: the child\'s card is open on the phone', await until(phone, async () => (await cCard.count()) === 1, 20000));
    await shot(page, 'c-1-card-open-1440.png');
    await shot(phone, 'c-2-card-open-390.png');
    const beforeC = reports().length;
    await superSays('The Grid layout, and yes ship it today');
    let decC = null;
    ok('c: the Super answered the child\'s item with `queue answer` (exit 0)', await until(page, async () => {
      decC = reports().slice(beforeC).find((r) => r.kind === 'decided');
      return !!decC && decC.decided.every((d) => d.verb === 'answer' && d.status === 0);
    }, 60000), JSON.stringify(decC ?? reports().slice(-3)));
    let childAnswer = null;
    ok('c: the CHILD got an answer', await until(page, async () => {
      childAnswer = reports().find((r) => r.role === 'child' && r.kind === 'answered')?.response ?? null;
      return !!childAnswer;
    }, 20000), JSON.stringify(reports().slice(-4)));
    console.log(`      child's answer: ${JSON.stringify(childAnswer).slice(0, 500)}`);
    ok('c: …carrying his words', /Grid layout, and yes ship it today/.test(JSON.stringify(childAnswer ?? {})), JSON.stringify(childAnswer));
    ok('c: …exactly once', reports().filter((r) => r.role === 'child' && r.kind === 'answered').length === 1);
    const goneP = await until(phone, async () => (await cCard.count()) === 0, 20000);
    const goneD = await until(page, async () => (await page.locator(anyCard).count()) === 0 && (await page.getByTestId('super-queue-head').count()) === 0, 15000);
    ok('c: the card leaves the phone, the desktop and the bar head', goneP && goneD, `phone ${goneP} desktop ${goneD}`);
    ok('c: the record closed the question', await until(page, async () => (await openQuestions()).length === 0, 15000), JSON.stringify(await openQuestions()));
    await shot(page, 'c-3-closed-1440.png');
    await shot(phone, 'c-4-closed-390.png');

    const real = errors.filter((e) => !/favicon|ERR_CONNECTION|WebSocket|Failed to load resource/i.test(e));
    ok('no console errors', real.length === 0, real.join('\n'));
  } catch (err) {
    ok('the run completed', false, String(err?.stack ?? err));
    await page.screenshot({ path: join(OUT, 'failure-1440.png') }).catch(() => {});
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
