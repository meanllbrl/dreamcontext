#!/usr/bin/env node
/**
 * Agents in Chat after the mode-menu redesign (2026-11-29, plan D1-D3), end to end.
 *
 *   npm run build && node scripts/verify/chat-agent-picker.mjs
 *
 * WHAT IT DRIVES: the real dashboard server (`dist/index.js dashboard`), the real
 * `/api/agent/chat` WebSocket upgrade, real React in Chromium, and a scripted stand-in for
 * `claude` on a scratch HOME that echoes back the briefing file and permission mode it was
 * spawned with. No tokens are spent.
 *
 *   §1 server: a malformed `chatAgent` is refused at the upgrade; an unapproved agent is
 *      refused with a named reason; an approved one is spawned with its identity briefing
 *      ahead of the tab's mode brief, under the tab's own permission mode.
 *   §1b server: every chat gets `--agents` for the approved agents (never an unapproved one,
 *      never the tab's own agent) and a roster in its briefing saying it can call them.
 *   §4 browser: a chat saved while bound to an agent (seeded in the roster before load, as a
 *      pre-change install left it) restores as that agent (`chatAgent` + `resume`), its chip
 *      shows the agent's face and name, it answers as itself, and its menu shows modes only.
 *   §2 browser: a plain chat's mode menu lists four modes and the Bypass switch, no agents.
 *   §5 browser: Manage members → member → Profile → Talk opens the member's OWN stage: one
 *      socket with `chatAgent` + `mode=super`, no normal chat tab, the session list unchanged;
 *      for a member not approved, no socket carries it (the stage refuses on its own rules).
 *
 * Isolated fake HOME, always; collect, don't fail fast. Exit 0 iff everything passed.
 * `VERIFY_SHOTS=<dir>` saves the open menu, the agent's chat and the final pane.
 */

import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(tmpdir(), 'dreamcontext-verify-chat-agent-picker');
const HOME = join(SCRATCH, 'home');
const PROJ = join(SCRATCH, 'proj');
const ECHO = '<<<DC-SPAWN-ECHO>>>';
const AGENT = 'funnel-watch';
const DRAFT = 'draft-agent';
const LEGACY_AGENT_SID = '3f0c9a52-7a1e-4c8e-9a43-1f5d2b7e6a01';
const LEGACY_PLAIN_SID = '7b2d4e18-5c3a-4f6b-8d91-0a6e3c4f2b77';

const STANDIN = `#!${process.execPath}
import { readFileSync } from 'node:fs';
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
const argv = process.argv.slice(2);
const flag = (name) => { const i = argv.indexOf(name); return i === -1 ? null : (argv[i + 1] ?? null); };
const briefPath = flag('--append-system-prompt-file');
let briefing = null;
if (briefPath) { try { briefing = readFileSync(briefPath, 'utf-8'); } catch (e) { briefing = 'READ-FAILED'; } }
const agentsFile = flag('--agents');
let agents = null;
if (agentsFile) { try { agents = JSON.parse(readFileSync(agentsFile, 'utf-8')); } catch (e) { agents = 'READ-FAILED'; } }
const report = { permissionMode: flag('--permission-mode'), briefing, agents };
let n = 0;
let buf = '';
process.stdin.on('data', (c) => {
  buf += c.toString('utf-8');
  let nl;
  while ((nl = buf.indexOf('\\n')) !== -1) {
    const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
    if (!line) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (o.type !== 'user') continue;
    n++;
    out({ type: 'system', subtype: 'init', session_id: 'verify-agent-picker', model: 'claude-opus-5', cwd: process.cwd(), permissionMode: report.permissionMode, slash_commands: [] });
    const who = (briefing || '').match(/You are "([^"]+)"/);
    out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'I am ' + (who ? who[1] : 'Claude') + '. ' + ${JSON.stringify(ECHO)} + JSON.stringify(report) }] } });
    out({ type: 'result', subtype: 'success', is_error: false, result: 'DONE', num_turns: n, total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1 }, session_id: 'verify-agent-picker' });
  }
});
process.stdin.on('end', () => process.exit(0));
`;

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
  });
}

const cli = (args) => spawnSync(process.execPath, [join(REPO, 'dist', 'index.js'), ...args],
  { cwd: PROJ, env: { ...process.env, HOME }, encoding: 'utf-8' });

function setupScratch() {
  rmSync(SCRATCH, { recursive: true, force: true });
  mkdirSync(join(HOME, '.dreamcontext'), { recursive: true });
  mkdirSync(join(HOME, '.local', 'bin'), { recursive: true });
  mkdirSync(join(PROJ, '_dream_context', 'state'), { recursive: true });
  writeFileSync(join(PROJ, '_dream_context', 'state', '.config.json'), JSON.stringify({
    platforms: [], packs: [], setupVersion: '1', brainRepo: { mode: 'in-tree', enabled: false },
  }));
  writeFileSync(join(HOME, '.dreamcontext', 'agent-ui.json'), `${JSON.stringify({
    enabled: true, restoreTabs: true, defaultAgent: 'claude', autoTitle: false,
    hotkey: 'Ctrl+A', renderer: 'dom', chatView: true, screenMigrated: true,
    chatPermissionMode: 'auto', chatDefaultModel: '', chatDefaultEffort: '',
  }, null, 2)}\n`);
  spawnSync('git', ['init', '-q'], { cwd: PROJ });
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, STANDIN);
  chmodSync(bin, 0o755);
  const add = cli(['vaults', 'add', 'proj', PROJ]);
  if (add.status !== 0) throw new Error(`vaults add failed: ${add.stderr || add.stdout}`);

  const promptFile = join(SCRATCH, 'prompt.md');
  writeFileSync(promptFile, 'Watch the signup funnel and flag any step that drops.');
  for (const [slug, title] of [[AGENT, 'Funnel watch'], [DRAFT, 'Draft agent'], ['weekly-brief', 'Weekly brief']]) {
    const r = cli(['automations', 'create', slug, '--new-member', '--title', title, '--mode', 'call', '--prompt-file', promptFile]);
    if (r.status !== 0) throw new Error(`automations create ${slug} failed: ${r.stderr || r.stdout}`);
  }
  // The draft agent was never approved on this machine: `create` stamps a member made here, so
  // its grant is taken back out of the machine registry. (An edit after approval no longer
  // refuses: the member talks on its last approved text, `approvedTarget`.)
  const regPath = join(HOME, '.dreamcontext', 'automations.json');
  const reg = JSON.parse(readFileSync(regPath, 'utf-8'));
  for (const entry of Object.values(reg.projects ?? {})) {
    if (entry?.agentApprovals) delete entry.agentApprovals[DRAFT];
    if (entry?.approvals) delete entry.approvals[DRAFT];
  }
  writeFileSync(regPath, `${JSON.stringify(reg, null, 2)}\n`);
  // A pre-change install's roster: one chat bound to an agent (made with the old mode-menu
  // pick, which no longer exists) and one plain chat, both with a conversation to resume.
  writeFileSync(join(PROJ, '_dream_context', 'state', '.agent-sessions.json'), JSON.stringify({
    sessions: [
      { title: 'Funnel watch', bypass: false, minimized: false, size: 1, kind: 'chat', sessionId: LEGACY_AGENT_SID, agent: AGENT },
      { title: 'Plain chat', bypass: false, minimized: false, size: 1, kind: 'chat', sessionId: LEGACY_PLAIN_SID },
    ],
    chatPermissionMode: 'auto',
  }, null, 2));
}

async function startServer(port) {
  const PATH = ['/usr/bin', '/bin', '/usr/sbin', '/sbin', dirname(process.execPath)].join(':');
  const srv = spawn(process.execPath, [join(REPO, 'dist', 'index.js'), 'dashboard', '--no-open', '-p', String(port)], {
    cwd: PROJ,
    env: { ...process.env, HOME, PATH, DREAMCONTEXT_DESKTOP: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try { if ((await fetch(`http://127.0.0.1:${port}/`)).ok) return srv; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  srv.kill();
  throw new Error('dashboard server did not come up');
}

/** One WS open: resolves with the echo report, a `_meta` error, or the upgrade's refusal. */
async function openChat(WebSocket, port, params) {
  const qs = new URLSearchParams({ vault: 'proj', bypass: '0', sessionId: crypto.randomUUID(), ...params }).toString();
  const ws = new WebSocket(`ws://127.0.0.1:${port}/api/agent/chat?${qs}`);
  return await new Promise((resolve) => {
    const timer = setTimeout(() => done({ kind: 'timeout' }), 20_000);
    function done(r) { clearTimeout(timer); try { ws.close(); } catch { /* closing */ } resolve(r); }
    ws.on('unexpected-response', (_req, res) => done({ kind: 'refused', status: res.statusCode }));
    ws.on('error', (err) => done({ kind: 'error', message: String(err) }));
    ws.on('open', () => ws.send(JSON.stringify({ type: 'user', text: 'GO' })));
    ws.on('message', (raw) => {
      let f; try { f = JSON.parse(raw.toString('utf-8')); } catch { return; }
      if (f?.type === '_meta' && f.subtype === 'error') { done({ kind: 'meta-error', message: f.message, code: f.code }); return; }
      const text = f?.type === 'assistant' ? (f.message?.content ?? []).map((b) => b.text ?? '').join('') : '';
      const at = text.indexOf(ECHO);
      if (at >= 0) done({ kind: 'echo', ...JSON.parse(text.slice(at + ECHO.length)) });
    });
  });
}

const WS_SPY = `
  window.__dcChatSockets = [];
  const Native = window.WebSocket;
  window.WebSocket = function (url, protocols) {
    try { if (String(url).includes('/api/agent/chat')) window.__dcChatSockets.push(String(url)); } catch {}
    return protocols === undefined ? new Native(url) : new Native(url, protocols);
  };
  window.WebSocket.prototype = Native.prototype;
  Object.assign(window.WebSocket, Native);
`;

const report = {
  pass: 0, fails: [],
  check(label, cond, detail) {
    if (cond) { this.pass++; console.log(`  ✓ ${label}`); }
    else { this.fails.push(label); console.log(`  ✗ ${label}${detail ? `\n      ${detail}` : ''}`); }
  },
};
const ok = (l, c, d) => report.check(l, c, d);

async function serverLeg(WebSocket, port) {
  console.log('\n── §1 the server envelope');
  const bad = await openChat(WebSocket, port, { chatAgent: '../etc' });
  ok('a malformed chatAgent is refused at the upgrade (400)', bad.kind === 'refused' && bad.status === 400, JSON.stringify(bad));
  const draft = await openChat(WebSocket, port, { chatAgent: DRAFT });
  ok('an unapproved agent is refused with a named reason, nothing spawned',
    draft.kind === 'meta-error' && draft.code === 'agent_refused' && /not approved/.test(draft.message), JSON.stringify(draft));
  const good = await openChat(WebSocket, port, { chatAgent: AGENT, mode: 'plan' });
  const b = good.briefing ?? '';
  ok('an approved agent spawns with its identity briefing', good.kind === 'echo'
    && b.includes('AGENT CONVERSATION') && b.includes('You are "Funnel watch"') && b.includes('Watch the signup funnel'), b.slice(0, 300));
  ok('…the identity comes before the tab mode brief, which is still there',
    b.indexOf('AGENT CONVERSATION') >= 0 && b.indexOf('AGENT CONVERSATION') < b.indexOf('# Mode: Plan'));
  ok('…under the tab permission mode, not a board scope', good.permissionMode === 'auto', good.permissionMode);
  const plain = await openChat(WebSocket, port, {});
  ok('a chat without chatAgent is plain Claude', plain.kind === 'echo' && !(plain.briefing ?? '').includes('AGENT CONVERSATION'));

  console.log('\n── §1b the agents as sub-agents');
  const keys = (r) => (r.agents && typeof r.agents === 'object' ? Object.keys(r.agents).sort().join(',') : String(r.agents));
  ok('a plain chat is spawned with --agents for every APPROVED agent', keys(plain) === `${AGENT},weekly-brief`, keys(plain));
  ok('…each carrying the agent identity as its prompt',
    (plain.agents?.[AGENT]?.prompt ?? '').includes('called as a sub-agent') && (plain.agents?.[AGENT]?.prompt ?? '').includes('Watch the signup funnel'));
  ok('…and the briefing tells Claude it can call them',
    (plain.briefing ?? '').includes("## This project's agents") && (plain.briefing ?? '').includes(`- \`${AGENT}\` Funnel watch`)
    && !(plain.briefing ?? '').includes(`\`${DRAFT}\``));
  ok("an agent's own tab can call the others, never itself", keys(good) === 'weekly-brief', keys(good));
}

async function browserLeg(chromium, base) {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 }, colorScheme: 'dark' });
  await page.addInitScript(WS_SPY);
  page.on('pageerror', (e) => console.log(`  [page error] ${String(e).slice(0, 160)}`));
  const vis = (sel) => page.locator(`${sel}:visible`);
  const until = async (fn, ms = 20000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { if (await fn().catch(() => false)) return true; await page.waitForTimeout(150); }
    return false;
  };
  const sockets = () => page.evaluate(() => window.__dcChatSockets ?? []);
  const tabCount = () => page.locator('.agent-tab').count();
  const openSurface = async () => {
    for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(200); }
    if (!(await page.locator('.agent-surface.expanded').count())) {
      for (const sel of ['.agent-fab', '.agent-overlay-head', '.agent-surface']) {
        const el = page.locator(sel).first();
        if (await el.count()) { await el.click({ force: true }).catch(() => {}); await page.waitForTimeout(1200); }
        if (await page.locator('.agent-surface.expanded').count()) break;
      }
    }
  };
  const say = async (text) => {
    await vis('.chat-cmp-input').first().click();
    await vis('.chat-cmp-input').first().fill(text);
    await page.keyboard.press('Enter');
  };
  const paneText = async () => (await vis('.chat-pane').first().innerText()).replace(/\s+/g, ' ');
  const modeTrigger = () => vis('.chat-cmp-perm-wrap .chat-cmp-modetrigger').first();
  const shots = process.env.VERIFY_SHOTS;
  const sessionList = async () => {
    const r = await page.evaluate(async () => (await fetch('/api/agent/sessions?vault=proj')).json()).catch(() => null);
    return (r?.sessions ?? []).filter((s) => s.kind === 'chat' && !s.agent).map((s) => s.sessionId ?? s.title).sort().join('|');
  };

  await page.goto(`${base}/?vault=proj`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(4000);
  await openSurface();

  // ── §4 a chat saved while bound to an agent (before agents left the mode menu) ──────
  console.log('\n── §4 a legacy agent-bound chat restores and answers as its agent');
  const restored = await sockets();
  ok('the legacy agent tab resumes as the agent (chatAgent + resume)',
    await until(async () => (await sockets()).some((u) => u.includes(`chatAgent=${AGENT}`) && u.includes(`resume=${LEGACY_AGENT_SID}`)), 20000),
    (await sockets()).join('\n      ') || restored.join('\n      '));
  // Bring the agent's tab forward and talk to it.
  const agentTab = page.locator('.agent-tab').filter({ hasText: 'Funnel watch' }).first();
  if (await agentTab.count()) await agentTab.click().catch(() => {});
  await page.waitForTimeout(800);
  ok('…its chip shows the agent\'s face and name, no bolt',
    await until(async () => (await modeTrigger().innerText()).includes('Funnel watch')
      && (await modeTrigger().locator('.agent-av, img, [class*="avatar"]').count()) > 0
      && (await modeTrigger().locator('.chat-cmp-modetrigger-bypass').count()) === 0),
    await modeTrigger().innerText().catch(() => '<none>'));
  await say('Who are you?');
  ok('…and the agent answers as itself', await until(async () => (await paneText()).includes('I am Funnel watch'), 25000), (await paneText()).slice(-200));
  await modeTrigger().click();
  await page.waitForTimeout(400);
  ok('…its menu shows the modes only: no agents, no permission switch',
    (await vis('.chat-cmp-modemenu .chat-cmp-pickrow.is-mode').count()) === 4
    && (await vis('.chat-cmp-modemenu [role="menuitemcheckbox"]').count()) === 0
    && (await vis('.chat-cmp-modemenu [data-agent]').count()) === 0);
  if (shots) await page.screenshot({ path: `${shots}/chat-agent-picker-legacy.png` });
  await page.keyboard.press('Escape');

  // ── §2 a plain chat's mode menu lists no agents (plan criterion 1) ─────────────────
  console.log('\n── §2 the mode menu of a plain chat lists no agents');
  const plainTab = page.locator('.agent-tab').filter({ hasText: 'Plain chat' }).first();
  if (await plainTab.count()) await plainTab.click().catch(() => {});
  await page.waitForTimeout(800);
  await modeTrigger().click();
  await page.waitForTimeout(400);
  const menuText = await vis('.chat-cmp-modemenu').first().innerText().catch(() => '');
  ok('four modes and one Bypass permissions switch',
    (await vis('.chat-cmp-modemenu .chat-cmp-pickrow.is-mode').count()) === 4
    && (await vis('.chat-cmp-modemenu [role="menuitemcheckbox"]').count()) === 1, menuText.replace(/\s+/g, ' '));
  ok('…no Agents section, no agent by name, no Claude row, no Manage agents',
    !/\bAgents\b|Funnel watch|Draft agent|Weekly brief|Manage agents|\bClaude\b/.test(menuText)
    && (await page.locator('.chat-cmp-modemenu [data-agent]').count()) === 0, menuText.replace(/\s+/g, ' '));
  if (shots) await page.screenshot({ path: `${shots}/chat-agent-picker-menu.png` });
  await page.keyboard.press('Escape');

  // ── §5 Talk on a member's profile opens its own stage, never a chat tab (plan D2) ──
  console.log('\n── §5 Talk opens the member\'s stage, never a normal chat tab');
  const talkFrom = async (slug) => {
    await page.evaluate((s) => window.dispatchEvent(new CustomEvent('dreamcontext-manage-members', { detail: { slug: s } })), slug);
    const modal = page.locator('[data-testid="manage-members-modal"]');
    if (!(await until(async () => (await modal.count()) > 0, 10000))) return 'no-modal';
    const member = modal.locator(`[data-testid="manage-members-member"][data-slug="${slug}"]`).first();
    if (await member.count()) await member.click().catch(() => {});
    await page.waitForTimeout(400);
    const profileTab = modal.locator('[data-panel-tab="profile"]').first();
    if (await profileTab.count()) await profileTab.click().catch(() => {});
    await page.waitForTimeout(400);
    const talk = modal.locator('.agp-actions .agp-btn--primary').first();
    if (!(await talk.count())) return 'no-talk';
    if (await talk.isDisabled()) return 'disabled';
    await talk.click();
    return 'clicked';
  };
  const runTalk = async (slug, expectStage) => {
    const tabsBefore = await tabCount();
    const listBefore = await sessionList();
    const before = (await sockets()).length;
    const how = await talkFrom(slug);
    ok(`${slug}: Talk is offered and clickable (ungated)`, how === 'clicked', how);
    ok(`${slug}: …the modal closes`, await until(async () => (await page.locator('[data-testid="manage-members-modal"]').count()) === 0, 10000));
    if (expectStage) {
      ok(`${slug}: …its own Super conversation opens (chatAgent + mode=super)`,
        await until(async () => (await sockets()).slice(before).some((u) => u.includes(`chatAgent=${slug}`) && /[?&]mode=super\b/.test(u)), 25000),
        (await sockets()).slice(before).join('\n      '));
      ok(`${slug}: …exactly one new socket carries the member`,
        (await sockets()).slice(before).filter((u) => u.includes(`chatAgent=${slug}`)).length === 1,
        (await sockets()).slice(before).join('\n      '));
    } else {
      await page.waitForTimeout(4000);
      ok(`${slug}: …no socket carries the member (the stage refuses on its own rules)`,
        !(await sockets()).slice(before).some((u) => u.includes(`chatAgent=${slug}`)), (await sockets()).slice(before).join('\n      '));
    }
    ok(`${slug}: …no new socket anywhere carries chatAgent without mode=super`,
      !(await sockets()).slice(before).some((u) => u.includes('chatAgent=') && !/[?&]mode=super\b/.test(u)),
      (await sockets()).slice(before).join('\n      '));
    await page.waitForTimeout(1500); // the roster PUT is debounced
    // Talk navigates to the member's own stage, where the Chat tab strip is not drawn, so the
    // tab count is not a measure here; the saved plain session list is.
    ok(`${slug}: …the plain session list does not change`,
      (await sessionList()) === listBefore,
      `list ${listBefore} → ${await sessionList()} (tabs ${tabsBefore} → ${await tabCount()})`);
  };
  await runTalk(AGENT, true);
  if (shots) await page.screenshot({ path: `${shots}/chat-agent-picker-talk.png` });
  await runTalk(DRAFT, false);
  ok('no chat-mode URL carries an agent mode', !(await sockets()).some((u) => /[?&]mode=agent\b/.test(u)));
  await browser.close();
}

let server = null;
try {
  const { WebSocket } = await import('ws');
  const { chromium } = await import('@playwright/test');
  console.log('· setting up scratch vault, two agents and a scripted claude (isolated HOME)…');
  setupScratch();
  const port = await freePort();
  console.log(`· starting the real dashboard server on ${port}…`);
  server = await startServer(port);
  await serverLeg(WebSocket, port);
  await browserLeg(chromium, `http://127.0.0.1:${port}`);
} catch (err) {
  report.fails.push(`harness: ${err instanceof Error ? err.message : String(err)}`);
  console.error(err);
} finally {
  if (server) server.kill();
}

console.log(`\n${report.fails.length === 0 ? '✅' : '❌'} ${report.pass} passed, ${report.fails.length} failed`);
report.fails.forEach((f) => console.log('   ✗', f));
process.exit(report.fails.length ? 1 : 0);
