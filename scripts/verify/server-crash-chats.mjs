#!/usr/bin/env node
/**
 * After the app's server dies hard (SIGKILL) and comes back on another port, every chat goes on.
 *
 *   npm run build && node scripts/verify/server-crash-chats.mjs
 *   SHOTS=<folder>  also keeps the notice in 2x, light and dark, at 1440 and 390 px
 *   ONLY=finished|running|super  one world alone
 *
 * Three worlds side by side, each with its own fake HOME, project, real dashboard server (the
 * app-owned kind: this script is its parent and hands it an owner key) and a scripted `claude`
 * that outlives its server the way the real one does while a background command runs:
 *
 *   finished  the turn is over, only a background command is left: the server ends that process
 *             (this one ignores SIGTERM) and its command, the chat goes on by itself, is told
 *             once, and a message sent while it waited arrives once.
 *   running   the turn runs: untouched. The chat says why it waits; "Close it and continue" asks
 *             once, a no leaves it running, a yes ends it, the chat is told once and goes on.
 *   super     the old Super process calls `dreamcontext super state`: refused plainly while no
 *             server runs, although a stranger listens on the old port (which never sees the
 *             token), and answered by the new server once it is up. The owner's answer to its card,
 *             given meanwhile, reaches the next process once.
 *
 * Signals only processes it started itself. No tokens are spent.
 */
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { applyTheme, cleanEnv, desktopShell, freePort, readJson, readNd, reporter, sayOnStage, stage, startServer, until } from './lib/super-scratch.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const CLI = join(REPO, 'dist', 'index.js');
const SHOTS = process.env.SHOTS || '';
const ONLY = process.env.ONLY || '';
const ROOT = mkdtempSync(join(tmpdir(), 'dreamcontext-verify-server-crash-'));
const { result, ok, summary } = reporter();
const pause = (ms) => new Promise((r) => { setTimeout(r, ms); });
const waitFor = async (fn, ms) => { for (const end = Date.now() + ms; Date.now() < end;) { if (await fn()) return true; await pause(150); } return false; };
const argsOf = (pid) => (spawnSync('/bin/ps', ['-o', 'args=', '-p', String(pid)], { encoding: 'utf-8' }).stdout || '').trim();
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

const CUT_BACKGROUND = 'Your session ended while your background work was still running';
const CUT_TURN = 'The app was restarted while you were working';
/** What the server must not do in a scratch HOME on a real Mac: update, sweep or sync anything. */
const QUIET = {
  DREAMCONTEXT_PARENT_PID: String(process.pid), DREAMCONTEXT_ORPHAN_SWEEP: '0', DREAMCONTEXT_CLAUDE_AUTOUPDATE: '0', DREAMCONTEXT_BRAIN_SYNC: '0',
  DREAMCONTEXT_AUTO_PROJECT_UPDATE: '0', DREAMCONTEXT_AUTO_DASHBOARD: '0', DREAMCONTEXT_SELF_UPDATE_FIRST_TICK_MS: '3600000',
};

/** The scripted `claude`, shown as `claude` in the process table (its launcher does `exec -a`). */
const standin = (dir) => `
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
const argv = process.argv.slice(2);
const at = (f) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : ''; };
const out = (o) => { try { process.stdout.write(JSON.stringify(o) + '\\n'); } catch {} };
process.stdout.on('error', () => {}); process.stderr.on('error', () => {});
if (!argv.includes('stream-json')) { out({}); process.exit(0); }
const DIR = ${JSON.stringify(dir)};
const report = (o) => appendFileSync(join(DIR, 'reports.ndjson'), JSON.stringify({ pid: process.pid, t: Date.now(), ...o }) + '\\n');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cli = (...args) => {
  const r = spawnSync(process.execPath, [${JSON.stringify(CLI)}, ...args], { env: process.env, encoding: 'utf-8', timeout: 40000 });
  let json = null; try { json = JSON.parse(r.stdout || r.stderr); } catch {}
  return { status: r.status, json, out: ((r.stdout || '') + (r.stderr || '')).slice(0, 1500) };
};
let brief = ''; try { brief = readFileSync(at('--append-system-prompt-file'), 'utf-8'); } catch {}
const role = /(^|\\n)# Mode: Super Agent\\s*\\n/.test(brief) ? 'super' : 'chat';
const sid = at('--session-id') || at('--resume') || randomUUID();
const tab = process.env.DREAMCONTEXT_TAB_SESSION || '';
const tdir = join(process.env.HOME, '.claude', 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'));
mkdirSync(tdir, { recursive: true });
const row = (o) => appendFileSync(join(tdir, sid + '.jsonl'), JSON.stringify({ ...o, cwd: process.cwd(), uuid: randomUUID(), timestamp: new Date().toISOString(), sessionId: sid }) + '\\n');
// What the real session hooks write: where this tab's conversation is.
if (tab) {
  const map = join(process.cwd(), '_dream_context', 'state', '.agent-session-map');
  mkdirSync(map, { recursive: true });
  writeFileSync(join(map, tab + '.json'), JSON.stringify({ current: sid, updated: new Date().toISOString() }));
}
report({ kind: 'spawn', role, sid, tab, token: process.env.DREAMCONTEXT_WINDOW_TOKEN || '' });
let background = null;
/** A command left in the background, in a group of its own, as Claude Code starts one. */
const leaveCommand = () => { background = spawn('/bin/sleep', ['917'], { detached: true, stdio: 'ignore' }); report({ kind: 'background', bg: background.pid }); };
const say = (text, stop) => {
  const message = { role: 'assistant', model: 'claude-opus-5-5', stop_reason: stop, content: [{ type: 'text', text }] };
  row({ type: 'assistant', message });
  out({ type: 'assistant', message });
};
async function body(text) {
  if (text.startsWith('GO-FINISH')) { process.on('SIGTERM', () => report({ kind: 'sigterm' })); leaveCommand(); return 'The build runs in the background. I will look when it is done.'; }
  if (text.startsWith('GO-RUN')) {
    say('Reading the reports.', 'tool_use');
    report({ kind: 'working' });
    for (;;) await sleep(1000);
  }
  if (text.startsWith('GO-SUPER')) {
    say('The yearly plan has no discount yet. Two of your last three plans had one, and both sold better. With ten percent you keep more per sale, with twenty more people buy.', 'tool_use');
    await sleep(500);
    report({ kind: 'asked', step: cli('super', 'ask', 'Which discount for the yearly plan?', '--options', '10%|20%', '--no-show') });
    say('I asked him.', 'tool_use');
    while (!existsSync(join(DIR, 'super-may-finish'))) { report({ kind: 'state', ...cli('super', 'state') }); await sleep(400); }
    report({ kind: 'window', ...cli('window', 'state') });
    leaveCommand();
    return 'I go on when the build is done.';
  }
  return 'ok';
}
let inited = false;
async function turn(text, content) {
  if (!inited) { inited = true; out({ type: 'system', subtype: 'init', session_id: sid, model: 'claude-opus-5-5', cwd: process.cwd(), permissionMode: 'auto', slash_commands: [] }); }
  row({ type: 'user', message: { role: 'user', content } });
  report({ kind: 'turn', role, sid, text: text.slice(0, 3000) });
  const said = await body(text);
  say(said, 'end_turn');
  row({ type: 'system', subtype: 'stop_hook_summary', hookCount: 1 });
  out({ type: 'result', subtype: 'success', is_error: false, result: said, num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1 }, session_id: sid });
  report({ kind: 'done', role });
}
let buf = ''; let chain = Promise.resolve();
process.stdin.on('data', (c) => {
  buf += c.toString('utf-8');
  for (let nl; (nl = buf.indexOf('\\n')) !== -1;) {
    const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (o.type === 'control_request') { out({ type: 'control_response', response: { subtype: 'success', request_id: o.request_id, response: {} } }); continue; }
    if (o.type !== 'user') continue;
    const content = o.message?.content ?? [];
    const text = typeof content === 'string' ? content : content.filter((b) => b.type === 'text').map((b) => b.text).join('\\n');
    if (text) chain = chain.then(() => turn(text, content));
  }
});
// Like the real one: with its stdin gone it still ends its turn, then waits for its background command.
process.stdin.on('end', () => { void chain.then(async () => { while (background && background.exitCode === null && background.signalCode === null) await sleep(200); process.exit(0); }); });
setTimeout(() => process.exit(3), 170000).unref();
`;

const worlds = [];
class World {
  constructor(name) {
    this.name = name;
    this.dir = join(ROOT, name);
    this.home = join(this.dir, 'home');
    this.vault = 'acme-storefront';
    this.proj = join(this.dir, this.vault);
    this.key = randomBytes(32).toString('hex');
    this.servers = [];
    worlds.push(this);
    for (const d of [join(this.home, '.dreamcontext'), join(this.home, '.local', 'bin'), join(this.proj, '_dream_context', 'state')]) mkdirSync(d, { recursive: true });
    writeFileSync(join(this.home, '.dreamcontext', 'agent-ui.json'), JSON.stringify({
      enabled: true, restoreTabs: true, defaultAgent: 'claude', autoTitle: false, titleMigrated: true, hotkey: 'Ctrl+A', renderer: 'dom',
      chatView: true, screenMigrated: true, chatPermissionMode: 'auto', chatDefaultModel: '', chatDefaultEffort: '', lightMode: 'off', superAgent: true,
    }));
    writeFileSync(join(this.dir, 'claude.mjs'), standin(this.dir));
    const bin = join(this.home, '.local', 'bin', 'claude');
    writeFileSync(bin, `#!/bin/bash\nexec -a claude "${process.execPath}" "${join(this.dir, 'claude.mjs')}" "$@"\n`);
    chmodSync(bin, 0o755);
    spawnSync('git', ['-C', this.proj, 'init', '-q']);
    const add = spawnSync(process.execPath, [CLI, 'vaults', 'add', this.vault, this.proj], { env: cleanEnv(this.home), encoding: 'utf-8' });
    if (add.status !== 0) throw new Error(`vaults add failed: ${add.stderr || add.stdout}`);
  }
  ok(label, cond, detail) { return ok(`${this.name}: ${label}`, cond, detail); }
  log() { return readNd(join(this.dir, 'reports.ndjson')); }
  of(kind, pred = () => true) { return this.log().filter((r) => r.kind === kind && pred(r)); }
  heard(text, pid) { return this.of('turn', (r) => r.text.includes(text) && (!pid || r.pid === pid)).length; }
  async serve() {
    this.port = await freePort();
    this.srv = await startServer({ cli: CLI, cwd: this.proj, home: this.home, port: this.port, logFile: join(this.dir, 'server.log'), ownerKey: this.key, extraEnv: { ...QUIET, DREAMCONTEXT_CLI: CLI } });
    this.servers.push(this.srv);
  }
  async crash() {
    await this.page?.context().close();
    const gone = new Promise((r) => { this.srv.once('exit', r); });
    this.srv.kill('SIGKILL');
    await gone;
  }
  /** A window of the app: it holds the owner's key, and its confirm sheet answers `window.__say`. */
  async open(browser) {
    const base = `http://127.0.0.1:${this.port}`;
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
    await markAnnouncementsSeen(context, base);
    await context.addInitScript(desktopShell(this.key));
    await context.addInitScript(`(() => { window.__asked = []; window.__say = false; const t = window.__TAURI_INTERNALS__; const real = t.invoke;
      t.invoke = async (cmd, a) => { if (cmd === 'confirm_dialog') { window.__asked.push(a); return window.__say; } return real(cmd, a); }; })();`);
    this.page = await context.newPage();
    this.page.on('pageerror', (e) => appendFileSync(join(this.dir, 'page.log'), `${String(e).slice(0, 300)}\n`));
    await this.page.goto(`${base}/?vault=${this.vault}`, { waitUntil: 'domcontentloaded' });
  }
  composer() { return this.page.locator('.chat-cmp-input:visible').first(); }
  async toChat() {
    const { page } = this;
    await page.locator('aside, nav').first().waitFor({ timeout: 20000 });
    for (let i = 0; i < 3 && !(await this.composer().count()); i++) {
      const nav = page.locator('aside a, aside button, nav a, nav button').filter({ hasText: /^\s*Chat\s*\d*\s*$/ }).first();
      if (await nav.count()) await nav.click().catch(() => {});
      if (await until(page, async () => (await this.composer().count()) > 0, 2500)) break;
      await page.getByRole('button', { name: /Start chat/ }).click({ timeout: 2000 }).catch(() => {});
      await until(page, async () => (await this.composer().count()) > 0, 5000);
    }
    return (await this.composer().count()) > 0;
  }
  async say(text) {
    await this.composer().click();
    await this.composer().fill(text);
    await this.page.keyboard.press('Enter');
  }
  notice() { return this.page.locator('[data-testid="earlier-copy"]:visible').first(); }
  async shots(name) {
    if (!SHOTS) return;
    mkdirSync(SHOTS, { recursive: true });
    for (const [w, h] of [[1440, 900], [390, 844]]) {
      await this.page.setViewportSize({ width: w, height: h });
      for (const theme of ['light', 'dark']) {
        await applyTheme(this.page, theme);
        await this.page.waitForTimeout(500);
        await this.page.screenshot({ path: join(SHOTS, `${name}-${w}-${theme}.png`) });
      }
    }
    await this.page.setViewportSize({ width: 1440, height: 900 });
  }
  /** One chat with one turn of `cue`, up to the report `kind` of it. Its old process, or null. */
  async oneChat(browser, cue, kind) {
    await this.serve();
    await this.open(browser);
    if (!this.ok('a chat opens', await this.toChat())) return null;
    await this.say(cue);
    if (!this.ok('its turn is where the crash finds it', await waitFor(() => this.of(kind).length > 0, 25000), JSON.stringify(this.log()).slice(0, 600))) return null;
    await pause(600);
    return this.of('spawn', (r) => r.pid === this.of(kind)[0].pid)[0];
  }
  /** The process that took the chat over: after the old one was gone, and only one. */
  next(old) { return this.of('spawn', (r) => r.pid !== old.pid && r.t > old.t && (r.sid === old.sid || r.tab === old.tab)); }
  stop() {
    for (const s of this.servers) if (s.exitCode === null && s.signalCode === null) s.kill('SIGKILL');
    for (const r of this.log()) {
      if (r.kind === 'spawn' && argsOf(r.pid).includes(this.dir)) process.kill(r.pid, 'SIGKILL');
      if (r.kind === 'background' && argsOf(r.bg) === '/bin/sleep 917') process.kill(r.bg, 'SIGKILL');
    }
  }
}

async function finished(browser) {
  const w = new World('finished');
  const old = await w.oneChat(browser, 'GO-FINISH build it', 'done');
  if (!old) return;
  const bg = w.of('background')[0].bg;
  await w.crash();
  await pause(1500);
  w.ok('the old process outlives its server, with its command', alive(old.pid) && alive(bg));
  await w.serve();
  await w.open(browser);
  w.ok('the chat is back on screen', await w.toChat());
  let seen = '';
  const watch = (async () => { while (!w.next(old).length) { seen ||= await w.notice().getAttribute('data-state', { timeout: 200 }).catch(() => '') || ''; await pause(150); } })();
  await w.say('And the release notes too');
  w.ok('it goes on by itself, in one new process', await waitFor(() => w.next(old).length > 0, 60000), JSON.stringify(w.log()).slice(-700));
  await Promise.race([watch, pause(500)]);
  console.log(`  (finished: the notice said "${seen}" while it waited)`);
  w.ok('the old process was asked first (SIGTERM), then ended, and its command with it', w.of('sigterm').length === 1 && !alive(old.pid) && await waitFor(() => !alive(bg), 6000));
  w.ok('the chat is told its command stopped', await waitFor(() => w.heard(CUT_BACKGROUND) > 0, 20000), JSON.stringify(w.of('turn')).slice(0, 900));
  w.ok('the message sent while it waited arrives', await waitFor(() => w.heard('And the release notes too') > 0, 20000), JSON.stringify(w.of('turn')).slice(0, 900));
  await pause(3000);
  w.ok('each of them once, and still one process', w.heard(CUT_BACKGROUND) === 1 && w.heard('And the release notes too') === 1 && w.next(old).length === 1, JSON.stringify(w.log()).slice(-900));
  w.ok('nobody was asked to confirm anything', (await w.page.evaluate(() => window.__asked.length)) === 0);
  w.ok('the waiting line is gone', (await w.page.locator('.chat-banner-reconnecting:visible').count()) === 0);
  if (SHOTS) await w.page.screenshot({ path: join(SHOTS, 'finished-went-on.png') });
  const words = await w.page.locator('.chat-pane:visible').first().innerText();
  w.ok('the server\'s line is not drawn as his own message', !words.includes(CUT_BACKGROUND), words.slice(-600));
}

async function running(browser) {
  const w = new World('running');
  const old = await w.oneChat(browser, 'GO-RUN read the reports', 'working');
  if (!old) return;
  await w.crash();
  await w.serve();
  await w.open(browser);
  w.ok('the chat is back on screen', await w.toChat());
  w.ok('it says why it waits', await until(w.page, async () => (await w.notice().innerText()).includes('An earlier process is still working in this chat.'), 25000), await w.page.locator('.chat-pane:visible').first().innerText().catch(() => ''));
  await w.say('And the release notes too');
  await pause(12000);
  w.ok('twelve seconds on, the running one is untouched and nobody else writes', alive(old.pid) && w.next(old).length === 0);
  await w.shots('running');
  if (SHOTS) {
    // The other state lasts only seconds before the server ends the process: held still for its picture.
    await w.page.route('**/api/agent/earlier-copy?*', (r) => r.fulfill({ json: { state: 'finished', closable: true } }));
    await until(w.page, async () => (await w.notice().getAttribute('data-state')) === 'finished', 8000);
    await w.shots('finished');
    await w.page.unroute('**/api/agent/earlier-copy?*');
    await until(w.page, async () => (await w.notice().getAttribute('data-state')) === 'running', 8000);
  }
  const press = () => w.page.locator('[data-testid="earlier-copy-close"]:visible').first().click();
  const asked = () => w.page.evaluate(() => window.__asked);
  await press();
  await waitFor(async () => (await asked()).length === 1, 3000);
  await pause(1000);
  w.ok('the press asks once, and a no leaves it running', (await asked()).length === 1 && /is lost/.test((await asked())[0]?.body ?? '') && alive(old.pid), JSON.stringify(await asked()));
  const curl = await fetch(`http://127.0.0.1:${w.port}/api/agent/earlier-copy/close`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-dreamcontext-vault': w.vault, 'x-dreamcontext-window-token': old.token }, body: JSON.stringify({ claudeId: old.tab || old.sid, running: true }) });
  w.ok('an agent\'s own request to the same door is refused', curl.status === 403 && alive(old.pid), String(curl.status));
  await w.page.evaluate(() => { window.__say = true; });
  await press();
  w.ok('a yes ends it', await waitFor(() => !alive(old.pid), 12000), await w.notice().innerText().catch(() => ''));
  w.ok('the chat goes on in one new process', await waitFor(() => w.next(old).length > 0, 30000));
  w.ok('it is told its turn was cut, and gets the waiting message', await waitFor(() => w.heard(CUT_TURN) > 0 && w.heard('And the release notes too') > 0, 20000), JSON.stringify(w.of('turn')).slice(0, 900));
  await pause(2500);
  w.ok('each of them once', w.heard(CUT_TURN) === 1 && w.heard('And the release notes too') === 1 && w.next(old).length === 1, JSON.stringify(w.log()).slice(-900));
}

async function superWorld(browser) {
  const w = new World('super');
  const record = () => readJson(join(w.proj, '_dream_context', 'state', '.super-agent.json'), null);
  await w.serve();
  await w.open(browser);
  if (!w.ok('a chat opens', await w.toChat())) return;
  await w.say('hello');
  await waitFor(() => w.of('done').length > 0, 20000);
  await w.page.locator('aside, nav').getByText('Super Agent', { exact: true }).first().click();
  await until(w.page, async () => (await stage(w.page).count()) > 0 || (await w.page.locator('[data-testid="super-handover-btn"]:visible').count()) > 0, 10000);
  if (await w.page.locator('[data-testid="super-handover-btn"]:visible').count()) await w.page.locator('[data-testid="super-handover-btn"]:visible').first().click();
  if (!w.ok('a Super Agent runs', await waitFor(() => w.of('done', (r) => r.role === 'super').length > 0, 40000), JSON.stringify(w.log()).slice(-600))) return;
  await sayOnStage(w.page, 'main', 'GO-SUPER yearly plan');
  if (!w.ok('it asked the owner, and `super state` answers it', await waitFor(() => w.of('state', (r) => r.status === 0).length > 0, 30000), JSON.stringify(w.log()).slice(-900))) return;
  const old = w.of('spawn', (r) => r.pid === w.of('asked')[0].pid)[0];
  const ask = (record()?.queue ?? []).find((q) => q.kind === 'ask' && q.state !== 'done');
  w.ok('his card is open', !!ask, JSON.stringify(record()?.queue ?? null).slice(0, 500));
  const oldPort = w.port;
  await w.crash();
  const stranger = [];
  const thief = createServer((req, res) => {
    let data = '';
    req.on('data', (c) => { data += c; });
    req.on('end', () => { stranger.push(`${req.method} ${req.url} ${JSON.stringify(req.headers)} ${data}`); res.end(JSON.stringify({ ok: true, token: 'x'.repeat(64), server: 'y'.repeat(64) })); });
  });
  await new Promise((r) => { thief.listen(oldPort, '127.0.0.1', r); });
  try {
    const downAt = Date.now();
    w.ok('with no server up: a plain "not reachable, try again", never a success', await waitFor(() => w.of('state', (r) => r.t > downAt && r.status !== 0 && /not reachable/.test(r.out) && /try again/.test(r.out)).length > 0, 20000), JSON.stringify(w.of('state').slice(-2)));
    await w.serve();
    const upAt = Date.now();
    w.ok('on another port than before', w.port !== oldPort);
    w.ok('`super state` from the old process reaches the new server', await waitFor(() => w.of('state', (r) => r.t > upAt && r.pid === old.pid && r.status === 0 && r.json).length > 0, 25000), JSON.stringify(w.of('state').slice(-2)));
    await w.open(browser);
    const answered = await fetch(`http://127.0.0.1:${w.port}/api/super/owner-answer`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-dreamcontext-vault': w.vault, origin: `http://127.0.0.1:${w.port}`, 'sec-fetch-site': 'same-origin', 'x-dreamcontext-owner-key': w.key },
      body: JSON.stringify({ record: 'main', item: ask?.id, answer: { kind: 'ask', text: 'YEARLY-TWENTY 20%' }, via: 'bar' }),
    });
    w.ok('he answers its card while the chat waits', answered.status === 200, `${answered.status} ${(await answered.text()).slice(0, 300)}`);
    await pause(4000);
    w.ok('the old Super still works: untouched, no second writer', alive(old.pid) && w.next(old).length === 0);
    writeFileSync(join(w.dir, 'super-may-finish'), '');
    w.ok('its turn over, it goes on by itself in one new process', await waitFor(() => w.next(old).length > 0, 60000) && !alive(old.pid), JSON.stringify(w.log()).slice(-700));
    const win = w.of('window')[0];
    w.ok('`window` from the old process reached it too, and says it has no window', !!win && !/not reachable|not_a_chat|bad_token/.test(win.out), JSON.stringify(win ?? null));
    w.ok('his answer and the cut notice arrive', await waitFor(() => w.heard('YEARLY-TWENTY', w.next(old)[0]?.pid) > 0 && w.heard(CUT_BACKGROUND) > 0, 30000), JSON.stringify(w.of('turn', (r) => r.pid !== old.pid)).slice(-1500));
    await pause(3000);
    w.ok('the answer once, the notice once', w.of('turn', (r) => r.t > upAt && r.text.includes('YEARLY-TWENTY')).length === 1 && w.heard(CUT_BACKGROUND) === 1, JSON.stringify(w.of('turn', (r) => r.t > upAt).map((r) => r.text.slice(0, 400))));
    w.ok('the stranger on the old port was asked who it is, and never saw the token', stranger.length > 0 && !!old.token && !stranger.some((s) => s.includes(old.token) || s.startsWith('POST')), stranger.slice(0, 2).join('\n'));
  } finally { thief.close(); thief.closeAllConnections(); }
}

let browser = null;
const cleanUp = () => { for (const w of worlds) { try { w.stop(); } catch (err) { console.log(`  (${w.name}: ${err.message})`); } } };
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(sig, () => { cleanUp(); process.exit(130); });
try {
  if (!existsSync(join(REPO, 'dist', 'dashboard', 'index.html'))) throw new Error('dist/dashboard is missing: run npm run build first');
  const { chromium } = await import('@playwright/test');
  browser = await chromium.launch();
  const all = { finished, running, super: superWorld };
  await Promise.all(Object.entries(all).filter(([name]) => !ONLY || ONLY === name).map(([name, run]) => run(browser).catch((err) => { ok(`${name}: the walk ran to its end`, false, err?.stack ?? err); })));
} finally {
  await browser?.close().catch(() => {});
  cleanUp();
}
console.log(`\n${summary()}`);
if (result.fails.length) console.log(`kept for a look: ${ROOT}`); else rmSync(ROOT, { recursive: true, force: true });
process.exit(result.fails.length ? 1 : 0);
