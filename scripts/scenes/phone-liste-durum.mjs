#!/usr/bin/env node
/**
 * The phone's chat list says, per row and live, the last line, working, waiting on you and the
 * unread count; the Super chat's Unread line sits after what he read (owner 2026-12-11: "sen şu an
 * çalışıyorsun ama burası boş okunmamış mesaj sayısı falan da yok", "Bu unread telefonda doğru
 * çıkamıyor").
 *
 *   npm run build && node scripts/scenes/phone-liste-durum.mjs <phase> [stateFile]
 *
 * A SCENE, not a check: it sets up one phase on the real dashboard server (scratch HOME, a
 * `claude` stand-in, Mac mode over the loopback stand-in tunnel), writes the phone's one-time
 * pairing link to `stateFile` (JSON) and keeps the server up until it is killed, so a browser the
 * owner watches (this chat's) signs in at 390 px and looks. `DC_CLI=<dist/index.js>` runs another
 * build (the "before" pictures run the base build on the same scene).
 *
 * The Super is handed over and its pin runs ANOTHER Claude session (as after every handoff:
 * `.agent-session-map/<pin>.json` → current), the cause of the blank row.
 *
 * Phases:
 *   working  the Super's own turn runs (no result yet) and a child works
 *   unread   the Super is idle; three of its replies he has not seen (main's read marks)
 *   asking   a permission waits on him in the Super's record
 *   divider  the Super chat: old replies, then his own "Selam" and "Nabersin", then one new reply
 */
import { spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';

const PHASE = process.argv[2] ?? 'working';
const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(realpathSync(tmpdir()), `dreamcontext-verify-phone-liste-durum-${PHASE}`);
const HOME = join(SCRATCH, 'home');
const PROJ = join(SCRATCH, 'proj');
const SPAWNS = join(HOME, 'spawns.log');
const STATE_FILE = process.argv[3] ? resolve(process.argv[3]) : join(SCRATCH, 'scene.json');
const CLI = process.env.DC_CLI || join(REPO, 'dist', 'index.js');

const STANDIN = `#!${process.execPath}
const fs = require('node:fs'); const path = require('node:path'); const crypto = require('node:crypto');
const argv = process.argv.slice(2);
if (!argv.includes('stream-json')) { process.stdout.write('{}\\n'); process.exit(0); }
const at = (f) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : ''; };
const sid = at('--session-id') || at('--resume') || crypto.randomUUID();
fs.appendFileSync(path.join(process.env.HOME, 'spawns.log'), JSON.stringify({ pid: process.pid, sid }) + '\\n');
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
let inited = false; let buf = '';
process.stdin.on('data', (c) => {
  buf += c.toString('utf-8'); let nl;
  while ((nl = buf.indexOf('\\n')) !== -1) {
    const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
    if (!line) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (o.type !== 'user') continue;
    // The Super's process reports the Claude session it runs, never its pin (as after a /clear
    // or a handoff): the registry keys it by that, the live chat by the pin.
    if (!inited) { inited = true; out({ type: 'system', subtype: 'init', session_id: process.env.DC_SCENE_SUPER === sid ? process.env.DC_SCENE_SUPER_NOW : sid, model: 'claude-opus-5', cwd: process.cwd(), permissionMode: 'auto', slash_commands: [] }); }
    const text = JSON.stringify(o.message ?? o);
    if (text.includes('SLOW')) {
      // A turn that keeps running: words, a tool call in flight, no result.
      out({ type: 'assistant', message: { id: 'msg_' + crypto.randomUUID(), role: 'assistant', content: [{ type: 'text', text: 'Uyku işini başlattım; üç uzman hafızayı topluyor.' }] } });
      out({ type: 'assistant', message: { id: 'msg_' + crypto.randomUUID(), role: 'assistant', content: [{ type: 'tool_use', id: 'tu_' + crypto.randomUUID(), name: 'Bash', input: { command: 'sleep 999' } }] } });
      continue;
    }
    out({ type: 'assistant', message: { id: 'msg_' + crypto.randomUUID(), role: 'assistant', content: [{ type: 'text', text: 'Tamam, bakıyorum.' }] } });
    out({ type: 'result', subtype: 'success', is_error: false, result: 'ok', num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1 }, session_id: sid });
  }
});
process.stdin.on('end', () => process.exit(0));
`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000, step = 200) {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { if (await fn()) return true; } catch { /* retry */ } await sleep(step); }
  return false;
}
const cli = (args, cwd = PROJ) => spawnSync(process.execPath, [CLI, ...args], { cwd, env: { ...process.env, HOME }, encoding: 'utf-8' });
const spawns = () => (existsSync(SPAWNS) ? readFileSync(SPAWNS, 'utf-8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

const SUPER = crypto.randomUUID();
const SUPER_NOW = crypto.randomUUID();
const CHILD = crypto.randomUUID();
const OWNER_LIVE = crypto.randomUUID();
const NOW = Date.now();
const MIN = 60_000;

function transcript(id, rows) {
  const dir = join(HOME, '.claude', 'projects', PROJ.replace(/[^a-zA-Z0-9]/g, '-'));
  mkdirSync(dir, { recursive: true });
  const lines = rows.map(([role, text, at]) => JSON.stringify({
    type: role, message: { role, content: [{ type: 'text', text }] }, cwd: PROJ, uuid: crypto.randomUUID(), timestamp: new Date(at).toISOString(), sessionId: id,
  }));
  writeFileSync(join(dir, `${id}.jsonl`), `${lines.join('\n')}\n`);
}

function setupScratch() {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(HOME, '.local', 'bin'), PROJ]) mkdirSync(d, { recursive: true });
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, STANDIN);
  chmodSync(bin, 0o755);
  spawnSync('git', ['init', '-q'], { cwd: PROJ });
  cli(['init', '-y', '--name', 'proj', '--description', 'A scratch project for the phone list state check'], PROJ);
  const r = cli(['vaults', 'add', 'proj', PROJ], PROJ);
  if (r.status !== 0) throw new Error(`vaults add: ${r.stderr || r.stdout}`);
  // The Super's conversation as the transcript holds it (the session its pin runs NOW).
  transcript(SUPER_NOW, [
    ['user', 'Uyku başlasın.', NOW - 90 * MIN],
    ['assistant', 'Uyku işini başlattım; hafıza, görevler ve ürün notları ayrı ayrı toplanıyor.', NOW - 89 * MIN],
    ['assistant', 'Uyku işinin hafıza kısmı bitti; görevler ve ürün notları hâlâ işleniyor.', NOW - 70 * MIN],
    ['user', 'Selam', NOW - 66 * MIN],
    ['assistant', 'Selam! Şu an çalışan bir iş yok, sıra bekleyen de yok. Bu akşamki uyku bitti; hafıza kaydedildi.', NOW - 65 * MIN],
    ['user', 'Nabersin', NOW - 64 * MIN],
    ['assistant', 'İyiyim; telefon listesindeki boş satırı inceliyorum.', NOW - 63 * MIN],
    ['assistant', 'Liste düzeltmesi hazır: satırlar artık durumu ve okunmamış sayıyı gösteriyor.', NOW - 2 * MIN],
  ]);
  transcript(CHILD, [['user', 'Telefonda sohbet listesi durumu', NOW - 30 * MIN], ['assistant', 'Başladım.', NOW - 29 * MIN]]);
  transcript(OWNER_LIVE, [['user', 'Fiyat sayfası metni', NOW - 20 * MIN], ['assistant', 'Fiyat sayfasının ilk taslağı hazır, iki başlık önerim var.', NOW - 19 * MIN]]);
  const state = join(PROJ, '_dream_context', 'state');
  // After a handoff the pin runs another Claude session.
  mkdirSync(join(state, '.agent-session-map'), { recursive: true });
  writeFileSync(join(state, '.agent-session-map', `${SUPER}.json`), JSON.stringify({ current: SUPER_NOW, updated: new Date().toISOString() }));
  const queue = PHASE === 'asking'
    ? [{ id: 'q-mxzzzzzz-0a1b2c3d', kind: 'permission', state: 'pending', createdAt: NOW - MIN, sessionId: CHILD }]
    : [];
  writeFileSync(join(state, '.super-agent.json'), JSON.stringify({
    v: 1, session: SUPER, enabled: true, containers: [], groups: [], view: { mode: 'float' },
    children: { [CHILD]: { brief: 'Telefonda sohbet listesi durumu', startedAt: NOW - 30 * MIN, row: 'working' } },
    queue, notes: [], formerChildren: [],
  }));
  // Main's read marks: the record began before the chat; nothing marked read. `unread`: three of
  // its replies came after he last looked (the phone list's count).
  const marks = { since: NOW - 120 * MIN, read: [] };
  if (PHASE === 'unread') Object.assign(marks, { replies: [NOW - 12 * MIN, NOW - 6 * MIN, NOW - 2 * MIN], seenAt: NOW - 20 * MIN, lastLine: { text: 'Liste düzeltmesi hazır: satırlar artık durumu ve okunmamış sayıyı gösteriyor.', at: NOW - 2 * MIN } });
  mkdirSync(join(state, '.super'), { recursive: true });
  writeFileSync(join(state, '.super', 'read-marks.json'), JSON.stringify(marks));
  const tab = (sessionId, title, active) => ({ title, kind: 'chat', sessionId, pane: 0, active, window: 'main', size: 1, bypass: false, minimized: false });
  writeFileSync(join(state, '.agent-sessions.json'), JSON.stringify({
    sessions: [tab(OWNER_LIVE, 'Fiyat sayfası metni', true)],
    activePane: 0, chatPermissionMode: 'auto', windows: [{ id: 'main', name: 'Chat', activePane: 0 }], generation: 1,
  }));
}

function freePort() {
  return new Promise((res, rej) => {
    const srv = net.createServer();
    srv.on('error', rej);
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => res(port)); });
  });
}

async function startServer(port) {
  const PATH = ['/usr/bin', '/bin', '/usr/sbin', '/sbin', dirname(process.execPath), join(HOME, '.local', 'bin')].join(':');
  const srv = spawn(process.execPath, [CLI, 'dashboard', '--no-open', '-p', String(port)], {
    cwd: PROJ,
    env: { ...process.env, HOME, PATH, DC_SCENE_SUPER: SUPER, DC_SCENE_SUPER_NOW: SUPER_NOW, DREAMCONTEXT_DESKTOP: '1', DREAMCONTEXT_MAC_VERIFY_POWER_LOG: join(SCRATCH, 'power.log'), DREAMCONTEXT_MAC_VERIFY_FAKE_TUNNEL: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  srv.stderr.on('data', (d) => { const s = String(d); if (/error/i.test(s)) process.stderr.write(`[server] ${s}`); });
  if (await until(async () => (await fetch(`http://127.0.0.1:${port}/`)).ok, 30000, 300)) return srv;
  srv.kill();
  throw new Error('dashboard server did not come up');
}

const mac = async (port, method, path, body) => {
  const res = await fetch(`http://127.0.0.1:${port}/api/handsfree/mac/${path}`, {
    method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
};

let server = null;
const sockets = [];
const stop = () => { for (const s of sockets) { try { s.terminate(); } catch { /* gone */ } } server?.kill(); process.exit(0); };
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
try {
  console.log(`· build: ${CLI} · phase: ${PHASE}`);
  setupScratch();
  const port = await freePort();
  server = await startServer(port);
  const { WebSocket: NodeWs } = await import('ws');
  const open = async (q, text) => {
    const ws = new NodeWs(`ws://127.0.0.1:${port}/api/agent/chat?vault=proj&bypass=0&${q}`);
    ws.on('error', () => {});
    await new Promise((r) => { ws.on('open', r); ws.on('close', r); });
    sockets.push(ws);
    if (text) ws.send(JSON.stringify({ type: 'user', text }));
    return ws;
  };
  // The window holds the Super's chat (its pin) and the owner's own chat; the child works.
  // Every phase but the divider talks to the Super once, so its process reports the session it
  // runs (the handoff's split); the divider keeps his last words where the transcript has them.
  await open(`mode=super&sessionId=${SUPER}`, PHASE === 'working' ? 'SLOW: uyku' : PHASE === 'divider' ? null : '[super fresh] scene start');
  await open(`sessionId=${CHILD}`, 'SLOW: başla');
  await open(`sessionId=${OWNER_LIVE}`, 'devam');
  await until(() => spawns().length >= 2, 15000);
  await sleep(1500);
  if ((await mac(port, 'POST', 'setup', {})).status !== 200) throw new Error('mac setup');
  const started = await mac(port, 'POST', 'start', { vaults: ['proj'] });
  if (started.status !== 200 || !started.json.url) throw new Error(`mac start: ${JSON.stringify(started.json).slice(0, 200)}`);
  const qr = (await mac(port, 'POST', 'qr')).json.url;
  const liveChats = await (await fetch(`http://127.0.0.1:${port}/api/agent/live-chats`, { headers: { 'x-dreamcontext-vault': 'proj', 'x-dreamcontext-desktop': '1' } })).json().catch(() => null);
  writeFileSync(STATE_FILE, JSON.stringify({ phase: PHASE, qr, port, super: SUPER, superNow: SUPER_NOW, spawns: spawns(), liveChats }, null, 2));
  console.log(`· scene ready: ${STATE_FILE}`);
  console.log(`· pairing link: ${qr}`);
  // Up until killed.
  await new Promise(() => {});
} catch (e) {
  console.error(String(e?.stack ?? e));
  stop();
}
