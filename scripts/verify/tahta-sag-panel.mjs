#!/usr/bin/env node
/**
 * A board open on the Whiteboard page AND in the Super's right panel is editable in both (task
 * tahta-sag-panel, owner 28 Nov: the panel showed a red "open on the Whiteboard page" box):
 *  - the page opens the board first and stays mounted; the panel then shows the SAME board as a
 *    live editor (toolbar, no red box, no board composer of its own);
 *  - a shape drawn in the panel reaches the page's editor (still mounted, out of sight) and the disk;
 *  - a shape drawn on the page reaches the panel; the disk keeps both (nobody overwrote the other);
 *  - a click on a card in the panel drops its chip in the Super's composer.
 *
 *   dreamcontext builder heavy -- node scripts/verify/tahta-sag-panel.mjs [outDir]
 *
 * Real dashboard server from dist (scratch HOME), stand-in `claude` as the Super, 1800x1169 @2x.
 */
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, createWriteStream, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { applyTheme, cleanEnv, freePort, reporter, superStandin, toMainStage, until, watchPage, readNd } from './lib/super-scratch.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(tmpdir(), `dreamcontext-verify-tahta-panel-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const VAULT = 'lumen';
const PROJ = join(SCRATCH, VAULT);
const CLI = join(REPO, 'dist', 'index.js');
const OUT = resolve(process.argv[2] || join(REPO, 'tmp', 'develop', 'tahta-sag-panel'));
const REPORTS = join(SCRATCH, 'reports.ndjson');
const env = () => cleanEnv(HOME);
const { ok, summary } = reporter();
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

const SPEC = JSON.stringify({ elements: [{ type: 'row', gap: 60, items: ['Ödeme', 'Takvim', 'Veli mesajı'].map((text, i) => ({ type: 'card', text, color: ['blue', 'green', 'purple'][i], w: 200, h: 100 })) }] });
const MAIN = `
  let seen = ''; try { seen = readFileSync(${JSON.stringify(REPORTS)}, 'utf-8'); } catch {}
  const t = text.trim();
  if (/^MAKE/.test(t) && !seen.includes('"kind":"made"')) {
    const c = cli('whiteboard', 'create', 'Roadmap tahtası', '--json');
    let slug = 'roadmap-tahtasi'; try { slug = JSON.parse(c.out).slug || slug; } catch {}
    cli('whiteboard', 'draw', slug, '--spec', ${JSON.stringify(join(PROJ, 'spec.json'))}, '--at', '0,0');
    report({ kind: 'made', slug });
    return 'Tahta hazır.';
  }
  if (/^SHOW/.test(t) && !seen.includes('"kind":"shown"')) {
    const slug = (seen.match(/"kind":"made","slug":"([^"]+)"/) || [])[1] || 'roadmap-tahtasi';
    const o = cli('super', 'open', 'whiteboard', slug);
    const id = o.json?.container?.id ?? '';
    cli('super', 'present', id);
    report({ kind: 'shown', slug, id });
    return 'Tahtayı sağ panelde açtım.';
  }
  return 'Tamam.';
`;

function setup() {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(PROJ, '_dream_context', 'state'), OUT]) mkdirSync(d, { recursive: true });
  writeFileSync(join(PROJ, 'spec.json'), SPEC);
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

async function say(page, text) {
  // Visible only: the Whiteboard page stays mounted out of sight with its own board composer.
  const composer = page.locator('textarea:not(.bsf-wrap textarea)').filter({ visible: true }).last();
  await composer.fill(text);
  await page.keyboard.press('Enter');
}

const PANEL = '[data-testid="super-panel-board-editor"]';
const PAGE = '.wbp-shell-main';
/** The live Excalidraw scene under `root` (read through React's fiber), with its screen mapping. */
const sceneOf = (page, root) => page.evaluate((sel) => {
  const el = document.querySelector(`${sel} .excalidraw`);
  const key = el && Object.keys(el).find((k) => k.startsWith('__reactFiber$'));
  for (let f = key ? el[key] : null; f; f = f.return) {
    const a = f.stateNode;
    if (a?.scene && a.state?.zoom) {
      const r = el.getBoundingClientRect();
      return {
        // Excalidraw's own offsets, the ones its pointer math uses (the root box is not the canvas's).
        left: a.state.offsetLeft ?? r.left, top: a.state.offsetTop ?? r.top, width: r.width, height: r.height, zoom: a.state.zoom.value, scrollX: a.state.scrollX, scrollY: a.state.scrollY,
        elements: a.scene.getNonDeletedElements().map((e) => ({ id: e.id, type: e.type, x: e.x, y: e.y, w: e.width, h: e.height, text: e.text ?? null })),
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

/** The element types on disk, read through the CLI (the file may be compressed). */
function diskTypes(slug) {
  const r = spawnSync(process.execPath, [CLI, 'whiteboard', 'show', slug, '--json'], { cwd: PROJ, env: env(), encoding: 'utf-8' });
  return [...(r.stdout ?? '').matchAll(/"type":\s*"([a-z]+)"/g)].map((m) => m[1]);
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
    const context = await browser.newContext({ viewport: { width: 1800, height: 1169 }, deviceScaleFactor: 2 });
    await markAnnouncementsSeen(context, base);
    await context.addInitScript(SHELL);
    const page = await context.newPage();
    const watch = watchPage(page, 'tahta-sag-panel');
    await page.goto(`${base}/?vault=${VAULT}`, { waitUntil: 'domcontentloaded' });
    await applyTheme(page, 'dark');
    await page.waitForTimeout(2500);
    for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(100); }
    ok('main Super opens', await toMainStage(page));
    await say(page, 'MAKE');
    ok('the board was made', await until(page, async () => readNd(REPORTS).some((r) => r.kind === 'made'), 60000));
    const slug = readNd(REPORTS).find((r) => r.kind === 'made')?.slug;

    // 1. The Whiteboard page opens the board first (the owner's case: the page held it).
    await page.getByTestId('ns-tab-whiteboards').first().click();
    const pageLoaded = async () => has(await sceneOf(page, PAGE), 'rectangle') >= 3;
    if (!(await until(page, pageLoaded, 4000))) {
      await page.locator('.wbx .wbx-row-open', { hasText: 'Roadmap' }).first().click().catch(() => {});
    }
    ok('the page opened the board', await until(page, pageLoaded, 20000));

    // 2. Back to the Chat; the Super shows the same board in its right panel.
    await page.getByTestId('ns-tab-chat').first().click();
    await toMainStage(page);
    await say(page, 'SHOW');
    const shown = await until(page, async () => readNd(REPORTS).some((r) => r.kind === 'shown'), 60000);
    if (!shown) {
      await page.screenshot({ path: join(OUT, 'debug-show.png') });
      console.log(await page.evaluate(() => [...document.querySelectorAll('textarea, [contenteditable="true"]')].map((el) => { const r = el.getBoundingClientRect(); return `${el.tagName}.${el.className} ${Math.round(r.x)},${Math.round(r.y)} ${Math.round(r.width)}x${Math.round(r.height)} ph=${el.getAttribute('placeholder') ?? el.getAttribute('data-placeholder')} val=${(el.value ?? el.textContent ?? '').slice(0, 20)}`; }).join('\n')));
    }
    ok('the board was shown in the panel', shown);
    const panelLoaded = async () => has(await sceneOf(page, PANEL), 'rectangle') >= 3;
    ok('the panel mounts the live editor', await until(page, panelLoaded, 30000));
    await page.waitForTimeout(1500);
    ok('no red "open on the Whiteboard page" box', (await page.locator('[data-testid="wb-editor-held"]').count()) === 0);
    ok('the panel has the drawing toolbar', (await page.locator(`${PANEL} [data-testid="toolbar-rectangle"]`).count()) === 1);
    ok('the panel draws no board composer', (await page.locator(`${PANEL} [data-testid="board-composer"]`).count()) === 0);
    ok('the page editor is still mounted out of sight', (await sceneOf(page, PAGE)) !== null);

    // 3. Draw in the panel: the hidden page's editor and the disk follow.
    await drawShape(page, PANEL, 'ellipse', 60);
    ok('the panel drew an ellipse', has(await sceneOf(page, PANEL), 'ellipse') === 1);
    ok('the page editor (out of sight) shows it', await until(page, async () => has(await sceneOf(page, PAGE), 'ellipse') === 1, 8000));
    ok('the disk has it', await until(page, async () => diskTypes(slug).includes('ellipse'), 8000));

    // 4. A click on a card in the panel: its chip goes to the Super's composer.
    const ps = await sceneOf(page, PANEL);
    // The card's own box, read from the scene: its rectangle holds the word, a click mid-card hits it.
    const word = ps.elements.find((e) => e.type === 'text' && e.text === 'Takvim');
    const card = ps.elements.filter((e) => e.type === 'rectangle')
      .find((e) => word.x >= e.x && word.x + word.w <= e.x + e.w && word.y >= e.y && word.y + word.h <= e.y + e.h) ?? word;
    const at = screenOf(ps, card.x + card.w / 2, card.y + card.h / 2);
    await page.locator(`${PANEL} label:has([data-testid="toolbar-selection"])`).first().click().catch(() => {});
    await page.mouse.click(at.x, at.y);
    const chip = page.locator('mark[data-ref-id]:not(.bsf-wrap mark)').filter({ hasText: 'Takvim' });
    ok('the pick drops its chip in the Super composer', await until(page, async () => (await chip.count()) >= 1, 6000), await chip.allInnerTexts().catch(() => []));
    await shot(page, 'panel: board editable, drawn on, a card picked');
    // result-4: the chip in the Super composer; a click on empty canvas (never Escape, which
    // closes the panel's board tab) folds Excalidraw's style panel away.
    const blank = screenOf(ps, card.x + card.w / 2, card.y - 220);
    await page.mouse.click(blank.x, blank.y);
    await page.waitForTimeout(400);
    ok('the board tab is still shown in the panel', (await page.locator(PANEL).count()) === 1);
    await page.screenshot({ path: join(OUT, 'result-4.png') });
    console.log('  shot result-4.png the picked card\'s chip in the Super composer');

    // 5. The Whiteboard page shows the panel's ellipse; draw a diamond there.
    await page.getByTestId('ns-tab-whiteboards').first().click();
    await page.waitForTimeout(1200);
    ok('the page shows the panel\'s ellipse', has(await sceneOf(page, PAGE), 'ellipse') === 1);
    await drawShape(page, PAGE, 'diamond', 200);
    ok('the page drew a diamond', has(await sceneOf(page, PAGE), 'diamond') === 1);
    await shot(page, 'page: the panel\'s ellipse and its own diamond');

    // 6. Back in the Chat: the panel shows the page's diamond; the disk keeps both.
    await page.getByTestId('ns-tab-chat').first().click();
    ok('the panel shows the page\'s diamond', await until(page, async () => has(await sceneOf(page, PANEL), 'diamond') === 1, 8000));
    ok('the disk keeps both edits', await until(page, async () => { const t = diskTypes(slug); return t.includes('ellipse') && t.includes('diamond'); }, 8000), JSON.stringify(diskTypes(slug)));
    ok('the panel still has the ellipse', has(await sceneOf(page, PANEL), 'ellipse') === 1);
    await page.waitForTimeout(800);
    await shot(page, 'panel: the page\'s diamond arrived');

    const noise = (m) => /first-read|status of 403/.test(m);
    ok('no console errors', watch.errors.filter((m) => !noise(m)).length === 0 && watch.failed.filter((m) => !noise(m)).length === 0, [...watch.errors, ...watch.failed].join('\n'));
    await browser.close();
  } catch (e) { ok('ran to the end', false, e?.stack ?? e); }
  finally { srv?.kill(); try { rmSync(SCRATCH, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch { /* the server may still be writing */ } }
  console.log(`\nscreenshots: ${OUT}`);
  { const s = summary(); console.log(`\n${s}`); process.exit(/ 0 failed$/.test(s) ? 0 : 1); };
}
main();
