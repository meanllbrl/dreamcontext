#!/usr/bin/env node
/**
 * Field 2026-11-26 ("soru yok ama soru var diyor ve tıklama yapamıyorum"): a Super's job has a
 * read command stopped by Claude Code's built-in safety check. The owner was told (notification,
 * the sidebar's 1, "Waiting on you") but the Today column held no row he could act on, and the
 * same job sat there twice. This walks that case end to end through the REAL server and page:
 *
 *   npm run build && node scripts/verify/verify-ghost-question.mjs [shots-folder]
 *
 *   1. A chat is handed over to the Super (it becomes the Super's child) and the Super writes a
 *      Now line for it (`super note add now … --for <child>`), as a real Super does.
 *   2. The child's Bash call is refused by the safety check (the recorded frame shapes), its
 *      turn ends: the server opens an owner item (wait kind `refusal`, offer `rewrite`).
 *   3. The Super page at 1280 px: how many Waiting rows name that job, whether a press on its
 *      row puts a working answer (Rewrite / Not needed) on screen, and how long after the item
 *      was born (the moment the server announces it) that answer was there.
 *   4. A press on Not needed settles the item: the row, the count and the badge go.
 *
 * Scratch only (fake HOME, another port, a scripted stand-in `claude`, no tokens). Fixture names
 * are fictional. One PASS/FAIL line per step; exit non-zero on any FAIL.
 */
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, createWriteStream, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyTheme, cleanEnv, freePort, pageFetch, readJson, readNd, superStandin, until } from './lib/super-scratch.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(tmpdir(), `dreamcontext-verify-ghost-question-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const VAULT = 'acme-storefront';
const PROJ = join(SCRATCH, VAULT);
const CLI = join(REPO, 'dist', 'index.js');
const OUT = join(REPO, 'tmp', 'verify', 'ghost-question');
const SHOTS = process.argv[2] || OUT;
const REPORTS = join(SCRATCH, 'reports.ndjson');
const MAIN_RECORD = join(PROJ, '_dream_context', 'state', '.super-agent.json');
const OWNER_KEY = randomBytes(32).toString('hex');
const LINE = 'Staging: mail yalniz @acme.example + sifre kapisi';
const CMD = 'cd /Users/sam/.claude-worktrees/acme-staging && git fetch origin 2>&1 | tail -2; git log --oneline -3; git status --short | head';
const SAFETY = 'This command was blocked by a built-in Claude Code safety check: it pipes a command into another one.';

const STANDIN = superStandin({
  reports: REPORTS,
  cli: CLI,
  main: `
    if (text.startsWith('[super handover]')) { report({ kind: 'handover' }); return 'arranged'; }
    if (text.startsWith('GO-LINE')) { const d = cli('super', 'delegate', '--prompt', 'REFUSE-NOW read the staging branch', '--brief', 'Staging checks', '--mode', 'develop', '--model', 'opus', '--note', ${JSON.stringify(LINE)}); report({ kind: 'line', d }); return 'Is basladi.'; }
    if (text.startsWith('[super')) { report({ kind: 'main-event', text: text.slice(0, 2000) }); return 'noted'; }
    return 'ok';`,
  child: `
    if (!text.includes('REFUSE-NOW')) return 'ok';
    const CMD = ${JSON.stringify(CMD)};
    const tu = 'toolu_ghost_refused_1';
    out({ type: 'assistant', parent_tool_use_id: null, session_id: sid, message: { id: 'msg_ghost_refused', role: 'assistant', content: [{ type: 'tool_use', id: tu, name: 'Bash', input: { command: CMD, description: 'Read the staging branch' } }] } });
    out({ type: 'user', parent_tool_use_id: null, session_id: sid, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: tu, content: ${JSON.stringify(SAFETY)}, is_error: true }] },
      tool_result_meta: [{ id: tu, non_execution_kind: 'automode-blocked', permission_decision: { decision: 'reject', source: 'config', reason_type: 'safetyCheck' } }] });
    report({ kind: 'refused', sid });
    return 'Okuma komutu guvenlik kontrolune takildi.';`,
});

const env = () => cleanEnv(HOME);
const reports = () => readNd(REPORTS);
const mainRecord = () => readJson(MAIN_RECORD, null);
const results = [];
function step(label, cond, detail) {
  results.push({ label, pass: !!cond });
  console.log(`${cond ? 'PASS' : 'FAIL'} ${label}${!cond && detail !== undefined ? `\n      ${String(detail).slice(0, 900)}` : ''}`);
  return !!cond;
}
const note = (s) => console.log(`  · ${s}`);

function setupScratch() {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(HOME, '.local', 'bin'), join(PROJ, '_dream_context', 'state'), OUT, SHOTS]) mkdirSync(d, { recursive: true });
  writeFileSync(join(HOME, '.dreamcontext', 'agent-ui.json'), `${JSON.stringify({
    enabled: true, restoreTabs: true, defaultAgent: 'claude', autoTitle: false, hotkey: 'Ctrl+A', renderer: 'dom',
    chatView: true, screenMigrated: true, chatPermissionMode: 'auto', chatDefaultModel: '', chatDefaultEffort: '', lightMode: 'off', superAgent: true,
  }, null, 2)}\n`);
  spawnSync('git', ['-C', PROJ, 'init', '-q'], { encoding: 'utf-8' });
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, STANDIN);
  chmodSync(bin, 0o755);
  const r = spawnSync(process.execPath, [CLI, 'vaults', 'add', VAULT, PROJ], { env: env(), encoding: 'utf-8' });
  if (r.status !== 0) throw new Error(`vaults add failed: ${r.stderr || r.stdout}`);
}

async function startServer(port) {
  const PATH = [join(HOME, '.local', 'bin'), '/usr/bin', '/bin', '/usr/sbin', '/sbin', dirname(process.execPath)].join(':');
  const srv = spawn(process.execPath, [CLI, 'dashboard', '--no-open', '-p', String(port)], {
    cwd: PROJ, env: { ...env(), PATH, DREAMCONTEXT_CLI: CLI, DREAMCONTEXT_OWNER_KEY_STDIN: '1', DREAMCONTEXT_DESKTOP: '1' }, stdio: ['pipe', 'pipe', 'pipe'],
  });
  srv.stdin.end(`${OWNER_KEY}\n`);
  const log = createWriteStream(join(OUT, 'server.log'));
  srv.stdout.pipe(log); srv.stderr.pipe(log);
  for (const end = Date.now() + 30_000; Date.now() < end;) {
    try { if ((await fetch(`http://127.0.0.1:${port}/`)).ok) return srv; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  srv.kill();
  throw new Error('dashboard server did not come up');
}

async function handOver(page, base) {
  await page.goto(`${base}/?vault=${VAULT}`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(3000);
  for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(150); }
  if (!(await page.locator('.chat-cmp-input:visible').count())) {
    const nav = page.locator('aside a, aside button, nav a, nav button').filter({ hasText: /^\s*Chat\s*\d*\s*$/ }).first();
    if (await nav.count()) { await nav.click().catch(() => {}); await page.waitForTimeout(1500); }
  }
  if (!(await page.locator('.chat-cmp-input:visible').count())) await page.getByRole('button', { name: /Start chat/ }).click().catch(() => {});
  await until(page, async () => (await page.locator('.chat-cmp-input:visible').count()) > 0);
  const input = page.locator('.chat-cmp-input:visible').first();
  await input.click(); await input.fill('hello'); await page.keyboard.press('Enter');
  await until(page, async () => reports().some((r) => r.kind === 'spawn' && r.role === 'child'), 20000);
  await page.locator('aside, nav').getByText('Super Agent', { exact: true }).first().click();
  await page.waitForTimeout(800);
  if (await page.locator('[data-testid="super-handover-btn"]:visible').count()) await page.locator('[data-testid="super-handover-btn"]:visible').first().click();
  return until(page, async () => reports().some((r) => r.kind === 'handover'), 90000);
}

/** The notification clock: the server's banner, HELD into the notification log because the
 *  scratch notch reports itself open (notch-state.json, refreshed below), so nothing is posted to
 *  this Mac. Every banner the server raises is a line there with its time. */
const NOTCH_STATE = join(HOME, '.dreamcontext', 'notch-state.json');
const NOTIF_LOG = join(HOME, '.dreamcontext', 'notifications.jsonl');
const notchOpen = () => writeFileSync(NOTCH_STATE, JSON.stringify({ visible: true, at: Date.now() }));
const banners = () => readNd(NOTIF_LOG);
const openRefusal = (rec) => (rec?.queue ?? []).find((q) => q.state !== 'done' && q.kind === 'owner' && q.wait?.kind === 'refusal');
/** A working answer to the item on screen: a visible, enabled button that answers it. */
const ANSWER_SEL = '[data-testid="super-queue-rewrite"], [data-testid="super-queue-decline"], [data-testid="grant-rewrite"], [data-testid="grant-decline"], [data-testid="super-member-rewrite"], [data-testid="super-member-decline"]';
async function answerInView(page) {
  const all = page.locator(ANSWER_SEL);
  const n = await all.count();
  const vw = page.viewportSize()?.width ?? 1280;
  for (let i = 0; i < n; i++) {
    const b = all.nth(i);
    if (!(await b.isVisible().catch(() => false)) || !(await b.isEnabled().catch(() => false))) continue;
    const box = await b.boundingBox().catch(() => null);
    if (box && box.x >= 0 && box.x + box.width <= vw && box.width > 4) return b;
  }
  return null;
}

async function main() {
  if (!process.argv.includes('--no-build-check')) {
    const st = spawnSync('test', ['-f', CLI]);
    if (st.status !== 0) throw new Error('dist/index.js missing: npm run build first');
  }
  setupScratch();
  notchOpen();
  const notchTimer = setInterval(notchOpen, 3000);
  const port = await freePort();
  const srv = await startServer(port);
  const base = `http://127.0.0.1:${port}`;
  const { chromium } = await import('playwright');
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 831 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.addInitScript(() => { try { localStorage.setItem('dreamcontext-theme', 'dark'); } catch { /* none */ } });
  await page.route('**/api/super/owner-answer', (r) => r.continue({ headers: { ...r.request().headers(), 'x-dreamcontext-owner-key': OWNER_KEY } }));
  try {
    step('the chat is handed over to the Super', await handOver(page, base));
    await page.locator('aside, nav').getByText('Super Agent', { exact: true }).first().click().catch(() => {});
    await page.waitForTimeout(1500);
    const composer = page.locator('[data-testid="super-surface"] .chat-cmp-input:visible').first();
    await composer.click(); await composer.fill('GO-LINE'); await page.keyboard.press('Enter');
    step('the child runs the read command and the safety check refuses it', await until(page, async () => reports().some((r) => r.kind === 'refused'), 45000),
      JSON.stringify(reports().filter((r) => r.kind === 'line' || r.kind === 'sent')).slice(0, 600));
    step('an owner item (wait refusal) is born for the child', await until(page, async () => !!openRefusal(mainRecord()), 20000), JSON.stringify(mainRecord()?.queue ?? null).slice(0, 900));
    const item = openRefusal(mainRecord());
    const bornAt = item?.createdAt ?? Date.now();
    // The banner for it (the notification the owner gets), and the moment the answer is on screen.
    const bannerOk = await until(page, async () => banners().some((b) => /needs you|Permission/i.test(b.title ?? '')), 10000);
    const banner = banners().find((b) => /needs you|Permission/i.test(b.title ?? ''));
    const notifiedAt = banner ? Date.parse(banner.at ?? banner.time ?? banner.createdAt ?? '') : NaN;
    note(`banner: ${JSON.stringify(banner ?? null).slice(0, 300)}`);
    let cardAt = null;
    for (const end = Date.now() + 10000; !cardAt && Date.now() < end;) { if (await answerInView(page)) cardAt = Date.now(); else await page.waitForTimeout(100); }
    step('a notification went out for the item', bannerOk, JSON.stringify(banners()).slice(0, 400));
    step('its answer is on screen (Rewrite / Not needed in view)', !!cardAt);
    if (cardAt && Number.isFinite(notifiedAt)) {
      const gap = (cardAt - notifiedAt) / 1000;
      note(`born ${new Date(bornAt).toISOString()} · notified ${new Date(notifiedAt).toISOString()} · answer on screen ${new Date(cardAt).toISOString()}`);
      note(`notification → answerable card: ${gap.toFixed(2)} s (born → notified ${((notifiedAt - bornAt) / 1000).toFixed(2)} s)`);
      step('the card is answerable within 3 s of the notification (measured gap above)', gap < 3, `${gap.toFixed(2)} s`);
    }
    note(`item ${item?.id} offer ${JSON.stringify(item?.offer)} line ${JSON.stringify(item?.ownerText)}`);
    // The notification goes out at the item's birth (owner-question.ts announceOwnerHead at the
    // queue head's edge): the clock starts there.
    await applyTheme(page, 'dark');
    await page.setViewportSize({ width: 1280, height: 831 });
    await page.waitForTimeout(2500);
    await page.screenshot({ path: join(SHOTS, 'page-1280.png') });
    const strip = await page.evaluate(() => {
      const box = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { x: Math.round(r.x), w: Math.round(r.width), right: Math.round(r.right) }; };
      const head = document.querySelector('[data-testid="super-queue-head"]');
      const chain = []; for (let el = head; el && chain.length < 8; el = el.parentElement) { const cs = getComputedStyle(el); chain.push(`${el.className.toString().slice(0, 60)}|${Math.round(el.getBoundingClientRect().width)}|${cs.display}|minw=${cs.minWidth}|maxw=${cs.maxWidth}|flex=${cs.flex}`); }
      return { chain, head: box(head), actions: box(head?.querySelector('.super-queue-actions')), text: box(head?.querySelector('.super-queue-text')), surface: box(document.querySelector('[data-testid="super-surface"]')) };
    });
    note(`strip boxes: ${JSON.stringify(strip)}`);

    const col = page.locator('[data-testid="super-agenda"][data-size="column"]:visible').first();
    step('the Today column is on the page', (await col.count()) > 0);
    const waitSec = col.locator('[data-testid="super-agenda-section-waiting"]');
    const rowsText = await waitSec.innerText().catch(() => '');
    note(`Waiting section: ${JSON.stringify(rowsText.slice(0, 600))}`);
    const n = await col.locator('[data-testid="super-agenda-count-waiting"]').innerText().catch(() => '?');
    note(`Waiting count: ${n}`);
    // One job waits on him: one row (its line names it), and the count says 1.
    const jobRows = (rowsText.match(/Staging checks|Staging: mail/g) ?? []).length;
    step('the job is ONE row under Waiting on you (count 1)', jobRows === 1 && n.trim() === '1', `${jobRows} rows name it, count ${n}`);
    step('no row shows the raw command as its line', !rowsText.includes('git fetch origin'), rowsText.slice(0, 400));

    // His press on the job's row: a working answer must be on screen after it.
    const row = waitSec.locator('button, [role="button"]').filter({ hasText: /Staging/ }).first();
    await row.click().catch(() => {});
    let found = null;
    const until8 = Date.now() + 8000;
    while (!found && Date.now() < until8) { found = await answerInView(page); if (!found) await page.waitForTimeout(250); }
    const actionableAt = found ? Date.now() : null;
    await page.screenshot({ path: join(SHOTS, 'page-1280-pressed.png') });
    step('a press on the row puts a working answer on screen (Rewrite / Not needed)', !!found);
    if (actionableAt) note(`born → actionable: ${((actionableAt - bornAt) / 1000).toFixed(1)} s (the notification goes at birth)`);
    if (found) {
      const decline = page.locator('[data-testid="super-queue-decline"]:visible, [data-testid="grant-decline"]:visible').first();
      if (await decline.count()) await decline.click();
      step('Not needed settles the item', await until(page, async () => !openRefusal(mainRecord()), 15000), JSON.stringify(openRefusal(mainRecord())));
      await page.waitForTimeout(1500);
      const after = await waitSec.innerText().catch(() => '');
      step('…and the job leaves Waiting on you', !after.includes('Staging: mail'), after.slice(0, 300));
      await page.screenshot({ path: join(SHOTS, 'page-1280-settled.png') });
    }
    step('no page error', errors.length === 0, errors.join('\n'));
  } finally {
    await browser.close().catch(() => {});
    clearInterval(notchTimer);
    srv.kill();
    rmSync(SCRATCH, { recursive: true, force: true });
  }
  const failed = results.filter((r) => !r.pass).length;
  console.log(`\n${results.length - failed}/${results.length} PASS`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(2); });
