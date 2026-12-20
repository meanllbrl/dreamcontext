#!/usr/bin/env node
/**
 * A Codex or Gemini Super picks the model table's row when it delegates (owner uzjy4r + y8aona,
 * 2026-12-20: a Codex Super started a simple plan on gpt-6.3-astra high while sonnet and opus
 * were ready). The LIVE proof, against the INSTALLED build:
 *
 *   node scripts/verify/super-model-choice.mjs --lead codex|antigravity [--model <lead model>]
 *
 * The installed `dreamcontext dashboard` on a scratch vault in a FAKE HOME, with REAL lead turns:
 * Codex's auth.json, or Antigravity's runtime and token, are COPIED (APFS clones) into the fake
 * HOME; the owner's files are never written. The owner's message names two jobs and no tool or
 * model: a small plan and a small fix. Then `super state`'s rows are read: the table says the plan
 * is `opus` `high` and the fix `sonnet` `medium`, both Claude while Claude is ready. Spends a few
 * lead turns of that account; the children are stopped with the server.
 * Report: <out>/model-choice-<lead>.json and stdout. Exit 0 iff every check passed.
 */
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const LEAD = arg('lead', 'codex');
const LEAD_MODEL = arg('model', LEAD === 'codex' ? 'gpt-6.3-astra' : 'gemini-helium-high');
const CLI = arg('cli', 'dreamcontext');
const PORT = Number(arg('port', LEAD === 'codex' ? '45811' : '45812'));
const S = arg('scratch', `/tmp/super-model-choice/${LEAD}`);
const OUT = arg('out', join(process.cwd(), 'tmp', 'super-model-choice'));
const MODULES = process.env.DC_NODE_MODULES || join(process.cwd(), 'node_modules');
const WebSocket = createRequire(join(MODULES, 'x.js'))('ws');
const HOME = join(S, 'home');
const PROJ = join(S, 'proj');
const BASE = `http://127.0.0.1:${PORT}`;
const REAL = homedir();

const results = [];
const check = (label, ok, detail = '') => {
  results.push({ label, ok: !!ok, detail: String(detail).slice(0, 600) });
  console.log(`  ${ok ? '✓' : '✗'} ${label}${ok ? '' : `  — ${String(detail).slice(0, 400)}`}`);
};
const sh = (cmd, args, o = {}) => spawnSync(cmd, args, { encoding: 'utf-8', env: { ...process.env, HOME, DREAMCONTEXT_DESKTOP: '1' }, cwd: o.cwd ?? PROJ, timeout: 180000 });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** An APFS clone (`cp -c`): instant, no space, the source is only read. */
const clone = (from, to) => { if (!existsSync(from)) return false; mkdirSync(join(to, '..'), { recursive: true }); return spawnSync('cp', ['-cR', from, to]).status === 0; };

function setup() {
  rmSync(S, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(HOME, '.codex'), join(PROJ, '_dream_context/state'), OUT]) mkdirSync(d, { recursive: true });
  if (LEAD === 'codex') {
    copyFileSync(join(REAL, '.codex/auth.json'), join(HOME, '.codex/auth.json'));
    writeFileSync(join(HOME, '.codex/config.toml'), `model = "${LEAD_MODEL}"\n`);
    if (existsSync(join(REAL, '.codex/models_cache.json'))) copyFileSync(join(REAL, '.codex/models_cache.json'), join(HOME, '.codex/models_cache.json'));
  } else {
    // T3's Antigravity runtime and the signed-in profile, as the owner's install keeps them.
    for (const rel of ['.dreamcontext/t3/tools', '.dreamcontext/t3/state/providers/antigravity', '.dreamcontext/antigravity-accounts.json', '.gemini']) {
      if (!clone(join(REAL, rel), join(HOME, rel))) console.log(`  (no ${rel} to copy)`);
    }
  }
  // Claude's model list, so the tools block names the same Claude models as on his Mac.
  if (existsSync(join(REAL, '.claude.json'))) copyFileSync(join(REAL, '.claude.json'), join(HOME, '.claude.json'));
  sh('git', ['init', '-q']);
  writeFileSync(join(PROJ, 'cli.js'), '#!/usr/bin/env node\nconsole.log("helo world");\n');
  sh('git', ['add', '.']);
  sh('git', ['-c', 'user.email=v@v.test', '-c', 'user.name=verify', 'commit', '-qm', 'init']);
  const add = sh(CLI, ['vaults', 'add', 'proj', PROJ]);
  if (add.status !== 0) throw new Error(`vaults add: ${add.stderr}`);
}

let srv;
async function startServer() {
  srv = spawn(CLI, ['dashboard', '--no-open', '-p', String(PORT)], { cwd: PROJ, env: { ...process.env, HOME, DREAMCONTEXT_DESKTOP: '1' }, stdio: 'ignore', detached: true });
  for (let i = 0; i < 80; i++) { try { if ((await fetch(`${BASE}/api/health`)).ok) return; } catch { /* up soon */ } await sleep(500); }
  throw new Error('server did not come up');
}
const stop = () => { try { process.kill(-srv.pid, 'SIGTERM'); } catch { /* gone */ } };
const api = async (method, path, body) => {
  const r = await fetch(`${BASE}${path}`, { method, headers: { 'Content-Type': 'application/json', 'X-Dreamcontext-Vault': 'proj', Origin: BASE }, body: body ? JSON.stringify(body) : undefined });
  let j = null; try { j = await r.json(); } catch { /* none */ }
  return { status: r.status, json: j };
};

/** One Super turn over the real socket; ends at its `result`. */
function turn(qs, prompt, ms = 420000) {
  return new Promise((resolve) => {
    const events = []; let refused = null;
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/api/agent/chat?vault=proj&${qs}`, { headers: { Origin: BASE } });
    const done = () => { try { ws.close(); } catch { /* closed */ } resolve({ events, refused }); };
    const t = setTimeout(done, ms);
    ws.on('unexpected-response', (_q, r) => { refused = r.statusCode; clearTimeout(t); resolve({ events, refused }); });
    ws.on('error', () => {});
    ws.on('open', () => setTimeout(() => ws.send(JSON.stringify({ type: 'user', text: prompt })), 3500));
    ws.on('message', (d) => {
      let e; try { e = JSON.parse(d.toString()); } catch { return; }
      events.push(e);
      if (e.type === 'result') { clearTimeout(t); setTimeout(done, 1500); }
    });
    ws.on('close', () => { clearTimeout(t); resolve({ events, refused }); });
  });
}

const OWNER = [
  'Two jobs, start both now:',
  '1. Plan (plan only, no code): add a --version flag to cli.js in this project.',
  '2. Small fix: cli.js prints "helo world"; fix the typo to "hello world".',
].join('\n');

setup();
await startServer();
try {
  const session = (await api('POST', '/api/super/enable', {})).json?.session;
  check('the Super is enabled', !!session, String(session));
  const r = await turn(`tool=${LEAD}&mode=super&sessionId=${session}&model=${LEAD_MODEL}&bypass=1`, OWNER);
  writeFileSync(join(OUT, `model-choice-${LEAD}-events.json`), JSON.stringify(r.events, null, 1));
  check(`a ${LEAD} Super turn ran`, !r.refused && r.events.some((e) => e.type === 'result'), r.refused ? `refused ${r.refused}` : 'no result');
  // What the lead itself read: its tools block and the table's Claude rule rode its briefing.
  const calls = r.events.filter((e) => e.type === 'assistant').flatMap((e) => e.message?.content ?? []).filter((b) => b.type === 'tool_use').map((b) => JSON.stringify(b.input));
  const delegates = calls.filter((c) => /super (?:delegate|pool add)/.test(c));
  check('the lead delegated (super delegate, not the work itself)', delegates.length >= 1, calls.slice(0, 6).join(' | '));
  let rows = [];
  for (let i = 0; i < 12; i++) {
    const st = await api('GET', `/api/super/state?session=${session}`);
    const kids = st.json?.children ?? st.json?.state?.children ?? {};
    const pool = st.json?.pool ?? st.json?.state?.pool ?? [];
    rows = [...Object.entries(kids).map(([id, c]) => ({ id, kind: 'child', mode: c.mode, tool: c.tool ?? 'claude', model: c.model, effort: c.effort, brief: c.brief })),
      ...(Array.isArray(pool) ? pool : Object.values(pool)).map((p) => ({ id: p.id, kind: 'pool', mode: p.job?.mode ?? p.mode, tool: p.job?.tool ?? p.tool ?? 'claude', model: p.job?.model ?? p.model, effort: p.job?.effort ?? p.effort, brief: p.job?.brief ?? p.brief }))];
    if (rows.length >= 2) break;
    await sleep(5000);
  }
  writeFileSync(join(OUT, `model-choice-${LEAD}.json`), JSON.stringify({ lead: LEAD, leadModel: LEAD_MODEL, delegates, rows, results }, null, 1));
  console.log(`  super state rows (${LEAD} lead, ${LEAD_MODEL}):`);
  for (const x of rows) console.log(`    ${x.kind} ${x.mode ?? '-'} tool=${x.tool} model=${x.model ?? '-'} effort=${x.effort ?? '-'} · ${String(x.brief ?? '').slice(0, 60)}`);
  const plan = rows.find((x) => x.mode === 'plan');
  const fix = rows.find((x) => x !== plan);
  check('the plan row is the table\'s: Claude opus high', plan && plan.tool === 'claude' && /^(?:claude-)?opus/.test(plan.model ?? '') && plan.effort === 'high', JSON.stringify(plan));
  check('the small fix row is the table\'s: Claude sonnet medium', fix && fix.tool === 'claude' && /^(?:claude-)?sonnet/.test(fix.model ?? '') && (fix.effort ?? 'medium') === 'medium', JSON.stringify(fix));
} finally {
  stop();
}
const failed = results.filter((x) => !x.ok).length;
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
