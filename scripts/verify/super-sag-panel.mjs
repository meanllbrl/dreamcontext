#!/usr/bin/env node
/**
 * Super right panel (task super-ekrani-jakob..., run sag-panel, frames f1-f10).
 *  - one tab row (Today + its actions: search, day menu, +), no Context row, no Agenda head row;
 *  - + opens the add line at the top, Enter adds one line, no add row at the end of the list;
 *  - search opens in the same row; the day menu renames the tab and hides +;
 *  - a whiteboard opened in the panel has ONE header row (its tab) and is the real editor;
 *  - the divider resizes the panel, the width survives a reload, double-click resets it;
 *  - the tab row also shows at 390 with only Today open;
 *  - option A (3 Dec): a job's chat says "Read only" in a 32 px line under the tab row, the card
 *    below it; at 390 Today keeps its whole name and card tabs keep a readable name and the row scrolls (owner 6 Dec);
 *  - W3: the globe opens the Browser tab (address focused), a typed local address shows the
 *    page's picture, a click follows a link and typed text reaches the page, the tab is named
 *    by the page title (needs Google Chrome on this Mac).
 *
 *   npm run build && node scripts/verify/super-sag-panel.mjs [outDir]
 *
 * Real dashboard server from dist (scratch HOME), stand-in `claude` as the Super.
 * Screenshots 1440 dark+light, 1000 dark, 390 dark+light: result-<n>.png.
 */
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, createWriteStream, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { applyTheme, cleanEnv, freePort, reporter, superStandin, toMainStage, until, watchPage, readNd } from './lib/super-scratch.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(tmpdir(), `dreamcontext-verify-sag-panel-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const VAULT = 'lumen';
const PROJ = join(SCRATCH, VAULT);
const CLI = join(REPO, 'dist', 'index.js');
const OUT = resolve(process.argv[2] || join(REPO, 'tmp', 'super-prompts', 'super-sag-panel'));
const REPORTS = join(SCRATCH, 'reports.ndjson');
const env = () => cleanEnv(HOME);
const { ok, summary } = reporter();
// The page plays the Mac app's shell (its owner key): adding a line is the shell's alone.
const KEY = 'verifyOwnerKey_0123456789abcdefghijklmnopqrstuv';
const SHELL = `window.__TAURI_INTERNALS__ = { invoke: async (cmd) => (cmd === 'owner_key' ? ${JSON.stringify(KEY)} : cmd === 'confirm_dialog' ? true : null), transformCallback: () => 0, metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } } }; window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };`;
async function startServer(port) {
  const PATH = [join(HOME, '.local', 'bin'), '/usr/bin', '/bin', '/usr/sbin', '/sbin', dirname(process.execPath)].join(':');
  const srv = spawn(process.execPath, [CLI, 'dashboard', '--no-open', '-p', String(port)], { cwd: PROJ, env: { ...env(), PATH, DREAMCONTEXT_OWNER_KEY_STDIN: '1' }, stdio: ['pipe', 'pipe', 'pipe'] });
  srv.stdin.write(`${KEY}\n`);
  const log = createWriteStream(join(SCRATCH, 'server.log'));
  srv.stdout.pipe(log); srv.stderr.pipe(log);
  for (const end = Date.now() + 30_000; Date.now() < end;) {
    try { if ((await fetch(`http://127.0.0.1:${port}/`)).ok) return srv; } catch { /* not up */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  srv.kill();
  throw new Error('dashboard server did not come up');
}

const MAIN = `
  let seen = ''; try { seen = readFileSync(${JSON.stringify(REPORTS)}, 'utf-8'); } catch {}
  const t = text.trim();
  if (/^SEED/.test(t) && !seen.includes('"kind":"seed"')) {
    cli('super', 'note', 'add', 'waiting', 'Bülten metnini onayla');
    cli('super', 'note', 'add', 'now', 'CSV dışa aktarma');
    cli('super', 'note', 'add', 'next', 'Fatura PDF alt bilgisi');
    cli('super', 'note', 'add', 'done', 'Bütçe uyarı metinleri');
    report({ kind: 'seed' });
    return 'Seeded.';
  }
  if (/^BOARD/.test(t) && !seen.includes('"kind":"board"')) {
    const c = cli('whiteboard', 'create', 'Ödeme akışı', '--json');
    let slug = 'odeme-akisi'; try { slug = JSON.parse(c.out).slug || slug; } catch {}
    cli('whiteboard', 'comments', 'add', slug, 'Kupon adımı burada mı?', '--x', '40', '--y', '40');
    const o = cli('super', 'open', 'whiteboard', slug);
    const id = o.json?.container?.id ?? '';
    const p = cli('super', 'present', id);
    report({ kind: 'board', slug, id, present: p.out.slice(0, 200) });
    return 'Tahtayı açtım.';
  }
  if (/^TWO/.test(t) && !seen.includes('"kind":"two"')) {
    const o = cli('super', 'open', 'web', '--as-is', 'site/uzun-bir-sayfa-adi-ile-gelen-rapor.html');
    const p = cli('super', 'present', o.json?.container?.id ?? '');
    report({ kind: 'two', present: p.out.slice(0, 200) });
    return 'Raporu da açtım.';
  }
  if (/^JOB/.test(t) && !seen.includes('"kind":"job"')) {
    // A job's chat (read-only here): its tab, and the "Read only" line above its body (option A, 3 Dec).
    const d = cli('super', 'delegate', '--model', 'sonnet', '--prompt', '#524 test: an Edit-level guest adds pictures by paste, drop and the image tool');
    const sid = (d.out.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/) || [''])[0];
    await sleep(1500);
    const o = cli('super', 'open', 'chat', sid);
    const p = cli('super', 'present', o.json?.container?.id ?? '');
    report({ kind: 'job', sid, d: d.out.slice(0, 300), o: o.out.slice(0, 300), p: p.out.slice(0, 200) });
    return 'İşi açtım.';
  }
  return 'Tamam.';
`;

function setup() {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(PROJ, '_dream_context', 'state'), join(PROJ, 'site'), OUT]) mkdirSync(d, { recursive: true });
  writeFileSync(join(PROJ, 'site', 'uzun-bir-sayfa-adi-ile-gelen-rapor.html'), '<!doctype html><title>Uzun bir sayfa adı ile gelen haftalık rapor</title><body style="font-family:sans-serif;padding:24px"><h1>Haftalık rapor</h1><p>Satırlar burada.</p></body>');
  writeFileSync(join(HOME, '.dreamcontext', 'agent-ui.json'), `${JSON.stringify({
    enabled: true, restoreTabs: true, defaultAgent: 'claude', autoTitle: false, hotkey: 'Ctrl+A', renderer: 'dom',
    chatView: true, screenMigrated: true, chatPermissionMode: 'auto', chatDefaultModel: '', chatDefaultEffort: '', lightMode: 'off', superAgent: true,
  }, null, 2)}\n`);
  spawnSync('git', ['-C', PROJ, 'init', '-q'], { encoding: 'utf-8' });
  mkdirSync(join(HOME, '.local', 'bin'), { recursive: true });
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, superStandin({ reports: REPORTS, cli: CLI, main: MAIN }));
  chmodSync(bin, 0o755);
  const r = spawnSync(process.execPath, [CLI, 'vaults', 'add', VAULT, PROJ], { env: env(), encoding: 'utf-8' });
  if (r.status !== 0) throw new Error(`vaults add failed: ${r.stderr || r.stdout}`);
}

let n = 0;
async function shot(page, label) {
  n += 1;
  await page.mouse.move(5, 5);
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(OUT, `result-${n}.png`) });
  console.log(`  shot result-${n}.png ${label}`);
}

// Rows of chrome above the panel body: the tab row, plus any head row a card or the agenda draws.
const headRows = (page) => page.evaluate(() => {
  const panel = document.querySelector('[data-testid="super-page-panel"]');
  if (!panel) return -1;
  // A shown card is drawn beside the aside (the aside shrinks to its tab row): count every head
  // row whose box sits in the panel's column.
  const left = panel.getBoundingClientRect().left - 1;
  const sel = '.super-page-tabs, .today-head, .super-card-head, .super-card-large-head, .present-bar, .chat-board-head';
  return [...document.querySelectorAll(sel)].filter((el) => { const r = el.getBoundingClientRect(); return r.height > 0 && r.width > 0 && r.left >= left; }).length;
});
const panelW = (page) => page.evaluate(() => Math.round(document.querySelector('[data-testid="super-page-panel"]')?.getBoundingClientRect().width ?? 0));
const firstRowY = (page) => page.evaluate(() => Math.round(document.querySelector('.today-col [data-row]')?.getBoundingClientRect().top ?? -1));

async function say(page, text) {
  const composer = page.locator('[data-testid="super-composer"] textarea, .chat-composer textarea, textarea').first();
  await composer.fill(text);
  await page.keyboard.press('Enter');
}

async function main() {
  let srv = null;
  try {
    setup();
    const port = await freePort();
    srv = await startServer(port);
    const base = `http://127.0.0.1:${port}`;
    const pw = await import('playwright');
    const browser = await pw.chromium.launch();
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await markAnnouncementsSeen(context, base);
    await context.addInitScript(SHELL);
    const page = await context.newPage();
    const watch = watchPage(page, 'sag-panel');
    await page.goto(`${base}/?vault=${VAULT}`, { waitUntil: 'domcontentloaded' });
    await applyTheme(page, 'dark');
    await page.waitForTimeout(2500);
    for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(100); }
    ok('main Super opens', await toMainStage(page));
    await say(page, 'SEED');
    ok('the seed ran', await until(page, async () => readNd(REPORTS).some((r) => r.kind === 'seed'), 60000), JSON.stringify(readNd(REPORTS)));
    const col = page.locator('.today-col');
    ok('the Today column is drawn', await until(page, async () => (await col.locator('[data-row]').count()) >= 1, 30000));
    await page.waitForTimeout(1000);

    // f1: one tab row, no Context row, no Agenda head row.
    const tabs = page.locator('[data-testid="super-page-tabs"]');
    ok('one tab row shows', (await tabs.count()) === 1);
    ok('the Today tab has search, day and +', (await tabs.locator('[data-testid="super-today-search"]').count()) === 1
      && (await tabs.locator('[data-testid="super-today-day"]').count()) === 1 && (await tabs.locator('[data-testid="super-agenda-plus"]').count()) === 1);
    ok('no Agenda head row and no Context row', (await page.locator('.today-head, [data-testid="super-context-row"]').count()) === 0);
    const rows0 = await headRows(page);
    console.log('  header rows (Today):', rows0, ' first agenda row y:', await firstRowY(page), ' panel width:', await panelW(page));
    ok('header-row count on Today is 1', rows0 === 1, String(rows0));
    await shot(page, '1440 dark: default panel');

    // + opens the add line at the top; Enter adds exactly one line; nothing at the list's end.
    await tabs.locator('[data-testid="super-agenda-plus"]').click();
    const addline = col.locator('[data-testid="today-addline"]');
    ok('+ opens the add line', await until(page, async () => (await addline.count()) === 1, 3000));
    const addTop = await addline.evaluate((el) => Math.round(el.getBoundingClientRect().top));
    const rowTop = await firstRowY(page);
    ok('the add line is at the top of the list', addTop <= rowTop, `${addTop} vs ${rowTop}`);
    await shot(page, '1440 dark: add line open');
    const before = await col.locator('[data-row]').count();
    await addline.locator('input, textarea').first().fill('Kargo ücreti metni');
    await page.keyboard.press('Enter');
    ok('Enter adds exactly one line', await until(page, async () => (await col.locator('[data-row]').count()) === before + 1, 8000), `${before} -> ${await col.locator('[data-row]').count()}`);
    await page.keyboard.press('Escape');
    ok('no add row at the end of the list', (await col.locator('.agenda-fab, [data-testid="agenda-add-row"]').count()) === 0);

    // Search in the same row.
    await tabs.locator('[data-testid="super-today-search"]').click();
    const q = tabs.locator('[data-testid="super-agenda-search-input"]');
    ok('search opens in the tab row', await until(page, async () => (await q.count()) === 1, 3000));
    await q.fill('Bülten');
    await page.waitForTimeout(500);
    const shown = await col.locator('[data-row]').allInnerTexts();
    ok('search narrows the list', shown.length >= 1 && shown.every((r) => /Bülten/i.test(r)), JSON.stringify(shown));
    await shot(page, '1440 dark: search open');
    await tabs.locator('[data-testid="super-agenda-search-close"]').click();

    // Day menu.
    await tabs.locator('[data-testid="super-today-day"]').click();
    const dayMenu = page.locator('[data-testid="super-today-day-menu"]');
    ok('the day menu opens', await until(page, async () => (await dayMenu.count()) === 1, 3000));
    await shot(page, '1440 dark: day menu open');
    await page.keyboard.press('Escape');

    // The divider: drag, the label shows, reload keeps the width, double-click resets.
    const div = page.locator('[data-testid="super-panel-divider"]');
    ok('the divider is drawn', (await div.count()) === 1);
    const w0 = await panelW(page);
    const box = await div.boundingBox();
    // The whole height takes the pointer: top, middle and bottom hit the divider, not a card or the chat.
    for (const [name, f] of [['top', 0.03], ['middle', 0.5], ['bottom', 0.97]]) {
      const hit = await page.evaluate(([x, y]) => { const d = document.elementFromPoint(x, y)?.closest('[data-testid="super-panel-divider"]'); return { div: !!d, cursor: d ? getComputedStyle(d).cursor : null }; }, [box.x + box.width / 2, box.y + box.height * f]);
      ok(`the divider takes the pointer at its ${name} (col-resize)`, hit.div && hit.cursor === 'col-resize', JSON.stringify(hit));
    }
    // Pictures of the line lit under the pointer at its top, middle and bottom, and a drag from each, dark and light.
    for (const theme of ['dark', 'light']) {
      await applyTheme(page, theme);
      for (const [name, f] of [['top', 0.03], ['middle', 0.5], ['bottom', 0.97]]) {
        const x = box.x + box.width / 2, y = box.y + box.height * f;
        await page.mouse.move(x, y);
        await page.waitForTimeout(300);
        await page.screenshot({ path: join(OUT, `divider-${theme}-${name}-hover.png`) });
        await page.mouse.down();
        await page.mouse.move(x - 80, y, { steps: 6 });
        await page.waitForTimeout(200);
        await page.screenshot({ path: join(OUT, `divider-${theme}-${name}-drag.png`) });
        const wd = await panelW(page);
        ok(`${theme}: a drag from the ${name} widens the panel`, wd >= w0 + 60, `${w0} -> ${wd}`);
        await page.mouse.up();
        await page.locator('[data-testid="super-panel-divider"]').dblclick();
        await page.waitForTimeout(300);
      }
    }
    await applyTheme(page, 'dark');
    await page.mouse.move(box.x + box.width / 2, box.y + 200);
    await page.mouse.down();
    await page.mouse.move(box.x - 60, box.y + 200, { steps: 6 });
    await page.mouse.move(box.x - 120, box.y + 200, { steps: 6 });
    ok('the drag label shows the width', (await page.locator('[data-testid="super-panel-divider-label"]').count()) === 1);
    await shot(page, '1440 dark: divider mid-drag');
    await page.mouse.up();
    const w1 = await panelW(page);
    ok('dragging left widens the panel', w1 >= w0 + 100, `${w0} -> ${w1}`);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2500);
    for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(100); }
    await toMainStage(page);
    await until(page, async () => (await page.locator('[data-testid="super-page-panel"]').count()) === 1, 15000);
    const w2 = await panelW(page);
    ok('the width survives a reload', Math.abs(w2 - w1) <= 2, `${w1} -> ${w2}`);
    await shot(page, '1440 dark: width after reload');
    await page.locator('[data-testid="super-panel-divider"]').dblclick();
    await page.waitForTimeout(400);
    const w3 = await panelW(page);
    ok('double-click resets the width', Math.abs(w3 - w0) <= 2, `${w0} vs ${w3}`);

    // A whiteboard in the panel: one header row, the real editor, its comment.
    await say(page, 'BOARD');
    ok('the board was opened', await until(page, async () => readNd(REPORTS).some((r) => r.kind === 'board'), 60000), JSON.stringify(readNd(REPORTS).filter((r) => r.kind === 'board')));
    console.log('  board report:', JSON.stringify(readNd(REPORTS).filter((r) => r.kind === 'board')));
    const editor = page.locator('[data-testid="super-panel-board-editor"]');
    ok('the panel mounts the board editor', await until(page, async () => (await editor.count()) === 1, 20000));
    await until(page, async () => (await editor.locator('canvas').count()) > 0, 20000);
    await page.waitForTimeout(1500);
    const rowsB = await headRows(page);
    console.log('  header rows (whiteboard):', rowsB);
    ok('header-row count on the whiteboard is 1', rowsB === 1, String(rowsB));
    ok('the board tab carries Ask the Super and Full screen', (await tabs.locator('[data-testid="super-panel-tab-ask"]').count()) === 1 && (await tabs.locator('[data-testid="super-panel-tab-full"]').count()) === 1);
    ok('no read-only tag on the board', (await tabs.locator('[data-testid="super-panel-tab-readonly"]').count()) === 0);
    const pin = editor.locator('.wb-comment-pin, [data-testid="wb-comment-pin"]').first();
    if (await pin.count()) { await pin.click(); await page.waitForTimeout(500); }
    ok('the board shows its comment', (await editor.locator('.wb-comment-pin, [data-testid="wb-comment-pin"]').count()) >= 1);
    await shot(page, '1440 dark: whiteboard in the panel');
    await applyTheme(page, 'light');
    await page.waitForTimeout(600);
    await shot(page, '1440 light: whiteboard in the panel');
    await page.locator('[data-testid="super-page-tab-today"]').click();
    await page.waitForTimeout(600);
    await shot(page, '1440 light: default panel');
    await applyTheme(page, 'dark');

    // W3: the panel's own browser (UX 6-9). A local test page the panel's Chrome opens.
    const tp = await freePort();
    const pages = createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      if ((req.url ?? '').startsWith('/two')) {
        res.end('<!doctype html><title>İkinci sayfa</title><body style="margin:0;font:20px sans-serif;padding:24px"><input id="q" style="font-size:20px;width:300px;height:40px" oninput="document.title=\'Yazıldı: \'+this.value"><p>İkinci sayfa</p></body>');
      } else {
        res.end('<!doctype html><title>Deneme sayfası</title><body style="margin:0;font:20px sans-serif"><a href="/two" style="display:block;width:100%;height:120px;background:#6d5dfc;color:#fff;padding:24px;box-sizing:border-box">İkinci sayfaya git</a><p style="padding:24px">Panel tarayıcısı deneme sayfası.</p></body>');
      }
    });
    await new Promise((r) => pages.listen(tp, '127.0.0.1', r));
    const globe = page.locator('[data-testid="super-page-tabs-browser"]');
    ok('the globe sits in the tab row', (await globe.count()) === 1);
    await globe.click();
    await page.waitForTimeout(600);
    ok('the globe opens the Browser tab', (await page.locator('[data-testid="super-page-tab-browser"]').count()) === 1);
    ok('the address takes focus', await page.evaluate(() => document.activeElement?.getAttribute('data-testid') === 'panel-browser-address'));
    ok('Today is not selected while the browser shows', (await page.locator('[data-testid="super-page-tab-today"][aria-selected="true"]').count()) === 0);
    await shot(page, '1440 dark: browser empty');
    await page.locator('[data-testid="panel-browser-address"]').fill(`localhost:${tp}`);
    await page.keyboard.press('Enter');
    const picture = page.locator('.panel-browser-picture');
    ok('the page picture appears', await until(page, async () => (await picture.count()) === 1 && (await picture.evaluate((i) => i.naturalWidth > 0)), 60000));
    const tabName = () => page.locator('[data-testid="super-page-tab-browser"] .super-page-tab-name').innerText();
    ok('the tab is named by the page title', await until(page, async () => (await tabName()).includes('Deneme'), 20000), await tabName().catch(() => ''));
    await shot(page, '1440 dark: browser on a page');
    const pbox = await picture.boundingBox();
    await page.mouse.click(pbox.x + 80, pbox.y + 40);
    ok('a click on the picture follows the link', await until(page, async () => (await tabName()).includes('İkinci'), 20000), await tabName().catch(() => ''));
    await page.waitForTimeout(800);
    const box2 = await picture.boundingBox();
    await page.mouse.click(box2.x + 100, box2.y + 44);
    await page.keyboard.type('merhaba');
    ok('typed text reaches the page', await until(page, async () => (await tabName()).includes('merhaba'), 20000), await tabName().catch(() => ''));
    await shot(page, '1440 dark: browser after typing');
    await applyTheme(page, 'light');
    await page.waitForTimeout(600);
    await shot(page, '1440 light: browser on a page');
    await applyTheme(page, 'dark');
    await page.locator('[data-testid="super-page-tab-today"]').click();
    await page.waitForTimeout(400);
    ok('Today shows again and the Browser tab stays', (await page.locator('[data-testid="super-page-tab-today"][aria-selected="true"]').count()) === 1
      && (await page.locator('[data-testid="super-page-tab-browser"]').count()) === 1);
    // In the narrow Today column the unselected Browser tab is its glyph alone (Chrome's narrow tab, no ×): select it, then close it.
    await page.locator('[data-testid="super-page-tab-browser"]').click();
    await page.waitForTimeout(400);
    await page.locator('[data-testid="super-page-tab-browser-close"]').click();
    await page.waitForTimeout(300);
    ok('the Browser tab closes', (await page.locator('[data-testid="super-page-tab-browser"]').count()) === 0);
    pages.close();

    // 1000 px: two card tabs, names cut, actions whole.
    await say(page, 'TWO');
    await until(page, async () => readNd(REPORTS).some((r) => r.kind === 'two'), 60000);
    await until(page, async () => (await tabs.locator('[data-testid="super-page-tab"]').count()) >= 2, 15000);
    await page.setViewportSize({ width: 1000, height: 800 });
    await page.waitForTimeout(1000);
    const actsWhole = await tabs.evaluate((el) => [...el.querySelectorAll('.super-page-tabs-btn')].every((b) => b.getBoundingClientRect().width >= 24));
    ok('at 1000 px the tab actions stay whole', actsWhole);
    const cardTabW = await tabs.evaluate((el) => [...el.querySelectorAll('[data-testid="super-page-tab"]')].map((b) => Math.round(b.getBoundingClientRect().width)));
    ok('at 1000 px both card tabs stay visible (name cut, never 0 px)', cardTabW.length >= 2 && cardTabW.every((w) => w >= 40), JSON.stringify(cardTabW));
    const selWhole = await tabs.evaluate((el) => {
      const sel = el.querySelector('[role="tab"][aria-selected="true"]');
      if (!sel) return false;
      const a = el.getBoundingClientRect(); const b = sel.getBoundingClientRect();
      return b.left >= a.left - 0.5;
    });
    ok('at 1000 px the selected tab is not cut at the left', selWhole);
    await shot(page, '1000 dark: two card tabs');

    // Option A (owner 3 Dec): a job's chat says "Read only" in a 32 px line under the tab row, never
    // in its tab, and the card starts below it. At 390 the card tabs keep readable names and the row scrolls.
    await page.setViewportSize({ width: 1440, height: 900 });
    await say(page, 'JOB');
    ok('the job was opened', await until(page, async () => readNd(REPORTS).some((r) => r.kind === 'job'), 90000), JSON.stringify(readNd(REPORTS).filter((r) => r.kind === 'job')));
    // It may wait behind its tab (queued, the pink dot): pick it as the owner would.
    await until(page, async () => (await page.locator('[data-testid="super-page-tab"]', { hasText: '#524' }).count()) === 1, 30000);
    // In the narrow Today column it can sit under the sticky actions: reached as a keyboard user would.
    await page.locator('[data-testid="super-page-tab"]', { hasText: '#524' }).evaluate((b) => b.click());
    ok('the read-only line shows', await until(page, async () => (await page.locator('[data-testid="super-panel-tab-readonly"]').count()) === 1, 30000));
    await page.waitForTimeout(1000);
    const geo = await page.evaluate(() => {
      const r = (sel) => document.querySelector(sel)?.getBoundingClientRect() ?? null;
      const tabs = r('[data-testid="super-page-tabs"]');
      const band = r('[data-testid="super-panel-tab-readonly"]');
      const left = r('[data-testid="super-page-panel"]')?.left ?? 0;
      const card = [...document.querySelectorAll('.super-card-frame[data-chrome="panel"]')].map((el) => el.getBoundingClientRect()).find((b) => b.width > 0 && b.left >= left - 1);
      return { tabsBottom: tabs?.bottom, bandTop: band?.top, bandBottom: band?.bottom, cardTop: card?.top ?? null,
        inRow: !!document.querySelector('[data-testid="super-page-tabs"] [data-testid="super-panel-tab-readonly"]') };
    });
    ok('the read-only line sits right under the tab row, 32 px, never in a tab', geo.bandTop !== undefined && Math.abs(geo.bandTop - geo.tabsBottom) <= 1 && Math.round(geo.bandBottom - geo.bandTop) === 32 && !geo.inRow, JSON.stringify(geo));
    ok('the job\'s chat starts below the read-only line', geo.cardTop !== null && geo.cardTop >= geo.bandBottom - 0.5, JSON.stringify(geo));
    await shot(page, '1440 dark: job chat, read-only line');
    await applyTheme(page, 'light');
    await page.waitForTimeout(600);
    await shot(page, '1440 light: job chat, read-only line');
    // The phone shows a presentation as a full page with no tab row: Today first, then narrow.
    await page.locator('[data-testid="super-page-tab-today"]').click();
    await page.waitForTimeout(400);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(1000);
    const sw390 = page.locator('[data-testid="super-page-switch-today"]');
    if (await sw390.count()) await sw390.first().click();
    await page.waitForTimeout(800);
    const narrow = await page.evaluate(() => {
      const row = document.querySelector('[data-testid="super-page-tabs"]');
      const today = document.querySelector('[data-testid="super-page-tab-today"] .super-page-tab-name');
      const names = [...document.querySelectorAll('.super-page-tabwrap:not([data-today]):not([data-active]) .super-page-tab-name')];
      return { tight: row?.hasAttribute('data-tight') ?? false, todayWhole: !!today && today.clientWidth > 0 && today.scrollWidth <= today.clientWidth + 1,
        // A name keeps about 12 characters (PagePanelView NAME_FLOOR 88 px), or all of a shorter one.
        readable: names.every((el) => el.getBoundingClientRect().width >= Math.min(87, el.scrollWidth - 1)),
        scrolls: !!row && row.scrollWidth > row.clientWidth + 1, tabs: names.length };
    });
    ok('at 390 Today keeps its whole name, the other tabs keep a readable name and the row scrolls', narrow.tight && narrow.todayWhole && narrow.readable && narrow.scrolls && narrow.tabs >= 2, JSON.stringify(narrow));
    await shot(page, '390 light: Today with readable card tabs');
    await applyTheme(page, 'dark');
    await page.waitForTimeout(600);
    await shot(page, '390 dark: Today with readable card tabs');
    await page.setViewportSize({ width: 1000, height: 800 });
    await page.waitForTimeout(800);

    // 390: the tab row shows with only Today open.
    for (let i = 0; i < 5; i++) {
      const x = tabs.locator('[data-testid="super-page-tab-close"]');
      if (!(await x.count())) break;
      // A tab scrolled under the sticky actions is closed the way a keyboard user would reach it.
      await x.first().evaluate((b) => b.click());
      await page.waitForTimeout(300);
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(1000);
    const sw = page.locator('[data-testid="super-page-switch-today"]');
    if (await sw.count()) await sw.first().click();
    await page.waitForTimeout(800);
    ok('at 390 the tab row shows with only Today', (await page.locator('[data-testid="super-page-tabs"]').count()) === 1
      && (await page.locator('[data-testid="super-agenda-plus"]').count()) === 1);
    await shot(page, '390 dark: Today');
    await page.locator('[data-testid="super-agenda-plus"]').click();
    await page.waitForTimeout(400);
    ok('at 390 + opens the add line', (await page.locator('[data-testid="today-addline"]').count()) === 1);
    await shot(page, '390 dark: add line');
    await page.keyboard.press('Escape');
    await applyTheme(page, 'light');
    await page.waitForTimeout(600);
    await shot(page, '390 light: Today');

    const noise = (m) => /first-read|status of 403/.test(m);
    ok('no console errors', watch.errors.filter((m) => !noise(m)).length === 0 && watch.failed.filter((m) => !noise(m)).length === 0, [...watch.errors, ...watch.failed].join('\n'));
    await browser.close();
  } catch (e) { ok('ran to the end', false, e?.stack ?? e); }
  finally { srv?.kill(); try { rmSync(SCRATCH, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch { /* the server may still be writing */ } }
  console.log(`\nscreenshots: ${OUT}`);
  { const s = summary(); console.log(`\n${s}`); process.exit(/ 0 failed$/.test(s) ? 0 : 1); };
}
main();
