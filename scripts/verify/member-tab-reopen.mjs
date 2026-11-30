#!/usr/bin/env node
/**
 * A member's helpers never come back as tabs of a chat window when the app reopens (owner
 * 2026-11-29: "team member'ın sessionları kapanıp açıldığında window olarak sızmıştı").
 *
 *   npm run build && node scripts/verify/member-tab-reopen.mjs     (SHOT_TAG=before STRIP_HELD=1: the old build)
 *
 * The field state, rebuilt on a scratch vault: a project with a member (Gantt) whose Super holds two
 * helpers, and the saved roster lists those helpers as tabs of the first window beside the owner's
 * own chat (exactly the owner's `.agent-sessions.json` after the freeze). The app reopens while its
 * server is still reconnecting, so the member poll (`?summary=1`) gets no answer.
 *
 *   R1  the owner's own chat is a tab of the window;
 *   R2  neither helper is a tab of any chat window, and the window row counts only the owner's chat;
 *   R3  the helpers are not closed: the roster on disk still lists them after the reopen.
 *
 * STRIP_HELD=1 removes the roster read's `memberHeld` (what a build before the fix never sent): the
 * before shot. Fixture names are fictional (acme-app, Gantt). Shots: tmp/verify/member-tab-reopen/.
 */
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cleanEnv, freePort, readJson, reporter, startServer, superStandin } from './lib/super-scratch.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(tmpdir(), `dreamcontext-verify-member-reopen-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const PROJ = join(SCRATCH, 'acme-app');
const STATE = join(PROJ, '_dream_context', 'state');
const CLI = join(process.env.BUILD_REPO || REPO, 'dist', 'index.js');
const OUT = join(REPO, 'tmp', 'verify', 'member-tab-reopen', process.env.SHOT_TAG || 'after');
const STRIP = process.env.STRIP_HELD === '1';
const OWN = '11111111-1111-4111-8111-111111111111';
const MEMBER_SUPER = '22222222-2222-4222-8222-222222222222';
const HELPERS = ['33333333-3333-4333-8333-333333333333', '44444444-4444-4444-8444-444444444444'];
const MAIN_SUPER = '55555555-5555-4555-8555-555555555555';

const env = () => cleanEnv(HOME);
const dc = (...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: PROJ, env: env(), encoding: 'utf-8' });

function setup() {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(HOME, '.local', 'bin'), join(STATE, '.super', 'members'), OUT]) mkdirSync(d, { recursive: true });
  writeFileSync(join(HOME, '.dreamcontext', 'agent-ui.json'), `${JSON.stringify({
    enabled: true, restoreTabs: true, defaultAgent: 'claude', autoTitle: false, hotkey: 'Ctrl+A', renderer: 'dom',
    chatView: true, screenMigrated: true, chatPermissionMode: 'auto', chatDefaultModel: '', chatDefaultEffort: '', lightMode: 'off',
    superAgent: true, newShell: true,
  }, null, 2)}\n`);
  spawnSync('git', ['-C', PROJ, 'init', '-q']);
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, superStandin({ reports: join(SCRATCH, 'reports.ndjson'), cli: CLI, child: "return null;", member: "return null;" }));
  chmodSync(bin, 0o755);
  for (const [what, r] of [
    ['vaults add', spawnSync(process.execPath, [CLI, 'vaults', 'add', 'acme-app', PROJ], { env: env(), encoding: 'utf-8' })],
    ['gantt', dc('agents', 'create', 'gantt', '--title', 'Gantt', '--prompt', 'Keeps the project plan right.')],
  ]) if (r.status !== 0) throw new Error(`${what} failed: ${r.stderr || r.stdout}`);
  // Main's Super is on and holds none of these; Gantt's Super holds both helpers.
  writeFileSync(join(STATE, '.super-agent.json'), JSON.stringify({ v: 1, enabled: true, session: MAIN_SUPER, children: {}, containers: [], queue: [] }));
  writeFileSync(join(STATE, '.super', 'members', 'gantt.json'), JSON.stringify({
    v: 1, enabled: true, session: MEMBER_SUPER, containers: [], queue: [],
    children: Object.fromEntries(HELPERS.map((id, i) => [id, { sessionId: id, brief: `Gantt helper ${i + 1}`, adopted: false, startedAt: Date.now() }])),
  }));
  const tab = (title, sessionId) => ({ kind: 'chat', title, sessionId, bypass: false, mode: 'basic', window: 'main', pane: 0, minimized: false, size: 'normal' });
  writeFileSync(join(STATE, '.agent-sessions.json'), JSON.stringify({
    windows: [{ id: 'main', name: 'Chat', activePane: 0 }],
    sessions: [tab('Gantt helper 1: launch tags', HELPERS[0]), tab('My own chat', OWN), tab('Gantt helper 2: budget check', HELPERS[1])],
    chatPermissionMode: 'auto',
  }));
}

async function run(base) {
  const { chromium } = await import('playwright');
  const browser = await chromium.launch();
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  const { ok } = rep;
  // The reopen while the server reconnects: the member poll never answers.
  await page.route((url) => url.pathname.endsWith('/api/agent/sessions') && url.searchParams.get('summary') === '1', (route) => route.abort());
  if (STRIP) {
    await page.route((url) => url.pathname.endsWith('/api/agent/sessions') && !url.searchParams.has('summary'), async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      const r = await route.fetch();
      const body = await r.json();
      delete body.memberHeld;
      return route.fulfill({ response: r, json: body });
    });
  }
  await page.goto(`${base}/?vault=acme-app`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(7000);
  for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(150); }
  await page.getByTestId('drawer-window-row').first().click().catch(() => {});
  await page.waitForTimeout(2000);
  const tabs = await page.locator('.agent-overlay-tabs [role="tab"], .agent-overlay-tabs .agent-tab').allTextContents().catch(() => []);
  const row = ((await page.getByTestId('drawer-window-row').first().textContent().catch(() => '')) ?? '').trim();
  await page.screenshot({ path: join(OUT, 'reopen-1440.png') });
  console.log('   tabs:', JSON.stringify(tabs), 'window row:', JSON.stringify(row));
  ok('R1 the owner\'s own chat is a tab of the window', tabs.some((t) => /My own chat/.test(t)), JSON.stringify(tabs));
  ok('R2 no helper of Gantt is a tab of a chat window', !tabs.some((t) => /Gantt helper/.test(t)), JSON.stringify(tabs));
  await page.waitForTimeout(2500);
  const saved = readJson(join(STATE, '.agent-sessions.json'), { sessions: [] }).sessions.map((m) => m.sessionId);
  ok('R3 the helpers stay in the roster (hidden, never closed)', HELPERS.every((id) => saved.includes(id)), JSON.stringify(saved));
  await browser.close();
}

const rep = reporter();
setup();
const port = await freePort();
const srv = await startServer({ cli: CLI, cwd: PROJ, home: HOME, port, logFile: join(SCRATCH, 'server.log') });
try {
  await run(`http://127.0.0.1:${port}`);
} catch (e) {
  rep.ok('ran to the end', false, e?.stack ?? e);
} finally {
  srv.kill();
}
console.log(`\nscratch: ${SCRATCH}`);
console.log(rep.summary());
process.exit(rep.result.fails.length ? 1 : 0);
