#!/usr/bin/env node
/**
 * A whiteboard taken to its own window is the real, usable board (owner 29 Nov: "whiteboard'u
 * ayrı pencere olarak açtığında aynı whiteboard ekranındaki gibi aç da kullanabilelim"):
 *  - the window (`?present=`) mounts the Whiteboard page's editor, edge to edge: Excalidraw's
 *    toolbar, the board's composer, the board's shapes; no read-only preview, no "Loading scene";
 *  - a shape drawn in the window reaches the disk and the board open on the main window's
 *    Whiteboard page; a shape drawn there reaches the window (one file, nobody overwrites);
 *  - the composer's "Ask Super" reaches the main window's Super (superWindowRelay.ts).
 *  - another card type in its own window (a markdown file) still shows its reader.
 *
 *   dreamcontext builder heavy -- node scripts/verify/tahta-pencere.mjs [outDir] [--before]
 *
 * `--before`: only the window's screenshot (before-1.png), no assertions.
 * Real dashboard server from dist (scratch HOME), stand-in `claude` as the Super, 1800x1169 @2x.
 */
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, createWriteStream, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { applyTheme, cleanEnv, desktopShell, freePort, readNd, reporter, superStandin, toMainStage, until, watchPage } from './lib/super-scratch.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(tmpdir(), `dreamcontext-verify-tahta-pencere-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const VAULT = 'lumen';
const PROJ = join(SCRATCH, VAULT);
const CLI = join(REPO, 'dist', 'index.js');
const args = process.argv.slice(2);
const BEFORE = args.includes('--before');
const OUT = resolve(args.find((a) => !a.startsWith('--')) || join(REPO, 'tmp', 'develop', 'tahta-pencere'));
const REPORTS = join(SCRATCH, 'reports.ndjson');
const env = () => cleanEnv(HOME);
const { ok, summary } = reporter();
const KEY = 'verifyOwnerKey_0123456789abcdefghijklmnopqrstuv';
const SLUG = 'ilk-kullanici-deneyimi';
const SPEC = JSON.stringify({ elements: [{ type: 'row', gap: 60, items: ['Karşılama', 'İlk ders', 'Ödeme'].map((text, i) => ({ type: 'card', text, color: ['blue', 'green', 'purple'][i], w: 220, h: 110 })) }] });

function cli(...a) {
  const r = spawnSync(process.execPath, [CLI, ...a], { cwd: PROJ, env: env(), encoding: 'utf-8' });
  if (r.status !== 0) throw new Error(`${a.join(' ')} failed: ${r.stderr || r.stdout}`);
  return r.stdout;
}

function setup() {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(PROJ, '_dream_context', 'state'), join(PROJ, 'docs'), OUT]) mkdirSync(d, { recursive: true });
  writeFileSync(join(PROJ, 'spec.json'), SPEC);
  writeFileSync(join(PROJ, 'docs', 'not.md'), '# Bir not\n\nBu bir markdown dosyası.\n');
  writeFileSync(join(HOME, '.dreamcontext', 'agent-ui.json'), `${JSON.stringify({
    enabled: true, restoreTabs: true, defaultAgent: 'claude', autoTitle: false, hotkey: 'Ctrl+A', renderer: 'dom',
    chatView: true, screenMigrated: true, chatPermissionMode: 'auto', chatDefaultModel: '', chatDefaultEffort: '', lightMode: 'off', superAgent: true,
  }, null, 2)}\n`);
  spawnSync('git', ['-C', PROJ, 'init', '-q'], { encoding: 'utf-8' });
  mkdirSync(join(HOME, '.local', 'bin'), { recursive: true });
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, superStandin({ reports: REPORTS, cli: CLI, main: "return 'Tamam.';" }));
  chmodSync(bin, 0o755);
  const r = spawnSync(process.execPath, [CLI, 'vaults', 'add', VAULT, PROJ], { env: env(), encoding: 'utf-8' });
  if (r.status !== 0) throw new Error(`vaults add failed: ${r.stderr || r.stdout}`);
  cli('whiteboard', 'create', 'İlk kullanıcı deneyimi', '--json');
  cli('whiteboard', 'draw', SLUG, '--spec', join(PROJ, 'spec.json'), '--at', '0,0');
}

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

/** The live Excalidraw scene under `root` (read through React's fiber), with its screen mapping. */
const sceneOf = (page, root) => page.evaluate((sel) => {
  const el = document.querySelector(`${sel} .excalidraw`);
  const key = el && Object.keys(el).find((k) => k.startsWith('__reactFiber$'));
  for (let f = key ? el[key] : null; f; f = f.return) {
    const a = f.stateNode;
    if (a?.scene && a.state?.zoom) {
      const r = el.getBoundingClientRect();
      return {
        left: a.state.offsetLeft ?? r.left, top: a.state.offsetTop ?? r.top, width: r.width, height: r.height, zoom: a.state.zoom.value, scrollX: a.state.scrollX, scrollY: a.state.scrollY,
        elements: a.scene.getNonDeletedElements().map((e) => ({ id: e.id, type: e.type, x: e.x, y: e.y, w: e.width, h: e.height })),
      };
    }
  }
  return null;
}, root);
const screenOf = (s, x, y) => ({ x: s.left + (x + s.scrollX) * s.zoom, y: s.top + (y + s.scrollY) * s.zoom });
const has = (s, type) => (s?.elements ?? []).filter((e) => e.type === type).length;

async function drawShape(page, root, tool, dy) {
  const s = await sceneOf(page, root);
  const cards = s.elements.filter((e) => e.type === 'rectangle');
  const minX = Math.min(...cards.map((e) => e.x));
  const maxY = Math.max(...cards.map((e) => e.y + e.h));
  const a = screenOf(s, minX + 20, maxY + dy);
  const b = screenOf(s, minX + 220, maxY + dy + 90);
  await page.locator(`${root} label:has([data-testid="toolbar-${tool}"])`).first().click();
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 8 });
  await page.mouse.up();
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
}

function diskTypes() {
  const r = spawnSync(process.execPath, [CLI, 'whiteboard', 'show', SLUG, '--json'], { cwd: PROJ, env: env(), encoding: 'utf-8' });
  return [...(r.stdout ?? '').matchAll(/"type":\s*"([a-z]+)"/g)].map((m) => m[1]);
}

const presentUrl = (base, slides) => `${base}/?present=${encodeURIComponent(JSON.stringify({ name: 'İlk kullanıcı deneyimi', slides, pair: false, at: 0 }))}&vault=${VAULT}`;
const BOARD_SLIDE = { id: 'c1', title: 'İlk kullanıcı deneyimi', label: 'İlk kullanıcı deneyimi', path: `_dream_context/whiteboards/${SLUG}/${SLUG}.excalidraw.md` };

async function main() {
  let srv = null;
  let browser = null;
  try {
    setup();
    const port = await freePort();
    srv = await startServer(port);
    const base = `http://127.0.0.1:${port}`;
    const pw = await import('playwright');
    browser = await pw.chromium.launch();
    const context = await browser.newContext({ viewport: { width: 1800, height: 1169 }, deviceScaleFactor: 2 });
    await markAnnouncementsSeen(context, base);
    await context.addInitScript(desktopShell(KEY));
    const WIN = '[data-testid="present-window"]';

    if (BEFORE) {
      const win = await context.newPage();
      await win.goto(presentUrl(base, [BOARD_SLIDE]), { waitUntil: 'domcontentloaded' });
      await applyTheme(win, 'light');
      await win.waitForTimeout(8000);
      await win.screenshot({ path: join(OUT, 'before-1.png') });
      console.log(`  shot before-1.png (${await win.locator('body').innerText().then((t) => t.slice(0, 120).replace(/\n/g, ' | '))})`);
      return;
    }

    // The main window: the Super on, then the Whiteboard page holding the same board.
    const main = await context.newPage();
    const watchMain = watchPage(main, 'main');
    await main.goto(`${base}/?vault=${VAULT}`, { waitUntil: 'domcontentloaded' });
    await applyTheme(main, 'light');
    await main.waitForTimeout(2500);
    for (let i = 0; i < 3; i++) { await main.keyboard.press('Escape'); await main.waitForTimeout(100); }
    ok('main Super opens', await toMainStage(main));
    const superUp = await until(main, async () => readNd(REPORTS).some((r) => r.kind === 'spawn' && r.role === 'super'), 30000);
    if (!superUp) {
      await main.locator('textarea:visible').last().fill('merhaba');
      await main.keyboard.press('Enter');
    }
    ok('the stand-in Super is running', await until(main, async () => readNd(REPORTS).some((r) => r.kind === 'super-turn' || (r.kind === 'spawn' && r.role === 'super')), 60000));
    await main.getByTestId('ns-tab-whiteboards').first().click();
    const PAGE = '.wbp-shell-main';
    const pageLoaded = async () => has(await sceneOf(main, PAGE), 'rectangle') >= 3;
    if (!(await until(main, pageLoaded, 5000))) await main.locator('.wbx .wbx-row-open', { hasText: 'İlk kullanıcı' }).first().click().catch(() => {});
    ok('the Whiteboard page opened the board', await until(main, pageLoaded, 20000));

    // 1. The board's own window: the page's editor, full window.
    const win = await context.newPage();
    const watchWin = watchPage(win, 'window');
    await win.goto(presentUrl(base, [BOARD_SLIDE]), { waitUntil: 'domcontentloaded' });
    await applyTheme(win, 'light');
    const winLoaded = async () => has(await sceneOf(win, WIN), 'rectangle') >= 3;
    ok('the window mounts the live editor with the board', await until(win, winLoaded, 30000));
    await win.waitForTimeout(1500);
    ok('no read-only preview, no "Loading scene"', (await win.locator('.chat-board').count()) === 0 && !(await win.locator('body').innerText()).includes('Loading scene'));
    ok('the drawing toolbar is there', (await win.locator(`${WIN} [data-testid="toolbar-rectangle"]`).count()) === 1);
    ok('the board composer is there', (await win.locator(`${WIN} [data-testid="board-composer"]`).count()) === 1);
    const box = await win.locator(`${WIN} .wbp-canvas`).boundingBox();
    ok('the editor fills the window edge to edge', !!box && box.x <= 1 && box.width >= 1798 && box.y + box.height >= 1168, JSON.stringify(box));
    await win.mouse.move(5, 5);
    await win.waitForTimeout(400);
    await win.screenshot({ path: join(OUT, 'result-1.png') });
    console.log('  shot result-1.png the board in its own window');

    // 2. Draw in the window: the disk and the main window's page follow.
    await drawShape(win, WIN, 'ellipse', 60);
    ok('the window drew an ellipse', has(await sceneOf(win, WIN), 'ellipse') === 1);
    ok('the ellipse reached the disk', await until(win, async () => diskTypes().includes('ellipse'), 15000));
    ok('the main window\'s page shows it', await until(main, async () => has(await sceneOf(main, PAGE), 'ellipse') === 1, 20000));
    await drawShape(main, PAGE, 'diamond', 220);
    ok('the page drew a diamond', has(await sceneOf(main, PAGE), 'diamond') === 1);
    ok('the window shows the diamond, its ellipse kept', await until(win, async () => { const s = await sceneOf(win, WIN); return has(s, 'diamond') === 1 && has(s, 'ellipse') === 1; }, 20000));
    ok('the disk keeps both', await until(win, async () => { const t = diskTypes(); return t.includes('ellipse') && t.includes('diamond'); }, 15000));

    // 3. The composer's "Ask Super" reaches the main window's Super.
    const field = win.locator('[data-testid="board-composer"]');
    await field.locator('[data-testid="board-mode-trigger"]').click();
    await win.waitForTimeout(300);
    const superItem = win.locator('[data-testid="board-mode-super"]');
    ok('"Ask Super" is offered in the window', await until(win, async () => (await superItem.getAttribute('aria-disabled')) !== 'true' && !(await superItem.isDisabled()), 15000));
    await win.screenshot({ path: join(OUT, 'result-2.png') });
    console.log('  shot result-2.png the composer\'s modes in the window');
    await superItem.click();
    await field.locator('textarea').first().fill('RELAY tahtaya bir başlık ekle');
    await win.keyboard.press('Enter');
    ok('the words reached the main window\'s Super', await until(win, async () => readNd(REPORTS).some((r) => r.kind === 'super-turn' && String(r.text).includes('RELAY tahtaya')), 30000));

    // 4. Another card type in its own window still shows its reader.
    const md = await context.newPage();
    await md.goto(presentUrl(base, [{ id: 'm1', title: 'Bir not', label: 'Bir not', path: 'docs/not.md' }]), { waitUntil: 'domcontentloaded' });
    ok('a markdown card still shows its reader', await until(md, async () => (await md.locator(WIN).innerText()).includes('Bu bir markdown dosyası'), 15000));
    await md.close();

    const problems = [...watchWin.errors, ...watchWin.failed, ...watchMain.errors, ...watchMain.failed];
    ok('no console errors or failed requests', problems.length === 0, problems.join('\n'));
  } finally {
    await browser?.close().catch(() => {});
    srv?.kill();
  }
  if (!BEFORE) { const line = summary(); console.log(line); if (!/ 0 failed/.test(line)) process.exitCode = 1; }
}

main().catch((e) => { console.error(e); process.exit(1); });
