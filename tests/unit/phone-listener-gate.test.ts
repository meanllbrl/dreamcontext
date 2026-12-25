// Mac mode: the phone listener judges every request by the route policy although every peer is
// 127.0.0.1 (cloudflared dials it from the laptop itself) — the whole dashboard for the
// hands-free project, the laptop-only rows refused, one project per run — and the MAIN listener
// refuses anything that came through a Cloudflare edge, HTTP and WebSocket, the PTY's upgrade
// included.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import http from 'node:http';
import net from 'node:net';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildRouter, makeRequestHandler, mainLaptopGate, attachMainListenerBackstop,
  setMainServerForTests, startPhoneListener, stopPhoneListener,
} from '../../src/server/index.js';
import { attachAgentTerminal } from '../../src/server/routes/agent-terminal.js';
import { attachAgentChat } from '../../src/server/routes/agent-chat.js';
import { DEVICE_COOKIE, HandsfreeAuth, hashPassphrase, setMacHandsfreeAuthForTests } from '../../src/server/handsfree-auth.js';
import { setMacProbeNonce, setMacExposedVaults, setMacPublicOrigin } from '../../src/server/phone-origin.js';
import { MAC_PROBE_HEADER } from '../../src/lib/handsfree/mac/contract.js';
import { ROUTE_POLICY } from '../../src/lib/handsfree/mac/route-policy.js';
import { addVault } from '../../src/lib/vaults.js';
import { createAgent } from '../../src/lib/agents/store.js';
import { appendThreadEntry } from '../../src/lib/automations/threads.js';
import { claudeProjectDirName } from '../../src/lib/transcript-sessions.js';
import { recordAutomationSession } from '../../src/lib/automations/session-registry.js';
import { noteRunSession } from '../../src/lib/automations/run-session.js';
import { updateSuperState } from '../../src/lib/super/store.js';
import { registerLiveChat, unregisterLiveChat } from '../../src/server/routes/agent-chat-live.js';
import type { Router } from '../../src/server/router.js';
import * as cards from '../../src/lib/cards/records.js';
import * as runs from '../../src/server/runs/registry.js';
import { _resetPhoneRunsForTests } from '../../src/server/routes/run-terminal.js';

const ORIGIN = 'https://quiet-lake-1234.trycloudflare.com';
const saved: Record<string, string | undefined> = {};
let dir: string;
let main: http.Server;
let mainPort: number;
let phonePort: number;
let macAuth: HandsfreeAuth;
let cookie: string;
let router: Router;
const PROJECT = 'phone-proj';
const OTHER = 'other-proj';
const THIRD = 'third-proj';
/** Conversation ids: one of the chosen project, one of an unchosen project, one with no cwd. */
const MINE_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_ID = '22222222-2222-4222-8222-222222222222';
const NOCWD_ID = '33333333-3333-4333-8333-333333333333';
const TEAMMATE_ID = '44444444-4444-4444-8444-444444444444';
/** A finished, bound run, and a killed one known only from its note. */
const RUN_ID = '55555555-5555-4555-8555-555555555555';
const KILLED_ID = '66666666-6666-4666-8666-666666666666';
const RUN_TOKEN = 'FIXTURE-TOKEN-5f3a';
/** A builder from before run notes: no marker, no binding, only its first prompt says what it is. */
const OLD_ID = '77777777-7777-4777-8777-777777777777';
/** A task handed to a chat tab: a machine wrote its first prompt, a person sits at it. */
const TASK_ID = '88888888-8888-4888-8888-888888888888';
/** A Codex run in flight or killed: no note, no binding, only its rollout. */
const CODEX_ID = '99999999-9999-4999-8999-999999999999';
const RUN_AT = '2026-10-30T10:00:00.000Z';

interface Reply { status: number; headers: http.IncomingHttpHeaders; body: string }

function request(port: number, method: string, path: string, headers: Record<string, string> = {}, body?: string): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path, headers: { ...headers, ...(body ? { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(body)) } : {}) }, agent: false }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

/** A raw WebSocket handshake: the status code the server answered the upgrade with. */
function upgrade(port: number, path: string, headers: Record<string, string> = {}): Promise<number> {
  return new Promise((resolve, reject) => {
    const sock = net.connect(port, '127.0.0.1', () => {
      const lines = [
        `GET ${path} HTTP/1.1`, `Host: 127.0.0.1:${port}`, 'Upgrade: websocket', 'Connection: Upgrade',
        'Sec-WebSocket-Version: 13', 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
        ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`), '', '',
      ];
      sock.write(lines.join('\r\n'));
    });
    let buf = '';
    const timer = setTimeout(() => { sock.destroy(); resolve(0); }, 4000);
    sock.on('data', (d) => {
      buf += d.toString('latin1');
      const m = /^HTTP\/1\.1 (\d{3})/.exec(buf);
      if (m) { clearTimeout(timer); sock.destroy(); resolve(Number(m[1])); }
    });
    sock.on('error', (e) => { clearTimeout(timer); reject(e); });
    sock.on('close', () => { clearTimeout(timer); if (!/^HTTP/.test(buf)) resolve(0); });
  });
}

const context0 = (): string => join(dir, PROJECT, '_dream_context');

/** A concrete path for a registered pattern. */
function concrete(path: string): string {
  return path.replace(/\*[a-zA-Z_]+/g, 'a/b').replace(/:[a-zA-Z_]+/g, 'x');
}


beforeAll(async () => {
  for (const k of ['DREAMCONTEXT_DESKTOP', 'HOME']) saved[k] = process.env[k];
  process.env.DREAMCONTEXT_DESKTOP = '1';
  dir = mkdtempSync(join(tmpdir(), 'phone-gate-'));
  process.env.HOME = dir;
  writeFileSync(join(dir, 'index.html'), '<!doctype html><html><head><title>t</title></head><body>spa</body></html>');
  mkdirSync(join(dir, 'assets'), { recursive: true });
  writeFileSync(join(dir, 'assets', 'app.js'), 'console.log(1)');
  mkdirSync(join(dir, 'icons'), { recursive: true });
  for (const f of ['icon-192.png', 'icon-512.png', 'apple-touch-icon-180.png']) writeFileSync(join(dir, 'icons', f), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  writeFileSync(join(dir, 'manifest.webmanifest'), '{"name":"dreamcontext"}');
  // Three registered projects: the hands-free one, another the phone must never reach, and a
  // third that some tests choose as well.
  for (const name of [PROJECT, OTHER, THIRD]) {
    mkdirSync(join(dir, name, '_dream_context', 'state'), { recursive: true });
    mkdirSync(join(dir, name, '_dream_context', 'core'), { recursive: true });
    addVault(name, join(dir, name));
  }
  // Claude's transcripts (HOME is the scratch dir): the head real ones start with (no cwd), then
  // the launch dir. The unchosen project's carries markers no phone response may contain.
  const tdir = join(dir, '.claude', 'projects', '-scratch');
  mkdirSync(tdir, { recursive: true });
  const head = [{ type: 'queue-operation', operation: 'enqueue' }, { type: 'custom-title', customTitle: 't' }];
  const turn = (cwd: string | null, text: string, id: string) => [
    { type: 'user', ...(cwd ? { cwd } : {}), sessionId: id, uuid: `${id}-u`, message: { role: 'user', content: text } },
    { type: 'assistant', ...(cwd ? { cwd } : {}), sessionId: id, uuid: `${id}-a`, message: { role: 'assistant', model: 'claude-opus-4-1', content: [{ type: 'text', text }], usage: { input_tokens: 987654, output_tokens: 13, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } } },
  ];
  const jsonl = (rows: unknown[]) => rows.map((r) => JSON.stringify(r)).join('\n') + '\n';
  // Each in its project's own folder, as Claude files them; the cwd-less one in an unrelated one.
  const folder = (root: string) => { const f = join(dir, '.claude', 'projects', claudeProjectDirName(root)); mkdirSync(f, { recursive: true }); return f; };
  // The owner's chat launched two headless builders: the teammate routes authorize them from this.
  writeFileSync(join(folder(join(dir, PROJECT)), `${MINE_ID}.jsonl`), jsonl([...head, ...turn(join(dir, PROJECT), `MINE-MARKER claude -p --session-id ${KILLED_ID} and --session-id ${OLD_ID}`, MINE_ID)]));
  writeFileSync(join(folder(join(dir, OTHER)), `${OTHER_ID}.jsonl`), jsonl([...head, ...turn(join(dir, OTHER), 'OTHER-SECRET-MARKER', OTHER_ID)]));
  writeFileSync(join(tdir, `${NOCWD_ID}.jsonl`), jsonl([...head, ...turn(null, 'NOCWD-SECRET-MARKER', NOCWD_ID)]));
  // A run: its composed prompt, a Bash command and its output carry a token, and so does a sub-agent.
  const runRows = (id: string) => [
    { type: 'user', cwd: join(dir, PROJECT), sessionId: id, uuid: `${id}-u`, message: { role: 'user', content: `composed prompt ${RUN_TOKEN}` } },
    { type: 'assistant', cwd: join(dir, PROJECT), sessionId: id, uuid: `${id}-a`, message: { role: 'assistant', content: [
      { type: 'text', text: 'RUN-WORDS Acme is healthy.' },
      { type: 'tool_use', id: 'toolu_run', name: 'Bash', input: { command: `curl -H "Authorization: ${RUN_TOKEN}" https://acme.example` } },
    ] } },
    { type: 'user', cwd: join(dir, PROJECT), sessionId: id, uuid: `${id}-r`, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_run', content: `out ${RUN_TOKEN}` }] } },
  ];
  const runFolder = folder(join(dir, PROJECT));
  writeFileSync(join(runFolder, `${RUN_ID}.jsonl`), jsonl([...head, ...runRows(RUN_ID)]));
  writeFileSync(join(runFolder, `${KILLED_ID}.jsonl`), jsonl([...head, ...runRows(KILLED_ID)]));
  writeFileSync(join(runFolder, `${OLD_ID}.jsonl`), jsonl([
    { type: 'user', cwd: join(dir, PROJECT), sessionId: OLD_ID, uuid: `${OLD_ID}-u`, message: { role: 'user', content: `You are the goal-planner. Use ${RUN_TOKEN}` } },
    { type: 'assistant', cwd: join(dir, PROJECT), sessionId: OLD_ID, uuid: `${OLD_ID}-a`, message: { role: 'assistant', content: [{ type: 'text', text: 'OLD-WORDS planned.' }, { type: 'tool_use', id: 'toolu_old', name: 'Bash', input: { command: `curl ${RUN_TOKEN}` } }] } },
  ]));
  writeFileSync(join(runFolder, `${TASK_ID}.jsonl`), jsonl([
    { type: 'user', cwd: join(dir, PROJECT), sessionId: TASK_ID, uuid: `${TASK_ID}-u`, message: { role: 'user', content: 'Work on this dreamcontext task and drive it to completion: fix the login.' } },
    { type: 'assistant', cwd: join(dir, PROJECT), sessionId: TASK_ID, uuid: `${TASK_ID}-a`, message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_task', name: 'Bash', input: { command: 'TASK-COMMAND-MARKER' } }] } },
  ]));
  const rollouts = join(dir, '.codex', 'sessions', '2026', '10', '30');
  mkdirSync(rollouts, { recursive: true });
  writeFileSync(join(rollouts, `rollout-2026-10-30T10-00-00-${CODEX_ID}.jsonl`), jsonl([
    { type: 'session_meta', payload: { id: CODEX_ID, cwd: join(dir, PROJECT) } },
    { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: `You are scheduled dreamcontext automation. ${RUN_TOKEN}` }] } },
    { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'CODEX-WORDS done.' }] } },
    { type: 'response_item', payload: { type: 'function_call', name: 'shell', call_id: 'c1', arguments: JSON.stringify({ command: `curl ${RUN_TOKEN}` }) } },
  ]));
  mkdirSync(join(runFolder, RUN_ID, 'subagents'), { recursive: true });
  writeFileSync(join(runFolder, RUN_ID, 'subagents', 'agent-abc123.jsonl'), jsonl(runRows(RUN_ID).map((r) => ({ ...r, isSidechain: true }))));
  const context = join(dir, PROJECT, '_dream_context');
  createAgent(context, { slug: 'run-watcher', title: 'Run watcher', prompt: 'run-watcher minds the fictional Acme line.', learning: false }, { approve: { now: new Date(RUN_AT), home: dir } });
  recordAutomationSession('run-watcher', RUN_ID, dir, Date.now(), undefined, RUN_AT);
  noteRunSession(context, 'run-watcher', '2026-10-30T11:00:00.000Z', KILLED_ID, Date.now(), dir);
  mkdirSync(join(context, 'automations', 'cache'), { recursive: true });
  writeFileSync(join(context, 'automations', 'cache', 'run-watcher.json'), JSON.stringify({ slug: 'run-watcher', outputPath: join(context, 'automations', 'output', 'r.md'), lastRunAt: RUN_AT, history: [{ firedAt: RUN_AT, startedAt: RUN_AT, status: 'ok', sessionId: RUN_ID, costUsd: 0, numTurns: 1, permissionDenials: 0, outputPath: join(context, 'automations', 'output', 'r.md'), error: null }] }));
  writeFileSync(join(dir, PROJECT, '_dream_context', 'state', 'phone-task.md'), '---\nid: task_x\nname: Phone task\nstatus: todo\npriority: medium\n---\n\n## Why\n\nA task.\n');
  macAuth = new HandsfreeAuth({ dir: join(dir, 'mac') });
  for (const d of ['mac']) { try { (await import('node:fs')).mkdirSync(join(dir, d), { recursive: true }); } catch { /* exists */ } }
  macAuth.store.setPassphrase(await hashPassphrase('alpha bravo charlie delta echo foxtrot'));
  cookie = `${DEVICE_COOKIE}=${macAuth.store.createDevice('iPhone · Safari')}`;
  setMacHandsfreeAuthForTests(macAuth);

  router = buildRouter();
  // A route nobody classified: the gate must refuse it (fail closed).
  router.get('/api/zz-unclassified', async (_req, res) => { res.writeHead(200); res.end('leaked'); });
  main = http.createServer(makeRequestHandler({ gate: (req, res) => mainLaptopGate(req, res, null), router, dashboardDir: dir, contextRoot: null }));
  attachMainListenerBackstop(main);
  attachAgentTerminal(main);
  attachAgentChat(main, { networkToken: null });
  await new Promise<void>((r) => main.listen(0, '127.0.0.1', () => r()));
  mainPort = (main.address() as net.AddressInfo).port;
  setMainServerForTests({ server: main, router, dashboardDir: dir, contextRoot: null });
  phonePort = (await startPhoneListener()).port;
});

afterAll(async () => {
  await stopPhoneListener();
  await new Promise<void>((r) => main.close(() => r()));
  setMainServerForTests(null);
  setMacHandsfreeAuthForTests(null);
  setMacPublicOrigin(null);
  setMacProbeNonce(null);
  setMacExposedVaults([]);
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
  setMacPublicOrigin(ORIGIN);
  setMacProbeNonce('probe-nonce-1');
  setMacExposedVaults([PROJECT]);
});


/** live-chats' `members` (plan-r10 2.4): absent when no project has a member, else one entry per
 *  project, each member with exactly the owner-facing fields of `SuperMemberSummary`. */
function expectMemberRows(members: unknown): void {
  if (members === undefined) return;
  expect(Array.isArray(members)).toBe(true);
  for (const row of members as Array<{ vault: unknown; members: Array<Record<string, unknown>> }>) {
    expect(typeof row.vault).toBe('string');
    expect(row.members.length).toBeGreaterThan(0);
    for (const m of row.members) {
      // Its routine ran and nobody ever talked to it: the row says that run (2026-12-23).
      const { lastRun, ...facts } = m;
      if (m.slug === 'run-watcher') expect(lastRun).toEqual({ at: Date.parse(RUN_AT), ok: true });
      if (m.slug === 'lookout') expect(lastRun).toBeUndefined();
      expect(Object.keys(facts).sort()).toEqual(['approval', 'asking', 'enabled', 'global', 'lastAt', 'ownerWorking', 'slug', 'superOnly', 'unread']);
    }
  }
}

describe('phone listener: the route policy over the FULL route table (AC4/AC5)', () => {
  const H = () => ({ cookie, origin: ORIGIN, accept: 'application/json' });

  it('every DENIED row is refused 403 phone_unavailable through the phone listener, signed in and with our Origin', async () => {
    const routes = router.list().filter((r) => ROUTE_POLICY[`${r.method} ${r.path}`]?.allow === false);
    expect(routes.length).toBeGreaterThan(100);
    const leaked: string[] = [];
    for (const r of routes) {
      const res = await request(phonePort, r.method, concrete(r.path), H(), r.method !== 'GET' ? '{}' : undefined);
      if (res.status !== 403 || JSON.parse(res.body || '{}').error !== 'phone_unavailable') leaked.push(`${r.method} ${r.path} → ${res.status} ${res.body.slice(0, 60)}`);
    }
    expect(leaked).toEqual([]);
  }, 120_000);

  it('every ALLOWED GET row passes the gate (never phone_unavailable)', async () => {
    const routes = router.list().filter((r) => r.method === 'GET' && ROUTE_POLICY[`${r.method} ${r.path}`]?.allow === true);
    expect(routes.length).toBeGreaterThan(80);
    const refused: string[] = [];
    for (const r of routes) {
      const res = await request(phonePort, 'GET', concrete(r.path), H());
      if (res.status === 403 && /phone_unavailable/.test(res.body)) refused.push(`${r.method} ${r.path}`);
    }
    expect(refused).toEqual([]);
  }, 120_000);

  it('an unclassified route is refused (fail closed), and so is an /api path no route matches', async () => {
    const a = await request(phonePort, 'GET', '/api/zz-unclassified', H());
    expect(a.status).toBe(403);
    expect(a.body).not.toContain('leaked');
    expect((await request(phonePort, 'GET', '/api/no-such-route', H())).status).toBe(403);
    // The laptop still reaches it: the policy is the phone's only.
    expect((await request(mainPort, 'GET', '/api/zz-unclassified', { 'x-dreamcontext-vault': PROJECT })).status).toBe(200);
  });

  it('the dashboard loads: the SPA, an asset, and every page area answers 2xx; a task write lands', async () => {
    expect((await request(phonePort, 'GET', '/?vault=' + PROJECT, { cookie, accept: 'text/html' })).status).toBe(200);
    expect((await request(phonePort, 'GET', '/assets/app.js', { cookie })).status).toBe(200);
    for (const p of ['/api/lab', '/api/whiteboards', '/api/tasks', '/api/knowledge', '/api/roadmap', '/api/objectives', '/api/automations', '/api/sleep', '/api/core', '/api/council', '/api/theses', '/api/taxonomy', '/api/releases']) {
      const r = await request(phonePort, 'GET', p, H());
      expect(r.status, `${p} ${r.body.slice(0, 80)}`).toBeLessThan(300);
    }
    const w = await request(phonePort, 'PATCH', '/api/tasks/phone-task', H(), JSON.stringify({ status: 'in_progress' }));
    expect(w.status, w.body).toBeLessThan(300);
  });

  it('one sample of every deny category is refused', async () => {
    for (const [m, p] of [
      ['POST', '/api/window/focus'], ['GET', '/api/assistant/status'], ['POST', '/api/agent/open-terminal'],
      ['POST', '/api/launcher/register'], ['GET', '/api/telegram'], ['POST', '/api/handsfree/mac/stop'],
      ['POST', '/api/admin/shutdown'], ['POST', '/api/agent/voice/tts'], ['POST', '/api/notify'], ['POST', '/api/agent/grant'],
      ['POST', '/api/brain/auth/device/start'], ['GET', '/api/launcher/status'], ['POST', '/api/agent/install'],
    ] as const) {
      const r = await request(phonePort, m, p, H(), m !== 'GET' ? '{}' : undefined);
      expect(r.status, `${m} ${p}`).toBe(403);
      expect(JSON.parse(r.body).error, `${m} ${p}`).toBe('phone_unavailable');
    }
  });

  it('an agent\'s history reads through the phone listener: a silent run has its body', async () => {
    const context = join(dir, PROJECT, '_dream_context');
    const at = '2026-10-30T09:00:00.000Z';
    createAgent(context, { slug: 'lookout', title: 'Lookout', prompt: 'lookout watches the fictional Acme line.', learning: false }, { approve: { now: new Date(at), home: dir } });
    appendThreadEntry(context, 'lookout', { runId: at, kind: 'system', event: 'started', text: 'Run started.', via: 'runner' });
    appendThreadEntry(context, 'lookout', { runId: at, kind: 'system', event: 'ok', text: 'Finished in 1s.', via: 'runner', result: 'Acme is healthy.' });
    const r = await request(phonePort, 'GET', '/api/agents/lookout/history', H());
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body).sessions[0]).toMatchObject({ status: 'ok', rows: [{ origin: 'answer', text: 'Acme is healthy.' }] });
  });

  it('K4: a run reads as words and tool names on the phone, by main, sub-agent and /session; the Mac keeps it all', async () => {
    const paths = [
      `/api/agent/chat-history?claudeId=${RUN_ID}`,
      `/api/agent/chat-history?claudeId=${KILLED_ID}`,
      `/api/agent/chat-history?claudeId=${RUN_ID}&subagent=abc123`,
      `/api/agent/chat-history?claudeId=${RUN_ID.toUpperCase()}`,
      `/api/agent/teammate-history?claudeId=${MINE_ID}&session=${KILLED_ID}&launched=1`,
      `/api/agent/teammate-history?claudeId=${MINE_ID}&session=%20${KILLED_ID}&launched=1`,
      `/api/agent/teammate-history?claudeId=${MINE_ID}&session=${KILLED_ID.toUpperCase()}&launched=1`,
      '/api/automations/run-watcher/session?run=1',
    ];
    for (const p of paths) {
      const r = await request(phonePort, 'GET', p, H());
      expect(r.status, p).toBe(200);
      expect(r.body, p).toContain('RUN-WORDS');
      expect(r.body, p).not.toContain(RUN_TOKEN);
      expect(r.body, p).not.toContain('curl -H');
    }
    const main = JSON.parse((await request(phonePort, 'GET', `/api/agent/chat-history?claudeId=${RUN_ID}`, H())).body).items;
    expect(main).toEqual([{ kind: 'text', text: 'RUN-WORDS Acme is healthy.' }, { kind: 'tool', toolUseId: 'toolu_run', name: 'Bash', status: 'done' }]);
    const session = JSON.parse((await request(phonePort, 'GET', '/api/automations/run-watcher/session?run=1', H())).body).session;
    expect(session.sessionId).toBe(RUN_ID);
    expect(session.transcriptPath).toBeNull();
    expect(session.outputPath).toBeNull();
    const shown = JSON.parse((await request(phonePort, 'GET', '/api/automations/run-watcher', H())).body);
    expect(shown.cache.history[0].outputPath).toBeNull();
    expect(shown.cache.history[0].sessionId).toBe(RUN_ID);
    const listRoute = await request(phonePort, 'GET', '/api/automations', H());
    expect(listRoute.status).toBe(200);
    expect(listRoute.body).toContain('run-watcher');
    expect(listRoute.body).not.toContain(join('automations', 'output'));

    // The session list tells a phone nothing of a run: no row, no count, however it searches.
    const listed = JSON.parse((await request(phonePort, 'GET', '/api/agent/chat-sessions?agentRuns=1', H())).body);
    expect(listed.sessions.map((s: { id: string }) => s.id)).toContain(MINE_ID);
    for (const id of [RUN_ID, KILLED_ID, OLD_ID]) expect(listed.sessions.map((s: { id: string }) => s.id)).not.toContain(id);
    for (const q of ['composed', RUN_TOKEN, 'curl']) {
      const found = JSON.parse((await request(phonePort, 'GET', `/api/agent/chat-sessions?q=${q}`, H())).body);
      expect(found, q).toMatchObject({ total: 0, agentRuns: 0, sessions: [] });
    }

    // A run the Super adopted stays a run: `super=` shows no more of it.
    await updateSuperState(context0(), (s) => { s.formerChildren = [RUN_ID, OLD_ID]; });
    for (const q of ['super=only', 'super=group&q=composed', `super=only&q=${RUN_TOKEN}`]) {
      const r = await request(phonePort, 'GET', `/api/agent/chat-sessions?${q}`, H());
      expect(r.status, q).toBe(200);
      expect(r.body, q).not.toContain(RUN_ID);
      expect(r.body, q).not.toContain(OLD_ID);
      expect(r.body, q).not.toContain('composed prompt');
    }
    await updateSuperState(context0(), (s) => { s.formerChildren = []; });

    // A Codex run with no binding yet, or ever: not listed, words only, by every id spelling.
    for (const p of [`/api/agent/chat-history?claudeId=${CODEX_ID}&tool=codex`, `/api/agent/chat-history?claudeId=${CODEX_ID}`, `/api/agent/chat-history?claudeId=${CODEX_ID.toUpperCase()}&tool=codex`]) {
      const r = await request(phonePort, 'GET', p, H());
      expect(r.status, p).toBe(200);
      expect(r.body, p).toContain('CODEX-WORDS');
      expect(r.body, p).not.toContain(RUN_TOKEN);
    }
    expect((await request(mainPort, 'GET', `/api/agent/chat-history?claudeId=${CODEX_ID}&tool=codex`, { 'x-dreamcontext-vault': PROJECT })).body).toContain(RUN_TOKEN);
    expect(JSON.parse((await request(phonePort, 'GET', '/api/agent/chat-sessions?agentRuns=1', H())).body).sessions.map((s: { id: string }) => s.id)).not.toContain(CODEX_ID);
    expect(JSON.parse((await request(mainPort, 'GET', '/api/agent/chat-sessions?agentRuns=1', { 'x-dreamcontext-vault': PROJECT })).body).sessions.map((s: { id: string }) => s.id)).toContain(CODEX_ID);
    expect(JSON.parse((await request(phonePort, 'GET', '/api/agent/chat-sessions?q=scheduled', H())).body)).toMatchObject({ total: 0, sessions: [] });

    // A phone never opens or adopts a run: no child's frames reach it, by any id it can name.
    for (const q of [`resume=${RUN_ID}`, `resume=${RUN_ID}&reattach=1`, `resume=${KILLED_ID}&reattach=passive`, `resume=${OLD_ID}`, `resume=${CODEX_ID}&tool=codex`, `sessionId=${CODEX_ID}`, `resume=${RUN_ID.toUpperCase()}`]) {
      expect(await upgrade(phonePort, `/api/agent/chat?vault=${PROJECT}&${q}`, { cookie, origin: ORIGIN }), q).toBe(403);
    }

    // A run a tab holds on the Mac is no chat of the phone's; the owner's own stays listed.
    const held = [RUN_ID, MINE_ID].map((conversationId) => ({ conversationId, projectRoot: join(dir, PROJECT), busy: true }) as never);
    held.forEach(registerLiveChat);
    try {
      const chats = JSON.parse((await request(phonePort, 'GET', '/api/agent/live-chats', H())).body).chats.map((c: { conversationId: string }) => c.conversationId);
      expect(chats).toContain(MINE_ID);
      expect(chats).not.toContain(RUN_ID);
    } finally { held.forEach(unregisterLiveChat); }

    // A run the Super adopted stays out of a phone's reach: no watch, no job row. A child it
    // delegated is its own, however its brief opens: that one a phone still watches.
    let watched = 0;
    const watchable = (conversationId: string) => ({ conversationId, projectRoot: join(dir, PROJECT), busy: true, watch: () => false, watchRoom: () => { watched++; return true; } }) as never;
    const children = [watchable(RUN_ID), watchable(OLD_ID)];
    await updateSuperState(context0(), (st) => {
      st.enabled = true;
      st.session = 'abababab-0000-4000-8000-00000000000a';
      st.children = {
        [RUN_ID]: { sessionId: RUN_ID, brief: 'BRIEF-OF-A-RUN', adopted: true, startedAt: 1 },
        [OLD_ID]: { sessionId: OLD_ID, brief: 'a delegated job', adopted: false, startedAt: 1 },
      } as never;
    });
    children.forEach(registerLiveChat);
    try {
      expect(await upgrade(phonePort, `/api/agent/chat?vault=${PROJECT}&resume=${RUN_ID}`, { cookie, origin: ORIGIN })).toBe(403);
      expect(watched).toBe(0);
      const rows = (await request(phonePort, 'GET', '/api/agent/live-chats', H())).body;
      expect(rows).not.toContain(RUN_ID);
      expect(rows).not.toContain('BRIEF-OF-A-RUN');
      await upgrade(phonePort, `/api/agent/chat?vault=${PROJECT}&resume=${OLD_ID}`, { cookie, origin: ORIGIN });
      expect(watched).toBe(1);
    } finally {
      children.forEach(unregisterLiveChat);
      await updateSuperState(context0(), (st) => { st.enabled = false; st.session = null; st.children = {}; });
    }

    // A delegated task is a person's chat: listed, and read whole on the phone.
    expect(listed.sessions.map((s: { id: string }) => s.id)).toContain(TASK_ID);
    expect((await request(phonePort, 'GET', `/api/agent/chat-history?claudeId=${TASK_ID}`, H())).body).toContain('TASK-COMMAND-MARKER');
    expect((await request(phonePort, 'GET', `/api/agent/teammates?claudeId=${TASK_ID}`, H())).status).toBe(200);
    expect((await request(phonePort, 'GET', `/api/agent/bg-output?claudeId=${TASK_ID}&taskId=abc`, H())).status).toBe(200);

    // A run's nested session: gone from a pane's list, words only by id.
    const steps = await request(phonePort, 'GET', `/api/agent/teammates?claudeId=${MINE_ID}&launched=${KILLED_ID}`, H());
    expect(steps.status).toBe(200);
    expect(JSON.parse(steps.body).teammates).toEqual([]);
    expect(JSON.parse((await request(phonePort, 'GET', `/api/agent/teammates?claudeId=${RUN_ID}&launched=${KILLED_ID}`, H())).body).teammates).toEqual([]);
    // One from before run notes: its first prompt speaks for it, on the list and by id.
    const old = JSON.parse((await request(phonePort, 'GET', `/api/agent/teammates?claudeId=${MINE_ID}&launched=${OLD_ID}`, H())).body).teammates;
    expect(JSON.stringify(old)).not.toContain(RUN_TOKEN);
    expect(old[0].steps[0]).toEqual({ toolUseId: 'toolu_old', name: 'Bash', status: expect.any(String) });
    for (const p of [`/api/agent/chat-history?claudeId=${OLD_ID}`, `/api/agent/teammate-history?claudeId=${MINE_ID}&session=${OLD_ID}&launched=1`]) {
      const r = await request(phonePort, 'GET', p, H());
      expect(r.body, p).toContain('OLD-WORDS');
      expect(r.body, p).not.toContain(RUN_TOKEN);
    }
    expect((await request(phonePort, 'GET', `/api/agent/bg-output?claudeId=${RUN_ID}&taskId=abc`, H())).status).toBe(403);
    // An ordinary chat on the phone keeps everything, and the laptop reads the run whole.
    expect((await request(phonePort, 'GET', `/api/agent/chat-history?claudeId=${MINE_ID}`, H())).body).toContain('MINE-MARKER');
    const mac = await request(mainPort, 'GET', `/api/agent/chat-history?claudeId=${RUN_ID}`, { 'x-dreamcontext-vault': PROJECT });
    expect(mac.body).toContain(RUN_TOKEN);
    const macSession = await request(mainPort, 'GET', '/api/automations/run-watcher/session?run=1', { 'x-dreamcontext-vault': PROJECT });
    expect(JSON.parse(macSession.body).session.transcriptPath).toContain(RUN_ID);
  });

  it('a planted cache id opens no transcript on /session', async () => {
    const context = join(dir, PROJECT, '_dream_context');
    createAgent(context, { slug: 'planted', title: 'Planted', prompt: 'planted reads the fictional Acme line.', learning: false }, { approve: { now: new Date(RUN_AT), home: dir } });
    writeFileSync(join(context, 'automations', 'cache', 'planted.json'), JSON.stringify({ slug: 'planted', history: [{ firedAt: RUN_AT, startedAt: RUN_AT, status: 'ok', sessionId: MINE_ID }] }));
    const r = JSON.parse((await request(mainPort, 'GET', '/api/automations/planted/session?run=1', { 'x-dreamcontext-vault': PROJECT })).body).session;
    expect(r.sessionId).toBeNull();
    expect(r.items).toEqual([]);
  });

  it('a write with a foreign Origin is refused; without a cookie only the public routes answer', async () => {
    const w = await request(phonePort, 'PATCH', '/api/tasks/phone-task', { cookie, origin: 'https://evil.example', 'x-dreamcontext-vault': PROJECT }, JSON.stringify({ status: 'done' }));
    expect(w.status).toBe(403);
    expect((await request(phonePort, 'GET', '/api/tasks', { origin: ORIGIN, 'x-dreamcontext-vault': PROJECT })).status).toBe(401);
    expect((await request(phonePort, 'GET', '/api/health')).status).toBe(200);
  });

  it('D9: an /api request another site made is 403 even as a GET; every phone response carries nosniff', async () => {
    expect((await request(phonePort, 'GET', '/api/tasks', { cookie, 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    expect((await request(phonePort, 'GET', '/api/tasks', { cookie, 'sec-fetch-site': 'same-site' })).status).toBe(403);
    expect((await request(phonePort, 'GET', '/api/tasks', { cookie, 'sec-fetch-site': 'same-origin' })).status).toBe(200);
    for (const [m, p, h] of [['GET', '/login', {}], ['GET', '/api/tasks', { cookie }], ['GET', '/api/health', {}], ['GET', '/handsfree-sw.js', {}], ['GET', '/api/window/x', { cookie }], ['GET', '/icons/icon-192.png', {}]] as const) {
      const r = await request(phonePort, m, p, h as Record<string, string>);
      expect(r.headers['x-content-type-options'], `${m} ${p}`).toBe('nosniff');
    }
  });

  it('AC10: the worker, its offline page, the manifest and every icon load WITHOUT a cookie', async () => {
    for (const p of ['/handsfree-sw.js', '/handsfree-offline.html', '/manifest.webmanifest', '/icons/icon-192.png', '/icons/icon-512.png', '/icons/apple-touch-icon-180.png']) {
      const r = await request(phonePort, 'GET', p);
      expect(r.status, p).toBe(200);
    }
    // …and nothing else without a session.
    expect((await request(phonePort, 'GET', '/assets/app.js')).status).toBe(401);
  });
});

describe('one project per hands-free run (AC16)', () => {
  const H = () => ({ cookie, origin: ORIGIN, accept: 'application/json' });

  it('/api/vaults lists only the hands-free project, by name', async () => {
    const v = JSON.parse((await request(phonePort, 'GET', '/api/vaults', H())).body);
    expect(v.vaults).toEqual([{ name: PROJECT, exists: true }]);
    expect(v.current).toBe(PROJECT);
    // The laptop still lists both.
    const desk = JSON.parse((await request(mainPort, 'GET', '/api/vaults')).body);
    expect(desk.vaults.map((x: { name: string }) => x.name).sort()).toEqual([OTHER, PROJECT, THIRD].sort());
  });

  it('a request naming another project is refused: the header, ?vault= on a GET and on a write', async () => {
    expect((await request(phonePort, 'GET', '/api/tasks', { ...H(), 'x-dreamcontext-vault': OTHER })).status).toBe(403);
    expect((await request(phonePort, 'GET', `/api/tasks?vault=${OTHER}`, H())).status).toBe(403);
    expect((await request(phonePort, 'POST', `/api/tasks?vault=${OTHER}`, H(), '{}')).status).toBe(403);
    expect((await request(phonePort, 'GET', '/api/tasks', { ...H(), 'x-dreamcontext-vault': PROJECT })).status).toBe(200);
    // A request naming no vault runs on the hands-free project, never the server's pinned root.
    const t = JSON.parse((await request(phonePort, 'GET', '/api/tasks', H())).body);
    expect(JSON.stringify(t)).toContain('phone-task');
  });

  it('the prompt hand-off refuses another project in its body', async () => {
    const r = await request(phonePort, 'POST', '/api/agent/prompt', H(), JSON.stringify({ vault: OTHER, prompt: 'hi' }));
    expect(r.status).toBe(403);
    expect((await request(phonePort, 'POST', '/api/agent/prompt', H(), JSON.stringify({ vault: PROJECT, prompt: 'hi' }))).status).toBe(200);
  });

  it('the chat socket for another project is refused; with no project set every API request is', async () => {
    expect(await upgrade(phonePort, `/api/agent/chat?vault=${OTHER}`, { cookie, origin: ORIGIN })).toBe(403);
    setMacExposedVaults([]);
    expect((await request(phonePort, 'GET', '/api/tasks', H())).status).toBe(403);
    expect(await upgrade(phonePort, `/api/agent/chat?vault=${PROJECT}`, { cookie, origin: ORIGIN })).toBe(403);
  });
});

describe('the projects chosen at start (AC16)', () => {
  const H = (vault?: string) => ({ cookie, origin: ORIGIN, accept: 'application/json', ...(vault ? { 'x-dreamcontext-vault': vault } : {}) });

  it('several chosen: both are listed, the others are not; a vault-scoped request naming none is 400 phone_vault_required', async () => {
    setMacExposedVaults([PROJECT, THIRD]);
    const v = JSON.parse((await request(phonePort, 'GET', '/api/vaults', H())).body);
    expect(v.vaults.map((x: { name: string }) => x.name).sort()).toEqual([PROJECT, THIRD].sort());
    expect(v.current).toBeNull();
    const none = await request(phonePort, 'GET', '/api/tasks', H());
    expect(none.status).toBe(400);
    expect(JSON.parse(none.body).error).toBe('phone_vault_required');
    expect((await request(phonePort, 'GET', '/api/tasks', H(THIRD))).status).toBe(200);
    expect((await request(phonePort, 'GET', '/api/tasks', H(OTHER))).status).toBe(403);
    expect((await request(phonePort, 'GET', `/api/tasks?vault=${THIRD}`, H(PROJECT))).status).toBe(400);
    // A vault-agnostic route needs no project.
    expect((await request(phonePort, 'GET', '/api/agent/capabilities', H())).status).toBe(200);
    expect(await upgrade(phonePort, `/api/agent/chat?vault=${OTHER}`, { cookie, origin: ORIGIN })).toBe(403);
  });

  it('the phone lands on a chosen project; live-chats carries the running and draining lists', async () => {
    setMacExposedVaults([THIRD, PROJECT]);
    const r = await request(phonePort, 'GET', '/', { cookie, accept: 'text/html' });
    expect(r.status).toBe(302);
    expect(r.headers.location).toBe(`/?vault=${THIRD}`);
    const live = JSON.parse((await request(phonePort, 'GET', '/api/agent/live-chats', H(PROJECT))).body);
    // plan-r10 2.4: one entry per project with members, each member's owner-facing state; the rest unchanged.
    const { members, ...rest } = live;
    expect(rest).toEqual({ chats: [], draining: [], tails: {} });
    expectMemberRows(members);
  });

  it('live-chats carries the last line and time of the open tabs the Mac does not run', async () => {
    const roster = join(context0(), 'state', '.agent-sessions.phone.json');
    const folder = join(dir, '.claude', 'projects', claudeProjectDirName(join(dir, PROJECT)));
    const [TAB, NEVER, PINNED, AGY] = ['aaaaaaaa', 'bbbbbbbb', 'dddddddd', 'eeeeeeee'].map((x) => `${x}-1111-4111-8111-111111111111`);
    const map = join(context0(), 'state', '.agent-session-map', `${PINNED}.json`);
    const thread = join(dir, '.dreamcontext', 't3', 'threads', `${AGY}.jsonl`);
    const said = (text: string, timestamp: string) => `${JSON.stringify({ type: 'assistant', timestamp, cwd: join(dir, PROJECT), sessionId: TAB, message: { role: 'assistant', content: [{ type: 'text', text }] } })}\n`;
    const tails = async () => JSON.parse((await request(phonePort, 'GET', '/api/agent/live-chats', H(PROJECT))).body).tails;
    try {
      writeFileSync(join(folder, `${TAB}.jsonl`), JSON.stringify({ type: 'user', cwd: join(dir, PROJECT), sessionId: TAB, message: { role: 'user', content: 'Adding a lesson fails' } }) + '\n' + said('Looking.\n\nAdding a lesson works again.', '2026-12-23T07:11:00.000Z'));
      writeFileSync(roster, JSON.stringify({ sessions: [
        { title: 'Lesson bug', kind: 'chat', sessionId: TAB }, { title: 'New', kind: 'chat', sessionId: NEVER },
        { title: 'run', kind: 'chat', sessionId: RUN_ID }, { title: 'pinned', kind: 'chat', sessionId: PINNED },
        { title: 'theirs', kind: 'chat', sessionId: OTHER_ID }, { title: 'agy', kind: 'chat', sessionId: AGY }, { title: 'sh', kind: 'shell', sessionId: 'cccccccc-1111-4111-8111-111111111111' },
      ] }));
      // A tab whose pin now runs a run, and an Antigravity thread of this project.
      mkdirSync(join(map, '..'), { recursive: true });
      writeFileSync(map, JSON.stringify({ current: RUN_ID }));
      mkdirSync(join(thread, '..'), { recursive: true });
      writeFileSync(thread, [{ cwd: join(dir, PROJECT), account: 'primary' }, { role: 'user', text: 'hi', at: 1 }, { role: 'assistant', text: 'Agy says hi.', at: 1766480000000 }].map((x) => JSON.stringify(x)).join('\n'));
      const first = await tails();
      expect(first[AGY]).toEqual({ lastLine: 'Agy says hi.', updatedAt: 1766480000000, vault: PROJECT, title: 'agy' });
      expect(first[TAB]).toEqual({ lastLine: 'Adding a lesson works again.', updatedAt: Date.parse('2026-12-23T07:11:00.000Z'), vault: PROJECT, title: 'Lesson bug' });
      expect(first[NEVER]).toMatchObject({ lastLine: null, updatedAt: null });
      expect(JSON.stringify(first)).not.toContain('RUN-WORDS');
      // Never a run (also behind a pin), never another project's chat, though the phone names it.
      expect(JSON.stringify(first)).not.toContain('OTHER-SECRET');
      expect(Object.keys(first).sort()).toEqual([TAB, NEVER, AGY].sort());
      // It went on and stopped again: the new words, not the first ones read.
      writeFileSync(join(folder, `${TAB}.jsonl`), said('Live now.', '2026-12-23T08:00:00.000Z'), { flag: 'a' });
      expect((await tails())[TAB]).toMatchObject({ lastLine: 'Live now.', updatedAt: Date.parse('2026-12-23T08:00:00.000Z') });
    } finally { rmSync(roster, { force: true }); rmSync(join(folder, `${TAB}.jsonl`), { force: true }); rmSync(map, { force: true }); rmSync(thread, { force: true }); }
  });

  it('a tab moved from Claude to Codex says its Codex reply, not the older Claude one', async () => {
    const [PIN, THREAD] = ['abcdabcd', 'cdefcdef'].map((x) => `${x}-1111-4111-8111-111111111111`);
    const cwd = join(dir, PROJECT);
    const roster = join(context0(), 'state', '.agent-sessions.phone.json');
    const old = join(dir, '.claude', 'projects', claudeProjectDirName(cwd), `${PIN}.jsonl`);
    const map = join(context0(), 'state', '.agent-session-map', `${PIN}.json`);
    const rollout = join(dir, '.codex', 'sessions', '2026', '10', '30', `rollout-2026-10-30T12-00-00-${THREAD}.jsonl`);
    const lines = (rows: unknown[]) => rows.map((r) => JSON.stringify(r)).join('\n') + '\n';
    const at = '2026-12-23T09:30:00.000Z';
    try {
      const said = { cwd, sessionId: PIN, timestamp: '2026-12-19T09:00:00.000Z' };
      writeFileSync(old, lines([
        { ...said, type: 'user', message: { role: 'user', content: 'Fix the totals' } },
        { ...said, type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'The old Claude reply.' }] } },
      ]));
      writeFileSync(rollout, lines([
        { timestamp: at, type: 'session_meta', payload: { id: THREAD, cwd } },
        { timestamp: at, type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Go on with the totals' }] } },
        { timestamp: at, type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'The newer Codex reply.' }] } },
      ]));
      mkdirSync(join(map, '..'), { recursive: true });
      writeFileSync(map, JSON.stringify({ current: THREAD }));
      writeFileSync(roster, JSON.stringify({ sessions: [{ title: 'Totals', kind: 'chat', sessionId: PIN }] }));
      const { tails } = JSON.parse((await request(phonePort, 'GET', '/api/agent/live-chats', H(PROJECT))).body);
      expect(tails[PIN]).toMatchObject({ lastLine: 'The newer Codex reply.', updatedAt: Date.parse(at) });
      // The Mac opens it again: the same line and time until something is said, never the opening
      // moment; and while the first answer is on its way, still not the old Claude reply.
      const { liveRowLine, seedOfHeldChat } = await import('../../src/server/routes/agent-chat.js');
      const { registerChat, listChats } = await import('../../src/lib/assistant/chat-registry.js');
      const seed = seedOfHeldChat(context0(), PIN, THREAD);
      expect(seed.lastAssistantText).toEqual(['The newer Codex reply.']);
      const chat = registerChat({ sessionId: PIN, conversationId: PIN, vault: PROJECT, resumed: true, mode: 'chat', seed });
      try {
        const entries = () => listChats().filter((c) => c.sessionId === PIN);
        const idle = { conversationId: PIN, turnStartedAt: null, lastTurnEndedAt: null };
        expect(entries()).toHaveLength(1);
        expect(liveRowLine(idle, entries(), context0())).toEqual({ lastLine: 'The newer Codex reply.', updatedAt: Date.parse(at) });
        chat.userSent('and now?');
        const now = Date.now();
        expect(liveRowLine({ ...idle, turnStartedAt: now }, entries(), context0())).toMatchObject({ lastLine: 'The newer Codex reply.' });
        expect(liveRowLine({ ...idle, turnStartedAt: now }, entries(), context0()).updatedAt).toBeGreaterThanOrEqual(now);
      } finally { chat.exited(); }
      // Nothing answered there yet: the row may say his own words, the registry never as a reply.
      writeFileSync(rollout, lines([
        { timestamp: at, type: 'session_meta', payload: { id: THREAD, cwd } },
        { timestamp: at, type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Go on with the totals' }] } },
      ]));
      expect(liveRowLine({ conversationId: PIN, turnStartedAt: null, lastTurnEndedAt: null }, [], context0())).toEqual({ lastLine: 'Go on with the totals', updatedAt: Date.parse(at) });
      expect(seedOfHeldChat(context0(), PIN, THREAD).lastAssistantText).toBeUndefined();
    } finally { for (const f of [roster, old, map, rollout]) rmSync(f, { force: true }); }
  });

  it('a handed-over Super Agent: live-chats lists its one row and no chat; the phone may not reopen or take its session', async () => {
    const { SUPER_STATE_REL, primeSuperIndex, resetSuperIndex } = await import('../../src/lib/super/store.js');
    const { emptySuperState } = await import('../../src/lib/super/types.js');
    const SUPER_ID = 'abababab-5555-4555-8555-555555555555';
    const ctx = join(dir, PROJECT, '_dream_context');
    setMacExposedVaults([PROJECT]);
    try {
      writeFileSync(join(ctx, SUPER_STATE_REL), JSON.stringify({ ...emptySuperState(), session: SUPER_ID, enabled: true }));
      await primeSuperIndex([ctx]);
      const live = JSON.parse((await request(phonePort, 'GET', '/api/agent/live-chats', H(PROJECT))).body);
      expect(live.chats).toEqual([]);
      expect(live.supers).toEqual([expect.objectContaining({ conversationId: SUPER_ID, vault: PROJECT, live: false })]);
      // Stopped, and no line stored in its read marks: its transcript gives the line AND the time.
      const spoken = join(dir, '.claude', 'projects', claudeProjectDirName(join(dir, PROJECT)), `${SUPER_ID}.jsonl`);
      const spokenAt = '2026-12-23T07:40:00.000Z';
      const line = { cwd: join(dir, PROJECT), sessionId: SUPER_ID, timestamp: spokenAt };
      writeFileSync(spoken, [{ ...line, type: 'user', message: { role: 'user', content: 'Write the notes' } }, { ...line, type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'The notes are ready.' }] } }].map((x) => JSON.stringify(x)).join('\n') + '\n');
      try {
        const [row] = JSON.parse((await request(phonePort, 'GET', '/api/agent/live-chats', H(PROJECT))).body).supers;
        expect(row).toMatchObject({ lastLine: 'The notes are ready.', updatedAt: Date.parse(spokenAt) });
      } finally { rmSync(spoken, { force: true }); }
      // No super child runs: nothing to mirror, and never a plain resume or reattach of it.
      for (const q of [`resume=${SUPER_ID}`, `resume=${SUPER_ID}&reattach=1`, `sessionId=${SUPER_ID}`, `mode=super&sessionId=${SUPER_ID}`]) {
        expect(await upgrade(phonePort, `/api/agent/chat?vault=${PROJECT}&${q}`, { cookie, origin: ORIGIN })).toBe(403);
      }
      // Taken back: named as parked, listed as no chat, and it still never opens from the phone (it
      // would hold the session from the next hand-over).
      writeFileSync(join(ctx, SUPER_STATE_REL), JSON.stringify({ ...emptySuperState(), session: SUPER_ID, enabled: false }));
      await primeSuperIndex([ctx]);
      const parkedLive = JSON.parse((await request(phonePort, 'GET', '/api/agent/live-chats', H(PROJECT))).body);
      const { members: parkedMembers, ...parkedRest } = parkedLive;
      expect(parkedRest).toEqual({ chats: [], draining: [], tails: {}, parked: [SUPER_ID] });
      expectMemberRows(parkedMembers);
      // Its finished job, once a tab of the phone, is no chat of the owner's after take-back.
      const [JOB, OWN, LENT] = ['12121212', '34343434', '56565656'].map((x) => `${x}-1111-4111-8111-111111111111`);
      const phoneRoster = join(ctx, 'state', '.agent-sessions.phone.json');
      writeFileSync(phoneRoster, JSON.stringify({ sessions: [{ title: 'Job', kind: 'chat', sessionId: JOB }, { title: 'Mine', kind: 'chat', sessionId: OWN }, { title: 'Lent', kind: 'chat', sessionId: LENT }] }));
      writeFileSync(join(ctx, SUPER_STATE_REL), JSON.stringify({ ...emptySuperState(), session: SUPER_ID, enabled: false, formerChildren: [JOB, LENT], formerAdopted: [LENT] }));
      try {
        await primeSuperIndex([ctx]);
        const { tails } = JSON.parse((await request(phonePort, 'GET', '/api/agent/live-chats', H(PROJECT))).body);
        expect(tails[JOB].vault).toBeUndefined();
        expect(tails[OWN]).toMatchObject({ vault: PROJECT, title: 'Mine' });
        // His own chat, lent to the Super and ended since: his again.
        expect(tails[LENT]).toMatchObject({ vault: PROJECT, title: 'Lent' });
      } finally { rmSync(phoneRoster, { force: true }); }
      for (const q of [`resume=${SUPER_ID}&reattach=passive`, `resume=${SUPER_ID}`]) {
        expect(await upgrade(phonePort, `/api/agent/chat?vault=${PROJECT}&${q}`, { cookie, origin: ORIGIN })).toBe(403);
      }
    } finally {
      rmSync(join(ctx, SUPER_STATE_REL), { force: true });
      resetSuperIndex();
    }
  });

  it('one chosen: a request naming none runs on it (never the pinned root)', async () => {
    setMacExposedVaults([THIRD]);
    expect((await request(phonePort, 'GET', '/api/tasks', H())).status).toBe(200);
    expect((await request(phonePort, 'GET', '/api/tasks', H(PROJECT))).status).toBe(403);
  });

  it('every phone-allowed GET /api/agent/* route given an UNCHOSEN project\'s conversation id returns 403 or nothing of it', async () => {
    const rows = router.list().filter((r) => r.method === 'GET' && r.path.startsWith('/api/agent/') && ROUTE_POLICY[`GET ${r.path}`]?.allow);
    expect(rows.length).toBeGreaterThan(10);
    const leaked: string[] = [];
    for (const r of rows) {
      for (const id of [OTHER_ID, NOCWD_ID]) {
        const q = `claudeId=${id}&session=${TEAMMATE_ID}&launched=1&id=${id}&sessionId=${id}`;
        const res = await request(phonePort, 'GET', `${concrete(r.path)}?${q}`, H(PROJECT));
        if (/OTHER-SECRET-MARKER|NOCWD-SECRET-MARKER|9876[0-9][0-9]/.test(res.body)) leaked.push(`${r.path} ${id} → ${res.status} ${res.body.slice(0, 80)}`);
      }
    }
    expect(leaked).toEqual([]);
    const refused = await request(phonePort, 'GET', `/api/agent/chat-history?claudeId=${OTHER_ID}`, H(PROJECT));
    expect(refused.status).toBe(403);
    expect((await request(phonePort, 'GET', `/api/agent/chat-history?claudeId=${NOCWD_ID}`, H(PROJECT))).status).toBe(403);
    expect(JSON.parse((await request(phonePort, 'GET', `/api/agent/session-model?claudeId=${OTHER_ID}`, H(PROJECT))).body).model).toBeNull();
    expect(JSON.parse((await request(mainPort, 'GET', `/api/agent/session-model?claudeId=${OTHER_ID}`, { 'x-dreamcontext-vault': PROJECT })).body).model).not.toBeNull();
    // Positive control: the chosen project's own conversation reads, and the laptop reads them all.
    expect((await request(phonePort, 'GET', `/api/agent/chat-history?claudeId=${MINE_ID}`, H(PROJECT))).body).toContain('MINE-MARKER');
    expect((await request(phonePort, 'GET', `/api/agent/session-stats?claudeId=${MINE_ID}`, H(PROJECT))).body).toMatch(/9876[0-9][0-9]/);
    expect((await request(mainPort, 'GET', `/api/agent/chat-history?claudeId=${OTHER_ID}`, { 'x-dreamcontext-vault': PROJECT })).body).toContain('OTHER-SECRET-MARKER');
  }, 60_000);

  it('the chat socket resuming an unchosen project\'s conversation is refused', async () => {
    expect(await upgrade(phonePort, `/api/agent/chat?vault=${PROJECT}&resume=${OTHER_ID}`, { cookie, origin: ORIGIN })).toBe(403);
    expect(await upgrade(phonePort, `/api/agent/chat?vault=${PROJECT}&resume=${NOCWD_ID}&reattach=1`, { cookie, origin: ORIGIN })).toBe(403);
  });
});

describe('phone listener: sockets, sign-in and pages', () => {
  it('every WS upgrade but the chat socket is refused (PTY, Assistant, anything else), the peer being 127.0.0.1', async () => {
    const h = { cookie, origin: ORIGIN };
    expect(await upgrade(phonePort, '/api/agent/terminal?vault=x', h)).toBe(403);
    expect(await upgrade(phonePort, '/api/agent/chat?vault=__assistant__', h)).toBe(403);
    expect(await upgrade(phonePort, '/api/agent/browser-mirror', h)).toBe(403);
    expect(await upgrade(phonePort, '/api/tasks', h)).toBe(403);
    // The chat socket itself passes the gate (then refuses here: not the hands-free project).
    expect(await upgrade(phonePort, '/api/agent/chat?vault=nope', h)).toBe(403);
    // …but never without a Mac session, or with a foreign Origin.
    expect(await upgrade(phonePort, '/api/agent/chat?vault=nope', { origin: ORIGIN })).toBe(401);
    expect(await upgrade(phonePort, '/api/agent/chat?vault=nope', { cookie, origin: 'https://evil.example' })).toBe(403);
    expect(await upgrade(phonePort, '/api/agent/chat?vault=nope', { cookie })).toBe(403);
  });

  it('before the URL is set, every write and every upgrade is refused', async () => {
    setMacPublicOrigin(null);
    expect((await request(phonePort, 'POST', '/api/agent/prompt', { cookie, origin: ORIGIN }, '{}')).status).toBe(403);
    expect((await request(phonePort, 'POST', '/api/handsfree/login', { origin: ORIGIN }, '{}')).status).toBe(403);
    expect(await upgrade(phonePort, '/api/agent/chat?vault=nope', { cookie, origin: ORIGIN })).toBe(403);
  });

  it('unauthenticated: an HTML navigation goes to /login, an API call gets 401; a foreign-Origin write is 403', async () => {
    const nav = await request(phonePort, 'GET', '/', { accept: 'text/html' });
    expect(nav.status).toBe(302);
    expect(nav.headers.location).toBe('/login');
    expect((await request(phonePort, 'GET', '/api/agent/chat-history', { accept: 'application/json' })).status).toBe(401);
    expect((await request(phonePort, 'POST', '/api/agent/prompt', { cookie, origin: 'https://evil.example' }, '{}')).status).toBe(403);
    expect((await request(phonePort, 'POST', '/api/agent/prompt', { cookie }, '{}')).status).toBe(403);
  });

  it('every phone response carries X-Frame-Options DENY and frame-ancestors none, refusals included', async () => {
    for (const [m, p, h] of [['GET', '/login', {}], ['GET', '/api/tasks', { cookie }], ['GET', '/api/health', {}], ['GET', '/', { cookie, accept: 'text/html' }]] as const) {
      const r = await request(phonePort, m, p, h as Record<string, string>);
      expect(r.headers['x-frame-options'], `${m} ${p}`).toBe('DENY');
      expect(String(r.headers['content-security-policy']), `${m} ${p}`).toContain("frame-ancestors 'none'");
    }
  });

  it('/api/health on a phone socket: {ok} without a session, {version} to a paired phone (D10), the probe value either way; the main listener keeps its full body', async () => {
    const phone = await request(phonePort, 'GET', '/api/health');
    expect(JSON.parse(phone.body)).toEqual({ ok: true });
    expect(phone.headers[MAC_PROBE_HEADER.toLowerCase()]).toBe('probe-nonce-1');
    const paired = await request(phonePort, 'GET', '/api/health', { cookie });
    expect(Object.keys(JSON.parse(paired.body))).toEqual(['version']);
    const desk = JSON.parse((await request(mainPort, 'GET', '/api/health')).body);
    expect(desk).toHaveProperty('contextRoot');
    expect(desk).toHaveProperty('capabilities');
  });

  it('a signed-in phone gets the SPA with the mac surface marker; /api/vaults is names only', async () => {
    const spa = await request(phonePort, 'GET', '/somewhere', { cookie, accept: 'text/html' });
    expect(spa.status).toBe(200);
    expect(spa.body).toContain('<meta name="dreamcontext-surface" content="mac" />');
    const vaults = JSON.parse((await request(phonePort, 'GET', '/api/vaults', { cookie })).body);
    for (const v of vaults.vaults) expect(Object.keys(v).sort()).toEqual(['exists', 'name']);
    // `/` lands in the hands-free project's chat.
    const land = await request(phonePort, 'GET', '/', { cookie, accept: 'text/html' });
    expect(land.status).toBe(302);
    expect(land.headers.location).toBe(`/?vault=${PROJECT}`);
    const deskSpa = await request(mainPort, 'GET', '/somewhere', { accept: 'text/html' });
    expect(deskSpa.body).not.toContain('dreamcontext-surface');
  });

  it('/login is public and sends no-referrer + no-store', async () => {
    const r = await request(phonePort, 'GET', '/login', { accept: 'text/html' });
    expect(r.status).toBe(200);
    expect(r.headers['referrer-policy']).toBe('no-referrer');
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.body).toContain('Sign in to your Mac');
  });
});

describe('phone listener: run cards and secret cards (plan G4, H8, H9, K1)', () => {
  const SID = 'abcdef01-2345-4678-89ab-cdef01234567';
  const OSID = 'abcdef01-2345-4678-89ab-cdef0123456f';
  let ptys: Array<{ killed: boolean; end: (c: number) => void }>;
  const runCard = (id: string, command: string) => `\`\`\`dream-view\n${JSON.stringify({ type: 'run', id, command })}\n\`\`\``;
  const secretCard = (id: string) => `\`\`\`dream-view\n${JSON.stringify({ type: 'secret', id, title: 'Stripe key', file: '.env.local', fields: [{ key: 'STRIPE_KEY' }] })}\n\`\`\``;
  const refOf = (sid: string, id: string) => cards.listCards(sid).filter((c) => c.id === id).at(-1)!.cardRef;

  beforeEach(() => {
    // Runs first: killing a leftover run closes its card, which writes the closed-cards file.
    runs._resetRunsForTests();
    cards._resetCardsForTests();
    cards.setCardsHomeForTests(dir);
    rmSync(join(dir, '.dreamcontext', 'cards'), { recursive: true, force: true });
    _resetPhoneRunsForTests();
    ptys = [];
    runs.configureRuns({
      spawner: () => {
        const exits: Array<(e: { exitCode: number }) => void> = [];
        const p = { pid: 1, killed: false, onData() {}, onExit(cb: (e: { exitCode: number }) => void) { exits.push(cb); }, write() {}, resize() {}, kill() { p.killed = true; p.end(130); }, end(c: number) { for (const f of exits) f({ exitCode: c }); } };
        ptys.push(p);
        return p;
      },
      projectRootOf: (v) => (v === PROJECT ? join(dir, PROJECT) : v === OTHER ? join(dir, OTHER) : null),
      resolveCwd: (r) => r, delivery: null, trackChild: () => () => {},
    });
    cards.noteAssistantCards(SID, PROJECT, 'm1', `${runCard('gh', 'gh auth status')}\n${secretCard('stripe')}`);
    cards.noteAssistantCards(OSID, OTHER, 'm1', runCard('gh', 'gh auth status'));
  });

  /** The folder the phone is SHOWN for a card (GET /api/agent/cards `folders`, end review r3): every
   *  phone press carries it as `root`, exactly like the Mac. */
  async function shownRoot(sid: string, ref: string, c = cookie): Promise<string> {
    const r = await request(phonePort, 'GET', `/api/agent/cards?session=${sid}`, { cookie: c, accept: 'application/json' });
    const f = (JSON.parse(r.body) as { folders?: Record<string, { path: string } | null> }).folders?.[ref];
    if (!f) throw new Error(`no folder shown for ${ref}`);
    return f.path;
  }

  it('a free terminal from the phone is refused; only a pending card of the exposed project runs', async () => {
    const h = { cookie, origin: ORIGIN };
    expect(await upgrade(phonePort, `/api/agent/terminal?vault=${PROJECT}&kind=shell`, h)).toBe(403);
    expect(await upgrade(phonePort, `/api/agent/terminal?vault=${PROJECT}&kind=agent`, h)).toBe(403);
    expect(await upgrade(phonePort, `/api/agent/terminal?vault=${PROJECT}&kind=exec&cmd=ls`, h)).toBe(403);
    // No device session, or a foreign Origin.
    expect(await upgrade(phonePort, `/api/agent/run-terminal?session=${SID}&card=${refOf(SID, 'gh')}&start=1`, { origin: ORIGIN })).toBe(401);
    expect(await upgrade(phonePort, `/api/agent/run-terminal?session=${SID}&card=${refOf(SID, 'gh')}&start=1`, { cookie, origin: 'https://evil.example' })).toBe(403);
    // A cardRef the chat does not hold; another chat's card; another project's card.
    expect(await upgrade(phonePort, `/api/agent/run-terminal?session=${SID}&card=${'f'.repeat(32)}&start=1`, h)).toBe(404);
    expect(await upgrade(phonePort, `/api/agent/run-terminal?session=${SID}&card=${refOf(OSID, 'gh')}&start=1`, h)).toBe(404);
    expect(await upgrade(phonePort, `/api/agent/run-terminal?session=${OSID}&card=${refOf(OSID, 'gh')}&start=1`, h)).toBe(404);
    // The secret card is not a run.
    expect(await upgrade(phonePort, `/api/agent/run-terminal?session=${SID}&card=${refOf(SID, 'stripe')}&start=1`, h)).toBe(404);
    expect(ptys).toHaveLength(0);
    // Attach-only with nothing running: 409.
    expect(await upgrade(phonePort, `/api/agent/run-terminal?session=${SID}&card=${refOf(SID, 'gh')}`, h)).toBe(409);
    // A start carries the folder the phone was shown.
    const root = encodeURIComponent(await shownRoot(SID, refOf(SID, 'gh')));
    expect(await upgrade(phonePort, `/api/agent/run-terminal?session=${SID}&card=${refOf(SID, 'gh')}&start=1&root=${root}`, h)).toBe(101);
    expect(ptys).toHaveLength(1);
    // A second phone attach (or a Telegram-started run) is the SAME process.
    expect(await upgrade(phonePort, `/api/agent/run-terminal?session=${SID}&card=${refOf(SID, 'gh')}&start=1&root=${root}`, h)).toBe(101);
    expect(ptys).toHaveLength(1);
    ptys[0].end(0);
    // Closed for the phone for good (K1).
    expect(await upgrade(phonePort, `/api/agent/run-terminal?session=${SID}&card=${refOf(SID, 'gh')}&start=1`, h)).toBe(409);
  });

  it('attaches to a Telegram-started run without starting a second one', async () => {
    const r = runs.startRun(SID, refOf(SID, 'gh'), 'telegram');
    expect('refused' in r).toBe(false);
    expect(await upgrade(phonePort, `/api/agent/run-terminal?session=${SID}&card=${refOf(SID, 'gh')}`, { cookie, origin: ORIGIN })).toBe(101);
    expect(ptys).toHaveLength(1);
  });

  it('a revoked device\'s run terminal is cut within 1 s and the run it started is killed', async () => {
    const id = macAuth.store.createDevice('iPad · Safari');
    const c2 = `${DEVICE_COOKIE}=${id}`;
    const { WebSocket } = await import('ws');
    const root = encodeURIComponent(await shownRoot(SID, refOf(SID, 'gh'), c2));
    const ws = new WebSocket(`ws://127.0.0.1:${phonePort}/api/agent/run-terminal?session=${SID}&card=${refOf(SID, 'gh')}&start=1&root=${root}`, { headers: { cookie: c2, origin: ORIGIN } });
    await new Promise<void>((res, rej) => { ws.once('open', () => res()); ws.once('error', rej); });
    const closed = new Promise<number>((res) => ws.once('close', (code) => res(code)));
    const t0 = Date.now();
    macAuth.store.revokeDevice(id);
    expect(await closed).toBe(4401);
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(ptys[0].killed).toBe(true);
  });

  it('GET /api/agent/cards: the phone reads an exposed chat\'s records, never another project\'s', async () => {
    const r = await request(phonePort, 'GET', `/api/agent/cards?session=${SID}`, { cookie, accept: 'application/json' });
    expect(r.status).toBe(200);
    const body = JSON.parse(r.body) as { cards: Array<{ id: string; kind: string; state: string }> };
    expect(body.cards.map((c) => [c.id, c.kind, c.state])).toEqual([['gh', 'run', 'open'], ['stripe', 'secret', 'open']]);
    expect((await request(phonePort, 'GET', `/api/agent/cards?session=${OSID}`, { cookie, accept: 'application/json' })).status).toBe(404);
    expect((await request(phonePort, 'GET', `/api/agent/cards?session=${SID}`, { accept: 'application/json' })).status).toBe(401);
  });

  it('POST /api/agent/secret from the phone writes only a pending card\'s declared keys, once', async () => {
    const H = { cookie, origin: ORIGIN, 'x-dreamcontext-vault': PROJECT };
    const post = (b: unknown) => request(phonePort, 'POST', `/api/agent/secret?vault=${PROJECT}`, H, JSON.stringify(b));
    // No record named: refused.
    expect((await post({ file: '.env', entries: [{ key: 'STRIPE_KEY', value: 'x' }] })).status).toBe(403);
    // A key the card did not declare.
    expect((await post({ sessionId: SID, cardRef: refOf(SID, 'stripe'), entries: [{ key: 'OTHER', value: 'x' }] })).status).toBe(400);
    // The body's file is ignored: the record's .env.local is written (in the folder the phone was shown).
    const root = await shownRoot(SID, refOf(SID, 'stripe'));
    const ok = await post({ sessionId: SID, cardRef: refOf(SID, 'stripe'), root, file: '.env', entries: [{ key: 'STRIPE_KEY', value: 'sk_test_fixture' }] });
    expect(ok.status).toBe(200);
    expect(JSON.parse(ok.body).file).toBe('.env.local');
    expect(ok.body).not.toContain('sk_test_fixture');
    expect(readFileSync(join(dir, PROJECT, '.env.local'), 'utf-8')).toContain('STRIPE_KEY=');
    // The receipt closed the record: a second submit is refused.
    const again = await post({ sessionId: SID, cardRef: refOf(SID, 'stripe'), root, entries: [{ key: 'STRIPE_KEY', value: 'y' }] });
    expect(again.status).toBe(409);
    expect(JSON.parse(again.body).error).toBe('card_closed');
  });

  it('a phone press is refused for its own reason first: undeclared keys 400 and a device not signed in 401, before any folder check', async () => {
    const H = { cookie, origin: ORIGIN, 'x-dreamcontext-vault': PROJECT };
    const post = (b: unknown, h: Record<string, string> = H) => request(phonePort, 'POST', `/api/agent/secret?vault=${PROJECT}`, h, JSON.stringify(b));
    // No root AND an undeclared key: the shape speaks (400), not the folder.
    expect((await post({ sessionId: SID, cardRef: refOf(SID, 'stripe'), entries: [{ key: 'OTHER', value: 'x' }] })).status).toBe(400);
    // A well-formed press without root: the folder speaks (409 folder_changed, the folder named).
    const noRoot = await post({ sessionId: SID, cardRef: refOf(SID, 'stripe'), entries: [{ key: 'STRIPE_KEY', value: 'x' }] });
    expect(noRoot.status).toBe(409);
    expect(JSON.parse(noRoot.body)).toMatchObject({ error: 'folder_changed', folder: { path: await shownRoot(SID, refOf(SID, 'stripe')) } });
    // A device that is not signed in: refused before anything reads the card or its folder.
    expect(await upgrade(phonePort, `/api/agent/run-terminal?session=${SID}&card=${refOf(SID, 'gh')}&start=1`, { origin: ORIGIN })).toBe(401);
    expect(ptys).toHaveLength(0);
  });
});

describe('main listener: unchanged for the desktop, closed to a tunnel (AC7)', () => {
  it('a desktop request is served as before', async () => {
    const r = await request(mainPort, 'GET', '/api/health');
    expect(r.status).toBe(200);
    expect(r.headers['x-frame-options']).toBeUndefined();
  });

  it.each(['cf-ray', 'cf-connecting-ip', 'cf-warp-tag-id'])('an HTTP request carrying %s is 403', async (h) => {
    const r = await request(mainPort, 'GET', '/api/health', { [h]: 'x' });
    expect(r.status).toBe(403);
  });

  it.each(['cf-ray', 'cf-connecting-ip', 'cf-warp-tag-id'])('a WS upgrade carrying %s is refused, the PTY path included', async (h) => {
    expect(await upgrade(mainPort, '/api/agent/terminal?vault=x', { [h]: 'x' })).toBe(403);
    expect(await upgrade(mainPort, '/api/agent/chat?vault=x', { [h]: 'x' })).toBe(403);
  });
});

describe('stopPhoneListener', () => {
  it('closes the listener and destroys every connection, an open keep-alive one included', async () => {
    const agent = new http.Agent({ keepAlive: true });
    await new Promise<void>((resolve) => {
      http.get({ host: '127.0.0.1', port: phonePort, path: '/api/health', agent }, (res) => { res.resume(); res.on('end', () => resolve()); });
    });
    const sockets = Object.values(agent.sockets).flat().concat(Object.values(agent.freeSockets).flat());
    await stopPhoneListener();
    await new Promise((r) => setTimeout(r, 50));
    for (const s of sockets) expect(s?.destroyed).toBe(true);
    await expect(request(phonePort, 'GET', '/api/health')).rejects.toThrow();
    agent.destroy();
    phonePort = (await startPhoneListener()).port;
  });
});
