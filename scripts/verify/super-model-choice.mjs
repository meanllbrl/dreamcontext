#!/usr/bin/env node
/**
 * A Codex or Gemini Super picks the model table's row when it delegates (owner uzjy4r + y8aona,
 * 2026-12-20: a Codex Super started a simple plan on gpt-6.3-astra high while sonnet and opus
 * were ready). The LIVE proof, against the INSTALLED build:
 *
 *   node scripts/verify/super-model-choice.mjs --lead codex|antigravity [--model <lead model>]
 *     [--only codex|antigravity: no Claude sign-in, the lead's own column is the table] [--cli <bin>] [--src <tree the cli was built from>]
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
const ONLY = arg('only', '');
if (ONLY && ONLY !== LEAD) throw new Error('--only names the lead tool: --lead codex --only codex, or --lead antigravity --only antigravity');
// An API key counts as a Claude sign-in too (tools-block claudeSignedIn): none in an --only run.
if (ONLY) delete process.env.ANTHROPIC_API_KEY;
const CLI = arg('cli', 'dreamcontext');
/** The source tree whose tools block is rendered for the token count and the expected cells. */
const SRC = arg('src', process.cwd());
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
  // Claude's model list and sign-in, so the tools block names the same Claude models as on his Mac.
  // `--only <tool>`: no Claude sign-in in the fake HOME, so the Model table has no claude column.
  if (!ONLY && existsSync(join(REAL, '.claude.json'))) copyFileSync(join(REAL, '.claude.json'), join(HOME, '.claude.json'));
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
  writeFileSync(join(OUT, `model-choice-${LEAD}${ONLY ? "-only" : ""}-events.json`), JSON.stringify(r.events, null, 1));
  check(`a ${LEAD} Super turn ran`, !r.refused && r.events.some((e) => e.type === 'result'), r.refused ? `refused ${r.refused}` : 'no result');
  // What the lead itself read: its tools block and the table's Claude rule rode its briefing.
  const calls = r.events.filter((e) => e.type === 'assistant').flatMap((e) => e.message?.content ?? []).filter((b) => b.type === 'tool_use').map((b) => JSON.stringify(b.input));
  const delegates = calls.filter((c) => /super (?:delegate|pool add)/.test(c));
  check('the lead delegated (super delegate, not the work itself)', delegates.length >= 1, calls.slice(0, 6).join(' | '));
  let rows = [];
  let refusedTries = [];
  for (let i = 0; i < 12; i++) {
    const st = await api('GET', `/api/super/state?session=${session}`);
    const kids = st.json?.children ?? st.json?.state?.children ?? {};
    const pool = st.json?.pool ?? st.json?.state?.pool ?? [];
    rows = [...Object.entries(kids).map(([id, c]) => ({ id, kind: 'child', mode: c.mode, tool: c.tool ?? 'claude', model: c.model, effort: c.effort, brief: c.brief })),
      ...(Array.isArray(pool) ? pool : Object.values(pool)).map((p) => ({ id: p.id, kind: 'pool', mode: p.job?.mode ?? p.mode, tool: p.job?.tool ?? p.tool ?? 'claude', model: p.job?.model ?? p.model, effort: p.job?.effort ?? p.effort, brief: p.job?.brief ?? p.brief }))];
    if (rows.length >= 2) break;
    await sleep(5000);
  }
  // A --tool child opens only through a dashboard window's spawn, and this harness has none: such
  // a job stays `starting`. Then each delegate is read with the SERVER's answer to it (review r3):
  // only an accepted start counts (`started` and no `error`), its model the reply's `filled` cell
  // when the lead gave none; a refused or unanswered delegate is recorded, never a row. The flags
  // are read from the command before its `--prompt`, never from the prompt text.
  if (rows.length < 2) {
    const uses = r.events.filter((e) => e.type === 'assistant').flatMap((e) => e.message?.content ?? []).filter((b) => b.type === 'tool_use');
    const answers = new Map(r.events.filter((e) => e.type === 'user').flatMap((e) => (Array.isArray(e.message?.content) ? e.message.content : []))
      .filter((b) => b.type === 'tool_result').map((b) => [b.tool_use_id, typeof b.content === 'string' ? b.content : (Array.isArray(b.content) ? b.content.map((x) => x.text ?? '').join('\n') : '')]));
    const later = [];
    const flag = (c, k) => (c.match(new RegExp(`--${k}[= ]+\\\\*["']?([A-Za-z0-9._-]+)`)) ?? [])[1];
    for (const u of uses) {
      const cmd = JSON.stringify(u.input);
      // One shell command may send several delegates; `--help` is not one.
      const parts = cmd.split(/dreamcontext super delegate/).slice(1).map((p) => p.split(/--prompt/)[0]).filter((p) => !/--help/.test(p));
      if (!parts.length) continue;
      // The server's JSON replies, in the order the delegates ran: each starts at a line holding only `{`.
      const out = (answers.get(u.id) ?? '').replace(/\r/g, '');
      const replies = out.split(/(?:^|\n)\{\n/).slice(1);
      parts.forEach((p, k) => {
        const rep = replies[k] ?? '';
        const accepted = /"started"/.test(rep) && !/"error"/.test(rep);
        const filled = (rep.match(/cell, ([A-Za-z0-9._-]+)/) ?? [])[1];
        later.push({ id: '-', kind: accepted ? 'accepted, not opened (no window here)' : 'refused or unanswered', mode: flag(p, 'mode') ?? 'basic', tool: flag(p, 'tool') ?? 'claude', model: flag(p, 'model') ?? filled, effort: flag(p, 'effort'), brief: '', answer: rep.slice(0, 300) });
      });
    }
    // A refusal is recorded (the server doing its job, e.g. model_weak), never a row; a mode with no
    // accepted start leaves its row missing, so its check below is red.
    refusedTries = later.filter((x) => !x.kind.startsWith('accepted'));
    // The last accepted start per mode is the one that stands (a refused try first, then a fix).
    for (const x of later.reverse()) if (x.kind.startsWith('accepted') && !rows.some((y) => (y.mode ?? 'basic') === x.mode)) rows.push(x);
  }
  // The tools block this fake Mac renders (the same build's code, the same HOME): its size, and the
  // table cells the two rows must match. The tool expected is Claude while it is signed in, else ONLY.
  const block = spawnSync(join(MODULES, '.bin/vite-node'), [join(SRC, 'scripts/verify/super-model-choice-block.ts')], { cwd: SRC, encoding: 'utf-8', env: { ...process.env, HOME }, timeout: 120000 }).stdout ?? '';
  const tokens = { toolsBlockChars: block.length, toolsBlockTokens: Math.round(block.length / 4) };
  writeFileSync(join(OUT, `model-choice-${LEAD}${ONLY ? '-only' : ''}-tools-block.md`), block);
  const tableLines = block.split('\n').filter((l) => l.startsWith('| '));
  const cols = (tableLines[0] ?? '').split('|').map((c) => c.trim()).filter(Boolean).slice(1);
  const want = ONLY || 'claude';
  const cellOf = (row) => {
    const l = tableLines.find((x) => x.startsWith(`| ${row}:`));
    const raw = l ? (l.split('|').map((c) => c.trim()).filter(Boolean)[1 + cols.indexOf(want)] ?? '') : '';
    const [id = '', effort = ''] = raw.replace(/[⚡?]/g, '').trim().split(/\s+/);
    return { raw, id, effort };
  };
  const expect = { plan: cellOf('plan'), write: cellOf('write') };
  check(`the Model table has the ${want} column${ONLY ? ' and no claude column' : ''}`, cols.includes(want) && (!ONLY || !cols.includes('claude')), cols.join(','));
  writeFileSync(join(OUT, `model-choice-${LEAD}${ONLY ? '-only' : ''}.json`), JSON.stringify({ lead: LEAD, leadModel: LEAD_MODEL, only: ONLY || null, tokens, columns: cols, expect, delegates, rows, refusedTries, results }, null, 1));
  console.log(`  tools block: ${tokens.toolsBlockChars} chars ≈ ${tokens.toolsBlockTokens} tokens; columns ${cols.join(', ')}`);
  console.log(`  super state rows (${LEAD} lead, ${LEAD_MODEL}):`);
  for (const x of rows) console.log(`    ${x.kind} ${x.mode ?? '-'} tool=${x.tool} model=${x.model ?? '-'} effort=${x.effort ?? '-'} · ${String(x.brief ?? '').slice(0, 60)}`);
  const plan = rows.find((x) => x.mode === 'plan');
  const fix = rows.find((x) => x !== plan);
  // Claude rows may carry the alias (`opus`) or the full id (`claude-opus-5-5`); other tools the cell's id.
  const sameModel = (got, cell) => (want === 'claude' ? new RegExp(`^(?:claude-)?${cell.id.replace(/^claude-/, '').split('-')[0]}`).test(got ?? '') : got === cell.id);
  const matches = (x, cell, dflt) => !!x && !!cell.id && x.tool === want && sameModel(x.model, cell) && (!cell.effort || (x.effort ?? dflt) === cell.effort);
  check(`the plan row is the table's: ${want} ${expect.plan.raw}`, matches(plan, expect.plan, 'high'), JSON.stringify(plan));
  check(`the small fix row is the table's: ${want} ${expect.write.raw}`, matches(fix, expect.write, 'medium'), JSON.stringify(fix));
} finally {
  stop();
}
const failed = results.filter((x) => !x.ok).length;
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
