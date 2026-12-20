#!/usr/bin/env node
/**
 * Work started on the Mac is live on the phone (owner 2026-12-11 23:35: "ben bilgisayardan birine
 * iş verdiysem telefondaki mobil uygulamadan da o agent'ın iş yaptığını ve statüsünü canlı
 * görebilmeliyim").
 *
 *   npm run build && node scripts/scenes/phone-mac-canli.mjs [stateFile]
 *
 * A SCENE, not a check: the real dashboard server (scratch HOME, a `claude` stand-in, Mac mode over
 * the loopback stand-in tunnel) with an idle Super and one idle chat. It writes the phone's
 * one-time pairing link to `stateFile` and waits. Touch `<scratch>/go` (path in the state file)
 * and the "Mac" starts work the way its window does: a NEW chat tab with a turn, and a NEW Super
 * child with a turn. Both turns stream for about a minute (words, tool steps), then end. A browser
 * the owner watches (this chat's) pairs at 390 px and looks: does the chat appear, does its status
 * move, does the open chat stream. `DC_CLI=<dist/index.js>` runs another build.
 */
import { spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(realpathSync(tmpdir()), 'dreamcontext-verify-phone-mac-canli');
const HOME = join(SCRATCH, 'home');
const PROJ = join(SCRATCH, 'proj');
const SPAWNS = join(HOME, 'spawns.log');
const GO = join(SCRATCH, 'go');
const STATE_FILE = process.argv[2] ? resolve(process.argv[2]) : join(SCRATCH, 'scene.json');
const CLI = process.env.DC_CLI || join(REPO, 'dist', 'index.js');
const STEP_MS = Number(process.env.DC_SCENE_STEP_MS || 4000);

const STANDIN = `#!${process.execPath}
const fs = require('node:fs'); const path = require('node:path'); const crypto = require('node:crypto');
const argv = process.argv.slice(2);
if (!argv.includes('stream-json')) { process.stdout.write('{}\\n'); process.exit(0); }
const at = (f) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : ''; };
const sid = at('--session-id') || at('--resume') || crypto.randomUUID();
fs.appendFileSync(path.join(process.env.HOME, 'spawns.log'), JSON.stringify({ pid: process.pid, sid }) + '\\n');
// The transcript a real Claude writes as it goes: the pane reads it back at a turn's end.
const TX = path.join(process.env.HOME, '.claude', 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'), sid + '.jsonl');
const rec = (type, message) => { fs.mkdirSync(path.dirname(TX), { recursive: true }); fs.appendFileSync(TX, JSON.stringify({ type, message, cwd: process.cwd(), uuid: crypto.randomUUID(), timestamp: new Date().toISOString(), sessionId: sid }) + '\\n'); };
const out = (o) => { process.stdout.write(JSON.stringify(o) + '\\n'); if ((o.type === 'assistant' || o.type === 'user') && o.message) rec(o.type, o.message); };
const msg = (content) => out({ type: 'assistant', message: { id: 'msg_' + crypto.randomUUID(), role: 'assistant', content } });
const STEP = ${STEP_MS};
let inited = false; let buf = '';
process.stdin.on('data', (c) => {
  buf += c.toString('utf-8'); let nl;
  while ((nl = buf.indexOf('\\n')) !== -1) {
    const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
    if (!line) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (o.type !== 'user') continue;
    if (!inited) { inited = true; out({ type: 'system', subtype: 'init', session_id: sid, model: 'claude-opus-5', cwd: process.cwd(), permissionMode: 'auto', slash_commands: [] }); }
    const text = JSON.stringify(o.message ?? o);
    if (o.message) rec('user', o.message);
    if (text.includes('STREAM')) {
      // A turn that streams for a while: thinking, words, tool steps, then the reply.
      const steps = [
        () => msg([{ type: 'thinking', thinking: 'Önce sayfanın mevcut metnine bakmalıyım.', signature: 'x' }]),
        () => msg([{ type: 'text', text: 'Fiyat sayfasına bakıyorum.' }]),
        () => { const id = 'tu_' + crypto.randomUUID(); msg([{ type: 'tool_use', id, name: 'Read', input: { file_path: 'pricing.md' } }]); return id; },
        (id) => out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } }),
        () => { const id = 'tu_' + crypto.randomUUID(); msg([{ type: 'tool_use', id, name: 'Bash', input: { command: 'npm test' } }]); return id; },
        (id) => out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } }),
        () => msg([{ type: 'text', text: 'İki başlık önerisi hazır; testler yeşil.' }]),
        () => out({ type: 'result', subtype: 'success', is_error: false, result: 'ok', num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1 }, session_id: sid }),
      ];
      let i = 0; let last = null;
      const next = () => { if (i >= steps.length) return; last = steps[i++](last) ?? last; setTimeout(next, STEP); };
      next();
      continue;
    }
    msg([{ type: 'text', text: 'Tamam.' }]);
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
const OWNER_OLD = crypto.randomUUID();
const MAC_CHAT = crypto.randomUUID();
const MAC_CHILD = crypto.randomUUID();
const NOW = Date.now();
const MIN = 60_000;
const STATE = join(PROJ, '_dream_context', 'state');

function transcript(id, rows) {
  const dir = join(HOME, '.claude', 'projects', PROJ.replace(/[^a-zA-Z0-9]/g, '-'));
  mkdirSync(dir, { recursive: true });
  const lines = rows.map(([role, text, at]) => JSON.stringify({
    type: role, message: { role, content: [{ type: 'text', text }] }, cwd: PROJ, uuid: crypto.randomUUID(), timestamp: new Date(at).toISOString(), sessionId: id,
  }));
  writeFileSync(join(dir, `${id}.jsonl`), `${lines.join('\n')}\n`);
}

const tab = (sessionId, title, active) => ({ title, kind: 'chat', sessionId, pane: 0, active, window: 'main', size: 1, bypass: false, minimized: false });
function writeTabs(list) {
  writeFileSync(join(STATE, '.agent-sessions.json'), JSON.stringify({
    sessions: list, activePane: 0, chatPermissionMode: 'auto', windows: [{ id: 'main', name: 'Chat', activePane: 0 }], generation: Date.now(),
  }));
}
function writeSuper(children) {
  // Each child's stage card, as `super delegate` adds it (`ensureChatContainer`).
  const containers = Object.keys(children).map((id) => ({
    id: `chat-${crypto.createHash('sha1').update(id).digest('hex').slice(0, 12)}`, kind: 'chat', ref: id, shape: 'tall', place: 'float', title: children[id].brief,
  }));
  writeFileSync(join(STATE, '.super-agent.json'), JSON.stringify({
    v: 1, session: SUPER, enabled: true, containers, groups: [], view: { mode: 'float' },
    children, queue: [], notes: [], formerChildren: [],
  }));
}

function setupScratch() {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(HOME, '.local', 'bin'), PROJ]) mkdirSync(d, { recursive: true });
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, STANDIN);
  chmodSync(bin, 0o755);
  spawnSync('git', ['init', '-q'], { cwd: PROJ });
  cli(['init', '-y', '--name', 'proj', '--description', 'A scratch project for the Mac-to-phone live check'], PROJ);
  const r = cli(['vaults', 'add', 'proj', PROJ], PROJ);
  if (r.status !== 0) throw new Error(`vaults add: ${r.stderr || r.stdout}`);
  transcript(SUPER, [
    ['user', 'Bugün ne var?', NOW - 90 * MIN],
    ['assistant', 'Bugün iki iş var; ikisi de bitti.', NOW - 89 * MIN],
  ]);
  transcript(OWNER_OLD, [['user', 'Destek metni', NOW - 200 * MIN], ['assistant', 'Destek metni hazır.', NOW - 199 * MIN]]);
  mkdirSync(join(STATE, '.super'), { recursive: true });
  writeFileSync(join(STATE, '.super', 'read-marks.json'), JSON.stringify({ since: NOW - 120 * MIN, read: [], seenAt: NOW - MIN }));
  writeSuper({});
  writeTabs([tab(OWNER_OLD, 'Destek metni', true)]);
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
    env: { ...process.env, HOME, PATH, DREAMCONTEXT_DESKTOP: '1', DREAMCONTEXT_MAC_VERIFY_POWER_LOG: join(SCRATCH, 'power.log'), DREAMCONTEXT_MAC_VERIFY_FAKE_TUNNEL: '1' },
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
  console.log(`· build: ${CLI}`);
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
  if ((await mac(port, 'POST', 'setup', {})).status !== 200) throw new Error('mac setup');
  const started = await mac(port, 'POST', 'start', { vaults: ['proj'] });
  if (started.status !== 200 || !started.json.url) throw new Error(`mac start: ${JSON.stringify(started.json).slice(0, 200)}`);
  const qr = (await mac(port, 'POST', 'qr')).json.url;
  writeFileSync(STATE_FILE, JSON.stringify({ qr, port, go: GO, super: SUPER, macChat: MAC_CHAT, macChild: MAC_CHILD }, null, 2));
  console.log(`· scene ready: ${STATE_FILE}`);
  console.log(`· pairing link: ${qr}`);
  await until(() => existsSync(GO), 24 * 3600_000, 300);
  // The Mac: a new chat tab with a turn (its window opens the chat, then saves its tabs) …
  console.log(`· go: the Mac starts a chat and a Super child`);
  await open(`sessionId=${MAC_CHAT}`, 'STREAM: Fiyat sayfası metni');
  writeTabs([tab(OWNER_OLD, 'Destek metni', false), tab(MAC_CHAT, 'Fiyat sayfası metni', true)]);
  // … and the Super hands a child a job.
  writeSuper({ [MAC_CHILD]: { sessionId: MAC_CHILD, brief: 'Telefonda bildirim testi', startedAt: Date.now(), row: 'working' } });
  await open(`sessionId=${MAC_CHILD}`, 'STREAM: Telefonda bildirim testi');
  console.log(`· spawns: ${JSON.stringify(spawns())}`);
  await new Promise(() => {});
} catch (e) {
  console.error(String(e?.stack ?? e));
  stop();
}
