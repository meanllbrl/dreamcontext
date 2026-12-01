#!/usr/bin/env node
/**
 * The Today column scrolls as ONE area and says "unchanged 2h+" nowhere (owner 15 Nov: "kaydırdığımda
 * üst kısım da kaysın komple", "unchanged'ler çok kalabalık oluyor"; since the Today job the agenda
 * is the Today column of the Super page, not a stage card).
 *
 *   npm run build && node scripts/verify/super-ajanda-kaydirma.mjs [--out <dir>]
 *
 * Real dashboard server on dist/, scratch HOME, a fictional project (acme), a scripted `claude`
 * stand-in (no tokens). The record holds ten lines from earlier days (unchanged 2h+) and a full
 * day. In dark and light, at 1440x900:
 *   S1  the column's one scrolling area fills the column under its filter row, no nested list
 *       scrolls, and there is more than fits (the check is real);
 *   S2  scrolled to the end, the top lines are off screen while the filter row stays put (the
 *       column's filter is fixed by design; the old "head scrolls away" check has no meaning);
 *   S3  no "unchanged" pill on any row;
 *   S4  after scrolling a row still answers the pointer (Ask shows on hover);
 *   S7  the + (now in the panel's tab row) opens the add line by keyboard, focused; Escape cancels;
 *       Enter adds the line under "Added by you".
 * Dropped with the card: the four sizes, S5 (a wide detail's own column), S6 (side by side and full
 * screen), S8 (list or board), S9 (the + floating over the list), the "N unchanged" note in a group head.
 * Screenshots of the column before and after scrolling. Exit 1 on a failure or a console error.
 */
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { isFirstRead403 } from './lib/measure.mjs';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : d; };
const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(join(REPO, 'package.json'));
const { chromium } = require('playwright');
const OUT = resolve(arg('out', join(REPO, 'tmp/develop/ajanda-kaydirma')));
const PORT = Number(arg('port', 45893));
const CLI = join(REPO, 'dist', 'index.js');
const SCRATCH = join(tmpdir(), `dc-ajanda-kaydirma-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const ACME = join(SCRATCH, 'acme');
const RECORD = join(ACME, '_dream_context', 'state', '.super-agent.json');
const failures = [];
// The Mac app's owner key (the shell stub below hands it to the page): his add box and marks.
const KEY = 'verifyOwnerKey_0123456789abcdefghijklmnopqrstuv';
const SHELL = `window.__TAURI_INTERNALS__ = { invoke: async (cmd) => (cmd === 'owner_key' ? ${JSON.stringify(KEY)} : cmd === 'confirm_dialog' ? true : null), transformCallback: () => 0, metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } } }; window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };`;
const consoleErrors = [];
const check = (name, ok, detail) => {
  console.log(`  ${ok ? '✓' : '✗'} ${name}${ok ? '' : ` ${detail ?? ''}`}`);
  if (!ok) failures.push(name);
};
mkdirSync(OUT, { recursive: true });

const STANDIN = `#!${process.execPath}
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
if (!process.argv.slice(2).includes('stream-json')) { process.stdout.write('{}\\n'); process.exit(0); }
out({ type: 'system', subtype: 'init', session_id: 'v-' + process.pid, model: 'claude-opus-5-5', cwd: process.cwd(), permissionMode: 'auto', slash_commands: [] });
let buf = '';
process.stdin.on('data', (c) => {
  buf += c.toString('utf-8');
  let nl;
  while ((nl = buf.indexOf('\\n')) !== -1) {
    const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
    if (!line) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (o.type === 'control_request') { out({ type: 'control_response', response: { subtype: 'success', request_id: o.request_id, response: {} } }); continue; }
    if (o.type !== 'user') continue;
    out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Noted.' }] } });
    out({ type: 'result', subtype: 'success', is_error: false, result: 'ok', num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1 }, session_id: 'v-' + process.pid });
  }
});
process.stdin.on('end', () => process.exit(0));
`;

const env = () => ({ ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('CLAUDE') && !k.startsWith('DREAMCONTEXT_'))), HOME, DREAMCONTEXT_DESKTOP: '1' });
const dc = (cwd, ...a) => spawnSync(process.execPath, [CLI, ...a], { cwd, env: env(), encoding: 'utf-8' });

const DAY = 24 * 3600 * 1000;
function pad() {
  const now = Date.now();
  const earlier = [
    'Private line announcement: not sent to Mod Plus yet',
    'Claude 24 hour close check: starts after 9 Nov 16:17',
    'Robin (Northside) three lessons to make up',
    'Invoice export date format',
    'Calendar sync for the partner school',
    'Homework screen copy review',
    'Payout report for October',
    'Parent message templates in English',
    'Trial reminder email wording',
    'Pricing page screenshot refresh',
  ].map((text, i) => ({ id: `n${i + 1}`, section: 'now', text, at: now - (6 - (i % 2)) * DAY - i * 60000 }));
  const today = [
    ['waiting', 'Live funnel: walk the local site, then approve going live'],
    ['waiting', 'Institution calendar: look at the demo, then approve live'],
    ['waiting', 'Founder tests: live funnel, calendar, payouts, student count'],
    ['now', 'Payouts go live: merging, then release'],
    ['now', 'Weekly brief to the team channel'],
    ['done', 'Payout plan answered on its card'],
    ['done', 'Absent and cancelled lessons counted right'],
    ['done', 'Demo video trimmed'],
  ].map(([section, text], i) => ({ id: `n${i + 11}`, section, text, at: now - (20 - i) * 60000 }));
  return [...earlier, ...today];
}

function seed() {
  rmSync(SCRATCH, { recursive: true, force: true });
  mkdirSync(join(ACME, '_dream_context', 'state'), { recursive: true });
  spawnSync('git', ['-C', ACME, 'init', '-q']);
  mkdirSync(join(HOME, '.dreamcontext'), { recursive: true });
  mkdirSync(join(HOME, '.local', 'bin'), { recursive: true });
  writeFileSync(join(HOME, '.local', 'bin', 'claude'), STANDIN);
  chmodSync(join(HOME, '.local', 'bin', 'claude'), 0o755);
  writeFileSync(join(HOME, '.dreamcontext', 'agent-ui.json'), JSON.stringify({ enabled: true, restoreTabs: true, defaultAgent: 'claude', autoTitle: false, hotkey: 'Ctrl+A', renderer: 'dom', chatView: true, screenMigrated: true, chatPermissionMode: 'auto', chatDefaultModel: '', chatDefaultEffort: '', lightMode: 'off', superAgent: true }));
  writeFileSync(join(HOME, '.dreamcontext', 'launcher-ui.json'), JSON.stringify({ view: 'list', shell: 'new', drawerOpen: true, drawerExpanded: ['acme'], projectOrder: ['acme'], lastVault: 'acme' }));
  dc(ACME, 'vaults', 'add', 'acme', ACME);
  writeFileSync(RECORD, JSON.stringify({
    v: 1, session: randomUUID(), enabled: true,
    containers: [],
    pad: pad(), groups: [], view: { mode: 'float' }, children: {}, queue: [], notes: {}, away: { since: null, events: 0 }, dismissed: [], pool: [], ownerBatches: [], team: [],
  }));
}

async function server() {
  const PATH = [join(HOME, '.local', 'bin'), '/usr/bin', '/bin', '/usr/sbin', '/sbin', dirname(process.execPath)].join(':');
  const srv = spawn(process.execPath, [CLI, 'dashboard', '--no-open', '-p', String(PORT)], { cwd: ACME, env: { ...env(), PATH, DREAMCONTEXT_OWNER_KEY_STDIN: '1' }, stdio: ['pipe', 'ignore', 'ignore'] });
  srv.stdin.write(`${KEY}\n`);
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(`http://127.0.0.1:${PORT}/`)).ok) return srv; } catch { /* up soon */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  srv.kill();
  throw new Error('server did not come up');
}

const wait = (p, ms = 800) => p.waitForTimeout(ms);
const until = async (p, fn, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn().catch(() => false)) return true; await wait(p, 150); } return false; };
const card = (p) => p.locator('.today-col').first();

async function openStage(browser, dark) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: dark ? 'dark' : 'light', deviceScaleFactor: 2 });
  await ctx.addInitScript(SHELL);
  await ctx.addInitScript((d) => { try { localStorage.setItem('theme', d ? 'dark' : 'light'); localStorage.setItem('dreamcontext-theme', d ? 'dark' : 'light'); } catch { /* */ } }, dark);
  const p = await ctx.newPage();
  p.setDefaultTimeout(6000);
  // The Super stage's first-read offer is owner-key only: a plain browser gets a 403 (lib/super-scratch watchPage allows it too).
  p.on('console', (m) => { if (m.type() === 'error' && !/WebSocket|favicon/.test(m.text()) && !isFirstRead403(m)) consoleErrors.push(m.text().slice(0, 200)); });
  p.on('pageerror', (e) => consoleErrors.push(String(e).slice(0, 200)));
  await p.route('**/api/onboarding/readiness**', async (r) => { try { const res = await r.fetch(); const j = await res.json(); await r.fulfill({ json: { ...j, ready: true } }); } catch { /* page closed */ } });
  await p.goto(`http://127.0.0.1:${PORT}/?vault=acme`);
  await wait(p, 2200);
  const g = p.getByRole('button', { name: 'Got it' });
  if (await g.isVisible().catch(() => false)) { await g.click(); await wait(p, 300); }
  await p.keyboard.press('Escape');
  await until(p, async () => (await card(p).isVisible()), 20000);
  await until(p, async () => (await card(p).locator('[data-testid^="super-agenda-section-"]').count()) > 0, 20000);
  await openSections(p);
  await p.evaluate(() => { document.querySelector('.today-col .today-scroll').scrollTop = 0; });
  await wait(p, 1500);
  return { ctx, p };
}
/** Up next, Later, Done today and From earlier days start closed: open them all. */
async function openSections(p) {
  for (let i = 0; i < 6; i++) {
    const closed = card(p).locator('[data-testid^="super-agenda-section-"][data-closed="true"] .today-sec-h').first();
    if (!(await closed.count())) return;
    await closed.click();
    await wait(p, 150);
  }
}

/** The scrolling area, the column it sits in and where its first line is. */
const measure = (p) => p.evaluate(() => {
  const root = document.querySelector('.today-col');
  const sc = root.querySelector('.today-scroll');
  const r = (el) => el.getBoundingClientRect();
  const above = [...root.children].filter((c) => c !== sc && c.getClientRects().length && r(c).bottom <= r(sc).top + 1);
  const seg = root.querySelector('.today-seg');
  const first = sc.querySelector('[data-testid="super-agenda-row"]');
  return {
    colH: Math.round(root.clientHeight), scH: Math.round(sc.clientHeight), scroll: Math.round(sc.scrollHeight), scrollTop: Math.round(sc.scrollTop),
    aboveH: Math.round(above.reduce((n, c) => n + r(c).height, 0)),
    scBottomGap: Math.round(r(root).bottom - r(sc).bottom),
    segTop: seg ? Math.round(r(seg).top) : null, firstTop: first ? Math.round(r(first).top) : null, scTop: Math.round(r(sc).top),
    nestedScroll: [...root.querySelectorAll('.agenda-groups, .today-sec')].some((g) => g.scrollHeight > g.clientHeight + 1 && ['auto', 'scroll'].includes(getComputedStyle(g).overflowY)),
  };
});
const scrollEnd = (p) => p.evaluate(() => { const sc = document.querySelector('.today-col .today-scroll'); sc.scrollTop = sc.scrollHeight; });

/** S7: the + (in the tab row) opens the add line by keyboard (Escape cancels, Enter adds). */
async function fab(p, name) {
  const plus = p.getByTestId('super-agenda-plus');
  check(`[${name}] S7 the + is there (in the panel's tab row)`, (await plus.count()) === 1);
  if (!(await plus.count())) return;
  await plus.focus();
  await p.keyboard.press('Enter');
  const input = card(p).getByTestId('super-agenda-add-input');
  check(`[${name}] S7 the + opens by keyboard into the add line, focused`, await until(p, async () => (await input.isVisible()) && (await input.evaluate((el) => el === document.activeElement)), 3000));
  await card(p).screenshot({ path: join(OUT, `${name}-8-add-open.png`) });
  await p.keyboard.press('Escape');
  check(`[${name}] S7 Escape cancels: the add line is gone, the + is back`, await until(p, async () => (await input.count()) === 0 && (await plus.count()) === 1, 3000));
  if (name.endsWith('light')) {
    await plus.click();
    await input.fill('Call the partner school back');
    await p.keyboard.press('Enter');
    check(`[${name}] S7 Enter adds the line (under Added by you)`, await until(p, async () => { await openSections(p); return (await card(p).locator('[data-testid="super-agenda-section-mine"] [data-testid="super-agenda-row"]').filter({ hasText: 'Call the partner school back' }).count()) === 1; }, 8000));
    check(`[${name}] S7 the add line closes after adding`, await until(p, async () => (await input.count()) === 0, 3000));
  }
}

async function scene(browser, dark) {
  const name = dark ? 'column-dark' : 'column-light';
  console.log(`\n── ${name}`);
  const { ctx, p } = await openStage(browser, dark);
  try {
    await p.mouse.move(5, 895);
    const before = await measure(p);
    console.log('    before ' + JSON.stringify(before));
    await card(p).screenshot({ path: join(OUT, `${name}-1-top.png`) });
    check(`[${name}] S1 the scrolling area fills the column under its filter row (${before.scH} + ${before.aboveH} of ${before.colH} px), no nested list scrolls`, before.scH + before.aboveH >= before.colH - 60 && before.scBottomGap <= 24 && !before.nestedScroll, JSON.stringify(before));
    check(`[${name}] S1 there is more than fits (the check is real)`, before.scroll > before.scH + 4, JSON.stringify(before));
    await scrollEnd(p);
    await wait(p, 300);
    const after = await measure(p);
    console.log('    after  ' + JSON.stringify(after));
    check(`[${name}] S2 scrolled to the end, the top lines are off screen and the filter row stays`, after.scrollTop > 0 && (after.firstTop === null || after.firstTop < after.scTop) && after.segTop === before.segTop, JSON.stringify(after));
    await card(p).screenshot({ path: join(OUT, `${name}-2-scrolled.png`) });
    const pills = await card(p).locator('.super-agenda-chip[data-kind="stale"]').count();
    check(`[${name}] S3 no "unchanged" pill on any row`, pills === 0, `${pills} pills`);
    const last = card(p).locator('[data-testid="super-agenda-row"]').last();
    await last.scrollIntoViewIfNeeded();
    await last.hover();
    await wait(p, 300);
    check(`[${name}] S4 after scrolling a row still answers the pointer (hover actions show)`, await last.locator('.agenda-hover').isVisible());
    await card(p).screenshot({ path: join(OUT, `${name}-3-hover.png`) });
    await p.evaluate(() => { document.querySelector('.today-col .today-scroll').scrollTop = 0; });
    await fab(p, name);
  } finally {
    await ctx.close();
  }
}

const browser = await chromium.launch();
try {
  seed();
  const srv = await server();
  try {
    for (const dark of [true, false]) {
      try { await scene(browser, dark); } catch (e) { check(`[column-${dark ? 'dark' : 'light'}] ran to the end`, false, String(e).slice(0, 300)); }
    }
  } finally { srv.kill(); spawnSync('pkill', ['-f', SCRATCH]); }
} finally {
  await browser.close();
  rmSync(SCRATCH, { recursive: true, force: true });
}
console.log(`\nconsole errors: ${consoleErrors.length ? consoleErrors.join(' | ') : 'none'}`);
if (consoleErrors.length) failures.push('console errors');
console.log(`screenshots: ${OUT}`);
console.log(failures.length ? `FAIL: ${failures.join(', ')}` : 'PASS');
process.exit(failures.length ? 1 : 0);
