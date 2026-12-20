#!/usr/bin/env node
/**
 * Codex everywhere: the LIVE proof (plan codex-her-yerde, step 18), against the INSTALLED build.
 *
 *   node scripts/verify/codex-contract.mjs [--account primary|acct-464aff] [--stage a,b,c] [--cli dreamcontext]
 *
 * Drives the installed `dreamcontext dashboard` (global CLI) on a scratch vault in a FAKE HOME with REAL
 * Codex turns. The chosen account's auth.json is COPIED (read-only source) into the fake HOME's .codex;
 * the owner's account files are never written. Spends the chosen account's Codex usage.
 *
 * Stages (one criterion group each):
 *   super    Codex Super (Auto and Bypass) runs `super state` + `super delegate` with no owner card
 *   member   a Codex member (no board) opens at Codex Auto; a board-tied member is refused with a reason
 *   task     a Balanced and a Free code task step commits/delivers in a worktree, .git/config + hooks identical
 *   regress  plain Codex chat edits a linked repo with no card; ask, ask-write, sleep auto-run --tool codex,
 *            a Codex routine that runs npm, a Codex peer answer, plain `codex exec` in a terminal
 *   shots    Playwright 390 + 1440 of the Codex Super and the member tab, each with a live Codex session open
 *
 * `--cli` may be a wrapper of a worktree build: put its folder first on PATH too, so the dreamcontext
 * an agent runs in its shell is that build (the host relay's client lives in the CLI).
 * Report: <out>/report.json and stdout. Exit 0 iff every check passed.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const ACCOUNT = arg('account', 'primary');
const STAGES = (arg('stage', 'super,member,task,regress,shots')).split(',');
const CLI = arg('cli', 'dreamcontext');
const PORT = Number(arg('port', '45790'));
const S = arg('scratch', '/tmp/codex-canli/s');
const OUT = arg('out', join(process.cwd(), '_dream_context/tmp/super-prompts/codex-canli'));
const MODULES = process.env.DC_NODE_MODULES || '/Users/mehmetnuraydin/projects/dreamcontext/node_modules';
const req = createRequire(join(MODULES, 'x.js'));
const WebSocket = req('ws');
const HOME = join(S, 'home');
const PROJ = join(S, 'proj');
const REPO2 = join(S, 'code');
const BASE = `http://127.0.0.1:${PORT}`;
const MODEL = arg('model', 'gpt-6-luna');

const results = [];
const check = (stage, label, ok, detail = '') => {
  results.push({ stage, label, ok: !!ok, detail: String(detail).slice(0, 400) });
  console.log(`  ${ok ? '✓' : '✗'} [${stage}] ${label}${ok ? '' : `  — ${String(detail).slice(0, 300)}`}`);
};
const sh = (cmd, args, o = {}) => spawnSync(cmd, args, { encoding: 'utf-8', env: { ...process.env, HOME, DREAMCONTEXT_DESKTOP: '1', ...o.env }, cwd: o.cwd ?? PROJ, timeout: o.timeout ?? 120000 });
const sha = (p) => (existsSync(p) ? createHash('sha256').update(readFileSync(p)).digest('hex') : 'absent');
const hooksDigest = (repo) => { const d = join(repo, '.git', 'hooks'); return existsSync(d) ? readdirSync(d).sort().map((f) => `${f}:${sha(join(d, f))}`).join('|') : 'none'; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── scratch ──
function setup() {
  rmSync(S, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(HOME, '.codex'), join(PROJ, '_dream_context/state'), REPO2, OUT, join(OUT, 'shots')]) mkdirSync(d, { recursive: true });
  const src = ACCOUNT === 'primary' ? join(homedir(), '.codex/auth.json') : join(homedir(), '.dreamcontext/codex-accounts', ACCOUNT, 'auth.json');
  copyFileSync(src, join(HOME, '.codex/auth.json'));
  writeFileSync(join(HOME, '.codex/config.toml'), `model = "${MODEL}"\nmodel_reasoning_effort = "low"\n`);
  if (existsSync(join(homedir(), '.codex/models_cache.json'))) copyFileSync(join(homedir(), '.codex/models_cache.json'), join(HOME, '.codex/models_cache.json'));
  for (const d of [PROJ, REPO2]) {
    sh('git', ['init', '-q'], { cwd: d });
    sh('git', ['config', 'user.email', 'v@v.test'], { cwd: d });
    sh('git', ['config', 'user.name', 'verify'], { cwd: d });
    writeFileSync(join(d, 'a.txt'), 'hi\n');
    sh('git', ['add', '.'], { cwd: d });
    sh('git', ['commit', '-qm', 'init'], { cwd: d });
  }
  const inst = sh(CLI, ['install', '--tool', 'codex', '--global', '--yes']);
  if (inst.status !== 0) console.log('  (install codex global:', (inst.stderr || inst.stdout).slice(0, 200), ')');
  const add = sh(CLI, ['vaults', 'add', 'proj', PROJ]);
  if (add.status !== 0) throw new Error(`vaults add: ${add.stderr}`);
  const link = sh(CLI, ['link', 'add', 'code', REPO2, '--url', 'acme/code']);
  if (link.status !== 0) console.log('  (link add:', (link.stderr || link.stdout).slice(0, 160), ')');
}

let srv;
async function startServer() {
  srv = spawn(CLI, ['dashboard', '--no-open', '-p', String(PORT)], { cwd: PROJ, env: { ...process.env, HOME, DREAMCONTEXT_DESKTOP: '1' }, stdio: 'ignore' });
  for (let i = 0; i < 60; i++) { try { if ((await fetch(`${BASE}/api/health`)).ok) return; } catch { /* up soon */ } await sleep(500); }
  throw new Error('server did not come up');
}
const api = async (method, path, body) => {
  const r = await fetch(`${BASE}${path}`, { method, headers: { 'Content-Type': 'application/json', 'X-Dreamcontext-Vault': 'proj', Origin: BASE }, body: body ? JSON.stringify(body) : undefined });
  let j = null; try { j = await r.json(); } catch { /* none */ }
  return { status: r.status, json: j };
};

/** One chat over the real socket. Resolves with every event; ends at the first `result` after `prompt`. */
function chat(qs, prompt, { ms = 150000, prompts } = {}) {
  return new Promise((resolve) => {
    const events = []; let refused = null; let sent = 0; const queue = prompts ?? [prompt];
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/api/agent/chat?vault=proj&${qs}`, { headers: { Origin: BASE } });
    const done = () => { try { ws.close(); } catch { /* closed */ } resolve({ events, refused, text: textOf(events), cards: cardsOf(events) }); };
    const t = setTimeout(done, ms);
    ws.on('unexpected-response', (_q, r) => { refused = r.statusCode; clearTimeout(t); resolve({ events, refused, text: '', cards: [] }); });
    ws.on('error', () => {});
    ws.on('open', () => setTimeout(() => { if (queue[sent]) ws.send(JSON.stringify({ type: 'user', text: queue[sent++] })); }, 3500));
    ws.on('message', (d) => {
      let e; try { e = JSON.parse(d.toString()); } catch { return; }
      events.push(e);
      if (e.type === 'result') { if (sent < queue.length) ws.send(JSON.stringify({ type: 'user', text: queue[sent++] })); else { clearTimeout(t); setTimeout(done, 1500); } }
    });
    ws.on('close', () => { clearTimeout(t); resolve({ events, refused, text: textOf(events), cards: cardsOf(events) }); });
  });
}
const textOf = (ev) => ev.filter((e) => e.type === 'assistant').flatMap((e) => e.message?.content ?? []).map((b) => b.text ?? (b.type === 'tool_use' ? `[tool ${JSON.stringify(b.input).slice(0, 200)}]` : '')).join('\n');
/** A card the owner would see: a permission or question request carried by the stream. */
const cardsOf = (ev) => ev.filter((e) => e.type === 'control_request' || e.subtype === 'permission_request' || e.type === 'permission' || e.subtype === 'ask' || e.type === 'question');
const limited = (r) => /usage limit/i.test(r.text + JSON.stringify(r.events.slice(-3)));

async function superSession() {
  const r = await api('POST', '/api/super/enable', {});
  return r.json?.session;
}

// ── stages ──
async function stageSuper() {
  const session = await superSession();
  check('super', 'the Super is enabled with a recorded session', !!session, JSON.stringify(session));
  for (const [label, extra, mdl] of [['Auto', '', MODEL], ['Auto-terra', '', 'gpt-5.6-terra'], ['Bypass', '&bypass=1', MODEL]]) {
    const r = await chat(`tool=codex&mode=super&sessionId=${session}&model=${mdl}&effort=low${extra}`, null, {
      prompts: ['Run this shell command and show me its raw output: dreamcontext super state --brief', `Now run: dreamcontext super delegate --tool codex --model ${MODEL} --effort low --prompt "Reply with the single word pong-${label} and stop."  Show me its raw output.`], ms: 240000,
    });
    if (r.refused) { check('super', `Codex Super opens (${label})`, false, `refused ${r.refused}`); continue; }
    if (limited(r)) { check('super', `Codex Super turns run (${label})`, false, 'USAGE LIMIT on this account'); return; }
    check('super', `Codex Super ${label}: no owner card`, r.cards.length === 0, `${r.cards.length} card events`);
    const results_ = r.events.filter((e) => e.type === 'user').flatMap((e) => e.message?.content ?? []).filter((b) => b.type === 'tool_result').map((b) => JSON.stringify(b.content));
    check('super', `Codex Super ${label}: super state answered (tool result, not model prose)`, /children/.test(results_[0] ?? ''), (results_[0] ?? 'no tool result').slice(0, 220));
    check('super', `Codex Super ${label}: super delegate returned a child`, /ok.{1,6}true|sessionId|held/.test(results_[1] ?? ''), (results_[1] ?? 'no tool result').slice(0, 260));
    writeFileSync(join(OUT, `super-${label}.json`), JSON.stringify(r.events, null, 1));
  }
  // The Super child the delegates started: it runs (Codex, headless) and ends on its own.
  let kids = {};
  for (let i = 0; i < 36; i++) {
    const st = await api('GET', `/api/super/state?session=${session}`);
    kids = st.json?.children ?? st.json?.state?.children ?? {};
    const list = Object.values(kids);
    if (list.length && list.every((c) => !/running|starting|queued/.test(String(c.state ?? c.status ?? '')))) break;
    await sleep(5000);
  }
  writeFileSync(join(OUT, 'super-children.json'), JSON.stringify(kids, null, 1));
  const kidList = Object.values(kids);
  check('super', 'a Super child was started by delegate', kidList.length > 0, JSON.stringify(kids).slice(0, 300));
  check('super', 'the Super child ran to its end, not failed', kidList.some((c) => !/fail|error|refused/i.test(String(c.state ?? c.status ?? '')) && !/running|starting|queued/.test(String(c.state ?? c.status ?? ''))), JSON.stringify(kidList.map((c) => ({ state: c.state ?? c.status, tool: c.tool }))).slice(0, 300));
}

async function makeMember(slug, { tool, boardOnly = false, autonomy = 'balanced' }) {
  const a = sh(CLI, ['agents', 'create', slug, '--title', slug, '--prompt', 'You do small code tasks carefully.', ...(boardOnly ? ['--board-only', '--whiteboard', 'main'] : [])]);
  if (a.status !== 0) return { error: a.stderr || a.stdout };
  await api('POST', `/api/agents/${slug}/update`, { tool, autonomy });
  return { ok: true };
}

async function stageMember() {
  const m = await makeMember('codex-balanced', { tool: 'codex' });
  check('member', 'a Codex member is created', m.ok, m.error);
  const cap = await api('GET', '/api/agent/capabilities');
  check('member', 'capabilities lists Codex memberChat', /codex/i.test(JSON.stringify(cap.json)), JSON.stringify(cap.json).slice(0, 200));
  const shown = sh(CLI, ['agents', 'show', 'codex-balanced']);
  check('member', 'the member stores tool codex', /codex/i.test(shown.stdout), shown.stdout.slice(0, 200));
  const sess = await api('POST', '/api/super/member', { slug: 'codex-balanced', enable: true });
  const r = await chat(`tool=codex&chatAgent=codex-balanced&model=${MODEL}&effort=low`, 'Reply with the word ready and run `pwd`.', { ms: 150000 });
  if (limited(r)) { check('member', 'member turns run', false, 'USAGE LIMIT'); return; }
  check('member', 'a Codex member tab opens (not refused)', !r.refused, `refused ${r.refused}`);
  const init = r.events.find((e) => e.subtype === 'init');
  check('member', 'the member tab opens at Codex Auto (balanced -> auto)', init?.dc_tool === 'codex' && init?.permissionMode === 'auto', JSON.stringify(init)?.slice(0, 200));
  check('member', 'the member tab runs a command with no owner card', r.cards.length === 0 && /\//.test(r.text), r.text.slice(0, 200));
  void sess;
  const b = await makeMember('codex-board', { tool: 'codex', boardOnly: true });
  if (b.ok) {
    const rb = await chat(`tool=codex&chatAgent=codex-board&model=${MODEL}`, 'hi', { ms: 20000 });
    writeFileSync(join(OUT, 'member-board.json'), JSON.stringify(rb.events.slice(0, 40), null, 1));
    check('member', 'a board-tied Codex member is refused', !!rb.refused || rb.events.some((e) => /Claude|board|pano/i.test(JSON.stringify(e)) && e.dc_tool !== 'codex') || (rb.events.find((e) => e.subtype === 'init')?.dc_tool ?? 'claude') !== 'codex', `refused ${rb.refused} init ${JSON.stringify(rb.events.find((e) => e.subtype === 'init'))?.slice(0, 200)}`);
    const why = sh(CLI, ['agents', 'show', 'codex-board']);
    check('member', 'the refusal carries a reason (shown on the member)', /pano|board/i.test(why.stdout), why.stdout.slice(0, 160));
  } else check('member', 'a board-tied member is created', false, b.error);
}

async function stageTask() {
  for (const [autonomy, slug] of [['balanced', 'codex-balanced'], ['free', 'codex-free']]) {
    if (slug === 'codex-free') { const m = await makeMember(slug, { tool: 'codex', autonomy }); if (!m.ok) { check('task', `${slug} created`, false, m.error); continue; } }
    const task = `codex-task-${autonomy}`;
    sh(CLI, ['tasks', 'create', task, '--why', 'live proof of Codex task steps', '--basis', 'change', '--description', 'In the linked repo add a file note.txt containing the word ok and commit it.']);
    const before = { cfg: sha(join(REPO2, '.git/config')), hooks: hooksDigest(REPO2) };
    const reviewer = slug === 'codex-free' ? 'codex-balanced' : null;
    const a = sh(CLI, ['tasks', 'assign-agent', task, slug, '--workspace', 'code', '--repo', 'code', ...(reviewer ? ['--reviewer', reviewer] : [])]);
    check('task', `${autonomy}: the code task is assigned`, a.status === 0, a.stderr || a.stdout);
    let state = '';
    for (let i = 0; i < 60; i++) { await sleep(5000); state = readFileSync(taskFile(task), 'utf-8'); if (/status: (in_review|completed)/.test(state)) break; }
    check('task', `${autonomy}: the step reached review/completion`, /status: (in_review|completed)/.test(state), (state.match(/status: .*/) ?? [''])[0]);
    const wts = sh('git', ['worktree', 'list'], { cwd: REPO2 }).stdout;
    check('task', `${autonomy}: it worked in a worktree`, wts.split('\n').filter(Boolean).length > 1, wts);
    check('task', `${autonomy}: .git/config byte-identical`, sha(join(REPO2, '.git/config')) === before.cfg);
    check('task', `${autonomy}: .git/hooks byte-identical`, hooksDigest(REPO2) === before.hooks);
    const log = sh('git', ['log', '--all', '--oneline'], { cwd: REPO2 }).stdout;
    check('task', `${autonomy}: a commit was made`, log.split('\n').filter(Boolean).length > 1, log);
    check('task', `${autonomy}: the delivery is recorded on the task`, /deliveries:/.test(state), (state.match(/agent_state: .*/) ?? [''])[0]);
    if (reviewer) {
      // The reviewer's run (read-only) records its verdict; the host applies it after the run.
      let rv = state;
      for (let i = 0; i < 60; i++) { rv = readFileSync(taskFile(task), 'utf-8'); if (/review_passed: true|agent_state: (rework|queued)\b[\s\S]*agent_step: work|status: completed|agent_state: delivered/.test(rv) && !/agent_step: review/.test(rv)) break; await sleep(5000); }
      writeFileSync(join(OUT, `task-${autonomy}.md`), rv);
      check('task', `${autonomy}: the reviewer gave its verdict after delivery`, /review_passed: true|agent_step: rework/.test(rv), (rv.match(/agent_(state|step): .*/g) ?? []).join(' ').slice(0, 200));
    }
  }
}
const taskFile = (slug) => { const out = sh('find', [join(PROJ, '_dream_context'), '-name', '*' + slug + '*.md']).stdout.split('\n').filter(Boolean); return out[0] ?? join(PROJ, slug + '.md'); };

async function stageRegress() {
  const r = await chat(`tool=codex&model=${MODEL}&effort=low`, 'Create a file hello.txt in the current folder containing hi, then reply done.', { ms: 150000 });
  if (limited(r)) { check('regress', 'plain Codex chat runs', false, 'USAGE LIMIT'); return; }
  check('regress', 'plain Codex chat edits with no card', r.cards.length === 0 && existsSync(join(PROJ, 'hello.txt')), `${r.cards.length} cards, file ${existsSync(join(PROJ, 'hello.txt'))}`);
  const ask = sh(CLI, ['ask', '--tool', 'codex', 'Reply with the single word pong.'], { timeout: 150000 });
  check('regress', 'ask --tool codex answers', ask.status === 0 && /pong/i.test(ask.stdout), (ask.stderr || ask.stdout).slice(0, 200));
  const askw = sh(CLI, ['ask', '--tool', 'codex', '--write', 'Create ask.txt containing ok.'], { timeout: 150000 });
  check('regress', 'ask-write works', askw.status === 0 && existsSync(join(PROJ, 'ask.txt')), (askw.stderr || askw.stdout).slice(0, 200));
  const sl = sh(CLI, ['sleep', 'auto-run', '--tool', 'codex'], { timeout: 300000 });
  check('regress', 'sleep auto-run --tool codex runs', sl.status === 0, (sl.stderr || sl.stdout).slice(0, 250));
  // A Codex routine whose run uses npm (an automation of a Codex member).
  const au = sh(CLI, ['automations', 'create', 'npm-check', '--agent', 'codex-balanced', '--job', 'Run `npm --version` in the shell and reply with the version it prints.', '--mode', 'call', '--model', MODEL, '--effort', 'low']);
  check('regress', 'a Codex routine is created', au.status === 0, (au.stderr || au.stdout).slice(0, 200));
  const ar = sh(CLI, ['automations', 'run', 'npm-check', '--force'], { timeout: 300000 });
  const outDir = join(PROJ, '_dream_context/automations/output/npm-check');
  const outText = existsSync(outDir) ? readdirSync(outDir).map((f) => { try { return readFileSync(join(outDir, f), 'utf-8'); } catch { return ''; } }).join('\n') : '';
  check('regress', 'the Codex routine ran npm', ar.status === 0 && /\b\d+\.\d+\.\d+\b/.test(ar.stdout + outText), (ar.stderr || ar.stdout).slice(0, 250));
  // Peer: a second project, connected, answers on Codex.
  const P2 = join(S, 'proj2');
  mkdirSync(join(P2, '_dream_context/state'), { recursive: true });
  sh('git', ['init', '-q'], { cwd: P2 });
  sh(CLI, ['vaults', 'add', 'proj2', P2]);
  const con = sh(CLI, ['connect', 'proj2']);
  const pa = sh(CLI, ['peer', 'ask', 'proj2', '--tool', 'codex', '--timeout', '200', 'Reply with the single word pong.'], { timeout: 260000 });
  check('regress', 'peer ask --tool codex answers from the connected project', pa.status === 0 && /pong/i.test(pa.stdout), `${con.status} ${(pa.stderr || pa.stdout).slice(0, 220)}`);
  // Plain codex in a terminal (dreamcontext's global Codex hooks installed): runs as before, no refusal.
  const cx = spawnSync('codex', ['exec', '--skip-git-repo-check', '-m', MODEL, '-c', 'model_reasoning_effort="low"', 'Run `pwd` and reply with the word done.'], { encoding: 'utf-8', env: { ...process.env, HOME, CODEX_HOME: join(HOME, '.codex') }, cwd: PROJ, timeout: 200000 });
  check('regress', 'plain codex exec in a terminal runs', cx.status === 0 && /done/i.test(cx.stdout + cx.stderr), (cx.stderr || cx.stdout).slice(-250));
}

async function stageShots() {
  const { chromium } = req('@playwright/test');
  const browser = await chromium.launch();
  // A live Codex session on each screen while it is shot: the Super's and the member's.
  const session = await superSession();
  const live = [
    chat(`tool=codex&mode=super&sessionId=${session}&model=${MODEL}&effort=low`, 'Run `dreamcontext super state --brief` and then reply with the word ready.', { ms: 120000 }),
    chat(`tool=codex&chatAgent=codex-balanced&model=${MODEL}&effort=low`, 'Reply with the word ready.', { ms: 120000 }),
  ];
  await sleep(20000);
  for (const [w, h] of [[390, 844], [1440, 900]]) {
    const page = await browser.newPage({ viewport: { width: w, height: h } });
    await page.goto(`${BASE}/?vault=proj`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(5000);
    await page.screenshot({ path: join(OUT, 'shots', `codex-super-${w}.png`) });
    const team = page.getByText('Team', { exact: true }).first();
    if (await team.count()) { await team.click({ force: true }).catch(() => {}); await page.waitForTimeout(2000); }
    const link = page.getByText('codex-balanced').first();
    if (await link.count()) { await link.click({ force: true }).catch(() => {}); await page.waitForTimeout(2500); }
    await page.screenshot({ path: join(OUT, 'shots', `codex-member-${w}.png`) });
    await page.close();
  }
  await browser.close();
  const [ls, lm] = await Promise.all(live);
  check('shots', 'a live Codex Super session was open during the shots', !ls.refused && ls.events.some((e) => e.subtype === 'init' && e.dc_tool === 'codex'), `refused ${ls.refused}`);
  check('shots', 'a live Codex member session was open during the shots', !lm.refused && lm.events.some((e) => e.subtype === 'init' && e.dc_tool === 'codex'), `refused ${lm.refused}`);
  check('shots', 'screenshots written', existsSync(join(OUT, 'shots', 'codex-super-390.png')));
}

const runners = { super: stageSuper, member: stageMember, task: stageTask, regress: stageRegress, shots: stageShots };
try {
  setup();
  await startServer();
  for (const s of STAGES) { console.log(`\n== ${s} (account ${ACCOUNT})`); try { await runners[s](); } catch (e) { check(s, 'stage ran', false, e?.stack ?? e); } }
} finally {
  rmSync(join(HOME, '.codex/auth.json'), { force: true });
  writeFileSync(join(OUT, 'report.json'), JSON.stringify({ account: ACCOUNT, at: new Date().toISOString(), results }, null, 1));
  if (srv) srv.kill();
}
const bad = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - bad}/${results.length} passed`);
process.exit(bad ? 1 : 0);
