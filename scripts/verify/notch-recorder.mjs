#!/usr/bin/env node
/**
 * The recorder in the notch: the keys of a held take, the hands-free buttons, and that nothing
 * folds the notch away from a live take.
 *
 *   npm run build && dreamcontext builder heavy -- node scripts/verify/notch-recorder.mjs [tag]
 *
 * The real server, store and notch page on a scratch HOME with a stand-in `claude`. The shell is a
 * mock with the rules of `desktop/src-tauri/src/mic.rs` over a synthetic tone (never this Mac's
 * microphone), and its key events are fired by hand. The keys over another app are the real
 * shell's, so they are the owner's own try.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const CLI = join(REPO, 'dist', 'index.js');
const OUT = join(REPO, 'tmp', 'verify-notch-recorder', process.argv[2] || 'run');
const SCRATCH = join(tmpdir(), `dreamcontext-verify-notch-recorder-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const PROJ = join(SCRATCH, 'projects', 'acme-app');

const STANDIN = `#!${process.execPath}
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
    if (o.type !== 'user') continue;
    const text = ((o.message && o.message.content) || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
    if (!initDone) { initDone = true; out({ type: 'system', subtype: 'init', session_id: flag('--session-id') ?? flag('--resume') ?? 'c', model: 'x', cwd: process.cwd(), slash_commands: [] }); }
    setTimeout(() => {
    out({ type: 'assistant', message: { role: 'assistant', model: 'claude-sonnet-5-6', content: [{ type: 'text', text: 'HEARD:' + text }] } });
    out({ type: 'result', subtype: 'success', is_error: false, result: 'DONE', num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1 } });
    }, 2500);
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

const freePort = () => new Promise((resolve, reject) => {
  const srv = createServer();
  srv.on('error', reject);
  srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
});

/** The notch's Tauri bus and a microphone with mic.rs's rules: one open take, claimed or not. */
const shell = () => {
  const handlers = new Map();
  let seq = 0;
  const RATE = 48_000;
  const m = { calls: [], seatDelayMs: 0, next: 1, open: null, takes: new Map(), gum: 0 };
  window.__mic = m;
  const gum = navigator.mediaDevices?.getUserMedia?.bind(navigator.mediaDevices);
  if (gum) navigator.mediaDevices.getUserMedia = (c) => { m.gum += 1; return gum(c); };
  const start = (claimed) => { const t = { id: m.next++, at: Date.now(), claimed, recording: true, total: 0, gone: 0 }; m.takes.set(t.id, t); m.open = t; return t; };
  const now = (t) => { if (t.recording) { t.wall = Date.now() - t.at; t.total = Math.round((t.wall / 1000) * RATE); } return t.total; };
  const end = (t) => { now(t); t.recording = false; if (m.open === t) m.open = null; };
  const wave = (i) => (i < RATE * 0.3 ? 0.0003 * Math.sin(i * 12.9898) : 0.03 * Math.sin((2 * Math.PI * 220 * i) / RATE));
  const find = (id) => { const t = m.takes.get(id); if (!t) throw new Error('no such take'); return t; };
  const samples = (v, at, from, n) => { for (let i = 0; i < n; i++) v.setFloat32(at + i * 4, wave(from + i), true); };
  const drop = (event, id) => { handlers.get(event)?.delete(id); };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: drop };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'assistant' }, currentWebview: { windowLabel: 'assistant', label: 'assistant' } },
    transformCallback: (cb) => { const id = ++seq; window[`_${id}`] = cb; return id; },
    invoke: async (cmd, a) => {
      if (cmd === 'plugin:event|listen') {
        if (!handlers.has(a.event)) handlers.set(a.event, new Set());
        handlers.get(a.event).add(a.handler);
        return a.handler;
      }
      if (cmd === 'plugin:event|unlisten') { drop(a.event, a.eventId); return null; }
      if (cmd.startsWith('mic_take_') && cmd !== 'mic_take_read') m.calls.push(cmd.slice(9));
      if (cmd === 'mic_page_loaded') return null;
      if (cmd === 'mic_take_begin') {
        const t = m.open ?? start(true);
        t.claimed = true;
        return { id: t.id, sinceMs: Date.now() - t.at };
      }
      if (cmd === 'mic_take_cancel') {
        if (a?.id == null) { if (m.open && !m.open.claimed) { m.takes.delete(m.open.id); m.open = null; } return null; }
        const t = m.takes.get(a.id);
        if (t) { end(t); m.takes.delete(a.id); }
        return null;
      }
      if (cmd === 'mic_take_keep') { end(find(a.id)); m.takes.delete(a.id); return null; }
      if (cmd === 'mic_take_read') {
        const t = find(a.id);
        if (a.stop) end(t);
        if (a.takeRef) t.gone = Math.max(t.gone, a.ack);
        const from = Math.max(a.from, t.gone);
        const n = Math.max(0, Math.min(now(t) - from, RATE * 10));
        const v = new DataView(new ArrayBuffer(32 + n * 4));
        [RATE, 30, 45, t.wall, t.recording ? 0 : 1, 0, from, 0].forEach((x, i) => v.setUint32(i * 4, x, true));
        samples(v, 32, from, n);
        return v.buffer;
      }
      if (cmd === 'mic_take_end') {
        const t = find(a.id);
        end(t);
        m.takes.delete(a.id);
        const v = new DataView(new ArrayBuffer(16 + t.total * 4));
        [RATE, 30, 45, t.wall].forEach((x, i) => v.setUint32(i * 4, x, true));
        samples(v, 16, 0, t.total);
        return v.buffer;
      }
      if (cmd === 'plugin:window|is_visible' && m.seatDelayMs) await new Promise((r) => setTimeout(r, m.seatDelayMs));
      if (cmd === 'plugin:window|outer_position') return { x: 0, y: 0 };
      if (cmd === 'plugin:window|scale_factor') return 1;
      return null;
    },
  };
  window.__fire = (event, payload) => {
    for (const id of [...(handlers.get(event) ?? [])]) window[`_${id}`]?.({ event, id: 0, payload });
  };
  // The Carbon edge, in the shell's order: the microphone, the keys, then the page.
  window.__chord = (state, keys = { lock: '\u2191', cancel: true }) => {
    if (state === 'pressed') { if (!m.open) start(false); }
    window.__fire('assistant://hotkey', { state });
    window.__fire('assistant://take-keys', state === 'pressed' ? keys : { lock: null, cancel: false });
  };
  setInterval(() => { if (m.open) window.__fire('mic://level', 0.02 + 0.03 * Math.abs(Math.sin(Date.now() / 90))); }, 60);
};

let srv;
let browser;
async function main() {
  if (!existsSync(join(REPO, 'dist', 'dashboard', 'index.html'))) throw new Error('run npm run build first');
  mkdirSync(OUT, { recursive: true });
  mkdirSync(join(HOME, '.dreamcontext'), { recursive: true });
  mkdirSync(join(HOME, '.local', 'bin'), { recursive: true });
  writeFileSync(join(HOME, '.local', 'bin', 'claude'), STANDIN);
  chmodSync(join(HOME, '.local', 'bin', 'claude'), 0o755);
  mkdirSync(join(PROJ, '_dream_context', 'state'), { recursive: true });
  writeFileSync(join(PROJ, '_dream_context', 'state', '.config.json'), JSON.stringify({ platforms: [], packs: [], setupVersion: '1' }));
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(?:CLAUDE|DREAMCONTEXT_)/.test(k)));
  const env = { ...clean, HOME, PATH: ['/usr/bin', '/bin', '/usr/sbin', '/sbin', dirname(process.execPath)].join(':'), DREAMCONTEXT_DESKTOP: '1' };
  const add = spawnSync(process.execPath, [CLI, 'vaults', 'add', 'acme-app', PROJ], { env, encoding: 'utf-8' });
  if (add.status !== 0) throw new Error(add.stderr || add.stdout);
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  srv = spawn(process.execPath, [CLI, 'dashboard', '--no-open', '-p', String(port)], { cwd: PROJ, env, stdio: 'ignore' });
  for (let i = 0; ; i++) {
    if (await fetch(`${base}/api/health`).then((r) => r.ok, () => false)) break;
    if (i > 100) throw new Error('server did not come up');
    await new Promise((r) => setTimeout(r, 300));
  }
  const made = await fetch(`${base}/api/assistant/create`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Nova', character: 'Terse.' }) });
  if (made.status !== 200) throw new Error(`assistant/create answered ${made.status}`);

  browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
  const page = await browser.newPage({ viewport: { width: 580, height: 560 }, deviceScaleFactor: 2 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.addInitScript(shell);
  const stt = [];
  await page.route('**/api/agent/voice/stt', (route) => {
    stt.push(route.request().postDataBuffer()?.length ?? 0);
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ text: `take ${stt.length}` }) });
  });
  await page.route('**/api/agent/voice/tts', (route) => route.fulfill({ status: 204, body: '' }));
  await page.route('**/api/agent/voice/focus', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ granted: true, holder: null, ducked: false, gain: 1, paused: [] }) }));
  await page.goto(`${base}/?assistant=1`);
  await page.waitForSelector('.dc-notch__pill', { timeout: 20_000 });
  // The conversation starts with the first open: a tap of the chord, which records nothing.
  await page.evaluate(() => { window.__chord('pressed'); window.__chord('released'); });
  await page.waitForSelector('.dc-notch__chat .chat-cmp-card', { state: 'attached', timeout: 20_000 }).catch(async (e) => {
    await page.screenshot({ path: join(OUT, 'no-composer.png') });
    console.log('no composer:', await page.evaluate(() => document.body.innerText.slice(0, 400) + ' | ' + (document.querySelector('.dc-notch__chat')?.innerHTML ?? 'no chat host').slice(0, 600)), errors, await (await fetch(`${base}/api/assistant/status`)).text());
    throw e;
  });
  await page.waitForTimeout(1000);
  ok('a tap opens the notch and leaves no microphone open', await page.evaluate(() => !window.__mic.open && !document.querySelector('.dc-notch__chat .chat-cmp-card').dataset.take));
  await page.evaluate(() => window.__fire('assistant://escape', {}));
  await page.waitForTimeout(700);

  const chord = (s, keys) => page.evaluate(([a, b]) => window.__chord(a, b), [s, keys]);
  const key = (k) => page.evaluate((x) => window.__fire('assistant://take-key', { key: x }), k);
  const fire = (e) => page.evaluate((x) => window.__fire(x, {}), e);
  const wait = (ms) => page.waitForTimeout(ms);
  const state = () => page.evaluate(() => {
    const seen = (e) => !!e && e.checkVisibility({ visibilityProperty: true });
    const o = document.querySelector('.dc-listen');
    return {
      open: document.querySelector('.dc-notch').classList.contains('dc-notch--open'),
      face: document.querySelector('.dc-notch__chat .chat-cmp-card')?.dataset.take ?? null,
      overlay: seen(o) ? o.innerText.replace(/\s+/g, ' ').trim() : null,
      deleted: seen(document.querySelector('[data-testid="take-deleted"]')),
      recording: !!window.__mic.open,
    };
  });
  const until = async (what, ms = 6000) => {
    const by = Date.now() + ms;
    for (;;) { const s = await state(); if (what(s) || Date.now() > by) return s; await wait(60); }
  };
  const shot = async (name) => {
    await wait(300);
    await page.screenshot({ path: join(OUT, `${name}.png`) });
    ok(`${name}: nothing cut`, await page.evaluate(() => {
      const box = document.querySelector('.dc-notch').getBoundingClientRect();
      const out = [...document.querySelectorAll('.dc-listen :is(p, button, kbd), .dc-notch__chat .chat-cmp-toolbar button:not(.chat-cmp-mic)')].filter((e) => {
        if (!e.checkVisibility({ visibilityProperty: true })) return false;
        const r = e.getBoundingClientRect();
        return r.left < box.left - 0.5 || r.right > box.right + 0.5 || r.bottom > box.bottom + 0.5 || e.scrollWidth > e.clientWidth + 1;
      });
      return out.map((e) => `${e.tagName}.${e.className} ${e.scrollWidth}>${e.clientWidth}`).join(' ');
    }).then((x) => { if (x) console.log('  cut:', x); return x; }) === '');
  };
  const btn = (id) => page.locator(`.dc-listen [data-testid="${id}"]`);
  const heard = (n) => page.waitForFunction((x) => document.body.innerText.includes(`HEARD:take ${x}`), n, { timeout: 12_000 }).then(() => true, () => false);

  // ── held, locked, sent ──
  await chord('pressed');
  let s = await until((x) => x.face === 'holding' && x.overlay?.includes('lock'));
  ok('held: the listening view names the two keys', /Release to send.*lock.*cancel/.test(s.overlay ?? ''), s);
  await shot('held');
  await key('lock');
  await chord('released');
  s = await until((x) => x.face === 'locked');
  await wait(700);
  s = await state();
  ok('up locks, and letting go of the chord keeps recording', s.face === 'locked' && s.recording && stt.length === 0, s);
  ok('hands free: Cancel, Pause and Send, no word about letting go', /Cancel.*Send/.test(s.overlay ?? '') && !/Release/.test(s.overlay ?? ''), s);
  await shot('locked');
  await fire('assistant://outside-click');
  await wait(500);
  s = await state();
  ok('a click elsewhere leaves the notch and the take', s.open && s.recording && s.face === 'locked', s);
  await btn('take-send').click();
  s = await until((x) => !x.open, 6000);
  ok('…and the notch folds after it, as after a plain hold', !s.open, s);
  ok('Send sent it', await heard(1), stt);
  await wait(500);
  if ((await state()).open) { await fire('assistant://escape'); await until((x) => !x.open); }

  // ── thrown away ──
  const before = stt.length;
  await chord('pressed');
  await until((x) => x.face === 'holding');
  await wait(400);
  await key('cancel');
  await chord('released');
  s = await until((x) => x.deleted && !x.recording && !x.overlay);
  ok('Esc under the chord throws it away: the microphone is off, Undo stands, the view steps aside', s.deleted && !s.recording && s.overlay === null, s);
  await shot('deleted');
  await fire('assistant://outside-click');
  await wait(400);
  ok('Undo is not folded away', (await state()).open);
  await page.locator('[data-testid="take-deleted-act"]').click();
  s = await until((x) => x.face === 'paused');
  ok('Undo brings it back, paused, in the composer\'s row', s.face === 'paused' && s.overlay === null && !s.deleted, s);
  ok('nothing was sent by the release', stt.length === before, stt);
  await shot('paused');
  await page.locator('.dc-notch__chat [data-testid="take-more"]').click();
  s = await until((x) => x.face === 'locked');
  ok('Record more goes on, hands free', s.face === 'locked' && s.recording && !!s.overlay, s);
  await btn('take-pause').click();
  s = await until((x) => x.face === 'paused');
  ok('Pause from the view: the microphone is off, the row shows', s.face === 'paused' && !s.recording && s.overlay === null, s);
  await page.locator('.dc-notch__chat [data-testid="take-send"]').click();
  ok('…and it is sent whole', await heard(before + 1), stt);
  await wait(2500);
  if ((await state()).open) { await fire('assistant://escape'); await until((x) => !x.open); }

  // ── the bare Esc of a hands-free take, then of the notch ──
  await chord('pressed');
  await until((x) => x.face === 'holding');
  await key('lock');
  await chord('released');
  await until((x) => x.face === 'locked');
  await wait(300);
  await btn('take-cancel').click();
  s = await until((x) => x.deleted && !x.recording);
  ok('Cancel throws away with Undo', s.deleted && !s.recording && s.open, s);
  await page.locator('[data-testid="take-deleted-act"]').click();
  await until((x) => x.face === 'paused');
  await page.locator('.dc-notch__chat [data-testid="take-more"]').click();
  await until((x) => x.face === 'locked');
  await fire('assistant://escape');
  s = await until((x) => x.deleted);
  ok('a free Esc is the take\'s first', s.deleted && s.open, s);
  await fire('assistant://escape');
  s = await until((x) => !x.open);
  ok('…and the next one folds the notch', !s.open, s);
  await wait(6500);
  ok('six seconds later nothing of it is left', await page.evaluate(() => window.__mic.takes.size) === 0 && !(await state()).deleted);

  // ── keys that come before the panel has landed ──
  await page.evaluate(() => { window.__mic.seatDelayMs = 700; });
  await chord('pressed');
  await wait(150);
  await key('lock');
  await chord('released');
  s = await until((x) => x.face === 'locked');
  ok('up before the notch has opened still locks', s.face === 'locked' && s.recording, s);
  await btn('take-cancel').click();
  await until((x) => x.deleted);
  await fire('assistant://escape');
  await until((x) => !x.open);
  await wait(6300);
  const sent = stt.length;
  await chord('pressed');
  await wait(150);
  await key('cancel');
  await chord('released');
  await wait(1500);
  s = await state();
  ok('Esc before the notch has opened: no take, no microphone', s.face === null && !s.recording && stt.length === sent, s);
  await page.evaluate(() => { window.__mic.seatDelayMs = 0; });

  // ── a shell that took no keys draws no hint; the plain hold is what it was ──
  await chord('pressed', { lock: null, cancel: false });
  s = await until((x) => x.face === 'holding' && !!x.overlay);
  ok('no keys, no hint', /Release to send/.test(s.overlay ?? '') && !/lock/.test(s.overlay ?? ''), s);
  await wait(900);
  await chord('released');
  s = await until((x) => !x.open, 6000);
  ok('a plain hold folds the notch', !s.open, s);
  ok('a plain hold is sent on release', await heard(sent + 1), stt);
  ok('no WebKit microphone was opened', await page.evaluate(() => window.__mic.gum) === 0);
  ok('no page errors', errors.length === 0, errors);
}

main().catch((e) => { failed++; console.error(e); }).finally(async () => {
  await browser?.close();
  srv?.kill();
  rmSync(SCRATCH, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  console.log(`\n${passed} passed, ${failed} failed · ${OUT}`);
  process.exit(failed ? 1 : 0);
});
