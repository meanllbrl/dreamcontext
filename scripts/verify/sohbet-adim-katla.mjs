#!/usr/bin/env node
/**
 * A plain Chat turn's tool steps fold into one quiet line (owner 2026-11-28, "bu olabilir";
 * mockup approved 2026-11-29, "ok"). The same `SuperStepsLine` the Super view draws:
 *   1 while the turn runs: ONE live line (orb, the step in hand, count, clock), its height fixed,
 *     no separate Working pill and no step card outside it;
 *   2 once it lands: one grey chip per stretch, "9 steps · 38 s · Task created · 1 failed": the
 *     brain's writes named by kind (reads never), the failure counted in red; Claude's own words
 *     stay between the chips, and no step card stands on its own;
 *   3 a click opens the chip onto its rows (the failed one red inside, the written thinking among
 *     them) and a second click closes it;
 *   4 the same at a 390 phone width, light and dark, with no console error.
 *
 *   npm run build && node scripts/verify/sohbet-adim-katla.mjs [outDir]
 *
 * The real dashboard server from dist (scratch HOME) and a scripted stand-in `claude` that plays
 * one long turn; no tokens are spent. Shots: result-1 (1280 landed), result-2 (first chip open),
 * result-3 (390), result-4 (live), plus the dark twins. Exit 0 iff every check passes.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { applyTheme, cleanEnv, freePort, reporter, startServer, until, watchPage } from './lib/super-scratch.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = resolve(process.argv[2] || join(REPO, 'tmp', 'verify-sohbet-adim-katla'));
const SCRATCH = join(tmpdir(), `dreamcontext-verify-sohbet-adim-katla-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const VAULT = 'acme-storefront';
const PROJ = join(SCRATCH, VAULT);
const CLI = resolve(process.env.VERIFY_CLI || join(REPO, 'dist', 'index.js'));
const { chromium } = await import(join(REPO, 'node_modules/playwright/index.mjs'));

const STANDIN = `#!${process.execPath}
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let seq = 0, busy = false; const inbox = [];
const P = '/Users/demo/projects/acme-storefront';
const say = (text) => out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } });
const think = (thinking) => out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'thinking', thinking, signature: 'sig' }] } });
async function call(name, input, result, { err = false, hold = 140 } = {}) {
  const id = 'toolu_' + (++seq);
  out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } });
  await sleep(hold);
  out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, is_error: err, content: [{ type: 'text', text: result }] }] } });
  await sleep(90);
}
async function runTurn() {
  busy = true;
  out({ type: 'system', subtype: 'init', session_id: 'verify-session', model: 'claude-opus-5-5', cwd: process.cwd(), permissionMode: 'bypassPermissions', slash_commands: [] });
  say('Looking at the checkout copy first.');
  await sleep(200);
  await call('Read', { file_path: P + '/src/checkout/Checkout.tsx' }, 'a\\nb\\nc\\nd');
  await call('Grep', { pattern: 'Add to bag', path: P + '/src' }, '3 matches');
  think('The copy lives in en.json, so the fix is one string.');
  await call('Read', { file_path: P + '/src/copy/en.json' }, 'x\\ny');
  await call('Bash', { command: 'dreamcontext memory recall "checkout copy"' }, '2 hits');
  await call('Bash', { command: 'dreamcontext tasks create "Checkout copy pass" --priority high' }, '✓ Task created: checkout-copy-pass.md');
  await call('Edit', { file_path: P + '/src/copy/en.json', old_string: 'Add to bag', new_string: 'Add to cart' }, 'ok');
  await call('Bash', { command: 'npm test -- checkout', description: 'Run checkout tests' }, 'FAIL checkout.test.ts: expected "Add to cart"', { err: true });
  await call('Edit', { file_path: P + '/src/checkout/checkout.test.ts', old_string: 'Add to bag', new_string: 'Add to cart' }, 'ok');
  await call('Bash', { command: 'npm test -- checkout', description: 'Run checkout tests' }, 'PASS 12 tests', { hold: 6000 });
  say('Tests pass. Updating the task and asking for a review.');
  await sleep(200);
  await call('Bash', { command: 'dreamcontext tasks status checkout-copy-pass in_review' }, '✓ Status: in_review');
  await call('Bash', { command: 'dreamcontext tasks log checkout-copy-pass "Copy fixed: Add to bag -> Add to cart"' }, '✓ Logged to checkout-copy-pass');
  await call('Bash', { command: 'git diff --stat', description: 'Show the change size' }, '2 files changed, 4 insertions(+), 4 deletions(-)');
  await call('Bash', { command: 'dreamcontext bookmark add "Checkout copy fixed"' }, '✓ Bookmarked');
  say('Done. The checkout button now reads **Add to cart** everywhere.\\n\\n- Copy fixed in \`src/copy/en.json\`, the test updated with it, 12 tests pass.\\n- New task **Checkout copy pass** is in review, the change is logged on it.\\n\\nShall I do the same pass for the Turkish copy?');
  out({ type: 'result', subtype: 'success', is_error: false, result: 'DONE', num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 10, output_tokens: 10 }, session_id: 'verify-session' });
  busy = false; pump();
}
let buf = '';
process.stdin.on('data', (c) => {
  buf += c.toString('utf-8'); let nl;
  while ((nl = buf.indexOf('\\n')) !== -1) {
    const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
    if (!line) continue; let o; try { o = JSON.parse(line); } catch { continue; }
    if (o.type === 'control_request') { out({ type: 'control_response', response: { subtype: 'success', request_id: o.request_id, response: {} } }); continue; }
    if (o.type !== 'user') continue;
    const text = ((o.message && o.message.content) || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
    if (text) { inbox.push(text); pump(); }
  }
});
let pumping = false;
async function pump() { if (pumping || busy) return; const n = inbox.shift(); if (n === undefined) return; pumping = true; try { await runTurn(n); } finally { pumping = false; } }
process.stdin.on('end', () => process.exit(0));
`;

function setup() {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(HOME, '.local', 'bin'), join(PROJ, '_dream_context', 'state'), OUT]) mkdirSync(d, { recursive: true });
  writeFileSync(join(HOME, '.dreamcontext', '.secrets.json'), '{"github":{"token":"gho_fake_verify_token","login":"verify-user"}}');
  spawnSync('git', ['init', '-q'], { cwd: PROJ });
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, STANDIN);
  chmodSync(bin, 0o755);
  const r = spawnSync(process.execPath, [CLI, 'vaults', 'add', VAULT, PROJ], { env: cleanEnv(HOME), encoding: 'utf-8' });
  if (r.status !== 0) throw new Error(`vaults add failed: ${r.stderr || r.stdout}`);
}

const { ok, result, summary } = reporter();

async function bottom(page) {
  await page.evaluate(() => { for (const s of document.querySelectorAll('.chat-scroll')) s.scrollTop = s.scrollHeight; });
  await page.waitForTimeout(500);
}

setup();
const port = await freePort();
const srv = await startServer({ cli: CLI, cwd: PROJ, home: HOME, port, logFile: join(SCRATCH, 'server.log') });
const base = `http://127.0.0.1:${port}`;
const browser = await chromium.launch();
const findings = [];
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, colorScheme: 'light' });
  await markAnnouncementsSeen(context, base);
  const page = await context.newPage();
  const watch = watchPage(page, 'chat');
  await page.goto(`${base}/?vault=${VAULT}`, { waitUntil: 'domcontentloaded' });
  await applyTheme(page, 'light');
  await page.waitForTimeout(4000);
  for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(200); }
  const vis = (sel) => page.locator(`${sel}:visible`);
  if (!(await page.locator('.agent-surface.expanded').count())) {
    for (const sel of ['.agent-fab', '.agent-overlay-head', '.agent-surface']) {
      const el = page.locator(sel).first();
      if (await el.count()) { await el.click({ force: true }).catch(() => {}); await page.waitForTimeout(1500); }
      if (await page.locator('.agent-surface.expanded').count()) break;
    }
  }
  if (!(await vis('.chat-cmp-input').count())) await page.getByRole('button', { name: /Start chat/ }).click().catch(() => {});
  ok('a plain chat opens', await until(page, async () => (await vis('.chat-cmp-input').count()) > 0));
  ok('it is the plain Chat, not the Super view', (await page.locator('.chat-transcript--super').count()) === 0);
  await vis('.chat-cmp-input').first().click();
  await vis('.chat-cmp-input').first().fill('The checkout button says "Add to bag", it should say "Add to cart". Fix it and track it.');
  await page.keyboard.press('Enter');

  // ── 1 live ─────────────────────────────────────────────────────────────────────────
  console.log('── 1 while the turn runs');
  const heights = new Set();
  let pills = 0; let loose = 0; let lines = 0;
  const liveEnd = Date.now() + 25000;
  let sawLongStep = false;
  while (Date.now() < liveEnd) {
    const s = await page.evaluate(() => {
      const inner = [...document.querySelectorAll('.chat-scroll-inner')].find((e) => e.getBoundingClientRect().height > 0);
      const live = inner?.querySelector('.super-steps[data-live] > .super-steps-line, [data-testid="super-live-line"] > .super-steps-line');
      return {
        h: live ? Math.round(live.getBoundingClientRect().height) : null,
        pill: !!inner?.querySelector('.chat-working'),
        loose: inner ? inner.querySelectorAll(':scope > .chat-toolcard').length : 0,
        lines: inner ? inner.querySelectorAll(':scope > .super-steps[data-live], :scope > [data-testid="super-live-line"]').length : 0,
        text: live?.textContent || '',
        busy: !!document.querySelector('.chat-cmp-stop'),
      };
    });
    if (s.h !== null) heights.add(s.h);
    if (s.pill) pills += 1;
    loose = Math.max(loose, s.loose);
    lines = Math.max(lines, s.lines);
    if (/checkout tests/i.test(s.text)) {
      sawLongStep = true;
      await page.waitForTimeout(1500);
      await bottom(page);
      await page.screenshot({ path: join(OUT, 'result-4.png') });
      break;
    }
    await page.waitForTimeout(100);
  }
  ok('the live line names the step in hand ("Running checkout tests…")', sawLongStep);
  ok('one live line at a time, never two', lines === 1, `max ${lines}`);
  ok('its height never changed while it ran', heights.size === 1, JSON.stringify([...heights]));
  ok('no Working pill was drawn', pills === 0, `${pills} samples with .chat-working`);
  ok('no step card stood outside the line', loose === 0, `max ${loose}`);
  ok('the live line carries its clock', (await vis('.super-steps[data-live] .super-steps-time').count()) === 1);

  // ── 2 landed ───────────────────────────────────────────────────────────────────────
  console.log('── 2 once it lands');
  ok('the answer arrives', await until(page, async () => (await page.getByText('Shall I do the same pass', { exact: false }).count()) > 0, 40000));
  ok('the turn ends', await until(page, async () => (await page.locator('.chat-cmp-stop').count()) === 0, 30000));
  await page.waitForTimeout(1200);
  await page.mouse.move(5, 5);
  await bottom(page);
  const chips = vis('.chat-scroll-inner > .super-steps');
  ok('two landed chips, one per stretch', (await chips.count()) === 2, `found ${await chips.count()}`);
  ok('none of them is live any more', (await vis('.super-steps[data-live]').count()) === 0);
  ok('no step card stands on its own', (await vis('.chat-scroll-inner > .chat-toolcard').count()) === 0);
  ok('no thinking pill stands outside a line', (await vis('.chat-scroll-inner > .chat-m-thinking, .chat-scroll-inner > * > .chat-m-thinking').count()) === 0);
  const c1 = (await chips.nth(0).locator('.super-steps-line').innerText()).replace(/\s+/g, ' ');
  const c2 = (await chips.nth(1).locator('.super-steps-line').innerText()).replace(/\s+/g, ' ');
  ok('chip 1 counts its steps and time', /^9 steps · \d+ s/.test(c1), c1);
  ok('chip 1 names the task it created, not the recall it read', c1.includes('Task created') && !/recall/i.test(c1), c1);
  ok('chip 1 counts the failed step in red', c1.includes('1 failed') && (await chips.nth(0).locator('.super-steps-failed').count()) === 1, c1);
  ok('chip 2 names the status with its new value, the log and the bookmark',
    c2.includes('Task status → in_review') && c2.includes('Task logged') && c2.includes('Bookmark added'), c2);
  ok('chip 2 has no failure', !c2.includes('failed'), c2);
  const failColor = await chips.nth(0).locator('.super-steps-failed').evaluate((e) => getComputedStyle(e).color);
  const pillColor = await chips.nth(0).locator('.super-steps-pill-text').evaluate((e) => getComputedStyle(e).color);
  ok('the failure reads in another colour than the count', failColor !== pillColor, `${failColor} vs ${pillColor}`);
  const words = await page.locator('.chat-scroll-inner:visible').innerText();
  ok("Claude's words stay between the chips", words.includes('Looking at the checkout copy first.') && words.includes('Tests pass. Updating the task'));
  await page.screenshot({ path: join(OUT, 'result-1.png') });

  // ── 3 open and close ───────────────────────────────────────────────────────────────
  console.log('── 3 a click opens it, a second closes it');
  await chips.nth(0).locator('.super-steps-line').click();
  ok('the first chip opens onto its 9 rows',
    await until(page, async () => (await chips.nth(0).locator('.super-steps-rows .chat-toolcard').count()) === 9, 5000),
    `${await chips.nth(0).locator('.super-steps-rows .chat-toolcard').count()} rows`);
  ok('the failed step is a red row inside', (await chips.nth(0).locator('.super-steps-rows .chat-toolcard[data-status="error"]').count()) === 1);
  ok('the written thinking shows among the rows', (await chips.nth(0).locator('.super-steps-rows .chat-m-thinking').count()) === 1);
  ok('the second chip stays closed', (await chips.nth(1).locator('.super-steps-rows').count()) === 0);
  await page.mouse.move(700, 400);
  for (let k = 0; k < 6; k++) { await page.mouse.wheel(0, -400); await page.waitForTimeout(120); }
  await page.evaluate(() => {
    const w = document.querySelector('.chat-scroll-inner > .super-steps[data-open]');
    const sc = w?.closest('.chat-scroll');
    if (w && sc) sc.scrollTop += w.getBoundingClientRect().top - sc.getBoundingClientRect().top - 90;
  });
  await page.waitForTimeout(600);
  await page.mouse.move(5, 5);
  await page.screenshot({ path: join(OUT, 'result-2.png') });
  await chips.nth(0).locator('.super-steps-line').click();
  ok('a second click closes it again', await until(page, async () => (await chips.nth(0).locator('.super-steps-rows').count()) === 0, 5000));

  // ── 4 phone and dark ───────────────────────────────────────────────────────────────
  console.log('── 4 phone width, dark theme');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(1200);
  await bottom(page);
  const phone = await chips.nth(0).locator('.super-steps-line').evaluate((e) => {
    const r = e.getBoundingClientRect();
    const failed = e.querySelector('.super-steps-failed')?.getBoundingClientRect();
    return { right: Math.round(r.right), width: window.innerWidth, failedIn: !!failed && failed.right <= r.right + 1 && failed.width > 0 };
  });
  ok('at 390 the chip fits the screen', phone.right <= phone.width, JSON.stringify(phone));
  ok('at 390 the failure count is never cut (the names give way first)', phone.failedIn, JSON.stringify(phone));
  await page.screenshot({ path: join(OUT, 'result-3.png') });
  await applyTheme(page, 'dark');
  await page.waitForTimeout(600);
  await page.screenshot({ path: join(OUT, 'result-3-dark.png') });
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.waitForTimeout(800);
  await bottom(page);
  await page.screenshot({ path: join(OUT, 'result-1-dark.png') });
  findings.push(...watch.errors, ...watch.failed);
} finally {
  await browser.close();
  srv.kill();
}
ok('no console error, no failed request', findings.length === 0, findings.join('\n'));
console.log(`\nshots: ${OUT}\n${summary()}`);
process.exit(result.fails.length ? 1 : 0);
