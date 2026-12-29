#!/usr/bin/env node
/**
 * A chat's history that lands LATE never moves the reader (brief gecmis-gec-gelince, 2026-12-29).
 * The chat was just opened, he sent a message and scrolled up in its answer; the history answer
 * then lands above him. The line he is reading must stay at the same height, to the pixel.
 *
 *   dreamcontext builder heavy -- node scripts/verify/late-history-place.mjs [outDir]
 *   DC_CLI=<other dist/index.js> (a "before")   ONLY=super-1440,chat-390   MODES=stale,fresh
 *
 * Drives the real server and dashboard with a stand-in `claude` (no tokens). Chats: the Super's
 * and an ordinary one, at 1440 (computer) and 390 (touch). The history answer is held in the page:
 *   stale   read before his message, landed after it: his message and its answer stay live rows
 *   fresh   read after the answer was written: the live rows are folded into the history
 *   steps   as fresh, mid-turn: he reads inside the opened steps line of the running turn
 *   split   the same with `dreamcontext` steps (their own card), but the answer was read after the first ten steps and he reads below them
 *   edge    as split, but step 10, where the answer ends, is on screen
 *   ended   as edge, but the turn is over when he opens its steps (ordinary chat: the Super puts them away)
 *   strip   as edge, on the phone's Super while a picture floats on the Mac's stage: its strip is the first live row
 * After the landing: the read line has not moved in any frame, "Latest" still goes to the end, and
 * the history is there above.
 */
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices } from 'playwright';
import { WebSocket } from 'ws';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { drawerShown, expand, submit, superRow } from './lib/phone-shell.mjs';
import { cleanEnv, freePort, reporter, startServer, superStandin, toMainStage, until } from './lib/super-scratch.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const CLI = process.env.DC_CLI || join(REPO, 'dist', 'index.js');
const OUT = resolve(process.argv[2] || join(REPO, 'tmp', 'verify', 'late-history-place'));
const CASES = (process.env.ONLY || 'super-1440,super-390,chat-1440,chat-390').split(',');
const MODES = (process.env.MODES || 'stale,fresh,steps,split,edge,ended,strip').split(',');
const root = join(realpathSync(tmpdir()), `dc-late-place-${process.pid}`);
const HOME = join(root, 'home');
const VAULT = 'acme';
const PROJ = join(root, VAULT);
const LINES = 40;
const { ok, summary, result } = reporter();
const dc = (...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: PROJ, env: cleanEnv(HOME), encoding: 'utf-8', timeout: 60000 });

/** His message is answered by LINES separate messages, each written to the transcript too. */
const ANSWER = `
  if (text.includes('GO-STEPS')) {
    for (let i = 1; i <= ${LINES}; i++) {
      const use = { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_' + sid.slice(0, 8) + '_' + i, name: 'Bash', input: { command: text.includes('SPLIT') ? 'dreamcontext memory recall "Live line ' + i + '."' : 'echo ' + i, description: 'Live line ' + i + '.' } }] };
      const got = { role: 'user', content: [{ type: 'tool_result', tool_use_id: use.content[0].id, content: 'ok' }] };
      row({ type: 'assistant', message: use }); out({ type: 'assistant', message: use });
      row({ type: 'user', message: got }); out({ type: 'user', message: got });
      await sleep(i === 10 && text.includes('SPLIT') ? 4000 : 15);
    }
    if (!text.includes('GO-ENDS')) await sleep(20000);
    return 'all parts are in';
  }
  // The Super is handed his words again in a later turn: answered in full once.
  if (!text.includes('GO-LONG') || globalThis.__long) return 'ok';
  globalThis.__long = true;
  for (let i = 1; i <= ${LINES}; i++) {
    const message = { role: 'assistant', content: [{ type: 'text', text: 'Live line ' + i + '. The weekly report is being put together, one part at a time.' }] };
    row({ type: 'assistant', message }); out({ type: 'assistant', message });
    await sleep(15);
  }
  return 'all parts are in';`;

function setup() {
  for (const d of [join(HOME, '.dreamcontext'), join(HOME, '.local', 'bin'), join(PROJ, '_dream_context', 'state'), OUT]) mkdirSync(d, { recursive: true });
  spawnSync('git', ['-C', PROJ, 'init', '-q']);
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, superStandin({ reports: join(root, 'reports.ndjson'), cli: CLI, main: ANSWER, child: ANSWER }));
  chmodSync(bin, 0o755);
  writeFileSync(join(HOME, '.dreamcontext', 'agent-ui.json'), JSON.stringify({ enabled: true, restoreTabs: false, defaultAgent: 'claude', autoTitle: false, renderer: 'dom', chatView: true, screenMigrated: true, chatPermissionMode: 'auto', superAgent: true }));
  const r = dc('vaults', 'add', VAULT, PROJ);
  if (r.status !== 0) throw new Error(r.stderr || r.stdout);
}

/** One conversation with a long past: 60 exchanges, answers of different heights. */
function seed(id, title) {
  const dir = join(HOME, '.claude', 'projects', PROJ.replace(/[^a-zA-Z0-9]/g, '-'));
  mkdirSync(dir, { recursive: true });
  const rows = [];
  for (let n = 1; n <= 60; n++) {
    const at = (s) => new Date(Date.now() - (62 - n) * 600_000 + s * 1000).toISOString();
    const row = (type, text, s) => JSON.stringify({ type, cwd: PROJ, uuid: randomUUID(), sessionId: id, timestamp: at(s), message: { role: type, content: [{ type: 'text', text }] } });
    rows.push(row('user', n === 1 ? title : `Old question ${n}?`, 1), row('assistant', Array.from({ length: 1 + (n % 4) }, (_, k) => `Old answer ${n}, part ${k + 1}.`).join('\n\n'), 9));
  }
  writeFileSync(join(dir, `${id}.jsonl`), `${rows.join('\n')}\n`);
}

const setSuper = (session, containers = []) => writeFileSync(join(PROJ, '_dream_context', 'state', '.super-agent.json'), JSON.stringify({ v: 1, session, enabled: true, containers, groups: [], view: { mode: 'float' }, children: {}, queue: [], notes: {}, away: { since: null, events: 0 }, dismissed: [], pool: [], ownerBatches: [], team: [] }));

/** The answer is read while the steps run: it holds only the first of them. */
const PART = ['split', 'edge', 'ended', 'strip'];
/** The Super puts a finished turn's steps away; only its phone is told of the Mac's stage. */
const fits = (name, mode) => (mode === 'ended' ? name.startsWith('chat') : mode === 'strip' ? name === 'super-390' : true);

/** Holds every history answer of `id` until `release()`. */
async function hold(ctx, id, mode) {
  let release; const gate = new Promise((r) => { release = r; });
  let readNow; const reading = new Promise((r) => { readNow = r; });
  const st = { asked: 0, release, readNow };
  await ctx.route('**/api/agent/chat-history**', async (r) => {
    if (!r.request().url().includes(id)) { await r.continue().catch(() => {}); return; }
    st.asked += 1;
    if (PART.includes(mode)) await reading;
    else if (mode !== 'stale') { await gate; await r.continue().catch(() => {}); return; }
    // The app asks again when an answer takes too long: every ask gets what the first one read.
    st.answer ??= r.fetch().catch(() => null);
    const answer = await st.answer;
    st.steps = ((await answer?.json().catch(() => null))?.items ?? []).filter((it) => it.kind === 'tool').length;
    await gate;
    await (answer ? r.fulfill({ response: answer }) : r.abort()).catch(() => {});
  });
  return st;
}

/** Page side: the chat's scroller, the line in the middle of the view, and that line's height later on. */
const TOOLS = () => {
  window.__sc = () => [...document.querySelectorAll('.chat-scroll')].find((e) => { const b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0; });
  // A line: an answer's paragraph, or a row of the opened steps line.
  const lines = (sc) => [...sc.querySelectorAll('p, .super-steps-rows > *')];
  const says = (e) => e.textContent.match(/Live line \d+\./)?.[0] ?? null;
  window.__line = (words) => {
    const sc = window.__sc(); if (!sc) return null;
    const p = lines(sc).filter((e) => says(e) === words).at(-1);
    return p ? Math.round((p.getBoundingClientRect().top - sc.getBoundingClientRect().top) * 10) / 10 : null;
  };
  window.__read = () => {
    const sc = window.__sc(); const mid = sc.getBoundingClientRect().top + sc.clientHeight / 2;
    const p = lines(sc).find((e) => says(e) && e.getBoundingClientRect().bottom > mid);
    if (!p) return null;
    window.__row = p;
    return says(p);
  };
  window.__watch = (words) => {
    window.__seen = []; const tick = () => { window.__seen.push(window.__line(words)); window.__raf = requestAnimationFrame(tick); }; tick();
  };
};
const state = (p) => p.evaluate(() => { const e = window.__sc(); return e ? { top: Math.round(e.scrollTop), height: e.scrollHeight, view: e.clientHeight, fromEnd: Math.round(e.scrollHeight - e.scrollTop - e.clientHeight), old: /Old (question|answer)/.test(e.innerText), live: /all parts are in/.test(e.innerText) } : null; });

async function openPast(p, title) {
  for (let i = 0; i < 3; i++) { await p.keyboard.press('Escape'); await p.waitForTimeout(150); }
  await p.evaluate(() => 0);
  const past = p.getByRole('button', { name: /Past chats|History/ }).first();
  await until(p, async () => (await past.count()) > 0, 10000);
  await past.click({ timeout: 5000 });
  const row = p.locator('.chp-row:visible', { hasText: title }).first();
  await until(p, async () => (await row.count()) > 0, 15000);
  await row.click({ timeout: 5000 });
}

const post = async (base, path, body = {}) => (await fetch(`${base}${path}`, { method: 'POST', headers: { 'X-Dreamcontext-Vault': VAULT, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();
const sockets = [];
/** The signed-in phone (Mac mode's loopback stand-in): the Super's row, or a chat open on the Mac. */
async function openOnPhone(p, base, who, id, mode) {
  if (who !== 'super' || mode === 'strip') {
    const ws = new WebSocket(`${base.replace('http', 'ws')}/api/agent/chat?vault=${VAULT}&bypass=0&resume=${id}${who === 'super' ? '&mode=super' : ''}`);
    ws.on('error', () => {}); sockets.push(ws);
    await new Promise((done) => { ws.on('open', done); ws.on('close', done); });
  }
  const { url } = await post(base, '/api/handsfree/mac/qr');
  await p.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
  if (!(await until(p, () => drawerShown(p), 15000))) { await p.reload({ waitUntil: 'domcontentloaded' }); await until(p, () => drawerShown(p), 15000); }
  await expand(p, VAULT);
  const row = who === 'super' ? superRow(p, VAULT) : p.locator(`[data-testid="pg-list"] [data-testid="pg-row-${VAULT}:mac:${id}"] .pg-chat-row`);
  await until(p, async () => (await row.count()) > 0, 20000);
  await row.first().click({ timeout: 5000 });
}

async function run(browser, base, name, mode, id, title, again = false) {
  const [who, width] = name.split('-');
  const tag = `${name}-${mode}`;
  const phone = width === '390';
  const part = PART.includes(mode);
  const steps = mode === 'steps' || part;
  const c = await browser.newContext(phone ? { ...devices['iPhone 13'], viewport: { width: 390, height: 844 }, colorScheme: 'dark' } : { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: 'dark' });
  await c.addInitScript(TOOLS);
  await markAnnouncementsSeen(c, base);
  const st = await hold(c, id, mode);
  const p = await c.newPage();
  const crashes = []; p.on('pageerror', (e) => crashes.push(String(e).slice(0, 200)));
  let strip = false; p.on('websocket', (ws) => ws.on('framereceived', (m) => { strip ||= String(m.payload).includes('"stage_media"'); }));
  const shot = (s) => p.screenshot({ path: join(OUT, `${tag}-${s}.png`) });
  try {
    if (phone) await openOnPhone(p, base, who, id, mode);
    else {
      await p.goto(`${base}/?vault=${VAULT}`, { waitUntil: 'domcontentloaded' });
      await p.waitForTimeout(1500);
      if (who === 'super') await toMainStage(p); else await openPast(p, title);
    }
    const input = p.locator('.chat-cmp-input:visible').first();
    const ended = () => p.getByRole('button', { name: 'Resume session' }).isVisible();
    await until(p, async () => (await ended()) || ((await input.count()) > 0 && st.asked > 0), 15000);
    await p.waitForTimeout(1500);
    // A cold scratch server now and then ends a session as it starts ("Session ended", seen on the build
    // before this fix too): nothing was measured yet, so the case is opened afresh, once.
    if (!again && (await ended())) {
      console.log(`  » ${tag}: the session ended while it started, opened again`);
      st.release(); await c.close();
      await run(browser, base, name, mode, id, title, true); return;
    }
    if (!ok(`${tag}: the chat opens, its history on the way`, await until(p, async () => (await input.count()) > 0 && st.asked > 0, 15000))) { await shot('fail'); return; }
    await p.waitForTimeout(600);
    await input.click({ timeout: 5000 }); await input.fill(mode === 'ended' ? 'GO-STEPS SPLIT GO-ENDS please' : part ? 'GO-STEPS SPLIT please' : steps ? 'GO-STEPS please' : 'GO-LONG please'); await p.waitForTimeout(150);
    if (phone) await submit(p); else await p.keyboard.press('Enter');
    if (steps) {
      if (part) {
        await until(p, async () => /\b10\b/.test(await p.locator('.super-steps[data-live]:visible .super-steps-count').last().innerText()), 15000);
        await p.waitForTimeout(300);
        st.readNow();
      }
      if (mode === 'ended') await until(p, async () => (await state(p))?.live, 15000);
      else await until(p, async () => /40/.test(await p.locator('.super-steps[data-live]:visible .super-steps-count').last().innerText()), 15000);
      await p.locator('[data-testid="super-steps-line"]:visible').last().click({ timeout: 5000 });
    }
    if (!ok(`${tag}: the answer is written while the history is out`, await until(p, async () => (await p.evaluate((n) => window.__sc()?.innerText.includes(`Live line ${n}.`), LINES)), 15000), JSON.stringify(await state(p)))) { await shot('fail'); return; }
    await p.waitForTimeout(500);
    // He reads up from the end, with the wheel, then rests.
    await p.evaluate(() => { const e = window.__sc(); e.scrollTop = e.scrollHeight; });
    const box = await p.evaluate(() => { const b = window.__sc().getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; });
    await p.mouse.move(box.x, box.y);
    for (let i = 0; i < (mode === 'split' ? 1 : 5); i++) { await p.mouse.wheel(0, -120); await p.waitForTimeout(40); }
    await p.waitForTimeout(700);
    const words = await p.evaluate(() => window.__read());
    const was = await p.evaluate((w) => window.__line(w), words);
    const before = await state(p);
    await shot('1-before');
    if (!ok(`${tag}: he reads "${words}", away from the end`, !!words && was > 0 && was < before.view && before.fromEnd > 100 && !before.old, JSON.stringify(before))) return;
    await p.evaluate((w) => window.__watch(w), words);
    st.release();
    const landed = await until(p, async () => (await state(p)).height > before.height + 500, 10000);
    await p.waitForTimeout(1200);
    const seen = await p.evaluate(() => { cancelAnimationFrame(window.__raf); return window.__seen; });
    const after = await state(p);
    await shot('2-after');
    const off = seen.map((y) => (y === null ? Infinity : Math.abs(y - was)));
    const worst = Math.max(...off);
    console.log(`  » ${tag}: "${words}" at ${was} px, then ${seen.at(-1)} px; worst frame off by ${worst} px; ${JSON.stringify(before)} → ${JSON.stringify(after)}`);
    ok(`${tag}: the history landed`, landed, JSON.stringify(after));
    if (mode === 'strip') ok(`${tag}: the Mac told of its picture`, strip);
    if (part) ok(`${tag}: the answer held only the first steps`, st.steps >= 10 && st.steps < LINES, st.steps);
    if (steps) ok(`${tag}: it is still one line, its rows the same elements`, await p.evaluate(() => window.__row.isConnected && window.__sc().querySelectorAll('.super-steps-rows').length === 1 && window.__sc().querySelectorAll('[data-testid="super-steps"]').length === 1));
    if (steps) ok(`${tag}: the steps line stays open`, await p.evaluate(() => !!window.__sc().querySelector('.super-steps-rows')));
    ok(`${tag}: the line he reads did not move`, worst <= 2, `off by ${worst} px`);
    // He can still read up into the past, and Latest still brings him to the end.
    await p.mouse.move(box.x, box.y);
    for (let i = 0; i < 40 && !(await p.evaluate(() => { const s = window.__sc(); const b = s.getBoundingClientRect(); return [...s.querySelectorAll('p')].some((e) => e.textContent.startsWith('Old answer') && e.getBoundingClientRect().bottom > b.top + 20); })); i++) { await p.mouse.wheel(0, -500); await p.waitForTimeout(60); }
    ok(`${tag}: the past is right above`, await p.evaluate(() => { const s = window.__sc(); const b = s.getBoundingClientRect(); return [...s.querySelectorAll('p')].some((e) => e.textContent.startsWith('Old answer 60,') && e.getBoundingClientRect().bottom > b.top); }));
    await p.waitForTimeout(500);
    await p.locator('.chat-jump:visible').first().click({ timeout: 4000 }).catch(() => {});
    ok(`${tag}: Latest goes to the end`, await until(p, async () => { const s = await state(p); return s.fromEnd <= 4 && (steps || s.live); }, 4000), JSON.stringify(await state(p)));
    ok(`${tag}: no crash`, !crashes.length, crashes.join(' | '));
  } catch (e) {
    ok(`${tag}: ran to the end`, false, e?.stack ?? e);
    await shot('fail').catch(() => {});
  } finally { await c.close(); }
}

let srv = null; let browser = null;
try {
  setup();
  // Every run has its own conversation: one run's answer is not another's past.
  const runs = CASES.flatMap((name) => MODES.filter((mode) => fits(name, mode)).map((mode) => ({ name, mode, id: randomUUID(), title: `Past chat ${name} ${mode}` })));
  for (const r of runs) seed(r.id, r.title);
  setSuper(runs.find((r) => r.name.startsWith('super'))?.id ?? randomUUID());
  const port = await freePort();
  srv = await startServer({ cli: CLI, cwd: PROJ, home: HOME, port, logFile: join(root, 'server.log'), extraEnv: { DREAMCONTEXT_MAC_VERIFY_FAKE_TUNNEL: '1', DREAMCONTEXT_MAC_VERIFY_POWER_LOG: join(root, 'power.log') } });
  const base = `http://127.0.0.1:${port}`;
  browser = await chromium.launch();
  // A cold transcript folder is taken in by the server's index within one sweep.
  await Promise.all(runs.map(async ({ id }) => {
    for (let i = 0; i < 80; i++) {
      const r = await (await fetch(`${base}/api/agent/chat-history?claudeId=${id}`, { headers: { 'X-Dreamcontext-Vault': VAULT } })).json();
      if (r.items?.length >= 100) return;
      await new Promise((f) => setTimeout(f, 1000));
    }
    throw new Error('history never read');
  }));
  // The Super is one conversation at a time, so its runs follow each other; ordinary chats run beside them.
  const lanes = (width) => {
    const mine = runs.filter((r) => r.name.endsWith(width));
    const supers = async () => { for (const r of mine.filter((x) => x.name.startsWith('super'))) { setSuper(r.id, r.mode === 'strip' ? [{ id: 'k-1', kind: 'image', ref: 'pics/a.png', shape: 'square', place: 'float' }] : []); await run(browser, base, r.name, r.mode, r.id, r.title); } };
    const chats = async () => { for (const r of mine.filter((x) => !x.name.startsWith('super'))) await run(browser, base, r.name, r.mode, r.id, r.title); };
    return Promise.all([supers(), chats()]);
  };
  await lanes('1440');
  // The phone is turned on once the computer's runs are done.
  if (runs.some((r) => r.name.endsWith('390'))) { await post(base, '/api/handsfree/mac/setup'); await post(base, '/api/handsfree/mac/start', { vaults: [VAULT] }); }
  await lanes('390');
} catch (e) {
  ok('ran to the end', false, e?.stack ?? e);
  try { console.log(readFileSync(join(root, 'server.log'), 'utf-8').slice(-1500)); } catch { /* none */ }
} finally {
  for (const ws of sockets) ws.close();
  await browser?.close().catch(() => {});
  srv?.kill();
  try { rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch { /* a late writer */ }
}
console.log(`\n${process.env.DC_CLI ? 'other build' : 'this build'} · screenshots: ${OUT}\n${summary()}`);
process.exit(result.fails.length ? 1 : 0);
