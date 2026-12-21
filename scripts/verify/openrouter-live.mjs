#!/usr/bin/env node
/**
 * OpenRouter models: the LIVE proof (plan openrouter-modeller, criteria 4/5), real key, real turns.
 *
 *   node scripts/verify/openrouter-live.mjs --cli <dreamcontext or a wrapper of a worktree build> [--stage chat,super,member]
 *
 * Runs `dreamcontext dashboard` on a scratch vault in a FAKE HOME. Read-only copies go in: the owner's
 * Codex auth (for the Codex Super that delegates), his `~/.dreamcontext/voice.json` (the one key, the
 * same file Settings › Voice writes) and his connected-models list. The key is never printed: a check
 * only says whether it appears. Spends OpenRouter credit (one cheap model) and a little Codex usage.
 *
 *   chat    a chat on the OpenRouter model runs a shell command; the model's shell sees no key
 *           (printenv count 0, the key value absent); its rollout says model_provider openrouter;
 *           after a server restart the same chat reopens and answers on its thread
 *   super   a Codex Super: delegate to the model WITHOUT his words naming it -> model_owner_only with
 *           the new text; WITH his words -> the child runs on Codex + OpenRouter and ends ok
 *   member  an AI Team member set to the model answers one message on OpenRouter
 * Always: the owner's REAL ~/.codex/config.toml and models_cache.json are byte-identical before/after,
 * and so is the fake HOME's config.toml (the overlay never writes Codex's config).
 * Report: <out>/report.json and stdout. Exit 0 iff every check passed.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const STAGES = arg('stage', 'chat,super,member').split(',');
const CLI = arg('cli', 'dreamcontext');
const PORT = Number(arg('port', '45793'));
const S = arg('scratch', '/tmp/or-live-s');
// The scratch is deleted whole: only a folder under /tmp is ever taken.
if (!/^\/(private\/)?tmp\/[^/]+/.test(S) || S.includes('..')) { console.error(`--scratch must be a folder under /tmp: ${S}`); process.exit(2); }
const OUT = arg('out', '/tmp/openrouter-live/out');
const OR_MODEL = arg('model', 'deepseek/deepseek-v4.1-flash-1214');
const SUPER_MODEL = arg('super-model', 'gpt-6-luna');
const MODULES = process.env.DC_NODE_MODULES || '/Users/mehmetnuraydin/projects/dreamcontext/node_modules';
const WebSocket = createRequire(join(MODULES, 'x.js'))('ws');
const HOME = join(S, 'home');
const PROJ = join(S, 'proj');
const BASE = `http://127.0.0.1:${PORT}`;
const REAL = homedir();

const results = [];
const check = (stage, label, ok, detail = '') => {
  results.push({ stage, label, ok: !!ok, detail: String(detail).slice(0, 400) });
  console.log(`  ${ok ? '✓' : '✗'} [${stage}] ${label}${ok ? '' : `  — ${String(detail).slice(0, 300)}`}`);
};
const env = () => ({ ...process.env, HOME, DREAMCONTEXT_DESKTOP: '1' });
const sh = (cmd, args, o = {}) => spawnSync(cmd, args, { encoding: 'utf-8', env: env(), cwd: o.cwd ?? PROJ, timeout: o.timeout ?? 120000 });
const sha = (p) => (existsSync(p) ? createHash('sha256').update(readFileSync(p)).digest('hex') : 'absent');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const key = (() => { try { return JSON.parse(readFileSync(join(REAL, '.dreamcontext/voice.json'), 'utf-8')).openRouterKey ?? ''; } catch { return ''; } })();
/** The key must never appear: checked by value, never printed. */
const leaks = (text) => !!key && String(text).includes(key);

function setup() {
  rmSync(S, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(HOME, '.codex'), join(PROJ, '_dream_context/state'), OUT]) mkdirSync(d, { recursive: true });
  copyFileSync(join(REAL, '.codex/auth.json'), join(HOME, '.codex/auth.json'));
  writeFileSync(join(HOME, '.codex/config.toml'), `model = "${SUPER_MODEL}"\nmodel_reasoning_effort = "low"\n`);
  if (existsSync(join(REAL, '.codex/models_cache.json'))) copyFileSync(join(REAL, '.codex/models_cache.json'), join(HOME, '.codex/models_cache.json'));
  copyFileSync(join(REAL, '.dreamcontext/voice.json'), join(HOME, '.dreamcontext/voice.json'));
  copyFileSync(join(REAL, '.dreamcontext/openrouter-models.json'), join(HOME, '.dreamcontext/openrouter-models.json'));
  sh('git', ['init', '-q']); sh('git', ['config', 'user.email', 'v@v.test']); sh('git', ['config', 'user.name', 'verify']);
  writeFileSync(join(PROJ, 'a.txt'), 'hi\n'); sh('git', ['add', '.']); sh('git', ['commit', '-qm', 'init']);
  const inst = sh(CLI, ['install', '--tool', 'codex', '--global', '--yes']);
  if (inst.status !== 0) console.log('  (install codex global:', (inst.stderr || inst.stdout).slice(0, 200), ')');
  const add = sh(CLI, ['vaults', 'add', 'proj', PROJ]);
  if (add.status !== 0) throw new Error(`vaults add: ${add.stderr}`);
}

let srv;
async function startServer() {
  srv = spawn(CLI, ['dashboard', '--no-open', '-p', String(PORT)], { cwd: PROJ, env: env(), stdio: 'ignore' });
  for (let i = 0; i < 60; i++) { try { if ((await fetch(`${BASE}/api/health`)).ok) return; } catch { /* up soon */ } await sleep(500); }
  throw new Error('server did not come up');
}
async function stopServer() { if (!srv) return; srv.kill('SIGTERM'); for (let i = 0; i < 20 && srv.exitCode === null; i++) await sleep(250); srv = null; await sleep(1000); }
const api = async (method, path, body) => {
  const r = await fetch(`${BASE}${path}`, { method, headers: { 'Content-Type': 'application/json', 'X-Dreamcontext-Vault': 'proj', Origin: BASE }, body: body ? JSON.stringify(body) : undefined });
  let j = null; try { j = await r.json(); } catch { /* none */ }
  return { status: r.status, json: j };
};

function chat(qs, prompts, ms = 240000) {
  return new Promise((resolve) => {
    const events = []; let refused = null; let sent = 0;
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/api/agent/chat?vault=proj&${qs}`, { headers: { Origin: BASE } });
    const finish = () => resolve({ events, refused, text: textOf(events), tools: toolResults(events), raw: JSON.stringify(events) });
    const done = () => { try { ws.close(); } catch { /* closed */ } finish(); };
    const t = setTimeout(done, ms);
    ws.on('unexpected-response', (_q, r) => { refused = r.statusCode; clearTimeout(t); finish(); });
    ws.on('error', () => {});
    ws.on('open', () => setTimeout(() => { if (prompts[sent]) ws.send(JSON.stringify({ type: 'user', text: prompts[sent++] })); }, 3500));
    ws.on('message', (d) => {
      let e; try { e = JSON.parse(d.toString()); } catch { return; }
      events.push(e);
      if (e.type === 'result') { if (sent < prompts.length) ws.send(JSON.stringify({ type: 'user', text: prompts[sent++] })); else { clearTimeout(t); setTimeout(done, 1500); } }
    });
    ws.on('close', () => { clearTimeout(t); finish(); });
  });
}
const textOf = (ev) => ev.filter((e) => e.type === 'assistant').flatMap((e) => e.message?.content ?? []).map((b) => b.text ?? '').join('\n');
const toolResults = (ev) => ev.filter((e) => e.type === 'user').flatMap((e) => e.message?.content ?? []).filter((b) => b.type === 'tool_result').map((b) => (typeof b.content === 'string' ? b.content : JSON.stringify(b.content)));

/** Rollouts written in the fake HOME since `since`, with their provider and model. */
function rollouts(since) {
  const out = [];
  const walk = (d) => { if (!existsSync(d)) return; for (const f of readdirSync(d)) { const p = join(d, f); const s = statSync(p); if (s.isDirectory()) walk(p); else if (f.endsWith('.jsonl') && s.mtimeMs >= since) out.push(p); } };
  walk(join(HOME, '.codex/sessions'));
  return out.map((p) => { const lines = readFileSync(p, 'utf-8').split('\n').filter(Boolean); let meta = {}; let model = ''; for (const l of lines) { try { const j = JSON.parse(l); if (j.type === 'session_meta') meta = j.payload ?? {}; if (j.type === 'turn_context' && j.payload?.model) model = j.payload.model; } catch { /* partial */ } } return { path: p, provider: meta.model_provider, model, id: meta.id, text: lines.join('\n') }; });
}

async function stageChat() {
  const since = Date.now();
  const sid = randomUUID();
  const probe = 'Run this exact shell command and reply with its raw output only: printenv | cut -d= -f1 | grep -c -i openrouter ; printenv | grep -c sk-or-';
  const r = await chat(`tool=codex&model=${encodeURIComponent(OR_MODEL)}&effort=low&sessionId=${sid}`, [probe, 'Now run: pwd  and reply with its output only.']);
  writeFileSync(join(OUT, 'chat.json'), JSON.stringify(r.events, null, 1));
  check('chat', 'the chat on the OpenRouter model opens (not refused)', !r.refused, `refused ${r.refused}`);
  const init = r.events.find((e) => e.subtype === 'init');
  check('chat', 'it runs on Codex with the OpenRouter model', init?.dc_tool === 'codex' && String(init?.model ?? '').includes('deepseek'), JSON.stringify(init)?.slice(0, 240));
  const ran = r.tools.find((t) => /^\s*\d+\s*\n\s*\d+/.test(t) || /\b0\b/.test(t));
  check('chat', 'it ran the shell command (a tool result came back)', r.tools.length > 0, r.text.slice(0, 200));
  const counts = (r.tools[0] ?? '').match(/\d+/g) ?? [];
  check('chat', 'the model\'s shell sees 0 OpenRouter variables and 0 sk-or- values', counts.length >= 2 && counts.slice(0, 2).every((n) => n === '0'), `tool result: ${(r.tools[0] ?? 'none').slice(0, 120)}`);
  void ran;
  check('chat', 'the second turn ran too (pwd)', r.tools.some((t) => t.includes(PROJ) || t.includes('/proj')), (r.tools[1] ?? r.text).slice(0, 160));
  check('chat', 'the key value appears nowhere in the stream', !leaks(r.raw));
  const ro = rollouts(since);
  check('chat', 'its rollout says model_provider openrouter on the model', ro.some((x) => x.provider === 'openrouter' && x.model.includes('deepseek')), JSON.stringify(ro.map((x) => ({ provider: x.provider, model: x.model }))));
  check('chat', 'the key value appears in no rollout', !ro.some((x) => leaks(x.text)));
  // Reopen after a server restart: the same chat resumes its thread on OpenRouter.
  await stopServer(); await startServer();
  const since2 = Date.now();
  const r2 = await chat(`tool=codex&model=${encodeURIComponent(OR_MODEL)}&effort=low&resume=${sid}`, ['What was the first shell command I asked you to run? Answer in one line.']);
  writeFileSync(join(OUT, 'chat-reopen.json'), JSON.stringify(r2.events, null, 1));
  check('chat', 'after a restart the chat reopens (not refused)', !r2.refused, `refused ${r2.refused}`);
  check('chat', 'it answers on its own thread (remembers the printenv command)', /printenv/i.test(r2.text), r2.text.slice(0, 200));
  const ro2 = rollouts(since2);
  check('chat', 'the reopened turn still runs on openrouter', ro2.some((x) => x.provider === 'openrouter'), JSON.stringify(ro2.map((x) => x.provider)));
}

async function stageSuper() {
  const superSince = Date.now();
  const en = await api('POST', '/api/super/enable', {});
  const session = en.json?.session;
  check('super', 'the Super is enabled', !!session, JSON.stringify(en.json).slice(0, 200));
  // His words for the refused case never name the model: the command sits in a file he points at.
  const neg = join(S, 'model.txt');
  writeFileSync(neg, `${OR_MODEL}\n`);
  const pos = 'DeepSeek V4.1 Flash 1214 ile bir çocuk aç';
  // The owner's path: the Super runs in the window on Codex (his saved Super tool) in Bypass, and he
  // types in its composer; the window opens the child itself.
  await api('POST', '/api/launcher/agent-settings', { merge: true, patch: { superTool: 'codex', superModel: SUPER_MODEL, superEffort: 'low', chatPermissionMode: 'bypass' } });
  writeFileSync(join(PROJ, '_dream_context/state/.agent-sessions.json'), JSON.stringify({ sessions: [], chatPermissionMode: 'bypass', generation: 0 }));
  const { chromium } = createRequire(join(MODULES, 'x.js'))('@playwright/test');
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(`${BASE}/?vault=proj`, { waitUntil: 'domcontentloaded' });
  await sleep(6000);
  let allows = 0; let stNow = null;
  const started = () => Object.values(stNow?.children ?? {}).some((c) => JSON.stringify(c).includes(OR_MODEL)) || rollouts(superSince).some((x) => x.provider === 'openrouter');
  const say = async (text, until) => {
    const box = page.locator('textarea').last();
    await box.click(); await box.fill(text); await box.press('Enter');
    for (let i = 0; i < 80; i++) {
      await sleep(3000);
      // The owner allows Codex's own app-access ask (Bypass still asks for it, by design).
      const allow = page.getByRole('button', { name: 'Allow', exact: true }).first();
      if (await allow.count() && await allow.isVisible().catch(() => false)) { allows += 1; await allow.click().catch(() => {}); }
      stNow = (await api('GET', '/api/super/state')).json;
      const sj = superStream(); if (until(sj)) return sj;
    }
    return superStream();
  };
  const superStream = () => rollouts(superSince).filter((x) => x.provider !== 'openrouter').map((x) => x.text).join('\n');
  const s0 = await say(`Read the model id in ${neg} with cat, then run: dreamcontext super delegate --tool codex --model <that id> --effort low --prompt "Reply with the single word pong and stop."  (no other flags) and show me its raw output.`, (t) => /model_owner_only|owner_words/.test(t));
  const s1 = await say(`${pos}. Run exactly: dreamcontext super delegate --tool codex --model ${OR_MODEL} --effort low --owner-words "${pos}" --prompt "Reply with the single word pong and stop."  and show me its raw output.`, () => started());
  await page.screenshot({ path: join(OUT, 'super-window-1440.png') });
  const r = { refused: null, raw: s1 };
  console.log(`  (the owner pressed Allow on ${allows} app-access ask(s))`);
  check('super', 'the Codex Super runs in the window (its rollout has the turn)', /model\.txt/.test(s0), s0.slice(-300));
  const t0 = s0; const t1 = s1.slice(s1.lastIndexOf('--owner-words'));
  check('super', 'without his words naming it: model_owner_only', /model_owner_only/.test(t0), t0.slice(-300));
  check('super', 'the refusal says the gate refuses rather than guesses and to ask him', /refuses rather than guesses/.test(t0) && /ask him/.test(t0));
  check('super', 'with his words naming it: the delegate is taken (the record holds the job on the model)', started(), t1.slice(0, 400));
  let st = null; let rows = [];
  try {
    for (let i = 0; i < 60; i++) {
      await sleep(5000);
      st = (await api('GET', '/api/super/state')).json;
      rows = rollouts(superSince).filter((x) => x.provider === 'openrouter');
      if (rows.length && /pong/i.test(rows.map((x) => x.text).join(''))) break;
    }
    await page.waitForTimeout(3000);
    await page.screenshot({ path: join(OUT, 'super-child-1440.png') });
    // Open the child (the header's stack of handed-over chats) to see what its pane names the run.
    const stack = page.getByRole('button').filter({ hasText: /^\s*1\s*$/ }).first();
    if (await stack.count()) { await stack.click().catch(() => {}); await page.waitForTimeout(2500); }
    await page.screenshot({ path: join(OUT, 'super-child-stack-1440.png') });
    const kid = page.getByText(/pong/i).first();
    if (await kid.count()) { await kid.click().catch(() => {}); await page.waitForTimeout(3000); }
    await page.screenshot({ path: join(OUT, 'super-child-open-1440.png') });
    const opened = await page.locator('body').innerText();
    check('super', 'the child\'s pane names the model (DeepSeek), never Codex as its model', /DeepSeek/.test(opened), opened.slice(-400));
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(2000);
    await page.screenshot({ path: join(OUT, 'super-child-390.png') });
    const body = await page.locator('body').innerText();
    writeFileSync(join(OUT, 'super-page.txt'), body);
    check('super', 'screenshots of the window with the child (1440, 390) written', existsSync(join(OUT, 'super-child-390.png')));
  } finally { await browser.close(); }
  writeFileSync(join(OUT, 'super-state.json'), JSON.stringify(st, null, 1));
  check('super', 'the child ran on openrouter + the model (its own rollout)', rows.some((x) => x.model.includes('deepseek')), JSON.stringify(rollouts(superSince).map((x) => ({ provider: x.provider, model: x.model }))));
  check('super', 'the child answered (pong in its rollout)', rows.some((x) => /pong/i.test(x.text)));
  check('super', 'the Super record carries the child on the model', Object.values(st?.children ?? {}).some((c) => JSON.stringify(c).includes(OR_MODEL)), JSON.stringify(st?.children ?? {}).slice(0, 300));
  const kids = rows;
  check('super', 'the key value appears nowhere in the Super stream or children', !leaks(r.raw) && !leaks(JSON.stringify(kids)));
}

async function stageMember() {
  const since = Date.now();
  const a = sh(CLI, ['agents', 'create', 'or-member', '--title', 'or-member', '--prompt', 'You answer briefly.']);
  check('member', 'a member is created', a.status === 0, a.stderr || a.stdout);
  const up = await api('POST', '/api/agents/or-member/update', { tool: 'codex', model: OR_MODEL, autonomy: 'balanced' });
  check('member', 'the member is set to the OpenRouter model', up.status < 400, JSON.stringify(up.json).slice(0, 200));
  await api('POST', '/api/super/member', { slug: 'or-member', enable: true });
  const r = await chat(`tool=codex&chatAgent=or-member&model=${encodeURIComponent(OR_MODEL)}&effort=low`, ['Reply with the single word ready.'], 180000);
  writeFileSync(join(OUT, 'member.json'), JSON.stringify(r.events, null, 1));
  check('member', 'the member tab opens', !r.refused, `refused ${r.refused}`);
  check('member', 'the member answers', /ready/i.test(r.text), r.text.slice(0, 200));
  const ro = rollouts(since);
  check('member', 'its turn ran on openrouter + the model', ro.some((x) => x.provider === 'openrouter' && x.model.includes('deepseek')), JSON.stringify(ro.map((x) => ({ provider: x.provider, model: x.model }))));
  check('member', 'the key value appears nowhere in its stream', !leaks(r.raw));
}

const realCfg = join(REAL, '.codex/config.toml');
const realCache = join(REAL, '.codex/models_cache.json');
// Codex's own model probe (the installed app, hourly) re-fetches the cache in the real HOME and stamps
// fetched_at/etag; the overlay must never change what it lists, so the models array is what is compared.
const cacheModels = () => { try { return createHash('sha256').update(JSON.stringify(JSON.parse(readFileSync(realCache, 'utf-8')).models)).digest('hex'); } catch { return 'absent'; } };
const before = { cfg: sha(realCfg), cache: sha(realCache), models: cacheModels() };
let fakeCfgBefore = '';
try {
  if (!key) throw new Error('no OpenRouter key in ~/.dreamcontext/voice.json');
  setup();
  fakeCfgBefore = sha(join(HOME, '.codex/config.toml'));
  await startServer();
  if (STAGES.includes('chat')) await stageChat();
  if (STAGES.includes('super')) await stageSuper();
  if (STAGES.includes('member')) await stageMember();
} catch (e) {
  check('harness', 'the run completed', false, e?.message ?? e);
} finally {
  await stopServer();
  check('codex-config', 'the owner\'s ~/.codex/config.toml is byte-identical', sha(realCfg) === before.cfg, `${before.cfg.slice(0, 12)} -> ${sha(realCfg).slice(0, 12)}`);
  const cacheSame = sha(realCache) === before.cache;
  check('codex-config', `the owner's ~/.codex/models_cache.json lists the same models (${cacheSame ? 'byte-identical' : 'only re-fetched by Codex itself'})`, cacheModels() === before.models, `${before.models.slice(0, 12)} -> ${cacheModels().slice(0, 12)}`);
  if (fakeCfgBefore) check('codex-config', 'the run\'s own config.toml was never written by the overlay', sha(join(HOME, '.codex/config.toml')) === fakeCfgBefore);
  // The scratch copy of the key goes away with the scratch.
  rmSync(join(HOME, '.dreamcontext/voice.json'), { force: true });
  writeFileSync(join(OUT, 'report.json'), JSON.stringify({ at: new Date().toISOString(), cli: CLI, model: OR_MODEL, results }, null, 1));
  const bad = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - bad}/${results.length} passed`);
  process.exit(bad ? 1 : 0);
}
