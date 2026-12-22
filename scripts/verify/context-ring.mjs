#!/usr/bin/env node
/**
 * The context ring follows the running model's real window, in the real app.
 *
 *   dreamcontext builder heavy -- node scripts/verify/context-ring.mjs --out <dir>     (needs dist/)
 *
 * The real server, the real bridge and the real React surface; `codex` is fake-codex.mjs, whose
 * usage updates report what a `CTX=<used>/<window>` prompt names. One Codex chat goes through: a
 * window nobody knows, Codex's 258,400, DeepSeek's 996,147 on OpenRouter, then a model switch with
 * no turn after it. Each state: the ring's title, the usage panel, and shots at 1440 and 390 px.
 * No tokens are spent. The bridge reads the plan from a real sign-in, so the scratch HOME holds a
 * copy of it while this runs (as tool-codex-chat.mjs does). Exit 0 = every check passed.
 */
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { knownFirstRead403 } from './lib/measure.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const CLI = join(REPO, 'dist', 'index.js');
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : d; };
const OUT = resolve(arg('out', 'tmp/verify/context-ring'));
const PORT = Number(arg('port', 45893));
const SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), 'dc-context-ring-')));
const HOME = join(SCRATCH, 'home');
const PROJ = join(SCRATCH, 'proj');
const env = {
  ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE|DREAMCONTEXT|CODEX)/.test(k))),
  HOME, DREAMCONTEXT_DESKTOP: '1', DREAMCONTEXT_CLI: CLI,
  PATH: [join(HOME, '.local', 'bin'), '/usr/bin', '/bin', '/usr/sbin', '/sbin', dirname(process.execPath)].join(':'),
  FAKE_CODEX_FIXTURES: join(REPO, 'src/vendor/t3/apps/server/src/orchestration-v2/testkit/fixtures'),
  FAKE_CODEX_LOG: join(OUT, 'fake-codex.log'),
};
const failures = [];
const check = (name, ok, detail = '') => { console.log(`  ${ok ? '✓' : '✗'} ${name}${ok ? '' : `  ${detail}`}`); if (!ok) failures.push(`${name} ${detail}`); };

/** In order: a reported window stays until the model changes, so the unknown one goes first. */
const STATES = [
  { key: 'unknown', ctx: '100000/0', title: /100k tokens used.*not known/, panel: /100k tokens used · window size unknown/, meter: false },
  { key: 'codex-39', ctx: '100000/258400', title: /39%.*100k of 258k.*asks at 165k, insists at 188k/, panel: /39%/, meter: true },
  { key: 'codex-77', ctx: '200000/258400', title: /77%.*200k of 258k/, panel: /77%/, meter: true },
  { key: 'deepseek-30', ctx: '300000/996147', title: /30%.*300k of (996k|1\.0M).*asks at 300k, insists at 650k/, panel: /30%/, meter: true },
];

mkdirSync(OUT, { recursive: true });
for (const d of [join(HOME, '.dreamcontext'), join(HOME, '.local', 'bin'), join(HOME, '.codex'), join(PROJ, '_dream_context', 'state')]) mkdirSync(d, { recursive: true });
const signIn = join(HOME, '.codex', 'auth.json');
process.on('exit', () => rmSync(signIn, { force: true }));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(130));
const bin = (name, body) => { writeFileSync(join(HOME, '.local', 'bin', name), body); chmodSync(join(HOME, '.local', 'bin', name), 0o755); };
bin('claude', `#!${process.execPath}
if (!process.argv.includes('stream-json')) { process.stdout.write('{}\\n'); process.exit(0); }
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
let buf = '';
process.stdin.on('data', (c) => {
  buf += c; let nl;
  while ((nl = buf.indexOf('\\n')) !== -1) {
    const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (o.type === 'control_request') out({ type: 'control_response', response: { subtype: 'success', request_id: o.request_id, response: {} } });
    if (o.type !== 'user') continue;
    out({ type: 'system', subtype: 'init', session_id: 'claude-verify', model: 'claude-opus-5-5', cwd: process.cwd(), permissionMode: 'auto', slash_commands: [] });
    out({ type: 'assistant', message: { role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'CLAUDE SAYS hello' }], usage: { input_tokens: 100000, output_tokens: 0 } } });
    out({ type: 'result', subtype: 'success', is_error: false, result: 'ok', num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 100000, output_tokens: 0 }, session_id: 'claude-verify' });
  }
});
process.stdin.on('end', () => process.exit(0));
`);
bin('codex', `#!/bin/sh\nexec "${process.execPath}" "${join(REPO, 'scripts/verify/fake-codex.mjs')}" "$@"\n`);
copyFileSync(join(homedir(), '.codex', 'auth.json'), signIn);
chmodSync(signIn, 0o600);
writeFileSync(join(HOME, '.codex', 'config.toml'), 'model = "gpt-6-luna"\n');
const levels = [{ effort: 'medium' }, { effort: 'high' }];
writeFileSync(join(HOME, '.codex', 'models_cache.json'), JSON.stringify({ models: [
  { slug: 'gpt-6-luna', display_name: 'GPT-6 Luna', visibility: 'list', default_reasoning_level: 'medium', supported_reasoning_levels: levels },
  { slug: 'gpt-6-sol', display_name: 'GPT-6 Sol', visibility: 'list', default_reasoning_level: 'medium', supported_reasoning_levels: levels, context_window: 500000, effective_context_window_percent: 95 },
] }));
spawnSync('git', ['init', '-q'], { cwd: PROJ });
writeFileSync(join(PROJ, '_dream_context', 'state', '.config.json'), JSON.stringify({ contextHandoff: { enabled: true } }));
const added = spawnSync(process.execPath, [CLI, 'vaults', 'add', 'proj', PROJ], { env, encoding: 'utf-8' });
if (added.status !== 0) throw new Error(added.stderr || added.stdout);

const srv = spawn(process.execPath, [CLI, 'dashboard', '--no-open', '-p', String(PORT)], { cwd: PROJ, env, stdio: 'ignore' });
let browser;
try {
  const until = async (fn, ms = 20_000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn().catch(() => false)) return true; await new Promise((r) => setTimeout(r, 150)); } return false; };
  if (!await until(async () => (await fetch(`http://127.0.0.1:${PORT}/`)).ok, 30_000)) throw new Error('server did not come up');
  browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark', deviceScaleFactor: 2 });
  page.setDefaultTimeout(10_000);
  const known = knownFirstRead403();
  page.on('pageerror', (e) => failures.push(`pageerror ${String(e).slice(0, 200)}`));
  page.on('console', (m) => { if (m.type() === 'error' && !known.console(m.text())) failures.push(`console ${m.text().slice(0, 200)}`); });
  const vis = (sel) => page.locator(`${sel}:visible`);
  const ring = () => vis('.chat-cmp-usagebtn').first();
  const title = async () => (await ring().getAttribute('title')) ?? '';

  await page.goto(`http://127.0.0.1:${PORT}/?vault=proj`);
  await until(async () => (await vis('.chat-cmp-input').count()) > 0 || (await page.getByRole('button', { name: /Start chat/ }).count()) > 0);
  for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(200); }
  if (!(await vis('.chat-cmp-input').count())) await page.getByRole('button', { name: /Start chat/ }).click();
  await vis('.chat-cmp-input').first().waitFor();
  // A fresh chat is parked until its first message: only a live one offers the other tools.
  await vis('.chat-cmp-input').first().fill('hello');
  await page.keyboard.press('Enter');
  check('claude: 100k of its 1M window, as before', await until(async () => /10%.*100k of 1\.0M/.test(await title())), await title());
  await page.waitForTimeout(1500);
  const pick = async (name) => {
    // Until the tools are read, the trigger opens the Claude-only menu.
    const menu = vis('[data-testid="model-picker"]').first();
    await until(async () => {
      await page.locator('.chat-cmp-modeltrigger[title^="Model and reasoning effort"]:visible').first().click();
      if (await menu.waitFor({ timeout: 1500 }).then(() => true, () => false)) return true;
      await page.keyboard.press('Escape');
      return false;
    }, 25_000);
    await menu.getByRole('button', { name: 'Codex', exact: true }).click();
    await menu.getByRole('menuitemradio', { name }).click();
  };
  await pick(/GPT-6 Luna/);
  const fresh = page.getByRole('button', { name: 'Continue', exact: true });
  if (await fresh.waitFor({ timeout: 3000 }).then(() => true, () => false)) await fresh.click();
  await page.waitForTimeout(2500);

  const shoot = async (key) => {
    for (const [w, width, height] of [['mac', 1440, 900], ['390', 390, 844]]) {
      await page.setViewportSize({ width, height });
      await page.waitForTimeout(700);
      const box = await ring().boundingBox();
      check(`${key} @${w}: the ring is on screen`, !!box && box.x >= 0 && box.x + box.width <= width, JSON.stringify(box));
      if (!box) continue;
      // The owner's crop: 67 x 52 px at 2x, the ring in the middle.
      const clip = { x: Math.max(0, box.x + box.width / 2 - 16.75), y: box.y + box.height / 2 - 13, width: 33.5, height: 26 };
      await page.screenshot({ path: join(OUT, `${key}-${w}-ring.png`), clip });
      await page.screenshot({ path: join(OUT, `${key}-${w}.png`) });
      await ring().click();
      await page.waitForTimeout(500);
      await page.screenshot({ path: join(OUT, `${key}-${w}-panel.png`) });
      if (w === 'mac') panelText = (await page.locator('.chat-cmp-usageblock.is-lead:visible').first().innerText().catch(() => '')).replace(/\s+/g, ' ');
      await page.keyboard.press('Escape');
      await page.waitForTimeout(200);
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForTimeout(400);
  };
  let panelText = '';

  for (const s of STATES) {
    const input = vis('.chat-cmp-input').first();
    await input.click();
    await input.fill(`CTX=${s.ctx} how full is it`);
    await page.keyboard.press('Enter');
    check(`${s.key}: the ring's words`, await until(async () => s.title.test(await title())), await title());
    check(`${s.key}: ${s.meter ? 'a meter' : 'no percentage and no meter'}`, (await ring().locator('[role="meter"]').count() > 0) === s.meter && (s.meter || !/%/.test(await title())));
    await shoot(s.key);
    check(`${s.key}: the usage panel`, s.panel.test(panelText), panelText);
    console.log(`    ${await title()}\n    ${panelText}`);
  }
  // A model switch alone moves the ring: the same 300k against GPT-6 Sol's 475,000, no turn sent.
  await pick(/GPT-6 Sol/);
  check('switch: the ring is on the new model at once', await until(async () => /63%.*300k of 475k/.test(await title()), 10_000), await title());
  await page.keyboard.press('Escape');
  await shoot('switched-sol-63');
  console.log(`    ${await title()}`);
} catch (e) {
  await browser?.contexts()[0]?.pages()[0]?.screenshot({ path: join(OUT, "stopped.png") }).catch(() => {});
  failures.push(`stopped: ${String(e).slice(0, 400)}`);
} finally {
  await browser?.close();
  srv.kill();
  spawnSync('pkill', ['-f', SCRATCH]);
  rmSync(SCRATCH, { recursive: true, force: true });
}
if (failures.length) { console.log(`\nFAIL (${failures.length})\n  - ${failures.join('\n  - ')}`); process.exit(1); }
console.log('\nPASS');
