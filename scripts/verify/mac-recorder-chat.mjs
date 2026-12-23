#!/usr/bin/env node
/**
 * The Mac's recorder in the real chat surface: what happens to a take when he leaves it.
 *
 *   npm run build && dreamcontext builder heavy -- node scripts/verify/mac-recorder-chat.mjs [tag]
 *
 *   1. another tab: the microphone goes off, and coming back shows the paused row
 *   2. a take in chat 2 leaves the paused one of chat 1 whole, and nothing of it reaches chat 2
 *   3. Stop stays beside the row while a turn runs, light and dark
 *   4. the app quits mid-take, and starts on a new port: that chat, and only it, offers the take;
 *      two windows that press Send at once make one message
 *   5. Delete on an unfinished recording leaves nothing of it
 *
 * The real server and store on a scratch HOME, a stand-in `claude` that logs what it is told, and
 * the mock shell of `lib/mac-mic-shell.mjs` over a synthetic tone (never this Mac's microphone).
 */
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { macMicShell } from './lib/mac-mic-shell.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const CLI = join(REPO, 'dist', 'index.js');
const OUT = join(REPO, 'tmp', 'verify-mac-recorder-chat', process.argv[2] || 'run');
const SCRATCH = join(tmpdir(), `dreamcontext-verify-mac-recorder-chat-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const PROJ = join(SCRATCH, 'projects', 'acme-app');
const NOTES = join(HOME, '.dreamcontext', 'voice-notes');
const REST = join(NOTES, 'rest');
const HEARD = join(SCRATCH, 'heard.log');
const WORDS = 'the words of the unfinished recording';

const STANDIN = `#!${process.execPath}
const fs = require('fs');
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
const argv = process.argv.slice(2);
const flag = (n) => { const i = argv.indexOf(n); return i === -1 ? null : (argv[i + 1] ?? null); };
let initDone = false;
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
    fs.appendFileSync(${JSON.stringify(HEARD)}, JSON.stringify(text) + '\\n');
    if (!initDone) { initDone = true; out({ type: 'system', subtype: 'init', session_id: flag('--session-id') ?? flag('--resume') ?? 'c', model: 'x', cwd: process.cwd(), slash_commands: [] }); }
    setTimeout(() => {
      out({ type: 'assistant', message: { role: 'assistant', model: 'claude-sonnet-5-6', content: [{ type: 'text', text: 'ANSWERED' }] } });
      out({ type: 'result', subtype: 'success', is_error: false, result: 'DONE', num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1 } });
    }, text.includes('SLOW') ? 7000 : 150);
  }
});
process.stdin.on('end', () => process.exit(0));
`;

let passed = 0;
let failed = 0;
const ok = (name, cond, detail = '') => {
  if (cond) passed++; else failed++;
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${cond || detail === '' ? '' : `: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`);
};
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const until = async (fn, ms = 10_000) => {
  for (const by = Date.now() + ms; ;) {
    if (await Promise.resolve(fn()).catch(() => false)) return true;
    if (Date.now() > by) return false;
    await sleep(100);
  }
};
const freePort = () => new Promise((resolve, reject) => {
  const s = createServer();
  s.on('error', reject);
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});
const heard = () => (existsSync(HEARD) ? readFileSync(HEARD, 'utf-8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
/** Every file the store keeps of its takes: `<ref>.wav`, `<ref>.json`, a rest not taken in. */
const kept = () => (existsSync(NOTES) ? readdirSync(NOTES, { recursive: true }).map(String).filter((f) => /vt_[0-9a-f]{32}/.test(f)) : []);

const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(?:CLAUDE|DREAMCONTEXT_)/.test(k)));
const env = { ...clean, HOME, PATH: ['/usr/bin', '/bin', '/usr/sbin', '/sbin', dirname(process.execPath)].join(':'), DREAMCONTEXT_DESKTOP: '1' };

let srv = null;
async function startServer() {
  const port = await freePort();
  srv = spawn(process.execPath, [CLI, 'dashboard', '--no-open', '-p', String(port)], { cwd: PROJ, env, stdio: 'ignore' });
  const base = `http://127.0.0.1:${port}`;
  if (!await until(() => fetch(`${base}/api/health`).then((r) => r.ok), 30_000)) throw new Error('server did not come up');
  return base;
}
async function stopServer() {
  if (!srv) return;
  const gone = new Promise((r) => { srv.once('exit', r); });
  srv.kill();
  await Promise.race([gone, sleep(5000)]);
  srv = null;
}

let browser = null;
const errors = [];
/** Sizes of the sounds sent to `/stt`: 16 kHz PCM16, so 32,000 bytes are one second. */
const stt = [];
const finishes = [];

/** One launch of the app: its own origin, nothing kept from the last page but what is on disk. */
async function launch() {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 2, colorScheme: 'light' });
  await ctx.addInitScript(macMicShell, 'main');
  // What `mic.rs` does when it lets go of a take: a temporary name, then the rename.
  await ctx.exposeFunction('__rest', (name, b64) => {
    mkdirSync(REST, { recursive: true, mode: 0o700 });
    const at = join(REST, name);
    writeFileSync(`${at}.tmp`, Buffer.from(b64, 'base64'), { mode: 0o600 });
    renameSync(`${at}.tmp`, at);
  });
  const json = (body) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  await ctx.route('**/api/agent/voice/stt', (r) => {
    stt.push(r.request().postDataBuffer()?.length ?? 0);
    return r.fulfill(json({ text: `spoken take ${stt.length}` }));
  });
  // Dictation counts as installed: without it a press on the mic opens its setup menu, by design.
  await ctx.route('**/api/agent/voice/dictation', async (r) => {
    if (r.request().method() !== 'GET') return r.fallback();
    // A page that is closing cancels its asks: nobody is left to answer.
    const real = await r.fetch().then((x) => x.json()).catch(() => ({}));
    return r.fulfill(json({ ...real, installed: true })).catch(() => {});
  });
  await ctx.route('**/api/agent/voice/tts', (r) => r.fulfill({ status: 204, body: '' }));
  // No transcriber on the scratch HOME: the words of a long take are given, everything else is real.
  const done = (ref) => json({ ref, state: 'done', bytes: 0, ms: 0, parts: { total: 1, done: 1 }, text: WORDS, quality: 'clean', language: 'en', failed: [] });
  await ctx.route(/\/api\/agent\/voice\/take\/vt_[0-9a-f]{32}(\/finish)?(\?.*)?$/, (r) => {
    const m = /take\/(vt_[0-9a-f]{32})(\/finish)?/.exec(r.request().url());
    if (r.request().method() === 'POST' && m[2]) { finishes.push(m[1]); return r.fulfill(done(m[1])); }
    if (r.request().method() === 'GET' && finishes.includes(m[1])) return r.fulfill(done(m[1]));
    return r.fallback();
  });
  return ctx;
}

async function openChat(ctx, base) {
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 200)));
  await page.goto(`${base}/?vault=acme-app`, { waitUntil: 'domcontentloaded' });
  await surface(page);
  return page;
}
const vis = (page, sel) => page.locator(`${sel}:visible`);
/** The chat surface, open, with a composer to be seen. */
async function surface(page) {
  await page.waitForSelector('#root > *', { state: 'attached', timeout: 20_000 });
  await sleep(1500);
  const has = async () => (await vis(page, '.chat-cmp-input').count()) > 0;
  // By the clock, not by tries: on a busy machine the page itself is slow to land.
  for (const by = Date.now() + 60_000; Date.now() < by && !await has(); await sleep(500)) {
    await page.keyboard.press('Escape');
    for (const el of [
      page.locator('.agent-fab').first(), page.locator('.agent-overlay-head').first(),
      page.locator('nav, aside').getByText('Chat', { exact: true }).first(),
      page.getByText('Chat 1', { exact: true }).first(), page.getByRole('button', { name: /Start chat/ }).first(),
    ]) {
      if (await has()) break;
      if (!await el.isVisible().catch(() => false)) continue;
      await el.click({ force: true, timeout: 2000 }).catch(() => {});
      await until(has, 1500);
    }
  }
  if (!await has()) {
    await page.screenshot({ path: join(OUT, 'no-composer.png') });
    throw new Error(`no composer on screen (${OUT}/no-composer.png): ${(await page.evaluate(() => document.body.innerText)).slice(0, 300)}`);
  }
}

/** Where chats 1 and 2 stand in the strip: a tab takes its name from its first message, never its place. */
const place = { 1: 0, 2: 1 };
const tabs = (page) => vis(page, '.agent-tab');
const activeTab = (page) => tabs(page).evaluateAll((els) => els.findIndex((e) => e.getAttribute('aria-selected') === 'true'));
const goTab = async (page, n) => {
  await tabs(page).nth(place[n]).click({ timeout: 8000 });
  if (!await until(async () => await activeTab(page) === place[n], 5000)) throw new Error(`chat ${n} did not open`);
  await sleep(500);
};
const state = (page) => page.evaluate(() => {
  const seen = (e) => !!e && e.checkVisibility({ visibilityProperty: true });
  const card = [...document.querySelectorAll('.chat-cmp-card')].find(seen);
  const has = (id) => seen(card?.querySelector(`[data-testid="${id}"]`));
  return {
    face: card?.dataset.take ?? null,
    recording: !!window.__mic.open,
    unfinished: card?.querySelector('[data-testid="take-unfinished"]')?.innerText.replace(/\s+/g, ' ') ?? null,
    more: has('take-more'), send: has('take-send'),
  };
});
const face = async (page, want, ms = 8000) => { await until(async () => (await state(page)).face === want, ms); return state(page); };
const act = (page, id) => vis(page, `[data-testid="${id}"]`).first().click();
const say = async (page, text) => {
  await vis(page, '.chat-cmp-input').first().fill(text);
  await page.keyboard.press('Enter');
  return until(() => heard().some((h) => h.includes(text)), 20_000);
};
const record = async (page, ms) => {
  await vis(page, '.chat-cmp-mic').first().click();
  const s = await face(page, 'locked');
  await sleep(ms);
  return s;
};
const shot = async (page, name) => {
  await sleep(250);
  await page.screenshot({ path: join(OUT, `${name}.png`) });
  const cut = await page.evaluate(() => [...document.querySelectorAll('.chat-cmp-card button:not(.chat-cmp-mic), .chat-cmp-take-line, .chat-cmp-take-time')]
    .filter((e) => {
      if (!e.checkVisibility({ visibilityProperty: true })) return false;
      const box = e.closest('.chat-cmp-card').getBoundingClientRect();
      const r = e.getBoundingClientRect();
      return r.left < box.left - 0.5 || r.right > box.right + 0.5;
    }).map((e) => String(e.className)));
  ok(`${name}: nothing leaves the card`, cut.length === 0, cut);
};

/** One part of the story; one that breaks leaves its picture and lets the next ones run. */
const part = async (name, page, fn) => {
  try { await fn(); } catch (e) {
    ok(name, false, String(e).slice(0, 400));
    const p = page();
    await p.screenshot({ path: join(OUT, `broken-${name.replace(/\W+/g, '-')}.png`) }).catch(() => {});
    console.log('  tabs:', await tabs(p).allInnerTexts().catch(() => '?'));
  }
};

async function main() {
  if (!existsSync(join(REPO, 'dist', 'dashboard', 'index.html'))) throw new Error('run npm run build first');
  mkdirSync(OUT, { recursive: true });
  mkdirSync(join(HOME, '.dreamcontext'), { recursive: true });
  mkdirSync(join(HOME, '.local', 'bin'), { recursive: true });
  writeFileSync(join(HOME, '.local', 'bin', 'claude'), STANDIN);
  chmodSync(join(HOME, '.local', 'bin', 'claude'), 0o755);
  writeFileSync(join(HOME, '.dreamcontext', 'agent-ui.json'), JSON.stringify({
    enabled: true, restoreTabs: true, defaultAgent: 'claude', autoTitle: false, renderer: 'dom',
    chatView: true, screenMigrated: true, chatPermissionMode: 'auto', chatDefaultModel: '', chatDefaultEffort: '',
  }));
  mkdirSync(join(PROJ, '_dream_context', 'state'), { recursive: true });
  writeFileSync(join(PROJ, '_dream_context', 'state', '.config.json'), JSON.stringify({ platforms: [], packs: [], setupVersion: '1' }));
  spawnSync('git', ['init', '-q'], { cwd: PROJ });
  const add = spawnSync(process.execPath, [CLI, 'vaults', 'add', 'acme-app', PROJ], { env, encoding: 'utf-8' });
  if (add.status !== 0) throw new Error(add.stderr || add.stdout);

  browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
  let base = await startServer();
  let ctx = await launch();
  let page = await openChat(ctx, base);
  ok('chat 1 has a message', await say(page, 'hello one'));
  const now = () => page;

  // ── 1. another tab ──
  let s;
  await part('another tab', now, async () => {
  s = await record(page, 1500);
  ok('a click records hands free', s.face === 'locked' && s.recording, s);
  const had = await tabs(page).count();
  await page.locator('.agent-add-btn').first().click();
  ok('chat 2 opens', await until(async () => (await tabs(page).count()) > had));
  ok('…in the second place', await until(async () => await activeTab(page) === place[2]), await activeTab(page));
  await until(async () => !(await state(page)).recording, 4000);
  await sleep(700);
  s = await state(page);
  ok('leaving the tab turns the microphone off; chat 2 shows nothing of the take', !s.recording && s.face === null && !s.unfinished, s);
  await goTab(page, 1);
  s = await face(page, 'paused');
  ok('back in chat 1: the paused row', s.face === 'paused' && s.more && s.send && !s.recording, s);
  await shot(page, 'paused-after-tab');

  });

  // ── 2. a take in the other chat ──
  await part('a take in the other chat', now, async () => {
  await goTab(page, 2);
  ok('chat 2 has a message', await say(page, 'hello two'));
  await record(page, 1000);
  await act(page, 'take-send');
  ok('chat 2 sends its own take', await until(() => heard().includes('spoken take 1') || heard().some((h) => h.includes('spoken take 1'))), heard());
  const second = stt[0] / 32_000;
  await goTab(page, 1);
  s = await face(page, 'paused');
  ok('chat 1 still holds its take, paused', s.face === 'paused', s);
  await act(page, 'take-more');
  await face(page, 'locked');
  await sleep(1000);
  await act(page, 'take-send');
  ok('chat 1 sends it', await until(() => heard().some((h) => h.includes('spoken take 2'))), heard());
  const first = stt[1] / 32_000;
  ok('…both parts of it, and chat 2 had only its own', first >= 2.4 && second >= 0.9 && second < first, { first, second });

  });

  // ── 3. Stop beside the row ──
  await part('Stop beside the row', now, async () => {
  // The turn before must be over: a message sent into it ends with it, and no turn is left to stop.
  await until(async () => (await vis(page, '.chat-cmp-send.is-stop').count()) === 0);
  await sleep(1000);
  await say(page, 'SLOW turn');
  await until(async () => (await vis(page, '.chat-cmp-send.is-stop').count()) > 0);
  await record(page, 300);
  const stopAndSend = await page.evaluate(() => {
    const seen = (e) => e.checkVisibility({ visibilityProperty: true });
    const card = [...document.querySelectorAll('.chat-cmp-card')].find(seen);
    return [...card.querySelectorAll('button')].filter(seen).map((b) => b.getAttribute('aria-label') || b.title || b.innerText.trim());
  });
  ok('while a turn runs, Stop stands beside Cancel, Pause and Send', stopAndSend.some((b) => /^(stop|interrupt)/i.test(b)) && stopAndSend.some((b) => /^cancel/i.test(b)), stopAndSend);
  await shot(page, 'turn-light');
  await page.emulateMedia({ colorScheme: 'dark' });
  await shot(page, 'turn-dark');
  ok('the dark picture is dark', await page.evaluate(() => document.documentElement.dataset.theme) === 'dark');
  await page.emulateMedia({ colorScheme: 'light' });
  await act(page, 'take-cancel');
  await until(async () => (await state(page)).face === null);

  });

  // ── 4. the app quits mid-take ──
  await part('the app quits mid-take', now, async () => {
  await sleep(6500); // Undo is over: nothing but the next take is open.
  const before = kept().length;
  await record(page, 2300);
  await page.evaluate(() => window.__quit());
  ok('the quit left the take on disk', kept().length > before, kept());
  await ctx.close();
  await stopServer();
  const old = base;
  base = await startServer();
  ok('the app is back on another port', base !== old);
  ctx = await launch();
  page = await openChat(ctx, base);
  await goTab(page, 2);
  await sleep(1200);
  ok('chat 2 does not offer it', (await state(page)).unfinished === null, await state(page));
  await goTab(page, 1);
  await until(async () => !!(await state(page)).unfinished);
  s = await state(page);
  ok('chat 1 offers it, with its length', /0:0[2-9]/.test(s.unfinished ?? ''), s);
  await shot(page, 'unfinished-light');
  await page.emulateMedia({ colorScheme: 'dark' });
  await shot(page, 'unfinished-dark');
  await page.emulateMedia({ colorScheme: 'light' });
  const two = await openChat(ctx, base);
  await goTab(two, 1);
  await until(async () => !!(await state(two)).unfinished);
  ok('a second window of the same chat offers it too', !!(await state(two)).unfinished, await state(two));
  await Promise.all([act(page, 'take-unfinished-act'), act(two, 'take-unfinished-act')]);
  ok('Send sends it', await until(() => heard().some((h) => h.includes(WORDS))), heard());
  await sleep(2500);
  const times = heard().filter((h) => h.includes(WORDS)).length;
  ok('two windows at once made one message', times === 1 && new Set(finishes).size === 1, { times, finishes });
  ok('neither window offers it any more', !(await state(page)).unfinished && !(await state(two)).unfinished);
  await two.close();

  });

  // ── 5. Delete ──
  await part('Delete', now, async () => {
  const had = kept();
  await record(page, 2000);
  await page.evaluate(() => window.__quit());
  await page.reload({ waitUntil: 'domcontentloaded' });
  await surface(page);
  await goTab(page, 1);
  ok('after a reload the next one is offered', await until(async () => !!(await state(page)).unfinished), await state(page));
  await act(page, 'take-unfinished-delete');
  await until(() => kept().length === had.length, 6000);
  ok('Delete leaves nothing of it on disk', kept().sort().join() === had.sort().join(), { had, now: kept() });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await surface(page);
  await goTab(page, 1);
  await sleep(1200);
  ok('…and it does not come back, nor does the sent one', (await state(page)).unfinished === null, await state(page));
  });
  ok('no WebKit microphone was opened', await page.evaluate(() => window.__mic.gum) === 0);
  ok('no page errors', errors.length === 0, errors);
}

main().catch((e) => { failed++; console.error(e); }).finally(async () => {
  await browser?.close();
  await stopServer();
  // A child of the server may still write there for a moment; what stays never hides the result.
  for (let i = 0; i < 10; i++) {
    try { rmSync(SCRATCH, { recursive: true, force: true }); break; } catch (e) {
      if (i === 9) console.log(`left behind: ${SCRATCH} (${e.code})`);
      await new Promise((r) => { setTimeout(r, 500); });
    }
  }
  console.log(`\n${passed} passed, ${failed} failed · ${OUT}`);
  process.exit(failed ? 1 : 0);
});
