#!/usr/bin/env node
/**
 * The agenda in Günlük style, observed (task ajanda-gunluk-tarzinda-…): the real dashboard
 * server from this checkout's dist (scratch HOME, DREAMCONTEXT_DESKTOP=1, an owner key fed on
 * stdin the way the Mac shell does), a scripted stand-in `claude` (no tokens), fictional
 * project "orbit".
 *
 *   npm run build && node scripts/verify/super-agenda-gunluk.mjs
 *
 * At the hand-over the stand-in Super writes its notepad in every status (in progress, almost
 * done, not started, waiting, done) and asks one question. Across a server restart one Waiting
 * line is moved to yesterday (From earlier days) and one Done line to yesterday (it rolls off
 * into yesterday's saved day). Checks, in the Today column of the Super page: the sections in
 * order, every status glyph, the owner adds a line from the tab row's + (Added by you, author
 * owner), the status circle opens a 5-item menu inside the window and its pick is recorded as
 * his, hover shows Ask, Done moves a line, a row opens its detail inline, the tab row's calendar
 * shows yesterday (its Done line) and Back to today returns. Both themes: no row wider than the
 * column, a refused add and a refused Done say why; 1280 wide. The stage card, its five sizes and
 * the per-day arrows and counters are gone with the card, so those checks are dropped.
 * Screenshots light and dark into OUT; zero page errors.
 *
 * Collect, don't fail fast: every check prints ✓/✗. Exit 0 iff all pass.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { chmodSync, createWriteStream, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isFirstRead403 } from './lib/measure.mjs';
import { createRequire } from 'node:module';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..', '..');
const { chromium } = createRequire(join(REPO, 'package.json'))('playwright');
const SCRATCH = join(tmpdir(), `dc-verify-agenda-gunluk-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const PROJ = join(SCRATCH, 'orbit');
const CLI = join(REPO, 'dist', 'index.js');
const OUT = process.env.OUT || join(REPO, 'tmp', 'verify-super-agenda-gunluk');
const REPORTS = join(SCRATCH, 'reports.ndjson');
const RECORD = join(PROJ, '_dream_context', 'state', '.super-agent.json');
const KEY = 'verifyOwnerKey_0123456789abcdefghijklmnopqrstuv';

const STANDIN = `#!${process.execPath}
import { spawnSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
const argv = process.argv.slice(2);
const at = (flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : ''; };
let brief = '';
try { brief = readFileSync(at('--append-system-prompt-file'), 'utf-8'); } catch {}
const role = /(^|\\n)# Mode: Super Agent\\s*\\n/.test(brief) ? 'super' : 'child';
const sid = 'verify-' + process.pid;
const cli = (...args) => {
  const r = spawnSync(${JSON.stringify(process.execPath)}, [${JSON.stringify(CLI)}, ...args], { env: process.env, encoding: 'utf-8', timeout: 60000 });
  return { a: args.slice(0, 4).join(' '), st: r.status, o: ((r.stdout || '') + (r.stderr || '')).slice(0, 160) };
};
const report = (o) => appendFileSync(${JSON.stringify(REPORTS)}, JSON.stringify({ role, ...o }) + '\\n');
function superTurn(text) {
  if (!text.startsWith('[super handover]')) return 'ok';
  const s = [
    cli('super', 'note', 'add', 'now', 'Ajanda Günlük tarzında yenileniyor'),
    cli('super', 'note', 'add', 'now', 'Telegram botları B2 zengin biçime geçiyor'),
    cli('super', 'note', 'add', 'now', 'Ekip üyesi sohbeti normal sohbet gibi'),
    cli('super', 'note', 'add', 'waiting', "Main'e gönderim: komut kartında Çalıştır'a bas"),
    cli('super', 'note', 'add', 'waiting', 'Pano Gönder ve al: iki kopyayla dene'),
    cli('super', 'note', 'add', 'done', 'Dal yapısı: dev, beta, main kuruldu'),
    cli('super', 'note', 'add', 'done', 'Dünden kalan biten satır'),
    cli('super', 'note', 'status', 'n2', 'almost-done'),
    cli('super', 'note', 'status', 'n3', 'not-started'),
    cli('super', 'ask', 'Telegram biçimi: A ya da B taslağını seç', '--options', 'A|B'),
  ];
  report({ kind: 'handover', steps: s });
  return 'Devraldım.';
}
let running = false;
let buf = '';
process.stdin.on('data', (c) => {
  buf += c.toString('utf-8');
  let nl;
  while ((nl = buf.indexOf('\\n')) !== -1) {
    const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
    if (!line) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (o.type === 'control_request') { out({ type: 'control_response', response: { subtype: 'success', request_id: o.request_id, response: {} } }); continue; }
    if (o.type !== 'user' || running) continue;
    const content = (o.message && o.message.content) || [];
    const blocks = typeof content === 'string' ? [content] : content.filter((b) => b.type === 'text').map((b) => b.text);
    if (!blocks.length) continue;
    running = true;
    out({ type: 'system', subtype: 'init', session_id: sid, model: 'claude-opus-5', cwd: process.cwd(), permissionMode: 'auto', slash_commands: [] });
    let said = 'ok';
    try { said = role === 'super' ? superTurn(blocks.find((b) => b.startsWith('[super handover]')) ?? blocks[0] ?? '') : 'Fiyat sayfasının taslağı hazır.'; } catch (e) { said = 'error ' + e; }
    out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: said }] } });
    out({ type: 'result', subtype: 'success', is_error: false, result: said, num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1 }, session_id: sid });
    running = false;
  }
});
process.stdin.on('end', () => process.exit(0));
`;

const SHELL = `if (localStorage.getItem('verify-shell') === '1') { window.__TAURI_INTERNALS__ = { invoke: async (cmd) => (cmd === 'owner_key' ? ${JSON.stringify(KEY)} : cmd === 'confirm_dialog' ? true : null), transformCallback: () => 0, metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } } }; window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} }; }`;

const env = () => ({ ...process.env, HOME, DREAMCONTEXT_DESKTOP: '1' });
function setupScratch() {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(HOME, '.local', 'bin'), join(PROJ, '_dream_context', 'state'), OUT]) mkdirSync(d, { recursive: true });
  writeFileSync(join(HOME, '.dreamcontext', 'agent-ui.json'), `${JSON.stringify({
    enabled: true, restoreTabs: true, defaultAgent: 'claude', autoTitle: false, hotkey: 'Ctrl+A', renderer: 'dom',
    chatView: true, screenMigrated: true, chatPermissionMode: 'auto', chatDefaultModel: '', chatDefaultEffort: '', lightMode: 'off', superAgent: true,
  }, null, 2)}\n`);
  spawnSync('git', ['-C', PROJ, 'init', '-q']);
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, STANDIN);
  chmodSync(bin, 0o755);
  const r = spawnSync(process.execPath, [CLI, 'vaults', 'add', 'orbit', PROJ], { env: env(), encoding: 'utf-8' });
  if (r.status !== 0) throw new Error(`vaults add failed: ${r.stderr || r.stdout}`);
}
const freePort = () => new Promise((res, rej) => { const s = createServer(); s.on('error', rej); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); });
async function startServer(port, logName) {
  const PATH = [join(HOME, '.local', 'bin'), '/usr/bin', '/bin', '/usr/sbin', '/sbin', dirname(process.execPath)].join(':');
  const srv = spawn(process.execPath, [CLI, 'dashboard', '--no-open', '-p', String(port)], { cwd: PROJ, env: { ...env(), PATH, DREAMCONTEXT_OWNER_KEY_STDIN: '1' }, stdio: ['pipe', 'pipe', 'pipe'] });
  srv.stdin.write(`${KEY}\n`);
  const log = createWriteStream(join(SCRATCH, logName));
  srv.stdout.pipe(log); srv.stderr.pipe(log);
  for (const end = Date.now() + 30_000; Date.now() < end;) {
    try { if ((await fetch(`http://127.0.0.1:${port}/`)).ok) return srv; } catch { /* not up */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  srv.kill();
  throw new Error('dashboard server did not come up');
}
const stopServer = (srv) => new Promise((r) => { srv.once('exit', r); srv.kill('SIGTERM'); setTimeout(r, 5000); });
const readNd = (p) => { try { return readFileSync(p, 'utf-8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const reports = () => readNd(REPORTS);
const record = () => { try { return JSON.parse(readFileSync(RECORD, 'utf-8')); } catch { return { containers: [], children: {} }; } };
const pad = () => record().pad ?? [];
const log = (...a) => console.log(...a);
const until = async (page, fn, ms = 20000) => { for (const end = Date.now() + ms; Date.now() < end;) { if (await fn().catch(() => false)) return true; await page.waitForTimeout(200); } return false; };

let failures = 0;
const ok = (name, pass, detail = '') => { if (!pass) failures += 1; log(`${pass ? '✓' : '✗'} ${name}${!pass && detail ? `  (${detail})` : ''}`); };

async function clean(page) {
  await page.evaluate(() => {
    document.querySelectorAll('.announcements-modal-scrim').forEach((e) => e.remove());
    if (!document.getElementById('cap-kill')) {
      const s = document.createElement('style'); s.id = 'cap-kill';
      s.textContent = '.announcements-modal-scrim,.sleep-tracker-wrap{display:none!important}';
      document.head.appendChild(s);
    }
  });
}
async function shot(page, name) { await clean(page); await page.waitForTimeout(350); /* popovers fade in over 160 ms */ await page.screenshot({ path: join(OUT, name) }); log(`  saved ${name}`); }
async function cardShot(page, name, pad = 24) {
  await clean(page);
  await page.waitForTimeout(350);
  const b = await agendaCard(page).boundingBox().catch(() => null);
  if (!b) { log(`  ! no card for ${name}`); return; }
  const vp = page.viewportSize();
  const x = Math.max(0, b.x - pad); const y = Math.max(0, b.y - pad);
  const extraRight = (await page.getByTestId('super-agenda-detail').count()) ? 380 : 0;
  await page.screenshot({ path: join(OUT, name), clip: { x, y, width: Math.min(vp.width - x, b.width + 2 * pad + extraRight), height: Math.min(vp.height - y, b.height + 2 * pad + 240) } });
  log(`  saved ${name}`);
}
// The agenda is the Today column of the Super page (no stage card, no sizes since the Today job).
// Its sections Up next, Later, Done today and From earlier days start closed: openSections opens them.
const agendaCard = (page) => page.locator('.today-col');
const rows = (page) => agendaCard(page).locator('[data-testid="super-agenda-row"]');
const section = (page, g) => agendaCard(page).locator(`[data-testid="super-agenda-section-${g}"]`);
const rowWith = (page, text) => rows(page).filter({ hasText: text }).first();
async function openSections(page) {
  for (let i = 0; i < 6; i++) {
    const closed = agendaCard(page).locator('[data-testid^="super-agenda-section-"][data-closed="true"] .today-sec-h').first();
    if (!(await closed.count())) return;
    await closed.click();
    await page.waitForTimeout(150);
  }
}

async function settle(page, ms = 10000) {
  let last = '';
  for (const end = Date.now() + ms; Date.now() < end;) {
    const now = await page.evaluate(() => {
      const layer = document.querySelector('.super-stage-layer');
      const rects = [...document.querySelectorAll('.super-centre, [data-testid="super-container"]')].map((e) => { const r = e.getBoundingClientRect(); return `${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.width)},${Math.round(r.height)}`; });
      return `${layer ? layer.childElementCount : 0}|${rects.join(';')}`;
    });
    if (now === last && now.startsWith('0|')) return true;
    last = now;
    await page.waitForTimeout(400);
  }
  return false;
}
async function owner(page, body) {
  return page.evaluate(async (b) => (await fetch('/api/super/layout', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Dreamcontext-Vault': 'orbit' }, body: JSON.stringify(b) })).status, body);
}
async function toStage(page) {
  await page.waitForTimeout(2500);
  for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(150); }
  await clean(page);
  if (!(await page.getByTestId('super-surface').isVisible().catch(() => false))) {
    const nav = page.locator('aside a, aside button, nav a, nav button').filter({ hasText: /^\s*(Chat|Sohbet)\s*\d*\s*$/ }).first();
    if (await nav.count()) await nav.click().catch(() => {});
  }
  await until(page, async () => page.getByTestId('super-surface').isVisible(), 30000);
}
/** No row is wider than its card, and nothing in the agenda scrolls sideways. */
async function noOverflow(page) {
  return agendaCard(page).evaluate((card) => {
    const c = card.getBoundingClientRect();
    const bad = [...card.querySelectorAll('[data-testid="super-agenda-row"]')].map((r) => r.getBoundingClientRect()).filter((r) => r.width > 0 && (r.right > c.right + 0.5 || r.left < c.left - 0.5));
    const side = [...card.querySelectorAll('[data-testid="super-agenda"], [data-testid="super-agenda"] *')].filter((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflowX !== 'hidden' && getComputedStyle(e).overflowX !== 'clip' && getComputedStyle(e).overflowX !== 'visible');
    return { bad: bad.length, side: side.map((e) => e.className).slice(0, 3) };
  });
}
const inViewport = (page, loc) => loc.evaluate((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; });
async function hoverShows(page, text) {
  const r = rowWith(page, text);
  await r.hover();
  // Owner 2026-11-17: Ask alone on the hover; Done is in the status menu and the detail.
  return until(page, async () => (await r.getByTestId('super-agenda-about').isVisible()) && (await r.getByTestId('super-agenda-done').count()) === 0, 3000);
}

async function main() {
  setupScratch();
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  let srv = await startServer(port, 'server-1.log');
  log(`server on ${base}, scratch ${SCRATCH}`);
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, locale: 'tr-TR' });
  await context.addInitScript(SHELL);
  await context.addInitScript(() => { try { if (!localStorage.getItem('dreamcontext-theme')) localStorage.setItem('dreamcontext-theme', 'light'); } catch {} });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !isFirstRead403(m)) errors.push(`console: ${m.text()}`); });
  try {
    // ── the hand-over: the Super writes its notepad in every status
    await page.goto(`${base}/?vault=orbit`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(3000);
    for (let i = 0; i < 4; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(150); }
    await clean(page);
    if (!(await page.locator('.chat-cmp-input:visible').count())) {
      const nav = page.locator('aside a, aside button, nav a, nav button').filter({ hasText: /^\s*(Chat|Sohbet)\s*\d*\s*$/ }).first();
      if (await nav.count()) { await nav.click().catch(() => {}); await page.waitForTimeout(1500); }
    }
    if (!(await page.locator('.chat-cmp-input:visible').count())) await page.getByRole('button', { name: /Start chat|Sohbet başlat/ }).click().catch(() => {});
    await until(page, async () => (await page.locator('.chat-cmp-input:visible').count()) > 0, 90000);
    const input = page.locator('.chat-cmp-input:visible').first();
    await input.click();
    await input.fill('Fiyat sayfasının metnini yaz.');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(2500);
    // The new shell's one way in is the drawer's Super Agent row; the old header tab where it still shows.
    const tab = page.locator('[data-testid="super-handover-btn"]:visible').first();
    if (await tab.count()) await tab.click();
    else await page.locator('aside button, aside a, nav button, nav a, [role="button"]').filter({ hasText: /^\s*(Super Agent|Süper Ajan)/ }).first().click();
    await page.waitForTimeout(1500);
    await shot(page, '00-after-super-row.png');
    ok('the Super wrote its notepad and asked', await until(page, async () => pad().length === 7 && reports().some((r) => r.kind === 'handover'), 90000), JSON.stringify(reports()).slice(0, 400));

    // ── a day passes for two lines: across a restart, a Waiting line and a Done line move to yesterday
    await stopServer(srv);
    const rec = record();
    const y = new Date(); y.setDate(y.getDate() - 1); y.setHours(10, 0, 0, 0);
    for (const p of rec.pad) {
      if (p.text.startsWith('Pano Gönder')) { p.at = y.getTime(); p.bornAt = y.getTime(); }
      if (p.text.startsWith('Dünden kalan')) { p.at = y.getTime() + 3600_000; p.bornAt = y.getTime() + 3600_000; }
    }
    writeFileSync(RECORD, JSON.stringify(rec, null, 2));
    // From here the page plays the Mac app's shell (its owner key): the add box and his own marks.
    await page.evaluate(() => localStorage.setItem('verify-shell', '1'));
    srv = await startServer(port, 'server-2.log');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await toStage(page);
    // The agenda is the Today column of the Super page since the Today job (no stage card, no sizes).
    ok('the agenda is the Today column of the page', await until(page, async () => (await agendaCard(page).count()) === 1, 15000));
    ok('yesterday\'s Done line rolled off into its saved day', await until(page, async () => !pad().some((p) => p.text.startsWith('Dünden kalan')), 15000), JSON.stringify(pad().map((p) => p.text)));
    await until(page, async () => (await agendaCard(page).locator('[data-testid^="super-agenda-section-"]').count()) > 0, 15000);
    await openSections(page);
    await settle(page);
    await page.mouse.move(5, 5);

    // ── groups, statuses, add, status menu, hover, Done, detail, another day
    const groups = await agendaCard(page).locator('[data-testid^="super-agenda-section-"]').evaluateAll((els) => els.map((e) => e.dataset.section));
    ok('groups in order Waiting on you, Up next, Done today, From earlier days', groups.join(',') === 'waiting,super,done,earlier', groups.join(','));
    ok('…the yesterday Waiting line sits in From earlier days with its day chip', (await section(page, 'earlier').locator('[data-testid="super-agenda-row"]').filter({ hasText: 'Pano Gönder' }).count()) === 1);
    ok('…the open question is in Waiting on you', await until(page, async () => (await section(page, 'waiting').locator('[data-testid="super-agenda-row"]').filter({ hasText: 'Telegram biçimi' }).count()) === 1, 15000));
    const glyphs = await agendaCard(page).locator('.agenda-glyph[data-status]').evaluateAll((els) => [...new Set(els.map((e) => e.dataset.status))]);
    ok('…every status draws its glyph (in progress, almost done, not started, waiting, done)', ['in-progress', 'almost-done', 'not-started', 'waiting', 'done'].every((s) => glyphs.includes(s)), glyphs.join(','));
    const superOrder = await section(page, 'super').locator('.super-agenda-name').allInnerTexts();
    ok('…inside a group the newest update is on top', superOrder[0]?.startsWith('Ekip üyesi') || superOrder[0]?.startsWith('Telegram botları'), superOrder.join(' | '));
    await shot(page, '01-column-light.png');

    // Add: the + sits in the panel's tab row and opens the add line at the top of the column.
    await page.getByTestId('super-agenda-plus').click();
    await page.getByTestId('super-agenda-add-input').fill('Beta için fiyat fikrini yaz');
    await page.getByTestId('super-agenda-add-input').press('Enter');
    await openSections(page);
    ok('the owner adds a line: Added by you, Not started, author owner', await until(page, async () => { await openSections(page); return (await section(page, 'mine').locator('[data-testid="super-agenda-row"]').filter({ hasText: 'Beta için fiyat' }).count()) === 1
      && pad().some((p) => p.text === 'Beta için fiyat fikrini yaz' && p.author === 'owner'); }, 10000), JSON.stringify(pad().slice(-1)));

    const mineRow = rowWith(page, 'Beta için fiyat');
    await mineRow.getByTestId('super-agenda-status').click();
    const menu = page.getByTestId('super-agenda-status-menu');
    ok('the status circle opens the five statuses', await until(page, async () => (await menu.locator('[role="menuitemradio"]').count()) === 5, 3000));
    ok('…the menu sits inside the window', await inViewport(page, menu).catch(() => false));
    const near = await page.evaluate(() => {
      const m = document.querySelector('[data-testid="super-agenda-status-menu"]').getBoundingClientRect();
      const a = [...document.querySelectorAll('[data-testid="super-agenda-status"]')].find((b) => b.closest('[data-testid="super-agenda-row"]')?.textContent.includes('Beta için fiyat')).getBoundingClientRect();
      return { dx: Math.round(m.left - a.left), dy: Math.round(Math.min(Math.abs(m.top - a.bottom), Math.abs(m.bottom - a.top))) };
    });
    ok('…and opens at its circle (within 40 px)', Math.abs(near.dx) <= 40 && near.dy <= 40, JSON.stringify(near));
    await shot(page, '02-status-menu-light.png');
    await menu.locator('button[data-status="in-progress"]').click();
    ok('…picking In progress is recorded on his line', await until(page, async () => { const p = pad().find((x) => x.text.startsWith('Beta için fiyat')); return p && p.section === 'now' && !p.stage; }, 8000), JSON.stringify(pad().find((x) => x.text.startsWith('Beta için fiyat'))));

    ok('hover on a line shows Ask alone', await hoverShows(page, "Main'e gönderim"));
    await shot(page, '03-hover-light.png');
    await openSections(page);
    await rowWith(page, 'Ekip üyesi').getByTestId('super-agenda-status').click();
    await page.getByTestId('super-agenda-status-menu').locator('button[data-status="done"]').click();
    ok('Done from the status circle moves the line to Done', await until(page, async () => { await openSections(page); return pad().find((x) => x.text.startsWith('Ekip üyesi'))?.section === 'done'
      && (await section(page, 'done').locator('[data-testid="super-agenda-row"]').filter({ hasText: 'Ekip üyesi' }).count()) === 1; }, 8000));

    await page.mouse.move(5, 5);
    await rowWith(page, 'Telegram botları').locator('.super-agenda-row-btn').click();
    const detail = agendaCard(page).getByTestId('super-agenda-detail');
    ok('a row opens its detail, inline under the row', await until(page, async () => detail.isVisible(), 4000));
    ok('…inside the column and the window', await detail.evaluate((d) => { const r = d.getBoundingClientRect(); const c = d.closest('.today-col').getBoundingClientRect(); return r.left >= c.left - 1 && r.right <= c.right + 1 && r.right <= innerWidth && r.bottom <= innerHeight + 400; }));
    ok('…with Ask and Done', (await detail.getByTestId('super-agenda-detail-ask').count()) === 1 && (await detail.getByTestId('super-agenda-detail-done').count()) === 1);
    await shot(page, '04-detail-light.png');
    // ✕ closes the inline detail, and so does Esc (the old floating one closed on Esc): one Esc, one layer.
    await detail.getByTestId('super-agenda-detail-close').click();
    ok('…its ✕ closes it', await until(page, async () => (await detail.count()) === 0, 3000), 'still open');
    await page.mouse.move(5, 5);
    // The ✕ left the row pressed (its filter stays): a press clears it, the next one opens the detail again.
    const again = rowWith(page, 'Telegram botları').locator('.super-agenda-row-btn');
    await again.click();
    if (!(await until(page, async () => detail.isVisible(), 1500))) { await page.mouse.move(5, 5); await again.click(); }
    ok('the detail opens again', await until(page, async () => detail.isVisible(), 4000));
    await page.mouse.move(5, 5);
    await page.keyboard.press('Escape');
    ok('…Esc closes it', await until(page, async () => (await detail.count()) === 0, 3000), 'still open');
    await shot(page, '04b-after-esc-light.png');
    ok('…and only it: the Today column and the stage stay', (await agendaCard(page).count()) === 1 && await agendaCard(page).isVisible() && (await page.getByTestId('super-centre').count()) >= 1);

    // One Esc closes one layer: with the day menu over an open row detail, the menu goes first, the detail second.
    await rowWith(page, 'Telegram botları').locator('.super-agenda-row-btn').click();
    if (!(await until(page, async () => detail.isVisible(), 1500))) { await page.mouse.move(5, 5); await rowWith(page, 'Telegram botları').locator('.super-agenda-row-btn').click(); }
    ok('the detail is open for the layered Esc check', await until(page, async () => detail.isVisible(), 4000));
    await page.getByTestId('super-today-day').click();
    ok('…and the day menu opens over it', await until(page, async () => (await page.getByTestId('super-today-day-menu').count()) === 1, 3000));
    await page.mouse.move(5, 5);
    await page.keyboard.press('Escape');
    ok('…the first Esc closes the menu alone', await until(page, async () => (await page.getByTestId('super-today-day-menu').count()) === 0, 3000) && (await detail.count()) === 1, 'menu or detail wrong');
    await page.keyboard.press('Escape');
    ok('…the second Esc closes the detail', await until(page, async () => (await detail.count()) === 0, 3000), 'still open');

    // Another day: the calendar button in the tab row lists Today, Yesterday and earlier days that have an agenda.
    const openDays = async () => { await page.getByTestId('super-today-day').click(); await until(page, async () => (await page.getByTestId('super-today-day-menu').count()) === 1, 3000); };
    await openDays();
    await page.getByTestId('super-today-day-menu').locator('[role="menuitem"]').filter({ hasText: /Dün|Yesterday/ }).first().click();
    ok('Yesterday shows its saved Done line', await until(page, async () => (await rows(page).filter({ hasText: 'Dünden kalan' }).count()) === 1, 8000));
    ok('…and today\'s lines are not drawn', (await rows(page).filter({ hasText: 'Telegram botları' }).count()) === 0);
    await shot(page, '05-yesterday-light.png');
    await openDays();
    await page.getByTestId('present-menu-back').click();
    ok('Back to today returns to today\'s lines', await until(page, async () => (await rows(page).filter({ hasText: 'Dünden kalan' }).count()) === 0 && (await rows(page).filter({ hasText: 'Telegram botları' }).count()) >= 1, 5000));

    // The column's own filter row: Waiting on you and Working narrow the list, All brings it back.
    await page.getByTestId('today-filter-waiting').click();
    const secs = () => agendaCard(page).locator('[data-testid^="super-agenda-section-"]').evaluateAll((els) => els.map((e) => e.dataset.section));
    ok('the Waiting on you filter leaves only that section', await until(page, async () => (await secs()).join(',') === 'waiting', 3000), (await secs()).join(','));
    await page.getByTestId('today-filter-working').click();
    ok('the Working filter hides the lines (no job runs here)', await until(page, async () => (await secs()).length === 0, 3000), (await secs()).join(','));
    await page.getByTestId('today-filter-all').click();
    ok('All brings every section back', await until(page, async () => (await secs()).includes('waiting') && (await secs()).includes('super'), 3000));
    await openSections(page);

    // ── both themes: the column draws its lines and nothing scrolls sideways
    for (const theme of ['light', 'dark']) {
      if (theme === 'dark') {
        await page.evaluate(() => localStorage.setItem('dreamcontext-theme', 'dark'));
        await page.reload({ waitUntil: 'domcontentloaded' });
        await toStage(page);
        await until(page, async () => (await agendaCard(page).count()) === 1, 10000);
        await until(page, async () => (await agendaCard(page).locator('[data-testid^="super-agenda-section-"]').count()) > 0, 10000);
        await openSections(page);
      }
      ok(`${theme}: lines drawn`, await until(page, async () => (await rows(page).count()) > 0, 5000));
      const ov = await noOverflow(page);
      ok(`${theme}: no row wider than the column, nothing scrolls sideways`, ov.bad === 0 && ov.side.length === 0, JSON.stringify(ov));
      const lineRow = rows(page).filter({ has: page.getByTestId('super-agenda-status') }).first();
      const first = (await lineRow.locator('.super-agenda-name').innerText()).trim();
      ok(`${theme}: hover shows Ask alone`, await hoverShows(page, first.replace(/…$/, '').slice(0, 6)));
      await cardShot(page, `10-column-${theme}-hover.png`);
      await page.mouse.move(5, 5);
      if (theme === 'light') {
        // A refused add says why where he is typing (review r1: a full agenda).
        await page.getByTestId('super-agenda-plus').click();
        await page.route('**/api/super/pad/add', (r) => r.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'pad_full', message: 'the agenda is full' }) }));
        await page.getByTestId('super-agenda-add-input').fill('Bir satır daha');
        await page.getByTestId('super-agenda-add-input').press('Enter');
        ok('light: a refused add says why inside the add box, in words', await until(page, async () => (await page.getByTestId('super-agenda-add-error').isVisible()) && !/Request failed/.test(await page.getByTestId('super-agenda-add-error').innerText()), 4000));
        await shot(page, '11-add-refused-light.png');
        await page.unroute('**/api/super/pad/add');
        await page.keyboard.press('Escape');
        // A refused Done shows in the column itself (review r1).
        await page.route('**/api/super/pad', (r) => (r.request().method() === 'POST' ? r.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'unknown_note', message: 'no such note' }) }) : r.continue()));
        const lr = rows(page).filter({ has: page.getByTestId('super-agenda-status') }).first();
        await lr.getByTestId('super-agenda-status').click();
        await page.getByTestId('super-agenda-status-menu').locator('button[data-status="done"]').click();
        ok('light: a refused Done says why in the column, in words', await until(page, async () => (await agendaCard(page).getByTestId('super-agenda-error').isVisible()) && !/Request failed/.test(await agendaCard(page).getByTestId('super-agenda-error').innerText()), 4000));
        await cardShot(page, '12-done-refused-light.png');
        await page.unroute('**/api/super/pad');
        await page.mouse.move(5, 5);
      } else {
        await rows(page).getByTestId('super-agenda-status').first().click().catch(() => {});
        const m = page.getByTestId('super-agenda-status-menu');
        ok('dark: the status circle opens its menu', await until(page, async () => m.isVisible(), 3000));
        ok('dark: the status menu fits the window', await inViewport(page, m).catch(() => false));
        await shot(page, '12-status-menu-dark.png');
        await page.keyboard.press('Escape');
      }
    }

    // ── 1280x800, light: the column still holds the agenda
    await page.evaluate(() => localStorage.setItem('dreamcontext-theme', 'light'));
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await toStage(page);
    ok('1280: the agenda shows', await until(page, async () => agendaCard(page).isVisible(), 10000));
    await until(page, async () => (await agendaCard(page).locator('[data-testid^="super-agenda-section-"]').count()) > 0, 10000);
    await openSections(page);
    await settle(page);
    await page.mouse.move(5, 5);
    await shot(page, '20-column-1280-light.png');
    ok('1280: no row wider than the column', (await noOverflow(page)).bad === 0);
  } catch (e) {
    ok('the run finished', false, String(e?.stack ?? e).slice(0, 400));
    await page.screenshot({ path: join(OUT, 'zz-failure.png') }).catch(() => {});
  } finally {
    // The 404/409 are the refusals this script forces on purpose (page.route), once each.
    const real = errors.filter((e) => !/favicon|ResizeObserver loop|WebSocket|ERR_CONNECTION_REFUSED|status of (404|409)/.test(e));
    // ERR_CONNECTION_REFUSED: only while the script restarts the server on purpose.
    ok('zero page errors', real.length === 0, real.slice(0, 5).join(' | '));
    await browser.close();
    await stopServer(srv);
  }
  log(`\n${failures === 0 ? 'ALL PASS' : `${failures} FAILED`} · screenshots ${OUT}`);
  process.exit(failures === 0 ? 0 : 1);
}
main().catch((e) => { console.error(e); process.exit(1); });
