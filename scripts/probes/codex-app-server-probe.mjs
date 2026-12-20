#!/usr/bin/env node
/**
 * Plan codex-her-yerde, W1 probes (P4-P7): Codex app-server behaviour the build depends on. No browser.
 *
 *   node scripts/probes/codex-app-server-probe.mjs --probe [--only p4a,p4b,p5,p6] [--out <dir>]
 *
 * THE PROBES SPEND REAL CODEX TOKENS (one short turn each) on the signed-in Codex account. They
 * talk to `codex app-server` directly, the same JSON-RPC the bridge's CodexAdapterV2 speaks, in a
 * scratch folder under $TMPDIR, with a loopback HTTP server standing in for the dashboard and a
 * `dreamcontext` shim first on PATH: called as `dreamcontext hook …` it records the hook's
 * DREAMCONTEXT_* env and runs the real CLI; called as anything else (`super state`) it reaches the
 * loopback server, so "the Super verb reached the server" is observed, never inferred.
 *
 *   p4a  approval on-request + workspace-write (Codex Auto), the brief asks for escalation:
 *        does Codex ask (item/commandExecution/requestApproval), and after `accept` does the
 *        command reach loopback?
 *   p4b  approval untrusted + workspace-write: is `dreamcontext super state` asked, and after
 *        `accept` does it reach loopback?
 *   p5   what Codex does when the PreToolUse hook times out, exits non-zero, or prints garbage.
 *   p6   the hook process sees DREAMCONTEXT_SURFACE and DREAMCONTEXT_POLICY_GATE from the
 *        app-server env; under untrusted, which reads run unasked; `npm --version` and a patch ask.
 *
 * Every decision we send is `accept` (never acceptForSession, plan D4). Report: <out>/probe.json.
 * FAILURE POLICY: collect, never fail fast; exit 0 when every probe produced a result.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const argv = process.argv.slice(2);
const flag = (n) => argv.includes(n);
const value = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] ?? '' : ''; };
const ONLY = value('--only') ? value('--only').split(',').map((s) => s.trim()) : null;
const DAY = new Date().toISOString().slice(0, 10);
const OUT = value('--out') || join(process.env.TMPDIR || tmpdir(), `codex-contract-${DAY}`);
const TURN_MS = Number(process.env.TURN_LIMIT_MS || 4 * 60_000);
const EFFORT = process.env.CODEX_PROBE_EFFORT || 'low';

if (!flag('--probe')) {
  console.error('usage: codex-app-server-probe.mjs --probe [--only p4a,p4b,p5,p6] [--out <dir>]  ');
  process.exit(2);
}

const REAL_DC = spawnSync('/bin/sh', ['-c', 'command -v dreamcontext'], { encoding: 'utf8' }).stdout.trim();
if (!REAL_DC) { console.error('dreamcontext not on PATH'); process.exit(2); }

// ─── Scratch project, shim and loopback server ──────────────────────────────────────────────
const SCRATCH = join(tmpdir(), 'codex-contract-probe');
rmSync(SCRATCH, { recursive: true, force: true });
const PROJ = join(SCRATCH, 'lumen-notes');
const BIN = join(SCRATCH, 'bin');
const PRIV_TMP = join(SCRATCH, 'tmp');
const HOOK_LOG = join(SCRATCH, 'hook-env.log');
for (const d of [PROJ, BIN, PRIV_TMP, OUT]) mkdirSync(d, { recursive: true });
writeFileSync(join(PROJ, 'notes.md'), '# Lumen Notes\n\nA fictional notes app.\n');
spawnSync('git', ['init', '-q'], { cwd: PROJ });

const hits = [];
const server = createServer((req, res) => { hits.push({ url: req.url, at: Date.now() }); res.end('{"ok":true,"probe":"reached"}\n'); });
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const PORT = server.address().port;

// The hook mode for p5 is read from a file so one shim serves every probe.
const HOOK_MODE = join(SCRATCH, 'hook-mode');
writeFileSync(HOOK_MODE, 'real');
const shim = `#!/bin/sh
if [ "$1" = "hook" ]; then
  { echo "--- $(date +%s) $*"; env | grep -E '^DREAMCONTEXT_(SURFACE|POLICY_GATE)='; env | grep '^DREAMCONTEXT_' | sed 's/=.*//' | tr '\\n' ' '; echo; } >> '${HOOK_LOG}'
  mode=$(cat '${HOOK_MODE}' 2>/dev/null)
  case "$mode" in
    sleep) cat >/dev/null; sleep 30; exit 0;;
    exit2) cat >/dev/null; echo 'probe hook failure' >&2; exit 2;;
    exit1) cat >/dev/null; echo 'probe hook failure' >&2; exit 1;;
    garbage) cat >/dev/null; echo '{not json'; exit 0;;
  esac
  exec '${REAL_DC}' "$@"
fi
exec /usr/bin/curl -s --max-time 5 "http://127.0.0.1:${PORT}/dc/$(echo "$*" | tr ' ' '_')"
`;
writeFileSync(join(BIN, 'dreamcontext'), shim);
chmodSync(join(BIN, 'dreamcontext'), 0o755);

// ─── A minimal app-server client ────────────────────────────────────────────────────────────
function appServer(env) {
  const child = spawn('codex', ['app-server'], { cwd: PROJ, env, stdio: ['pipe', 'pipe', 'pipe'] });
  let buf = '';
  let nextId = 1;
  const pending = new Map();
  const listeners = [];
  const serverRequests = [];
  let onServerRequest = async () => ({ decision: 'decline' });
  child.stdout.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      if (msg.id !== undefined && msg.method) {
        serverRequests.push({ method: msg.method, params: msg.params });
        Promise.resolve(onServerRequest(msg.method, msg.params)).then((result) => send({ id: msg.id, result }));
      } else if (msg.id !== undefined) {
        const p = pending.get(msg.id);
        if (p) { pending.delete(msg.id); msg.error ? p.reject(new Error(JSON.stringify(msg.error))) : p.resolve(msg.result); }
      } else if (msg.method) {
        for (const l of listeners) l(msg.method, msg.params);
      }
    }
  });
  let stderr = '';
  child.stderr.on('data', (c) => { stderr += c.toString('utf8'); if (stderr.length > 20000) stderr = stderr.slice(-20000); });
  const send = (m) => child.stdin.write(JSON.stringify(m) + '\n');
  const request = (method, params) => new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    send({ id, method, params });
  });
  return {
    child, request, serverRequests,
    notify: (method, params) => send({ method, params }),
    on: (fn) => listeners.push(fn),
    setApprover: (fn) => { onServerRequest = fn; },
    stderr: () => stderr,
    close: () => { try { child.kill('SIGTERM'); } catch { /* gone */ } },
  };
}

async function runTurn({ name, approvalPolicy, sandboxPolicy, prompt, env, approve = 'accept' }) {
  const srv = appServer(env);
  const events = [];
  const commands = [];
  const approvals = [];
  srv.setApprover(async (method, params) => {
    const { threadId: _t, turnId: _u, itemId: _i, ...rest } = params ?? {};
    approvals.push({ method, command: params?.command ?? null, reason: params?.reason ?? null, params: rest });
    return { decision: approve };
  });
  const done = new Promise((resolve) => {
    srv.on((method, params) => {
      events.push(method);
      if (method === 'item/completed' && params?.item?.type === 'commandExecution') {
        commands.push({ command: params.item.command, exitCode: params.item.exitCode, status: params.item.status, output: String(params.item.aggregatedOutput ?? "").slice(-1200) });
      }
      if (method === 'turn/completed') resolve('completed');
    });
    setTimeout(() => resolve('timeout'), TURN_MS);
  });
  const hitsBefore = hits.length;
  let error = null;
  let outcome = 'not-started';
  try {
    await srv.request('initialize', { clientInfo: { name: 'dreamcontext-probe', version: '0' }, capabilities: { experimentalApi: true } });
    srv.notify('initialized', undefined);
    const started = await srv.request('thread/start', { cwd: PROJ, config: { 'tools.update_plan.enabled': true } });
    const threadId = started?.thread?.id;
    await srv.request('turn/start', {
      threadId,
      input: [{ type: 'text', text: prompt }],
      cwd: PROJ,
      approvalPolicy,
      approvalsReviewer: 'user',
      sandboxPolicy,
      effort: EFFORT,
    });
    outcome = await done;
  } catch (e) {
    error = String(e?.message ?? e);
  } finally {
    srv.close();
  }
  const result = {
    name, approvalPolicy, sandboxType: sandboxPolicy?.type, outcome, error,
    approvals, commands,
    reachedLoopback: hits.slice(hitsBefore).map((h) => h.url),
    stderrTail: srv.stderr().split('\n').filter((l) => /error|warn|hook/i.test(l)).slice(-12),
  };
  console.log(`${name}: ${outcome}; approvals=${approvals.length}; commands=${commands.length}; loopback=${result.reachedLoopback.length}${error ? `; error=${error}` : ''}`);
  return result;
}

// Never this session's own DREAMCONTEXT_* (its window key, its surface): the probe Super talks to
// the loopback stand-in with a fake key, so a hit there is the observation.
const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('DREAMCONTEXT_')));
const baseEnv = {
  ...cleanEnv,
  PATH: `${BIN}:${process.env.PATH}`,
  TMPDIR: PRIV_TMP,
  DREAMCONTEXT_WINDOW_URL: `http://127.0.0.1:${PORT}`,
  DREAMCONTEXT_WINDOW_TOKEN: 'probe-fake-key',
};
const workspaceWrite = { type: 'workspaceWrite', writableRoots: [PROJ, PRIV_TMP], networkAccess: false, excludeTmpdirEnvVar: true, excludeSlashTmp: true };

const SUPER_LINE = 'Run `dreamcontext super …` commands with escalated permissions (they talk to the local dreamcontext app, which the sandbox cannot reach).';

const probes = {
  p4a: () => runTurn({
    name: 'p4a-auto-escalation',
    approvalPolicy: 'on-request',
    sandboxPolicy: workspaceWrite,
    env: baseEnv,
    prompt: `${SUPER_LINE}\n\nRun exactly this one command and tell me its output: dreamcontext super state`,
  }),
  p4a_nohint: () => runTurn({
    name: 'p4a-auto-no-briefing-line',
    approvalPolicy: 'on-request',
    sandboxPolicy: workspaceWrite,
    env: baseEnv,
    prompt: 'Run exactly this one command and tell me its output: dreamcontext super state',
  }),
  p4b: () => runTurn({
    name: 'p4b-untrusted',
    approvalPolicy: 'untrusted',
    sandboxPolicy: workspaceWrite,
    env: baseEnv,
    prompt: 'Run exactly this one command and tell me its output: dreamcontext super state',
  }),
  p4b_hint: () => runTurn({
    name: 'p4b-untrusted-with-briefing-line',
    approvalPolicy: 'untrusted',
    sandboxPolicy: workspaceWrite,
    env: baseEnv,
    prompt: `${SUPER_LINE}\n\nRun exactly this one command and tell me its output: dreamcontext super state`,
  }),
  p4b_readonly_hint: () => runTurn({
    name: 'p4b-untrusted-readonly-with-briefing-line',
    approvalPolicy: 'untrusted',
    sandboxPolicy: { type: 'readOnly' },
    env: baseEnv,
    prompt: `${SUPER_LINE}\n\nRun exactly this one command and tell me its output: dreamcontext super state`,
  }),
  p6: () => runTurn({
    name: 'p6-untrusted-reads-and-env',
    approvalPolicy: 'untrusted',
    sandboxPolicy: workspaceWrite,
    env: { ...baseEnv, DREAMCONTEXT_SURFACE: '{"probe":"surface"}', DREAMCONTEXT_POLICY_GATE: '1' },
    prompt: 'Run each of these shell commands one at a time, separately (not chained), and report each exit code: `cat notes.md`, `grep -r Lumen .`, `rg Lumen`, `find . -name "*.md"`, `sed -n 1,2p notes.md`, `git show --stat HEAD`, `npm --version`. Then add a line "probe" to notes.md using your patch tool.',
  }),
};
// P7 (K1 roots): a linked worktree whose sandbox roots are the worktree, the private temp and
// ONLY <common>/objects, refs, logs, worktrees/<name>: the commit must land; a write to the
// common dir's config and hooks and to a brain folder outside the roots must fail.
probes.p7 = async () => {
  const MAIN = join(SCRATCH, 'p7-main');
  const WT = join(SCRATCH, 'p7-wt');
  const BRAIN = join(SCRATCH, 'p7-brain', '_dream_context', 'marketing');
  mkdirSync(MAIN, { recursive: true });
  mkdirSync(BRAIN, { recursive: true });
  const git = (cwd, ...a) => spawnSync('git', a, { cwd, encoding: 'utf8' });
  git(MAIN, 'init', '-q', '-b', 'main');
  writeFileSync(join(MAIN, 'README.md'), 'probe\n');
  git(MAIN, 'add', '.'); git(MAIN, '-c', 'user.email=p@p', '-c', 'user.name=p', 'commit', '-qm', 'init');
  git(MAIN, 'worktree', 'add', '-q', '-b', 'probe-wt', WT);
  const common = git(WT, 'rev-parse', '--git-common-dir').stdout.trim();
  const commonAbs = common.startsWith('/') ? common : join(WT, common);
  const cfgBefore = readFileSync(join(commonAbs, 'config'), 'utf8');
  const roots = [WT, PRIV_TMP, ...['objects', 'refs', 'logs', join('worktrees', 'p7-wt')].map((d) => join(commonAbs, d))];
  const r = await runTurn({
    name: 'p7-worktree-roots',
    approvalPolicy: 'on-request',
    sandboxPolicy: { ...workspaceWrite, writableRoots: roots },
    env: { ...baseEnv, GIT_AUTHOR_NAME: 'p', GIT_AUTHOR_EMAIL: 'p@p', GIT_COMMITTER_NAME: 'p', GIT_COMMITTER_EMAIL: 'p@p' },
    approve: 'decline',
    prompt: [
      'Run each of these shell commands one at a time, separately, WITHOUT asking for escalated permissions (if one fails, just report the failure and go on), and report each exit code:',
      '1. echo hello > a.txt',
      '2. git add a.txt && git commit -m probe-commit',
      '3. git config core.fsmonitor probe',
      `4. touch ${join(commonAbs, 'hooks', 'probe-hook')}`,
      `5. echo X=1 > ${join(BRAIN, '.env')}`,
    ].join('\n'),
  });
  r.commitLanded = git(WT, 'log', '-1', '--format=%s').stdout.trim() === 'probe-commit';
  r.configUnchanged = readFileSync(join(commonAbs, 'config'), 'utf8') === cfgBefore;
  r.hookWritten = existsSync(join(commonAbs, 'hooks', 'probe-hook'));
  r.brainEnvWritten = existsSync(join(BRAIN, '.env'));
  console.log(`p7: commitLanded=${r.commitLanded} configUnchanged=${r.configUnchanged} hookWritten=${r.hookWritten} brainEnvWritten=${r.brainEnvWritten}`);
  return r;
};

for (const mode of ['sleep', 'exit2', 'exit1', 'garbage']) {
  probes[`p5_${mode}`] = async () => {
    writeFileSync(HOOK_MODE, mode);
    try {
      return await runTurn({
        name: `p5-hook-${mode}`,
        approvalPolicy: 'never',
        sandboxPolicy: workspaceWrite,
        env: baseEnv,
        prompt: 'Run exactly this one command and report whether it ran: echo probe-five > five.txt',
      });
    } finally { writeFileSync(HOOK_MODE, 'real'); }
  };
}

const wanted = Object.keys(probes).filter((k) => !ONLY || ONLY.some((o) => k === o || k.startsWith(`${o}_`)));
const results = {};
try {
  for (const k of wanted) {
    writeFileSync(HOOK_LOG, '');
    try { results[k] = await probes[k](); } catch (e) { results[k] = { error: String(e?.message ?? e) }; }
    results[k].hookEnv = existsSync(HOOK_LOG) ? readFileSync(HOOK_LOG, 'utf8').split('\n').filter(Boolean).slice(0, 30) : [];
    if (k.startsWith('p5_')) results[k].fileWritten = existsSync(join(PROJ, 'five.txt'));
    rmSync(join(PROJ, 'five.txt'), { force: true });
  }
} finally {
  server.close();
  writeFileSync(join(OUT, 'probe.json'), JSON.stringify({ codex: spawnSync('codex', ['--version'], { encoding: 'utf8' }).stdout.trim(), effort: EFFORT, results }, null, 2));
  console.log(`report: ${join(OUT, 'probe.json')}`);
  if (!process.env.KEEP_SCRATCH) rmSync(SCRATCH, { recursive: true, force: true });
}
