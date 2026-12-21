#!/usr/bin/env node
/**
 * The model picker's OpenRouter rail and Settings › Models, live (plan openrouter-modeller, criteria 7 and 11).
 *
 *   npm run build && node scripts/verify/openrouter-picker.mjs
 *
 * Real dashboard server and React surface in Chromium on a scratch HOME and a fictional vault, with
 * scripts/verify/fake-codex.mjs as `codex` and a placeholder key (never a real one). The OpenRouter
 * list is the copy in the real `~/.dreamcontext/openrouter-catalog.json` when it is there (public
 * data), so the connect search runs with no network. Four picker states (a connected model on the
 * rail, the connect search, no key, the helper missing) at 1440 and 390 px and Settings › Models at
 * 1280 px, each in dark and light: no "Codex" on the OpenRouter rail, no console error.
 * Exit 0 iff every check passed. Screenshots: $SHOTS_DIR or <tmp>/dreamcontext-verify-openrouter/shots.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { chmodSync, copyFileSync, existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(tmpdir(), 'dreamcontext-verify-openrouter');
const HOME = join(SCRATCH, 'home');
const PROJ = join(SCRATCH, 'proj');
const SHOTS = process.env.SHOTS_DIR || join(SCRATCH, 'shots');
const FIXTURES = join(REPO, 'src/vendor/t3/apps/server/src/orchestration-v2/testkit/fixtures');
const OR_ID = 'deepseek/deepseek-v4.1-flash-1214';
const OR_NAME = 'DeepSeek V4.1 Flash 1214';
const CODEX_BIN = join(HOME, '.local', 'bin', 'codex');
const DC = join(HOME, '.dreamcontext');

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
  });
}

/** A streaming Claude that answers each message (copied from model-picker.mjs). */
const CLAUDE_STANDIN = `#!${process.execPath}
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
// A real transcript, so the model picker's cross-tool switch has a conversation to carry.
const fs = require('node:fs'); const path = require('node:path');
const at = process.argv.indexOf('--session-id');
const sid = at > 0 ? process.argv[at + 1] : '';
const dir = path.join(process.env.HOME, '.claude', 'projects', '-verify');
fs.mkdirSync(dir, { recursive: true });
const keep = (o) => { if (sid) fs.appendFileSync(path.join(dir, sid + '.jsonl'), JSON.stringify({ ...o, sessionId: sid, cwd: process.cwd(), uuid: sid + '-' + Math.random(), timestamp: new Date().toISOString() }) + '\\n'); };
let buf = '';
process.stdin.on('data', (c) => {
  buf += c.toString('utf-8'); let nl;
  while ((nl = buf.indexOf('\\n')) !== -1) {
    const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (o.type !== 'user') continue;
    const text = ((o.message && o.message.content) || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
    keep({ type: 'user', message: { role: 'user', content: text } });
    keep({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'CLAUDE SAYS: ' + text }] } });
    out({ type: 'system', subtype: 'init', session_id: 'claude-verify', model: 'claude-opus-5', cwd: process.cwd(), permissionMode: 'auto', slash_commands: [] });
    out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'CLAUDE SAYS: ' + text }] } });
    out({ type: 'result', subtype: 'success', is_error: false, result: 'ok', num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 10, output_tokens: 10 }, session_id: 'claude-verify' });
  }
});
process.stdin.on('end', () => process.exit(0));
`;

const setKey = (on) => writeFileSync(join(DC, 'voice.json'), JSON.stringify(on ? { openRouterKey: 'sk-or-verify-placeholder-not-a-key' } : {}));
const setCodex = (on) => {
  if (on) {
    writeFileSync(CODEX_BIN, `#!/bin/sh\nexec "${process.execPath}" "${join(REPO, 'scripts/verify/fake-codex.mjs')}" "$@"\n`);
    chmodSync(CODEX_BIN, 0o755);
  } else rmSync(CODEX_BIN, { force: true });
};

function setupScratch() {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const d of [DC, join(HOME, '.local', 'bin'), join(HOME, '.codex'), join(PROJ, '_dream_context', 'state'), SHOTS]) mkdirSync(d, { recursive: true });
  setCodex(true);
  writeFileSync(join(HOME, '.codex', 'auth.json'), '{"note":"verify placeholder, not a credential"}');
  writeFileSync(join(HOME, '.codex', 'config.toml'), 'model = "gpt-6-luna"\n');
  writeFileSync(join(HOME, '.codex', 'models_cache.json'), JSON.stringify({ models: [
    { slug: 'gpt-6-luna', display_name: 'GPT-6 Luna', default_reasoning_level: 'medium', supported_reasoning_levels: [{ effort: 'low' }, { effort: 'medium' }, { effort: 'high' }] },
  ] }));
  const realCatalog = join(homedir(), '.dreamcontext', 'openrouter-catalog.json');
  if (existsSync(realCatalog)) copyFileSync(realCatalog, join(DC, 'openrouter-catalog.json'));
  writeFileSync(join(DC, 'openrouter-models.json'), JSON.stringify({
    models: [{ id: OR_ID, name: OR_NAME, contextLength: 1_000_000, priceIn: 0.034, priceOut: 0.6, created: 1765670400, addedAt: '2026-12-20' }],
  }));
  setKey(true);
  // The chat view (not the terminal) with a Claude on PATH, so the composer and its picker render.
  writeFileSync(join(DC, 'agent-ui.json'), `${JSON.stringify({
    enabled: true, restoreTabs: true, defaultAgent: 'claude', autoTitle: false,
    hotkey: 'Ctrl+A', renderer: 'dom', chatView: true, screenMigrated: true,
    chatPermissionMode: 'auto', chatDefaultModel: '', chatDefaultEffort: '',
  }, null, 2)}\n`);
  writeFileSync(join(PROJ, '_dream_context', 'state', '.config.json'), JSON.stringify({
    platforms: [], packs: [], setupVersion: '1', brainRepo: { mode: 'in-tree', enabled: false },
  }));
  const claudeBin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(claudeBin, CLAUDE_STANDIN);
  chmodSync(claudeBin, 0o755);
  spawnSync('git', ['init', '-q'], { cwd: PROJ });
  const add = spawnSync(process.execPath, [join(REPO, 'dist', 'index.js'), 'vaults', 'add', 'proj', PROJ], { env: { ...process.env, HOME }, encoding: 'utf-8' });
  if (add.status !== 0) throw new Error(`vaults add failed: ${add.stderr || add.stdout}`);
}

async function startServer(port) {
  const nodeBin = join(SCRATCH, 'node-bin');
  if (!existsSync(join(nodeBin, 'node'))) { mkdirSync(nodeBin, { recursive: true }); symlinkSync(process.execPath, join(nodeBin, 'node')); }
  // Only node from its own folder: nvm's bin also holds a real codex, which would hide the helper-missing state.
  const PATH = [join(HOME, '.local', 'bin'), '/usr/bin', '/bin', '/usr/sbin', '/sbin', nodeBin].join(':');
  const srv = spawn(process.execPath, [join(REPO, 'dist', 'index.js'), 'dashboard', '--no-open', '-p', String(port)], {
    cwd: PROJ,
    env: { ...process.env, HOME, PATH, NVM_DIR: join(HOME, '.nvm'), VOLTA_HOME: join(HOME, '.volta'), DREAMCONTEXT_DESKTOP: '1', FAKE_CODEX_FIXTURES: FIXTURES, FAKE_CODEX_LOG: join(SCRATCH, 'fake-codex.log'), DREAMCONTEXT_CLI: join(REPO, 'dist', 'index.js') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try { const res = await fetch(`http://127.0.0.1:${port}/`); if (res.ok) return srv; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  srv.kill();
  throw new Error('dashboard server did not come up');
}

const results = [];
const check = (ctx, label, cond, detail) => {
  results.push({ ctx, label, ok: !!cond });
  console.log(`  ${cond ? '✓' : '✗'} [${ctx}] ${label}${!cond && detail ? `  — ${String(detail).replace(/\s+/g, ' ').slice(0, 240)}` : ''}`);
};

async function expandSurface(page) {
  for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(200); }
  if (!(await page.locator('.agent-surface.expanded').count())) {
    for (const sel of ['.agent-fab', '.agent-overlay-head', '.agent-surface']) {
      const el = page.locator(sel).first();
      if (await el.count()) { await el.click({ force: true }).catch(() => {}); await page.waitForTimeout(1200); }
      if (await page.locator('.agent-surface.expanded').count()) break;
    }
  }
}

async function openPage(browser, base, { width, height, theme }) {
  const page = await browser.newPage({ viewport: { width, height }, colorScheme: theme });
  const errors = [];
  page.on('pageerror', (e) => errors.push(`[pageerror] ${String(e).slice(0, 200)}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`[console] ${m.text().slice(0, 200)}`); });
  await page.goto(`${base}/?vault=proj`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(3000);
  return { page, errors };
}

const vis = (page, sel) => page.locator(`${sel}:visible`);
const until = async (page, fn, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await page.waitForTimeout(150); } return false; };
const shot = (page, name) => page.screenshot({ path: join(SHOTS, `${name}.png`) });

/** A chat on screen with the picker open on the OpenRouter rail. */
async function pickerOnRail(page) {
  await expandSurface(page);
  if (!(await vis(page, '.chat-cmp-input').count())) await page.getByRole('button', { name: /Start chat/ }).first().click().catch(() => {});
  await until(page, async () => (await vis(page, '.chat-cmp-input').count()) > 0, 10000);
  // A fresh chat is parked until its first message: only a live one offers the other tools.
  const input = vis(page, '.chat-cmp-input').first();
  await input.click();
  await input.fill('hello');
  await page.keyboard.press('Enter');
  await until(page, async () => ((await vis(page, '.chat-pane').first().innerText().catch(() => '')) ?? '').includes('CLAUDE SAYS'), 20000);
  await until(page, async () => (await vis(page, '.chat-cmp-send.is-stop').count()) === 0, 15000);
  await page.waitForTimeout(800);
  await page.keyboard.press('Escape');
  await vis(page, '.chat-cmp-modeltrigger[title^="Model and reasoning effort"]').first().click({ timeout: 8000 });
  await until(page, async () => (await vis(page, '[data-testid="model-picker"]').count()) > 0, 5000);
  const picker = vis(page, '[data-testid="model-picker"]').first();
  await picker.getByRole('button', { name: /^OpenRouter/ }).first().click({ timeout: 5000 });
  await page.waitForTimeout(400);
  return picker;
}

const noCodex = (t) => !/codex/i.test(t);

async function pickerStates(browser, base, state) {
  for (const [width, height] of [[1440, 960], [390, 844]]) {
    for (const theme of ['dark', 'light']) {
      const ctx = `${state} ${width} ${theme}`;
      const { page, errors } = await openPage(browser, base, { width, height, theme });
      try {
        const picker = await pickerOnRail(page);
        if (state === 'search') {
          const add = picker.getByTestId('openrouter-add');
          {
            await add.click({ timeout: 5000 });
            await picker.getByTestId('openrouter-connect').waitFor({ timeout: 5000 });
            await picker.getByTestId('openrouter-connect').locator('input').first().fill('deepseek1214');
            const first = async () => (await picker.getByTestId('openrouter-row').first().innerText().catch(() => '')) ?? '';
            const ok = await until(page, async () => /deepseek/i.test(await first()), 10000);
            await page.waitForTimeout(300);
            const top = await first();
            check(ctx, 'the search answers deepseek1214 with a DeepSeek 1214 first', ok && /deepseek/i.test(top) && top.includes('1214'), top);
          }
        }
        const text = await picker.innerText().catch(() => '');
        const panel = await picker.evaluate((el) => { const c = el.cloneNode(true); c.querySelectorAll('.mp-rail').forEach((r) => r.remove()); return c.textContent ?? ''; }).catch(() => text);
        if (state === 'rail') check(ctx, 'the rail lists the connected model', text.includes(OR_NAME), text);
        if (state === 'no-key') check(ctx, 'no key: the line asks for the key', /OpenRouter key/.test(text), text);
        if (state === 'needs-helper') check(ctx, 'helper missing: one install line', text.includes('one-time helper install'), text);
        check(ctx, 'the OpenRouter panel never says Codex', noCodex(panel), panel);
        const box = await picker.boundingBox().catch(() => null);
        check(ctx, 'the picker fits the window', !!box && box.x >= 0 && box.x + box.width <= width + 1, JSON.stringify(box));
        await shot(page, `or-${state}-${width}-${theme}`);
        check(ctx, 'no console error', errors.length === 0, errors.join(' | '));
      } catch (e) {
        check(ctx, 'the state could be reached', false, String(e));
        await shot(page, `or-${state}-${width}-${theme}-FAILED`).catch(() => {});
      } finally {
        await page.close();
      }
    }
  }
}

async function settings(browser, base) {
  for (const theme of ['dark', 'light']) {
    const ctx = `settings 1280 ${theme}`;
    const { page, errors } = await openPage(browser, base, { width: 1280, height: 860, theme });
    try {
      const rail = page.getByTestId('ns-rail-settings');
      if (await rail.isVisible().catch(() => false)) await rail.click();
      else await page.goto(`${base}/?vault=proj&page=settings`, { waitUntil: 'domcontentloaded' });
      await page.getByTestId('settings-window').waitFor({ state: 'visible', timeout: 10_000 });
      await page.click('[data-sw-nav="models"]');
      await page.waitForTimeout(800);
      const text = await page.getByTestId('settings-window').innerText().catch(() => '');
      check(ctx, 'Settings › Models opens with its job rows', /Chat/.test(text) && /Sleep/.test(text), text.slice(0, 300));
      await shot(page, `or-settings-1280-${theme}`);
      check(ctx, 'no console error', errors.length === 0, errors.join(' | '));
    } catch (e) {
      check(ctx, 'Settings › Models could be reached', false, String(e));
    } finally {
      await page.close();
    }
  }
}

async function main() {
  const { chromium } = await import('@playwright/test');
  setupScratch();
  const browser = await chromium.launch();
  let srv = null;
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  try {
    srv = await startServer(port);
    await pickerStates(browser, base, 'rail');
    await pickerStates(browser, base, 'search');
    await settings(browser, base);
    setKey(false);
    await pickerStates(browser, base, 'no-key');
    setKey(true);
    // The helper missing: a fresh server, so nothing remembers where Codex was.
    setCodex(false);
    srv.kill();
    srv = await startServer(port);
    await pickerStates(browser, base, 'needs-helper');
  } finally {
    await browser.close().catch(() => {});
    srv?.kill();
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} passed · shots: ${SHOTS}`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((err) => { console.error(err); process.exit(1); });
