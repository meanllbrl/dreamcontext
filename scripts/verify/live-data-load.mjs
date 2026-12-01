#!/usr/bin/env node
/**
 * The live-data layer's BEFORE/AFTER (task: the app's own server does not eat the CPU while it
 * idles; plan canli-veri-katmani). The UI's polls, at the UI's intervals, against a scratch
 * server over synthetic data that is as big as the owner's: does the server still re-read and
 * re-parse files that did not change?
 *
 *   npm run build:cli && npm run verify:live-data-load
 *   DC_VERIFY_DIST=tmp/live-data-before/dist/index.js DC_VERIFY_PHASE=before npm run verify:live-data-load
 *
 * THE FIXTURE (scratch HOME, always: nothing reads or writes the developer's ~/.claude*, real
 * vaults or a running app server): vault `proj` with 1,000 tasks; a Super record of 270 ended
 * children (most holding only a branch), 500 former children and 200 queue items; 3 member
 * records; 12 agents and 20 automations; two more vaults; a project registry of 400 vanished
 * scratch roots (`/var/folders/...`) and the 2 real ones; a 30 MB child transcript and a 30 MB
 * teammate transcript that each grow 20 KB every 2 s; an 80 MB transcript whose last line is a
 * 30 MB tool result (super read and a first history open); 200 small usage transcripts.
 *
 * WHAT IS MEASURED → tmp/verify-live-data-load/<PHASE>/numbers.json, over DURATION_S (180):
 *   history   chat-history / teammate-history every 4 s (with `since=<rev>` when the server
 *             answered one): p50 / p95 / max; the `unchanged` answers' p95 apart
 *   loop      /api/health every 250 ms: the longest wait (event-loop stall)
 *   polls     session-stats 15 s ×4, super/state 5 s ×3, super-questions 3 s, agents /
 *             automations / threads 15 s ×3 vaults, tasks 15 s, stats 60 s: p95 each
 *   writes    renames of the Super record while nothing changes (counted after a 20 s warm-up,
 *             the janitor's first round)
 *   cpu       the server's V8 CPU profile over the window: busy %, top self-time functions
 *   read      `readLastReply` on the 80 MB transcript (the module the build ships, via tsx)
 *   open      the first chat-history of the 80 MB transcript
 *   registry  entries left after one approval write (an agent created at the end)
 *
 * THRESHOLDS are enforced only when PHASE=after. Exit 0 iff every enforced check passed.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { appendFileSync, closeSync, mkdirSync, openSync, readFileSync, rmSync, watch, writeFileSync, writeSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import { PHASE, distIndex, scratchDir, shotsDir } from './lib/measure.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DIST_INDEX = distIndex(REPO);
const SCRATCH = scratchDir('dc-verify-live-data');
const HOME = join(SCRATCH, 'home');
const PROJ = join(SCRATCH, 'proj');
const PROJ_B = join(SCRATCH, 'b');
const PROJ_C = join(SCRATCH, 'c');
const OUT = shotsDir(REPO, 'live-data-load');
const AFTER = PHASE === 'after';
const DURATION_MS = Number(process.env.DURATION_S || 180) * 1000;
const WARMUP_MS = 20_000;
const MB = 1024 * 1024;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const numbers = { phase: PHASE, dist: DIST_INDEX, at: new Date().toISOString() };
const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok: !AFTER || ok, measured: ok });
  console.log(`${AFTER ? (ok ? 'PASS' : 'FAIL') : (ok ? 'ok  ' : 'over')}  ${name}${detail ? ` — ${detail}` : ''}`);
};

// ─── fixture ───────────────────────────────────────────────────────────────────────────
const CHILD = randomUUID();
const TEAMMATE = randomUUID();
const BIG = randomUUID();
const SUPER = randomUUID();
const filler = 'Okuma yolunu tek kaynağa bağlıyorum, sonra yazma yolunu aynı kilide alıyorum; testler tek gözlemle doğrulanıyor. '.repeat(30);
let turn = 0;
const rowBase = (type, sid) => ({ type, uuid: randomUUID(), timestamp: new Date(Date.parse('2026-11-01T10:00:00Z') + (turn++) * 30_000).toISOString(), cwd: PROJ, sessionId: sid, version: '2.1.300', gitBranch: 'main', isSidechain: false });
function turnLines(sid, i) {
  const a = { ...rowBase('assistant', sid), message: { id: `msg_${sid.slice(0, 8)}_${i}`, role: 'assistant', model: 'claude-opus-5', content: [{ type: 'text', text: `Tur ${i}: ${filler}` }], usage: { input_tokens: 1200, output_tokens: 800, cache_read_input_tokens: 40_000, cache_creation_input_tokens: 2_000 } } };
  const t = { ...rowBase('assistant', sid), message: { id: `msg_${sid.slice(0, 8)}_${i}t`, role: 'assistant', model: 'claude-opus-5', content: [{ type: 'tool_use', id: `toolu_${sid.slice(0, 6)}_${i}`, name: 'Bash', input: { command: `echo ${i}` } }], usage: { input_tokens: 10, output_tokens: 10 } } };
  const r = { ...rowBase('user', sid), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `toolu_${sid.slice(0, 6)}_${i}`, content: `ok ${i} ${filler.slice(0, 400)}` }] } };
  const u = { ...rowBase('user', sid), message: { role: 'user', content: [{ type: 'text', text: `Tur ${i}: devam et.` }] } };
  return [a, t, r, u].map((o) => `${JSON.stringify(o)}\n`).join('');
}
function writeTranscript(dir, sid, mb, { first = 'Başla.', lastLineMb = 0 } = {}) {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${sid}.jsonl`);
  const fd = openSync(path, 'w');
  let bytes = 0;
  const put = (s) => { writeSync(fd, s); bytes += Buffer.byteLength(s); };
  put(`${JSON.stringify({ ...rowBase('user', sid), message: { role: 'user', content: [{ type: 'text', text: first }] } })}\n`);
  let i = 0;
  const target = (mb - lastLineMb) * MB;
  while (bytes < target) put(turnLines(sid, i++));
  if (lastLineMb) {
    put(`${JSON.stringify({ ...rowBase('assistant', sid), message: { id: 'msg_final', role: 'assistant', model: 'claude-opus-5', content: [{ type: 'text', text: 'Son cevabım: iş bitti, testler yeşil.' }] } })}\n`);
    put(`${JSON.stringify({ ...rowBase('user', sid), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_big', content: 'x'.repeat(lastLineMb * MB) }] } })}\n`);
  }
  closeSync(fd);
  return path;
}

function task(i) {
  const slug = `generated-task-${String(i).padStart(4, '0')}`;
  return [slug, `---\nid: task_gen${String(i).padStart(5, '0')}\nname: Generated task ${i}\ndescription: A task the live-data fixture generated.\npriority: medium\nurgency: medium\nstatus: ${['todo', 'in_progress', 'completed'][i % 3]}\ncreated_at: '2026-10-01'\nupdated_at: '2026-10-01'\ntags:\n  - 'kind:enhancement'\nparent_task: null\nrelated_feature: null\n---\n\n## Why\n\nFixture ${i}.\n\n## Acceptance Criteria\n\n- [ ] one\n- [x] two\n`];
}

function superRecord(now) {
  const children = {};
  for (let i = 0; i < 270; i++) {
    const id = randomUUID();
    const ended = now - Math.floor((i / 270) * 30 * 86_400_000) - 60_000;
    children[id] = {
      sessionId: id, brief: `Generated child ${i}: a finished job.`, adopted: false, startedAt: ended - 3_600_000, endedAt: ended,
      mode: 'develop', row: 'done', rowAt: ended, finishedAt: ended,
      ...(i % 10 < 8 ? { branch: `super/gen-child-${i}` } : {}),
    };
  }
  const formerChildren = Array.from({ length: 500 }, () => randomUUID());
  const queue = Array.from({ length: 200 }, (_, i) => ({ id: `q-${i}`, sessionId: Object.keys(children)[i % 270], kind: 'done', state: 'done', createdAt: now - i * 60_000 }));
  return { v: 1, session: SUPER, enabled: true, children, formerChildren, queue, containers: [], groups: [] };
}

function scratchEnv(extra) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith('CLAUDE') || k.startsWith('DREAMCONTEXT_') || k.startsWith('ANTHROPIC_')) delete env[k];
  return { ...env, ...extra };
}
const cli = (args, cwd = PROJ) => spawnSync(process.execPath, [DIST_INDEX, ...args], { cwd, env: scratchEnv({ HOME }), encoding: 'utf-8', timeout: 60_000 });

function setupScratch() {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const p of [PROJ, PROJ_B, PROJ_C]) mkdirSync(join(p, '_dream_context', 'state'), { recursive: true });
  mkdirSync(join(HOME, '.dreamcontext'), { recursive: true });
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(HOME, '.dreamcontext', 'agent-ui.json'), `${JSON.stringify({ enabled: true, restoreTabs: false, defaultAgent: 'claude', autoTitle: false, titleMigrated: true, screenMigrated: true, chatView: true, lightMode: 'off', superAgent: true }, null, 2)}\n`);
  for (const [slug, body] of Array.from({ length: 1000 }, (_, i) => task(i))) writeFileSync(join(PROJ, '_dream_context', 'state', `${slug}.md`), body);
  for (const [name, p] of [['proj', PROJ], ['b', PROJ_B], ['c', PROJ_C]]) {
    const r = cli(['vaults', 'add', name, p]);
    if (r.status !== 0) throw new Error(`vaults add ${name} failed: ${r.stderr || r.stdout}`);
  }
  for (let i = 0; i < 12; i++) {
    const r = cli(['agents', 'create', `gen-agent-${i}`, '--title', `Agent ${i}`, '--prompt', 'A generated agent.'], join(PROJ, '_dream_context'));
    if (r.status !== 0) console.warn(`agents create ${i}: ${(r.stderr || r.stdout).slice(0, 200)}`);
  }
  for (let i = 0; i < 20; i++) {
    const r = cli(['automations', 'create', `gen-auto-${i}`, '--title', `Auto ${i}`, '--mode', 'call'], join(PROJ, '_dream_context'));
    if (r.status !== 0) console.warn(`automations create ${i}: ${(r.stderr || r.stdout).slice(0, 200)}`);
  }
  // Member records (after the agents exist).
  mkdirSync(join(PROJ, '_dream_context', 'state', '.super', 'members'), { recursive: true, mode: 0o700 });
  const now = Date.now();
  for (let i = 0; i < 3; i++) {
    const rec = superRecord(now);
    rec.session = randomUUID();
    rec.member = `gen-agent-${i}`;
    rec.children = Object.fromEntries(Object.entries(rec.children).slice(0, 20));
    rec.queue = [];
    writeFileSync(join(PROJ, '_dream_context', 'state', '.super', 'members', `gen-agent-${i}.json`), `${JSON.stringify(rec, null, 2)}\n`, { mode: 0o600 });
  }
  writeFileSync(join(PROJ, '_dream_context', 'state', '.super-agent.json'), `${JSON.stringify(superRecord(now), null, 2)}\n`, { mode: 0o600 });
  // The project registry: what the CLI wrote plus 400 vanished scratch roots.
  const regPath = join(HOME, '.dreamcontext', 'automations.json');
  const reg = existsSync(regPath) ? JSON.parse(readFileSync(regPath, 'utf-8')) : { projects: {} };
  for (let i = 0; i < 400; i++) reg.projects[`/var/folders/zz/gen${i}/T/dc-test-${i}`] = { approvals: {} };
  writeFileSync(regPath, `${JSON.stringify(reg, null, 2)}\n`);
  // Transcripts.
  const tdir = join(HOME, '.claude', 'projects', 'scratch-proj');
  const child = writeTranscript(tdir, CHILD, 30, { first: `Başla. Bash: claude -p --session-id ${TEAMMATE} "yardım et"` });
  const teammate = writeTranscript(tdir, TEAMMATE, 30);
  const big = writeTranscript(tdir, BIG, 80, { lastLineMb: 30 });
  const udir = join(HOME, '.claude', 'projects', 'scratch-usage');
  for (let i = 0; i < 200; i++) writeTranscript(udir, randomUUID(), 0.05);
  return { child, teammate, big };
}

// ─── server ────────────────────────────────────────────────────────────────────────────
const freePort = () => new Promise((res, rej) => {
  const s = createServer();
  s.on('error', rej);
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); });
});

async function startServer() {
  const port = await freePort();
  const inspect = await freePort();
  const PATH = ['/usr/bin', '/bin', '/usr/sbin', '/sbin', dirname(process.execPath)].join(':');
  const srv = spawn(process.execPath, [`--inspect=127.0.0.1:${inspect}`, DIST_INDEX, 'dashboard', '--no-open', '-p', String(port)], {
    cwd: PROJ, env: scratchEnv({ HOME, PATH, DREAMCONTEXT_DESKTOP: '1' }), stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    try { const r = await fetch(`http://127.0.0.1:${port}/api/health`); if (r.ok) return { srv, port, inspect, base: `http://127.0.0.1:${port}`, log: () => log }; } catch { /* not up */ }
    await sleep(300);
  }
  srv.kill();
  throw new Error(`dashboard server did not come up:\n${log.slice(-2000)}`);
}

async function cpuProfileStart(inspectPort) {
  const list = await (await fetch(`http://127.0.0.1:${inspectPort}/json/list`)).json();
  const ws = new WebSocket(list[0].webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); });
  let id = 0;
  const pending = new Map();
  ws.on('message', (d) => { const m = JSON.parse(String(d)); if (m.id && pending.has(m.id)) { pending.get(m.id)(m.result); pending.delete(m.id); } });
  const send = (method, params = {}) => new Promise((r) => { id += 1; pending.set(id, r); ws.send(JSON.stringify({ id, method, params })); });
  await send('Profiler.enable');
  await send('Profiler.setSamplingInterval', { interval: 1000 });
  await send('Profiler.start');
  return async () => {
    const { profile } = await send('Profiler.stop');
    ws.close();
    const byId = new Map(profile.nodes.map((n) => [n.id, n]));
    const self = new Map();
    profile.samples.forEach((sid, k) => self.set(sid, (self.get(sid) || 0) + (profile.timeDeltas[k] || 0)));
    const total = profile.endTime - profile.startTime;
    let idle = 0;
    const selfByFn = new Map();
    for (const [sid, t] of self) {
      const n = byId.get(sid);
      const fn = n.callFrame.functionName || '(anonymous)';
      if (fn === '(idle)' || fn === '(program)') { if (fn === '(idle)') idle += t; continue; }
      const key = `${fn} ${(n.callFrame.url || '').split('/').pop()}:${n.callFrame.lineNumber}`;
      selfByFn.set(key, (selfByFn.get(key) || 0) + t);
    }
    const pct = (t) => Math.round((t / total) * 1000) / 10;
    return { busyPct: pct(total - idle), topSelf: Object.fromEntries([...selfByFn].sort((a, b) => b[1] - a[1]).slice(0, 15).map(([k, t]) => [k, pct(t)])) };
  };
}

// ─── measurement ───────────────────────────────────────────────────────────────────────
const stats = (xs) => {
  if (!xs.length) return { n: 0 };
  const s = [...xs].sort((a, b) => a - b);
  const q = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))];
  return { n: s.length, p50: Math.round(q(0.5) * 10) / 10, p95: Math.round(q(0.95) * 10) / 10, max: Math.round(s[s.length - 1] * 10) / 10 };
};

async function timed(url, headers = {}) {
  const t0 = performance.now();
  const r = await fetch(url, { headers });
  const body = await r.text();
  const ms = performance.now() - t0;
  let json = null; try { json = JSON.parse(body); } catch { /* not json */ }
  return { ms, status: r.status, json };
}

async function main() {
  console.log(`live-data-load ${PHASE}: ${DIST_INDEX}`);
  const t0 = Date.now();
  const files = setupScratch();
  console.log(`fixture ready in ${Math.round((Date.now() - t0) / 1000)} s`);
  const server = await startServer();
  const H = (vault = 'proj') => ({ 'x-dreamcontext-vault': vault });
  const samples = {};
  const add = (k, ms) => { (samples[k] ??= []).push(ms); };
  let stop = false;
  const growers = [];

  // Warm-up: the first poll of each kind, the janitor's first round.
  const open = await timed(`${server.base}/api/agent/chat-history?claudeId=${BIG}`, H());
  numbers.open = { firstHistoryMs: Math.round(open.ms), items: open.json?.items?.length ?? null };
  await sleep(WARMUP_MS);

  // Super record renames from here on.
  let renames = 0;
  const watcher = watch(join(PROJ, '_dream_context', 'state'), (ev, name) => { if (name === '.super-agent.json' && ev === 'rename') renames += 1; });

  const finishProfile = await cpuProfileStart(server.inspect);
  const deadline = Date.now() + DURATION_MS;
  const loop = (ms, fn) => (async () => { while (!stop && Date.now() < deadline) { const s = Date.now(); try { await fn(); } catch (e) { add('errors', 1); console.warn(String(e).slice(0, 200)); } await sleep(Math.max(0, ms - (Date.now() - s))); } })();

  // Two growing transcripts: 20 KB every 2 s.
  const grow = (path, sid) => loop(2000, async () => {
    let s = '';
    let i = 100_000 + Math.floor(Math.random() * 1e6);
    while (Buffer.byteLength(s) < 20 * 1024) s += turnLines(sid, i++);
    appendFileSync(path, s);
  });
  growers.push(grow(files.child, CHILD), grow(files.teammate, TEAMMATE));

  let healthMax = 0;
  const healths = [];
  const revs = {};
  const historyPoll = (key, path) => loop(4000, async () => {
    const since = revs[key] ? `&since=${encodeURIComponent(revs[key])}` : '';
    const r = await timed(`${server.base}${path}${since}`, H());
    if (r.json?.rev) revs[key] = r.json.rev;
    add(r.json?.unchanged ? `${key}.unchanged` : key, r.ms);
  });
  const tasks = [
    loop(250, async () => { const r = await timed(`${server.base}/api/health`); healths.push(r.ms); healthMax = Math.max(healthMax, r.ms); }),
    historyPoll('chatHistory', `/api/agent/chat-history?claudeId=${CHILD}`),
    historyPoll('teammateHistory', `/api/agent/teammate-history?claudeId=${CHILD}&session=${TEAMMATE}&launched=1`),
    // A transcript that does not grow: the only place an `unchanged` answer can be seen.
    historyPoll('idleHistory', `/api/agent/chat-history?claudeId=${BIG}`),
    ...[CHILD, TEAMMATE, BIG, SUPER].map((id) => loop(15_000, async () => add('sessionStats', (await timed(`${server.base}/api/agent/session-stats?claudeId=${id}`, H())).ms))),
    ...[0, 1, 2].map(() => loop(5000, async () => add('superState', (await timed(`${server.base}/api/super/state`, H())).ms))),
    loop(3000, async () => add('superQuestions', (await timed(`${server.base}/api/agent/super-questions`, H())).ms)),
    ...['proj', 'b', 'c'].flatMap((v) => [
      loop(15_000, async () => add('agents', (await timed(`${server.base}/api/agents`, H(v))).ms)),
      loop(15_000, async () => add('automations', (await timed(`${server.base}/api/automations`, H(v))).ms)),
      loop(15_000, async () => add('threads', (await timed(`${server.base}/api/automations/threads`, H(v))).ms)),
    ]),
    loop(15_000, async () => add('tasks', (await timed(`${server.base}/api/tasks`, H())).ms)),
    loop(60_000, async () => add('stats', (await timed(`${server.base}/api/agent/stats`, H())).ms)),
  ];
  await Promise.all([...tasks, ...growers]);
  stop = true;
  watcher.close();
  numbers.cpu = await finishProfile();
  numbers.writes = { superRecordRenames: renames };
  numbers.loop = { healthMaxMs: Math.round(healthMax), health: stats(healths) };
  numbers.polls = Object.fromEntries(Object.entries(samples).map(([k, v]) => [k, k === 'errors' ? v.length : stats(v)]));

  // Each endpoint alone, 5 times in a row with nothing else in flight: what one request costs,
  // apart from the wait behind the others the UI sends at the same moment.
  const solo = {
    chatHistory: `/api/agent/chat-history?claudeId=${CHILD}`,
    sessionStats: `/api/agent/session-stats?claudeId=${BIG}`,
    superState: '/api/super/state',
    superQuestions: '/api/agent/super-questions',
    agents: '/api/agents',
    automations: '/api/automations',
    threads: '/api/automations/threads',
    tasks: '/api/tasks',
  };
  numbers.solo = {};
  for (const [k, path] of Object.entries(solo)) {
    const ms = [];
    for (let i = 0; i < 5; i++) ms.push((await timed(`${server.base}${path}`, H())).ms);
    numbers.solo[k] = stats(ms);
  }
  const rss = spawnSync('ps', ['-o', 'rss=', '-p', String(server.srv.pid)], { encoding: 'utf-8' });
  numbers.serverRssMb = Math.round(Number(rss.stdout.trim()) / 1024) || null;

  // The registry after one approval write.
  cli(['agents', 'create', 'gen-agent-final', '--title', 'Final', '--prompt', 'A generated agent.'], join(PROJ, '_dream_context'));
  try {
    const reg = JSON.parse(readFileSync(join(HOME, '.dreamcontext', 'automations.json'), 'utf-8'));
    const keys = Object.keys(reg.projects ?? {});
    numbers.registry = { entries: keys.length, vanishedScratch: keys.filter((k) => k.startsWith('/var/folders/zz/gen')).length, real: keys.filter((k) => !k.startsWith('/var/folders/zz/gen')).length };
  } catch (e) { numbers.registry = { error: String(e) }; }

  server.srv.kill('SIGTERM');
  await sleep(800);
  try { server.srv.kill('SIGKILL'); } catch { /* gone */ }

  // super read: the module as this tree has it (or DC_TAIL_MODULE, a bundle of the BEFORE tree),
  // timed alone (120 s ceiling).
  let mod = process.env.DC_TAIL_MODULE ? join(REPO, process.env.DC_TAIL_MODULE) : join(OUT, 'transcript-tail.mjs');
  if (!process.env.DC_TAIL_MODULE) {
    spawnSync(join(REPO, 'node_modules', '.bin', 'esbuild'), [join(REPO, 'src', 'lib', 'super', 'transcript-tail.ts'), '--bundle', '--platform=node', '--format=esm', `--outfile=${mod}`, '--log-level=warning'], { encoding: 'utf-8' });
  }
  const probe = join(OUT, 'read-probe.mjs');
  writeFileSync(probe, `import { readLastReply } from ${JSON.stringify(mod)};\nconst t0 = performance.now();\nconst r = await readLastReply(process.argv[2]);\nconsole.log(JSON.stringify({ ms: Math.round(performance.now() - t0), found: !!r.text }));\n`);
  const rr = spawnSync(process.execPath, [probe, files.big], { encoding: 'utf-8', timeout: 120_000 });
  try { numbers.read = JSON.parse(rr.stdout.trim().split('\n').pop()); } catch { numbers.read = { ms: rr.error ? 120_000 : null, timedOut: !!rr.error, out: (rr.stdout + rr.stderr).slice(-400) }; }

  writeFileSync(join(OUT, 'numbers.json'), `${JSON.stringify(numbers, null, 2)}\n`);
  console.log(JSON.stringify(numbers, null, 2));

  const p = numbers.polls;
  const p95 = (k) => p[k]?.p95 ?? Infinity;
  check('chat-history re-poll p95 ≤ 60 ms', p95('chatHistory') <= 60 || (p.chatHistory?.n ?? 0) === 0 && p95('chatHistory.unchanged') <= 60, `${p.chatHistory?.p95 ?? '-'} ms (n ${p.chatHistory?.n ?? 0})`);
  check('teammate-history re-poll p95 ≤ 60 ms', p95('teammateHistory') <= 60, `${p.teammateHistory?.p95 ?? '-'} ms (n ${p.teammateHistory?.n ?? 0})`);
  const unchangedKeys = ['chatHistory.unchanged', 'teammateHistory.unchanged', 'idleHistory.unchanged'];
  check('unchanged p95 ≤ 10 ms', Math.max(...unchangedKeys.map((k) => p[k]?.p95 ?? 0)) <= 10 && unchangedKeys.reduce((n, k) => n + (p[k]?.n ?? 0), 0) > 0, unchangedKeys.map((k) => `${p[k]?.p95 ?? '-'}`).join(' / ') + ' ms');
  check('event loop longest wait ≤ 150 ms', numbers.loop.healthMaxMs <= 150, `${numbers.loop.healthMaxMs} ms`);
  check('session-stats p95 ≤ 50 ms', p95('sessionStats') <= 50, `${p.sessionStats?.p95} ms`);
  check('super/state p95 ≤ 15 ms', p95('superState') <= 15, `${p.superState?.p95} ms`);
  check('super-questions p95 ≤ 8 ms', p95('superQuestions') <= 8, `${p.superQuestions?.p95} ms`);
  for (const k of ['agents', 'automations', 'threads']) check(`${k} p95 ≤ 40 ms`, p95(k) <= 40, `${p[k]?.p95} ms`);
  check('tasks p95 ≤ 150 ms', p95('tasks') <= 150, `${p.tasks?.p95} ms`);
  check('Super record writes while idle = 0', renames === 0, `${renames}`);
  check('super read ≤ 3 s', (numbers.read?.ms ?? Infinity) <= 3000 && numbers.read?.found === true, `${numbers.read?.ms} ms, found ${numbers.read?.found}`);
  check('server CPU ≤ 10 %', numbers.cpu.busyPct <= 10, `${numbers.cpu.busyPct} %`);
  check('registry: vanished scratch roots gone, the real ones kept', numbers.registry?.vanishedScratch === 0 && (numbers.registry?.real ?? 0) >= 1, JSON.stringify(numbers.registry));
  check('no request errors', !p.errors, `${p.errors ?? 0}`);
  rmSync(SCRATCH, { recursive: true, force: true });
  process.exit(results.every((r) => r.ok) ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(2); });
