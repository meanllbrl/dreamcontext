#!/usr/bin/env node
/**
 * What the big JSON caches cost, BEFORE and AFTER plan dev-json-bolme (perf sweep K4): the prompt hook with
 * the app's server running and without it, the server's shortlist and memory, the bytes one task edit and
 * one embedding refresh write, and recall equality on a frozen turn set.
 *
 * Everything runs on a FROZEN COPY of a real brain (BIG_JSON_BRAIN, copied once minus tmp/ and marketing/;
 * both phases start from the same copy, so AFTER starts as an upgraded vault: v5 corpus cache + cache.json).
 * Scratch HOME; models linked from ~/.dreamcontext/models; the judge is a stub script (no model call, no
 * spend) that records the SHA-256 of the prompt it was given. Hooks run the exact installed command through
 * `sh -c` under `/usr/bin/time -l`. A preload (`--import`) pins the clock to a fixed origin (it still
 * advances) and records which cache files the hook process opens. Never touches the real vault, the real
 * ~/.claude or the running app. Turn text is never written to any output: only hashes and ids.
 *
 * Usage:
 *   BIG_JSON_BRAIN=~/projects/x/_dream_context DC_VERIFY_PHASE=before DC_VERIFY_DIST=tmp/big-json-dist/before/index.js node scripts/verify/big-json-load.mjs
 *   BIG_JSON_BRAIN=… node scripts/verify/big-json-load.mjs          # PHASE=after, dist/index.js; thresholds enforced
 *
 * Env:
 *   BIG_JSON_BRAIN   the `_dream_context` to freeze (needed the first time only)
 *   BIG_JSON_RUNS    hook runs per scenario (default 20)
 *   BIG_JSON_GOLD    the parity turn set (default ~/.dreamcontext/eval-frozen/dc-202611/gold/train.jsonl);
 *                    BIG_JSON_PARITY=0 skips parity
 *   BIG_JSON_IDLE_WAIT_S  how long to watch the server let go after its last request (default 150)
 *   BIG_JSON_ENFORCE_ONLY=1  re-judge the recorded numbers (no measuring)
 *
 * Plan hafiza-sureci (C8), PHASE=after: warm memory is the server plus its recall worker; the idle wait
 * runs three times: (a) after shortlist traffic, (b1) after the server's own rare paths (taxonomy,
 * recall options, a filed task, the Haiku fallback, a 20-image board), (b2) on a second server whose
 * worker can never start (DC_VERIFY + DC_RECALL_WORKER_ENTRY); each wants no worker and the server
 * <= base + 120 MB. lsof shows the server never maps onnxruntime or libvips. The first shortlist after
 * the worker left and a SIGKILL mid-call (503, the hook recalls itself, the next is 200) are judged too.
 *
 * Output: tmp/verify-big-json-load/<phase>/numbers.json and parity.json. PHASE=after exits 1 on a failed threshold.
 */
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, chmodSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { deflateSync } from 'node:zlib';
import { homedir, loadavg, tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { PHASE, distIndex, scratchDir, shotsDir } from './lib/measure.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DIST = distIndex(REPO);
const OUT = shotsDir(REPO, 'big-json-load');
const SCRATCH = scratchDir('dc-big-json');
const FIXTURES = join(tmpdir(), 'dc-big-json-fixtures');
const RUNS = Number(process.env.BIG_JSON_RUNS || 20);
const GOLD = process.env.BIG_JSON_GOLD || join(homedir(), '.dreamcontext', 'eval-frozen', 'dc-202611', 'gold', 'train.jsonl');
const IDLE_WAIT_S = Number(process.env.BIG_JSON_IDLE_WAIT_S || 150);
const NOW_MS = Date.parse('2026-11-30T12:00:00.000Z');
const PROMPT = 'how does the recall cache split into buckets, and when is the old embedding cache imported?';
const log = (...a) => console.log('[big-json]', ...a);

const pct = (xs, p) => {
  const s = [...xs].filter(Number.isFinite).sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))] : NaN;
};
const r1 = (x) => Math.round(x * 10) / 10;
const r3 = (x) => Math.round(x * 1000) / 1000;
const sha = (s) => createHash('sha256').update(s).digest('hex').slice(0, 16);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ─── Fixture + scratch ────────────────────────────────────────────────────────

function ensureFixture() {
  const brain = join(FIXTURES, 'brain', '_dream_context');
  if (!existsSync(brain)) {
    if (!process.env.BIG_JSON_BRAIN) throw new Error('no frozen brain yet: set BIG_JSON_BRAIN to the _dream_context to freeze');
    log(`freezing ${process.env.BIG_JSON_BRAIN}`);
    mkdirSync(dirname(brain), { recursive: true });
    execFileSync('rsync', ['-a', '--exclude', '/tmp/', '--exclude', '/marketing/', '--exclude', '.DS_Store', '--exclude', '/.recall-cache/v9/', '--exclude', '/.embeddings/e5/',
      `${process.env.BIG_JSON_BRAIN.replace(/\/$/, '')}/`, `${brain}/`]);
  }
  return brain;
}

const PRELOAD = String.raw`
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const FIXED = Number(process.env.BIG_JSON_NOW_MS);
if (FIXED) {
  const t0 = performance.now();
  const Real = Date;
  const now = () => Math.floor(FIXED + (performance.now() - t0));
  class FixedDate extends Real {
    constructor(...a) { if (a.length === 0) super(now()); else super(...a); }
    static now() { return now(); }
  }
  globalThis.Date = FixedDate;
}
const OUT = process.env.BIG_JSON_SPY_OUT;
// K4-1 names these: the corpus cache, the e5 store, the old cache.json, the cloud vectors and any model file.
const RE = /\.recall-cache|\.embeddings\/(e5|cache\.json)|voyage-4\.f32|\/models\//;
const seen = new Set();
const note = (p) => { try { const s = String(p); if (RE.test(s)) seen.add(s); } catch {} };
for (const name of ['openSync', 'readFileSync', 'open', 'readFile', 'createReadStream']) {
  const orig = fs[name];
  if (typeof orig !== 'function') continue;
  fs[name] = function (p, ...rest) { note(p); return orig.call(this, p, ...rest); };
}
for (const name of ['open', 'readFile']) {
  const orig = fs.promises[name];
  fs.promises[name] = function (p, ...rest) { note(p); return orig.call(this, p, ...rest); };
}
syncBuiltinESMExports();
if (OUT) process.on('exit', () => {
  try { fs.appendFileSync(OUT, JSON.stringify({ pid: process.pid, argv: process.argv.slice(2, 4).join(' '), opened: [...seen] }) + '\n'); } catch {}
});
`;

function hookEnv(home) {
  const nodeBin = dirname(process.execPath);
  return {
    HOME: home,
    USER: process.env.USER || 'fixture',
    LANG: 'en_US.UTF-8',
    SHELL: '/bin/sh',
    PATH: [join(SCRATCH, 'prefix', 'bin'), nodeBin, '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':'),
    TMPDIR: join(SCRATCH, 'tmp') + '/',
    npm_config_prefix: join(SCRATCH, 'prefix'),
    npm_config_cache: join(homedir(), '.npm'),
    npm_config_update_notifier: 'false',
    DREAMCONTEXT_VERSION_CHECK: '0',
    DREAMCONTEXT_AUTO_UPGRADE: '0',
    DREAMCONTEXT_AUTO_DASHBOARD: '0',
    DREAMCONTEXT_RECALL_MODE: 'hybrid',
    DREAMCONTEXT_SERVER_PID: String(process.pid),
    DREAMCONTEXT_DASHBOARD_PORT: '1',
    DREAMCONTEXT_RECALL_JUDGE_BIN: join(SCRATCH, 'judge.sh'),
  };
}

function setupScratch(brain) {
  rmSync(SCRATCH, { recursive: true, force: true });
  const home = join(SCRATCH, 'home');
  const proj = join(SCRATCH, 'proj');
  for (const d of [home, proj, join(SCRATCH, 'tmp'), join(SCRATCH, 'transcripts'), join(SCRATCH, 'prefix', 'bin'), join(SCRATCH, 'prefix', 'lib', 'node_modules', 'dreamcontext')]) mkdirSync(d, { recursive: true });
  const pkgDir = join(SCRATCH, 'prefix', 'lib', 'node_modules', 'dreamcontext');
  cpSync(join(REPO, 'package.json'), join(pkgDir, 'package.json'));
  symlinkSync(dirname(DIST), join(pkgDir, 'dist'));
  symlinkSync(join('..', 'lib', 'node_modules', 'dreamcontext', 'dist', basename(DIST)), join(SCRATCH, 'prefix', 'bin', 'dreamcontext'));
  const models = join(homedir(), '.dreamcontext', 'models');
  if (existsSync(models)) {
    mkdirSync(join(home, '.dreamcontext'), { recursive: true });
    symlinkSync(models, join(home, '.dreamcontext', 'models'));
  }
  execFileSync('rsync', ['-a', `${brain}/`, `${join(proj, '_dream_context')}/`]);
  writeFileSync(join(proj, 'README.md'), '# scratch project\n');
  // The judge stub: the prompt's hash to the log, then a fixed answer (the first three candidates, must).
  const judgeLog = join(SCRATCH, 'judge.log');
  writeFileSync(join(SCRATCH, 'judge.sh'), `#!/bin/sh\nshasum -a 256 | cut -c1-16 >> '${judgeLog}'\nprintf '%s' '${JSON.stringify({ result: 'c0: needed\nc1: helps\n{"c0": 2, "c1": 1, "c2": 1}', total_cost_usd: 0, is_error: false })}'\n`);
  chmodSync(join(SCRATCH, 'judge.sh'), 0o755);
  writeFileSync(join(SCRATCH, 'preload.mjs'), PRELOAD);
  const spyOut = join(SCRATCH, 'spy.jsonl');
  const env = {
    ...hookEnv(home), CLAUDE_PROJECT_DIR: proj,
    BIG_JSON_NOW_MS: String(NOW_MS), BIG_JSON_SPY_OUT: spyOut,
    NODE_OPTIONS: `--import ${pathToFileURL(join(SCRATCH, 'preload.mjs')).href}`,
  };
  execFileSync(process.execPath, [DIST, 'install-skill', '--platforms', 'claude'], { cwd: proj, env: { ...env, NODE_OPTIONS: '' }, stdio: 'ignore' });
  const settings = JSON.parse(readFileSync(join(proj, '.claude', 'settings.json'), 'utf-8'));
  let command = null;
  for (const g of settings.hooks?.UserPromptSubmit ?? []) for (const h of g.hooks ?? []) if (/dreamcontext hook user-prompt-submit\b/.test(h.command ?? '')) command = h.command;
  if (!command) throw new Error('no installed UserPromptSubmit command');
  return { home, proj, ctx: join(proj, '_dream_context'), env, command, judgeLog, spyOut };
}

// ─── Running ──────────────────────────────────────────────────────────────────

let seq = 0;
function runHook(s, env, prompt) {
  const id = `bigjson${String(seq++).padStart(4, '0')}-0000-4000-8000-${String(seq).padStart(12, '0')}`;
  const tp = join(SCRATCH, 'transcripts', `${id}.jsonl`);
  writeFileSync(tp, '');
  const tfile = join(SCRATCH, 'tmp', `time-${seq}.txt`);
  writeFileSync(s.spyOut, '');
  const judgeBefore = existsSync(s.judgeLog) ? readFileSync(s.judgeLog, 'utf-8').split('\n').filter(Boolean).length : 0;
  return new Promise((done) => {
    const t0 = performance.now();
    const child = spawn('/usr/bin/time', ['-l', '-o', tfile, 'sh', '-c', s.command], { cwd: s.proj, env, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', () => {});
    child.stdin.end(JSON.stringify({ session_id: id, transcript_path: tp, cwd: s.proj, hook_event_name: 'UserPromptSubmit', prompt }));
    child.on('close', (code) => {
      const wallMs = performance.now() - t0;
      let cpuSec = NaN;
      let rssMB = NaN;
      try {
        const t = readFileSync(tfile, 'utf-8');
        const m = t.match(/([\d.]+)\s+real\s+([\d.]+)\s+user\s+([\d.]+)\s+sys/);
        if (m) cpuSec = Number(m[2]) + Number(m[3]);
        const r = t.match(/(\d+)\s+maximum resident set size/);
        if (r) rssMB = Number(r[1]) / (1024 * 1024);
      } catch { /* stays NaN */ }
      const lines = existsSync(s.judgeLog) ? readFileSync(s.judgeLog, 'utf-8').split('\n').filter(Boolean) : [];
      const judgePrompt = lines.length > judgeBefore ? lines[lines.length - 1] : null;
      const spy = readFileSync(s.spyOut, 'utf-8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
      const opened = [...new Set(spy.filter((x) => /hook/.test(x.argv)).flatMap((x) => x.opened))];
      done({ code, stdout, wallMs, cpuSec, rssMB, judgePrompt, opened });
    });
  });
}

function summarize(runs) {
  return {
    n: runs.length,
    wallMs: { p50: r1(pct(runs.map((r) => r.wallMs), 50)), p95: r1(pct(runs.map((r) => r.wallMs), 95)) },
    cpuSec: { p50: r3(pct(runs.map((r) => r.cpuSec), 50)), p95: r3(pct(runs.map((r) => r.cpuSec), 95)), max: r3(Math.max(...runs.map((r) => r.cpuSec).filter(Number.isFinite))) },
    rssMB: { p50: r1(pct(runs.map((r) => r.rssMB), 50)), max: r1(Math.max(...runs.map((r) => r.rssMB).filter(Number.isFinite))) },
    exitCodes: [...new Set(runs.map((r) => r.code))],
    opened: [...new Set(runs.flatMap((r) => r.opened.map((p) => p.replace(SCRATCH, '<scratch>'))))].slice(0, 20),
    judged: runs.filter((r) => r.judgePrompt).length,
  };
}

async function measureHooks(label, s, env, n) {
  const runs = [];
  for (let i = 0; i < n; i++) runs.push(await runHook(s, env, PROMPT));
  const sm = summarize(runs);
  log(`${label.padEnd(22)} wall p50 ${sm.wallMs.p50} p95 ${sm.wallMs.p95} ms · cpu p50 ${sm.cpuSec.p50} max ${sm.cpuSec.max} s · rss p50 ${sm.rssMB.p50} max ${sm.rssMB.max} MB · judged ${sm.judged}/${n} · opened ${sm.opened.length}`);
  return sm;
}

function freePort() {
  return new Promise((res, rej) => {
    const srv = createServer();
    srv.once('error', rej);
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => res(port)); });
  });
}

function psOf(pid) {
  try {
    const [rss, time] = execFileSync('ps', ['-o', 'rss=,time=', '-p', String(pid)], { encoding: 'utf-8' }).trim().split(/\s+/);
    return { rssMB: r1(Number(rss) / 1024), cpuSec: time.split(':').map(Number).reduce((a, x) => a * 60 + x, 0) };
  } catch {
    return { rssMB: NaN, cpuSec: NaN };
  }
}

/** macOS phys_footprint (what Activity Monitor shows): unlike ps RSS it leaves out pages malloc freed but still maps. */
function footprintOf(pid) {
  try {
    const m = /Footprint: ([\d.]+) (KB|MB|GB)/.exec(execFileSync('footprint', ['-p', String(pid)], { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] }));
    return m ? r1(Number(m[1]) * ({ KB: 1 / 1024, MB: 1, GB: 1024 })[m[2]]) : NaN;
  } catch { return NaN; }
}

// ─── The recall worker (plan hafiza-sureci C8) ────────────────────────────────

/** Every process: pid → { ppid, rssMB, command }. */
function psAll() {
  const out = new Map();
  try {
    for (const line of execFileSync('ps', ['-A', '-o', 'pid=,ppid=,rss=,command='], { encoding: 'utf-8', maxBuffer: 1 << 26 }).split('\n')) {
      const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(line);
      if (m) out.set(Number(m[1]), { ppid: Number(m[2]), rssMB: r1(Number(m[3]) / 1024), command: m[4] });
    }
  } catch { /* no ps: empty */ }
  return out;
}

/** The server's recall worker (its child running recall-worker.js), or null. */
function workerOf(serverPid) {
  for (const [pid, p] of psAll()) if (p.ppid === serverPid && /recall-worker\.js/.test(p.command)) return { pid, rssMB: p.rssMB };
  return null;
}

/** RSS of the server and of its worker, apart and summed (C8: warm memory is the tree). */
function treeRss(serverPid) {
  const server = psOf(serverPid).rssMB;
  const w = workerOf(serverPid);
  return { serverMB: server, workerMB: w ? w.rssMB : 0, workerPid: w ? w.pid : null, totalMB: r1(server + (w ? w.rssMB : 0)) };
}

/** Native model or image libraries the process maps (criterion 4: the server never does). */
function nativesOf(pid) {
  try {
    const out = execFileSync('lsof', ['-p', String(pid)], { encoding: 'utf-8', maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'ignore'] });
    return [...new Set(out.split('\n').filter((l) => /onnxruntime|libvips/i.test(l)).map((l) => basename(l.trim().split(/\s+/).pop())))];
  } catch { return ['lsof failed']; }
}

/** CPU seconds of `pid` so far (ps `time`), NaN when gone. */
const cpuOf = (pid) => psOf(pid).cpuSec;

/**
 * Kill the worker while it is busy with `work` (a request or a hook started here): SIGKILL by pid
 * as soon as its CPU time moves (nothing else talks to it). Returns what `work` resolved to and
 * whether the kill landed mid-call.
 */
async function killWorkerDuring(serverPid, work) {
  const w = workerOf(serverPid);
  if (!w) return { result: await work(), killed: false, reason: 'no worker' };
  const cpu0 = cpuOf(w.pid);
  let killed = false;
  let stop = false;
  const watch = (async () => {
    const end = Date.now() + 15_000;
    while (!stop && Date.now() < end) {
      const c = cpuOf(w.pid);
      if (!Number.isFinite(c)) return;
      if (c > cpu0) { try { process.kill(w.pid, 'SIGKILL'); killed = true; } catch { /* gone */ } return; }
      await sleep(5);
    }
  })();
  const result = await work();
  stop = true;
  await watch;
  return { result, killed };
}

/** Wait (up to `ms`) until the server has no worker; how long that took, or null. */
async function workerGone(serverPid, ms) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (!workerOf(serverPid)) return Date.now() - t0; await sleep(1000); }
  return workerOf(serverPid) ? null : Date.now() - t0;
}

/**
 * The idle wait after the last request (DC_RECALL_IDLE_MS=60000): the server RSS every 10 s for
 * IDLE_WAIT_S, then the last value, the footprint beside it, and whether a worker is still there.
 */
async function idleWatch(srv, label) {
  const t0 = Date.now();
  const trail = [];
  while (Date.now() - t0 < IDLE_WAIT_S * 1000) {
    await sleep(10_000);
    trail.push(psOf(srv.pid).rssMB);
  }
  const w = workerOf(srv.pid);
  const out = { rssMB: trail[trail.length - 1], footprintMB: footprintOf(srv.pid), trail, worker: w ? { pid: w.pid, rssMB: w.rssMB } : null };
  log(`idle (${label}) after ${IDLE_WAIT_S} s: server ${out.rssMB} MB rss, ${out.footprintMB} MB footprint, worker ${w ? `still up (${w.rssMB} MB)` : 'gone'}`);
  return out;
}

/** A width x height RGB PNG of noise (sharp has real work to do); no image library here. */
function noisePng(width, height, seed) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((width * 3 + 1) * height);
  let x = seed * 2654435761 >>> 0;
  for (let i = 0; i < raw.length; i++) { if (i % (width * 3 + 1) === 0) { raw[i] = 0; continue; } x = (x * 1103515245 + 12345) >>> 0; raw[i] = x >>> 24; }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** A knowledge page holding `n` embedded images (Excalidraw's `fileId: [[path]]` lines); its slug. */
function writeBoard(s, n) {
  const dir = join(s.proj, 'bigjson-board-assets');
  mkdirSync(dir, { recursive: true });
  const lines = [];
  for (let i = 0; i < n; i++) {
    writeFileSync(join(dir, `shot-${i}.png`), noisePng(640, 480, i + 1));
    lines.push(`${(0xabcdef00 + i).toString(16)}: [[bigjson-board-assets/shot-${i}.png]]`);
  }
  writeFileSync(join(s.ctx, 'knowledge', 'zz-bigjson-board.md'), `---\nname: zz-bigjson-board\ndescription: a measured board with ${n} images\n---\n## Embedded Files\n${lines.join('\n')}\n`);
  return 'zz-bigjson-board';
}

/**
 * C8(b): the server's own rare recall paths (they build corpora in the server, not the worker):
 * the taxonomy, the Settings recall options, a task filed from the board (its similarity check),
 * the Haiku search (no claude here: its keyword fallback), and a 20-image board. The Assistant's
 * cross-vault search is not asked: its route takes a per-boot token the server hands only to the
 * Assistant chat; its corpus comes from buildCorpusCached (the corpus-cache and shard-store memos).
 */
async function rarePaths(srv, slug, label) {
  const st = {};
  const get = async (k, path) => { try { const r = await fetch(`${srv.base}${path}`); await r.arrayBuffer(); st[k] = r.status; } catch { st[k] = 'error'; } };
  await get('taxonomy', '/api/taxonomy');
  await get('recallOptions', '/api/recall/options');
  try {
    const r = await fetch(`${srv.base}/api/tasks`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: `zz bigjson measured task ${label}`, description: 'a task filed from the board by the measurement', why: 'the measurement files one task to exercise the similarity check' }) });
    await r.arrayBuffer();
    st.taskFiled = r.status;
  } catch { st.taskFiled = 'error'; }
  try {
    const r = await fetch(`${srv.base}/api/recall/haiku?q=${encodeURIComponent('recall cache buckets')}`);
    const j = await r.json();
    st.haiku = `${r.status} ${j.mode}`;
  } catch { st.haiku = 'error'; }
  try {
    const r = await fetch(`${srv.base}/api/knowledge-assets/${slug}`);
    const j = await r.json();
    st.board = `${r.status} ${Object.keys(j.files ?? {}).length} files`;
  } catch { st.board = 'error'; }
  return st;
}

async function startServer(s, extraEnv = {}) {
  const port = await freePort();
  mkdirSync(join(s.home, '.dreamcontext'), { recursive: true });
  writeFileSync(join(s.home, '.dreamcontext', 'vaults.json'), JSON.stringify({ vaults: [{ name: 'bigjson', path: s.proj }] }, null, 2));
  // A `claude` that always fails, first on the server's PATH: the Haiku search never reaches a model.
  const fakeBin = join(SCRATCH, 'fakebin');
  mkdirSync(fakeBin, { recursive: true });
  writeFileSync(join(fakeBin, 'claude'), '#!/bin/sh\nexit 1\n');
  chmodSync(join(fakeBin, 'claude'), 0o755);
  const env = { ...s.env, PATH: `${fakeBin}:${s.env.PATH}`, NODE_OPTIONS: '', DC_RECALL_IDLE_MS: '60000', ...extraEnv };
  const child = spawn(process.execPath, [...(s.serverNodeArgs ?? []), DIST, 'dashboard', '--port', String(port), '--no-open', '--vault', 'bigjson'], { cwd: s.proj, env, stdio: ['ignore', 'ignore', 'ignore'] });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 300; i++) {
    try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* not up */ }
    await sleep(200);
  }
  await sleep(3000); // let start-up work settle before the idle baseline
  return {
    port, pid: child.pid, base,
    async stop() {
      child.kill('SIGTERM');
      await new Promise((r) => { child.once('exit', r); setTimeout(r, 5000); });
      rmSync(join(s.home, '.dreamcontext', 'vaults.json'), { force: true });
    },
  };
}

async function shortlistOnce(srv, s, search) {
  const t0 = performance.now();
  const r = await fetch(`${srv.base}/api/recall/prompt`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ kind: 'shortlist', search, prev: null, root: s.ctx, tier: 'local', now: new Date(NOW_MS).toISOString() }),
  });
  await r.text();
  return { status: r.status, ms: performance.now() - t0 };
}

/** The server's loop: a health request every 250 ms while `work` runs; the longest answer is the gap. */
async function withLoopProbe(srv, work) {
  let stop = false;
  let maxMs = 0;
  const probe = (async () => {
    while (!stop) {
      const t0 = performance.now();
      try { await (await fetch(`${srv.base}/api/health`)).text(); } catch { /* down */ }
      maxMs = Math.max(maxMs, performance.now() - t0);
      await sleep(250);
    }
  })();
  const result = await work();
  stop = true;
  await probe;
  return { result, loopMaxMs: r1(maxMs) };
}

/** Bytes of files under `dir` that are new or changed since `before` (a name→size:mtime map). */
function listing(dir) {
  const out = new Map();
  const walk = (d) => {
    let names = [];
    try { names = readdirSync(d); } catch { return; }
    for (const n of names) {
      const p = join(d, n);
      const st = lstatSync(p);
      if (st.isDirectory()) walk(p);
      else if (st.isFile()) out.set(relative(dir, p), `${st.size}:${st.mtimeMs}:${st.ino}`);
    }
  };
  walk(dir);
  return out;
}
function writtenSince(dir, before, filter = () => true) {
  let bytes = 0;
  const files = [];
  for (const [rel, sig] of listing(dir)) {
    if (!filter(rel) || before.get(rel) === sig) continue;
    bytes += Number(sig.split(':')[0]);
    files.push(rel);
  }
  return { bytes, mb: r3(bytes / 1e6), files: files.length, buckets: files.filter((f) => /(^|\/)s\d+-.*\.json$/.test(f)).length };
}

// ─── Parity ───────────────────────────────────────────────────────────────────

/** The parts of the hook's output recall decides: the recall block and the AI Team lines (timings stripped). */
function recallPart(stdout) {
  let text = stdout;
  try { const j = JSON.parse(stdout); text = j?.hookSpecificOutput?.additionalContext ?? stdout; } catch { /* plain */ }
  const lines = text.split('\n');
  const keep = [];
  let inBlock = false;
  for (const l of lines) {
    if (/^— Memory recall/.test(l)) inBlock = true;
    else if (inBlock && l.trim() === '') inBlock = false;
    if (inBlock || /AI Team|ai-team|teammate/i.test(l)) keep.push(l.replace(/\d+(\.\d+)?\s?ms\b/g, '#ms'));
  }
  return keep.join('\n');
}

async function parity(s, srv) {
  if (process.env.BIG_JSON_PARITY === '0' || !existsSync(GOLD)) return null;
  const turns = readFileSync(GOLD, 'utf-8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((t) => typeof t.text === 'string');
  const out = {};
  for (const t of turns) {
    const own = await runHook(s, s.env, t.text);
    const row = { inHook: own.judgePrompt, inHookOut: sha(recallPart(own.stdout)) };
    if (srv) {
      const via = await runHook(s, { ...s.env, DREAMCONTEXT_DASHBOARD_PORT: String(srv.port) }, t.text);
      row.server = via.judgePrompt;
      row.serverOut = sha(recallPart(via.stdout));
    }
    out[t.id] = row;
  }
  const recall = {};
  for (const t of turns.slice(0, 30)) {
    try {
      const raw = execFileSync(process.execPath, [DIST, 'memory', 'recall', t.text.slice(0, 300), '--json', '--top', '10'], { cwd: s.proj, env: { ...s.env, NODE_OPTIONS: s.env.NODE_OPTIONS }, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] });
      const j = JSON.parse(raw);
      const hits = (Array.isArray(j) ? j : j.hits ?? j.results ?? []).map((h) => h.relPath ?? h.path ?? h.doc?.relPath ?? '');
      recall[t.id] = sha(hits.join('\n'));
    } catch {
      recall[t.id] = 'error';
    }
  }
  log(`parity: ${Object.keys(out).length} turns, ${Object.keys(recall).length} memory recall queries`);
  return { turns: out, recall };
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  if (process.env.BIG_JSON_ENFORCE_ONLY === '1') return enforce();
  if (process.env.BIG_JSON_EDITS_ONLY === '1') return editsOnly();
  if (process.env.BIG_JSON_PROFILE === '1') return profileServer();
  if (process.env.BIG_JSON_MEMORY === '1') return memoryOnly();
  if (!existsSync(DIST)) throw new Error(`no build at ${DIST}`);
  mkdirSync(OUT, { recursive: true });
  const brain = ensureFixture();
  const s = setupScratch(brain);
  log(`phase ${PHASE}, dist ${relative(REPO, DIST)}, load ${loadavg().map(r1).join(' ')}`);
  const numbers = { phase: PHASE, dist: relative(REPO, DIST), load: loadavg().map(r1), at: new Date().toISOString() };

  // K4-2: no server. The first run builds the caches (v6 + the e5 import AFTER); reported apart.
  const first = await runHook(s, s.env, PROMPT);
  numbers.firstHookNoServer = { wallMs: r1(first.wallMs), cpuSec: r3(first.cpuSec), rssMB: r1(first.rssMB) };
  log(`first hook (cold caches): ${numbers.firstHookNoServer.wallMs} ms, ${numbers.firstHookNoServer.cpuSec} s cpu`);
  numbers.hookNoServer = await measureHooks('hook, no server', s, s.env, RUNS);

  // K4-1 / K4-3: with the app's server.
  const srv = await startServer(s);
  numbers.server = { idleBaseRssMB: psOf(srv.pid).rssMB, idleBaseFootprintMB: footprintOf(srv.pid) };
  numbers.natives = { base: nativesOf(srv.pid) };
  const env = { ...s.env, DREAMCONTEXT_DASHBOARD_PORT: String(srv.port) };
  const w0 = performance.now();
  await runHook(s, env, PROMPT);
  numbers.server.firstRequestMs = r1(performance.now() - w0);
  const cpu0 = psOf(srv.pid).cpuSec;
  numbers.hookWithServer = await measureHooks('hook, server up', s, env, RUNS);
  numbers.hookWithServer.serverCpuSec = r3(psOf(srv.pid).cpuSec - cpu0);

  const probe = await withLoopProbe(srv, async () => {
    const xs = [];
    for (let i = 0; i < RUNS; i++) xs.push(await shortlistOnce(srv, s, `${PROMPT} ${i % 4}`));
    return xs;
  });
  numbers.server.shortlist = {
    statuses: [...new Set(probe.result.map((x) => x.status))],
    p50Ms: r1(pct(probe.result.map((x) => x.ms), 50)), p95Ms: r1(pct(probe.result.map((x) => x.ms), 95)), loopMaxMs: probe.loopMaxMs,
  };
  // C8: warm memory is the server and its recall worker together; each is reported too.
  const warm = treeRss(srv.pid);
  numbers.server.warmRssMB = warm.totalMB;
  numbers.server.warmServerRssMB = warm.serverMB;
  numbers.server.warmWorkerRssMB = warm.workerMB;
  numbers.server.warmFootprintMB = footprintOf(srv.pid);
  numbers.natives.warm = nativesOf(srv.pid);
  log(`server: idle ${numbers.server.idleBaseRssMB} MB, warm ${warm.totalMB} MB (server ${warm.serverMB} + worker ${warm.workerMB}), shortlist p95 ${numbers.server.shortlist.p95Ms} ms (status ${numbers.server.shortlist.statuses}), loop max ${probe.loopMaxMs} ms`);

  // BEFORE has no shortlist route: its hook builds the list itself with or without a server.
  const parityRows = await parity(s, PHASE === 'before' ? null : srv);
  // Idle (a), shortlist traffic only: DC_RECALL_IDLE_MS=60000; watch the RSS after the last request.
  const idleA = await idleWatch(srv, 'a');
  numbers.server.afterIdleRssMB = idleA.rssMB;
  numbers.server.afterIdleFootprintMB = idleA.footprintMB;
  numbers.server.idleTrailMB = idleA.trail;
  numbers.server.afterIdleWorker = idleA.worker;
  numbers.natives.idle = nativesOf(srv.pid);

  if (PHASE === 'after') {
    // C8: the first shortlist after the worker left forks a new one; then a crash mid-call.
    const back = await shortlistOnce(srv, s, `${PROMPT} back`);
    numbers.server.afterExitShortlist = { status: back.status, ms: r1(back.ms) };
    log(`first shortlist after the worker left: ${back.status} in ${r1(back.ms)} ms`);
    const crashReq = await killWorkerDuring(srv.pid, () => shortlistOnce(srv, s, `${PROMPT} crash`));
    // The kill above took the worker down: one call brings a new one up, so the hook's call has a worker to lose.
    const respawn = await shortlistOnce(srv, s, `${PROMPT} respawn`);
    numbers.server.crashRespawn = { status: respawn.status, ms: r1(respawn.ms) };
    const crashHook = await killWorkerDuring(srv.pid, () => runHook(s, env, PROMPT));
    const next = await shortlistOnce(srv, s, `${PROMPT} next`);
    numbers.server.crash = {
      requestKilled: crashReq.killed, requestStatus: crashReq.result.status,
      hookKilled: crashHook.killed, hookExit: crashHook.result.code, hookPrintedRecall: /— Memory recall/.test(crashHook.result.stdout),
      nextStatus: next.status,
    };
    log(`crash: request ${crashReq.result.status} (killed ${crashReq.killed}), hook exit ${crashHook.result.code} printed recall ${numbers.server.crash.hookPrintedRecall} (killed ${crashHook.killed}), next ${next.status}`);

    // Idle (b1): the server's own rare paths, worker up, then the same idle wait.
    const slug = writeBoard(s, 20);
    numbers.rareB1 = await rarePaths(srv, slug, 'b1');
    numbers.natives.afterB = nativesOf(srv.pid);
    log(`(b1) rare paths: ${JSON.stringify(numbers.rareB1)}`);
    const idleB1 = await idleWatch(srv, 'b1');
    numbers.server.afterIdleB1RssMB = idleB1.rssMB;
    numbers.server.afterIdleB1Worker = idleB1.worker;
    numbers.server.idleB1TrailMB = idleB1.trail;
    numbers.natives.idleB1 = nativesOf(srv.pid);
  }
  await srv.stop();

  if (PHASE === 'after') {
    // Idle (b2): a server whose worker can never start (verify-only entry override): the panel
    // search, the Haiku fallback and the board all run their server-side fallbacks.
    const down = await startServer(s, { DC_VERIFY: '1', DC_RECALL_WORKER_ENTRY: join(SCRATCH, 'no-such-recall-worker.js') });
    numbers.serverDown = { idleBaseRssMB: psOf(down.pid).rssMB };
    const search = [];
    for (const q of ['recall cache buckets', 'embedding cache import', 'task filing similarity', 'board images']) {
      const r = await fetch(`${down.base}/api/recall?q=${encodeURIComponent(q)}`);
      const j = await r.json();
      search.push(`${r.status} ${j.mode}`);
    }
    numbers.serverDown.search = [...new Set(search)];
    numbers.serverDown.rare = await rarePaths(down, 'zz-bigjson-board', 'b2');
    numbers.serverDown.natives = nativesOf(down.pid);
    numbers.serverDown.health = await (await fetch(`${down.base}/api/health`)).json().then((h) => h.recallWorkerDown ?? null, () => 'error');
    log(`(b2) worker down (${numbers.serverDown.health}): search ${numbers.serverDown.search}, rare ${JSON.stringify(numbers.serverDown.rare)}`);
    const idleB2 = await idleWatch(down, 'b2');
    numbers.serverDown.afterIdleRssMB = idleB2.rssMB;
    numbers.serverDown.afterIdleWorker = idleB2.worker;
    numbers.serverDown.idleTrailMB = idleB2.trail;
    numbers.serverDown.nativesIdle = nativesOf(down.pid);
    await down.stop();
    // The board page and the filed tasks changed the corpus: one hook settles the caches, so the
    // edit measurement below sees its own edit alone.
    await runHook(s, s.env, PROMPT);
  }
  await measureEdits(s, numbers);

  writeFileSync(join(OUT, 'numbers.json'), JSON.stringify(numbers, null, 2));
  if (parityRows) writeFileSync(join(OUT, 'parity.json'), JSON.stringify(parityRows, null, 2));
  log(`wrote ${relative(REPO, OUT)}/numbers.json`);
  if (PHASE === 'after') return enforce();
  return 0;
}

/** K4-4 / K4-5: what one task edit and one embedding refresh write. */
async function measureEdits(s, numbers) {
  // K4-4: one task edit, the next hook (no server) rewrites what?
  const cacheDir = join(s.ctx, '.recall-cache');
  const task = readdirSync(join(s.ctx, 'state')).filter((f) => f.endsWith('.md') && !f.startsWith('.')).sort()[0];
  const before4 = listing(cacheDir);
  appendFileSync(join(s.ctx, 'state', task), '\n- a measured edit for the cache test\n');
  await runHook(s, s.env, PROMPT);
  numbers.taskEdit = writtenSince(cacheDir, before4);
  log(`task edit: ${numbers.taskEdit.mb} MB written in ${numbers.taskEdit.files} files (${numbers.taskEdit.buckets} buckets)`);

  // K4-5: 8 new chunks on one knowledge doc, then `embed refresh`.
  const embDir = join(s.ctx, '.embeddings');
  const kdoc = readdirSync(join(s.ctx, 'knowledge')).filter((f) => f.endsWith('.md') && !f.startsWith('.')).sort()[0];
  const sections = Array.from({ length: 8 }, (_, i) => `\n## Measured section ${i}\n\nThe bucket test adds section ${i} with its own words: orbit ${i}, tile ${i * 7}, ledger ${i * 13}.\n`).join('');
  // Settle first: the turns before leave chunks the hook's inline cap did not embed; K4-5 measures the edit alone.
  const refresh = () => execFileSync(process.execPath, [DIST, 'embed', 'refresh'], { cwd: s.proj, env: { ...s.env, NODE_OPTIONS: '' }, stdio: 'ignore', timeout: 300_000 });
  try { refresh(); } catch (err) { log(`settling embed refresh failed: ${err.message.split('\n')[0]}`); }
  appendFileSync(join(s.ctx, 'knowledge', kdoc), sections);
  const before5 = listing(embDir);
  try {
    refresh();
  } catch (err) { log(`embed refresh failed: ${err.message.split('\n')[0]}`); }
  numbers.embedRefresh = writtenSince(embDir, before5, (rel) => !/^voyage|dedup-log|space\.json/.test(rel));
  log(`embed refresh: ${numbers.embedRefresh.mb} MB written in ${numbers.embedRefresh.files} files (${numbers.embedRefresh.buckets} buckets)`);
}

/** BIG_JSON_PROFILE=1: the server under --cpu-prof, one warm-up hook, then timed shortlists; top self-time functions. */
async function profileServer() {
  const s = setupScratch(ensureFixture());
  const profDir = join(SCRATCH, 'prof');
  mkdirSync(profDir, { recursive: true });
  s.serverNodeArgs = ['--cpu-prof', `--cpu-prof-dir=${profDir}`];
  const srv = await startServer(s);
  const env = { ...s.env, DREAMCONTEXT_DASHBOARD_PORT: String(srv.port) };
  const w = await runHook(s, env, PROMPT);
  log(`warm-up hook ${r1(w.wallMs)} ms, server rss ${psOf(srv.pid).rssMB} MB`);
  for (let i = 0; i < 6; i++) {
    const x = await shortlistOnce(srv, s, `${PROMPT} ${i % 4}`);
    log(`shortlist ${i}: ${r1(x.ms)} ms (status ${x.status}), rss ${psOf(srv.pid).rssMB} MB`);
  }
  await srv.stop();
  const file = readdirSync(profDir).find((f) => f.endsWith('.cpuprofile'));
  if (!file) { log('no profile written'); return 1; }
  const prof = JSON.parse(readFileSync(join(profDir, file), 'utf-8'));
  const dt = new Map();
  for (let i = 0; i < prof.samples.length; i++) dt.set(prof.samples[i], (dt.get(prof.samples[i]) ?? 0) + (prof.timeDeltas[i] ?? 0));
  const self = new Map();
  for (const n of prof.nodes) {
    const f = n.callFrame;
    const key = `${f.functionName || '(anon)'} ${basename(f.url || '')}:${f.lineNumber + 1}`;
    self.set(key, (self.get(key) ?? 0) + (dt.get(n.id) ?? 0) / 1000);
  }
  for (const [k, ms] of [...self].sort((a, b) => b[1] - a[1]).slice(0, 30)) log(`${r1(ms).toString().padStart(8)} ms  ${k}`);
  log(`profile: ${join(profDir, file)}`);
  return 0;
}

/**
 * BIG_JSON_MEMORY=1: only K4-3's memory half, with the server's own breakdown (rss, heap, external, buffers)
 * logged every 2 s to <scratch>/server-mem.log: one hook to build the caches, the server, a warm-up hook, the
 * shortlists, then the idle wait. Prints the same warm/idle numbers the full run judges; writes no numbers.json.
 */
/** BIG_JSON_MALLOC=1: footprint categories and the live malloc summary (`heap -s`) of `pid`, for the memory log. */
function mallocReport(pid, label) {
  const run = (cmd, args) => { try { return execFileSync(cmd, args, { encoding: 'utf-8', maxBuffer: 1e9, stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return ''; } };
  const fp = run('footprint', ['-p', String(pid)]).split('\n').filter((l) => /MB|GB/.test(l)).slice(0, 14);
  const hp = run('heap', ['-s', String(pid)]).split('\n');
  const at = hp.findIndex((l) => /COUNT\s+BYTES/.test(l));
  // Resident memory by region: MALLOC_* (freed pages still mapped show as the gap to DIRTY) vs mapped files.
  const vm = run('vmmap', ['--summary', String(pid)]).split('\n');
  const vmAt = vm.findIndex((l) => /^REGION TYPE/.test(l));
  const regions = vmAt < 0 ? [] : vm.slice(vmAt, vmAt + 60).filter((l) => /^REGION|^=|MALLOC|mapped file|__TEXT|__DATA|VM_ALLOCATE|Stack|TOTAL|IOKit|JS|shared memory/.test(l));
  return [`--- ${label}`, ...fp, ...hp.filter((l) => /^All zones|^Physical/.test(l)).map((l) => l.slice(0, 200)), ...(at >= 0 ? hp.slice(at, at + 16) : []), ...regions.map((l) => l.slice(0, 200)), ''].join('\n');
}

async function memoryOnly() {
  const s = setupScratch(ensureFixture());
  const memLog = join(SCRATCH, 'server-mem.log');
  const pre = join(SCRATCH, 'mem-preload.mjs');
  writeFileSync(pre, `import { appendFileSync } from 'node:fs';\nconst t0 = Date.now();\nconst mb = (x) => Math.round(x / 1048576);\nsetInterval(() => { const m = process.memoryUsage(); appendFileSync(${JSON.stringify(memLog)}, \`\${Math.round((Date.now() - t0) / 1000)}s rss \${mb(m.rss)} heap \${mb(m.heapUsed)}/\${mb(m.heapTotal)} ext \${mb(m.external)} ab \${mb(m.arrayBuffers)}\\n\`); }, 2000).unref();\n`);
  await runHook(s, s.env, PROMPT);
  s.serverNodeArgs = ['--import', pathToFileURL(pre).href];
  const srv = await startServer(s);
  const base = psOf(srv.pid).rssMB;
  const env = { ...s.env, DREAMCONTEXT_DASHBOARD_PORT: String(srv.port) };
  await runHook(s, env, PROMPT);
  const hooks = await measureHooks('hook, server up', s, env, Math.min(RUNS, 5));
  const probe = await withLoopProbe(srv, async () => {
    const xs = [];
    for (let i = 0; i < RUNS; i++) xs.push(await shortlistOnce(srv, s, `${PROMPT} ${i % 4}`));
    return xs;
  });
  const warmTree = treeRss(srv.pid);
  const warm = warmTree.totalMB;
  if (process.env.BIG_JSON_MALLOC === '1') appendFileSync(memLog, mallocReport(srv.pid, 'warm'));
  log(`server: base ${base} MB, warm ${warm} MB (server ${warmTree.serverMB} + worker ${warmTree.workerMB}; limit ${r1(base + 800)}), footprint ${footprintOf(srv.pid)} MB, shortlist p95 ${r1(pct(probe.result.map((x) => x.ms), 95))} ms (status ${[...new Set(probe.result.map((x) => x.status))]}), loop max ${probe.loopMaxMs} ms, hook rss max ${hooks.rssMB.max} MB`);
  const t0 = Date.now();
  let rss = NaN;
  while (Date.now() - t0 < IDLE_WAIT_S * 1000) { await sleep(10_000); rss = psOf(srv.pid).rssMB; }
  log(`server after ${IDLE_WAIT_S} s idle: ${rss} MB rss (limit ${r1(base + 120)}), footprint ${footprintOf(srv.pid)} MB, worker ${workerOf(srv.pid) ? 'still up' : 'gone'}`);
  if (process.env.BIG_JSON_MALLOC === '1') appendFileSync(memLog, mallocReport(srv.pid, 'after idle'));
  await srv.stop();
  log(`breakdown: ${memLog}`);
  return 0;
}

/** BIG_JSON_EDITS_ONLY=1: re-measure only the cache writes (one warm-up hook first) into the phase's numbers.json. */
async function editsOnly() {
  const file = join(OUT, 'numbers.json');
  const numbers = JSON.parse(readFileSync(file, 'utf-8'));
  const s = setupScratch(ensureFixture());
  log(`phase ${PHASE}, edits only, dist ${relative(REPO, DIST)}`);
  await runHook(s, s.env, PROMPT);
  await measureEdits(s, numbers);
  writeFileSync(file, JSON.stringify(numbers, null, 2));
  log(`updated ${relative(REPO, file)}`);
  return 0;
}

function enforce() {
  const after = JSON.parse(readFileSync(join(OUT, 'numbers.json'), 'utf-8'));
  const beforeDir = join(dirname(OUT), 'before');
  const before = existsSync(join(beforeDir, 'numbers.json')) ? JSON.parse(readFileSync(join(beforeDir, 'numbers.json'), 'utf-8')) : null;
  const checks = [];
  const check = (name, ok, detail) => { checks.push({ name, ok, detail }); log(`${ok ? 'PASS' : 'FAIL'} ${name}: ${detail}`); };
  const h = after.hookWithServer;
  check('K4-1 hook RSS with server <= 220 MB', h.rssMB.max <= 220, `max ${h.rssMB.max} MB`);
  check('K4-1 hook CPU with server <= 0.8 s', h.cpuSec.max <= 0.8, `max ${h.cpuSec.max} s`);
  check('K4-1 hook wall with server <= 1.0 s (stub judge)', h.wallMs.p95 <= 1000, `p95 ${h.wallMs.p95} ms`);
  // The skills check's own list (`.recall-cache/skills-<hash>.json`, ~0.4 MB, read every turn since the
  // cached skill loader landed) is not one of the recall caches K4-1 keeps out of the hook; it is named,
  // never hidden. Everything else under the pattern (corpus, e5, cache.json, cloud vectors, models) fails.
  const skillsList = h.opened.filter((p) => /\/\.recall-cache\/skills-[0-9a-f]+\.json$/.test(p));
  const heavyOpened = h.opened.filter((p) => !skillsList.includes(p));
  check('K4-1 hook opens no recall cache (corpus, e5, cache.json, cloud vectors) and loads no model', heavyOpened.length === 0,
    `${heavyOpened.join(', ') || 'none'}${skillsList.length ? `; skills list read: ${skillsList.join(', ')}` : ''}`);
  if (before) {
    const b = before.hookNoServer;
    const a = after.hookNoServer;
    check('K4-2 no-server wall <= before + 10%', a.wallMs.p50 <= b.wallMs.p50 * 1.1, `${a.wallMs.p50} vs ${b.wallMs.p50} ms (p50)`);
    check('K4-2 no-server CPU <= before + 10%', a.cpuSec.p50 <= b.cpuSec.p50 * 1.1, `${a.cpuSec.p50} vs ${b.cpuSec.p50} s (p50)`);
  }
  const sv = after.server;
  check('K4-3 shortlist p95 <= 400 ms', sv.shortlist.statuses.length === 1 && sv.shortlist.statuses[0] === 200 && sv.shortlist.p95Ms <= 400, `p95 ${sv.shortlist.p95Ms} ms, status ${sv.shortlist.statuses}`);
  check('K4-3 loop gap <= 250 ms', sv.shortlist.loopMaxMs <= 250, `${sv.shortlist.loopMaxMs} ms`);
  check('K4-3 warm RSS <= idle + 800 MB', sv.warmRssMB <= sv.idleBaseRssMB + 800, `${sv.warmRssMB} vs ${sv.idleBaseRssMB} MB`);
  check('K4-3 after idle <= idle + 120 MB', sv.afterIdleRssMB <= sv.idleBaseRssMB + 120, `${sv.afterIdleRssMB} vs ${sv.idleBaseRssMB} MB`);
  // Plan hafiza-sureci (C8): the recall worker leaves when idle, the server never maps the native libraries.
  if (after.natives) {
    check('W1-1 idle (a): no worker after the wait', sv.afterIdleWorker === null, sv.afterIdleWorker ? `worker ${sv.afterIdleWorker.pid} ${sv.afterIdleWorker.rssMB} MB` : 'gone');
    check('W1-2 idle (b1): rare paths, then no worker and server <= idle + 120 MB', sv.afterIdleB1Worker === null && sv.afterIdleB1RssMB <= sv.idleBaseRssMB + 120, `${sv.afterIdleB1RssMB} vs ${sv.idleBaseRssMB} MB, worker ${sv.afterIdleB1Worker ? 'up' : 'gone'}; ${JSON.stringify(after.rareB1)}`);
    const d = after.serverDown;
    check('W1-2 idle (b2): worker down, fallbacks, then server <= idle + 120 MB', d && d.afterIdleWorker === null && d.afterIdleRssMB <= d.idleBaseRssMB + 120 && d.search.every((x) => x === '200 bm25'), d ? `${d.afterIdleRssMB} vs ${d.idleBaseRssMB} MB, search ${d.search}, ${JSON.stringify(d.rare)}` : 'not measured');
    const nat = Object.entries(after.natives).filter(([, v]) => v.length > 0);
    const natDown = d ? [...d.natives, ...d.nativesIdle] : [];
    check('W1-4 the server maps no onnxruntime or libvips (base, warm, after b, idle)', nat.length === 0 && natDown.length === 0, nat.length || natDown.length ? JSON.stringify({ ...Object.fromEntries(nat), down: natDown }) : 'none');
    const back = sv.afterExitShortlist;
    check('W1-5 first shortlist after the worker left: 200 in <= 5 s', back && back.status === 200 && back.ms <= 5000, back ? `${back.status} in ${back.ms} ms` : 'not measured');
    const c = sv.crash;
    check('W1-5 crash mid-call: 503, the hook prints its own recall, the next is 200', c && c.requestKilled && c.requestStatus === 503 && c.hookKilled && c.hookExit === 0 && c.hookPrintedRecall && c.nextStatus === 200, c ? JSON.stringify(c) : 'not measured');
  }
  const fullCache = before?.taskEdit?.bytes || 57e6;
  check('K4-4 task edit writes <= 1/8 of the full cache', after.taskEdit.bytes <= fullCache / 8, `${after.taskEdit.mb} MB vs ${r3(fullCache / 1e6)} MB, ${after.taskEdit.buckets} buckets`);
  check('K4-5 8 new chunks: <= 4 MB, one bucket', after.embedRefresh.bytes <= 4e6 && after.embedRefresh.buckets === 1, `${after.embedRefresh.mb} MB, ${after.embedRefresh.buckets} buckets`);
  const pa = existsSync(join(OUT, 'parity.json')) ? JSON.parse(readFileSync(join(OUT, 'parity.json'), 'utf-8')) : null;
  const pb = existsSync(join(beforeDir, 'parity.json')) ? JSON.parse(readFileSync(join(beforeDir, 'parity.json'), 'utf-8')) : null;
  if (pa && pb) {
    const ids = Object.keys(pb.turns);
    const diff = ids.filter((id) => !pa.turns[id] || pa.turns[id].inHook !== pb.turns[id].inHook || pa.turns[id].server !== pb.turns[id].inHook || pa.turns[id].serverOut !== pa.turns[id].inHookOut);
    check('K4-10 judge prompt BEFORE = AFTER in-hook = AFTER server; hook output in-hook = server', diff.length === 0, `${ids.length - diff.length}/${ids.length} same${diff.length ? `; differ: ${diff.slice(0, 8).join(', ')}` : ''}`);
    const rids = Object.keys(pb.recall);
    const rdiff = rids.filter((id) => pa.recall[id] !== pb.recall[id]);
    check('K4-10 memory recall top 10 same', rdiff.length === 0, `${rids.length - rdiff.length}/${rids.length} same`);
  } else {
    check('K4-10 parity recorded in both phases', false, 'missing parity.json');
  }
  writeFileSync(join(OUT, 'checks.json'), JSON.stringify(checks, null, 2));
  const failed = checks.filter((c) => !c.ok).length;
  log(failed ? `${failed} check(s) FAILED` : 'all checks passed');
  return failed ? 1 : 0;
}

main().then((code) => process.exit(code ?? 0), (err) => { console.error(err); process.exit(2); });
