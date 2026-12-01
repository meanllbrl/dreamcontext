#!/usr/bin/env node
/**
 * The whiteboard Jakob redesign (Tur 1 + Tur 2 + Tur 3), in real Chromium on the dev server.
 * A fictional pocket-ledger project: the "Launch plan" flow board in Product, nested folders,
 * a widget tour, empty folders, and three more projects.
 *
 *   L   layout at 1440 / 1180 / 820 / 390, light + dark: one top strip (name left, Sync + Share
 *       right), nothing overlapping, the composer on the canvas, the console clean.
 *   C   composer: selecting elements drops one chip each, coloured by order, the canvas frame and
 *       number badge wear the same colour; a second element clicked keeps the first chip (owner
 *       video 26 Nov), only the owner's own delete in the words takes a chip off.
 *   E   explorer: right-click menus (board, folder, empty area), Move to, deep folders, drag.
 *   M   comments: the comment tool, a pin, the thread, resolve, the panel.
 *   W   components: the Add palette (grid + search), the board link card.
 *   G   All boards: the picture grid, its sections, pictures drawn, a card opens its board.
 *
 *   WBJ_OUT=<dir> WBJ_ONLY=L,C dreamcontext builder heavy -- node scripts/verify/wb-jakob-r2.mjs
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { chromium } from 'playwright';
import { openApp } from './lib/app.mjs';
import { markAnnouncementsSeen, setTheme } from './lib/measure.mjs';

const REPO = join(dirname(new URL(import.meta.url).pathname), '..', '..');
const OUT = process.env.WBJ_OUT ?? null;
const ONLY = new Set((process.env.WBJ_ONLY ?? 'L,C,E,G,M,W').split(',').map((s) => s.trim()).filter(Boolean));
const BIG = 'pocket-ledger';

const app = await openApp({ suite: 'wb-jakob-r2' });
const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(?:CLAUDE|DREAMCONTEXT_)/.test(k))), HOME: app.home, PATH: `${join(app.home, '.local', 'bin')}:${process.env.PATH}` };
const CLI = join(REPO, 'src', 'cli', 'index.ts');
const dc = (args, cwd) => {
  const r = spawnSync('npx', ['--yes', 'tsx', CLI, ...args], { cwd, env, encoding: 'utf-8' });
  if (r.status !== 0) app.findings.push(`seed: dreamcontext ${args.slice(0, 3).join(' ')}: ${(r.stderr || r.stdout).slice(-240)}`);
  return r.stdout;
};

// ── seed ──
const projDir = (name) => join(dirname(app.proj), name);
for (const name of [BIG, 'northwind', 'orbit', 'lumen']) {
  const dir = projDir(name);
  mkdirSync(join(dir, '_dream_context', 'state'), { recursive: true });
  spawnSync('git', ['init', '-q'], { cwd: dir });
  dc(['vaults', 'add', name, dir], dir);
}
const P = projDir(BIG);
const mk = (name, folder) => dc(['whiteboard', 'create', name, ...(folder ? ['--folder', folder] : [])], P);
mk('Launch plan', 'Product'); mk('Onboarding screens', 'Product'); mk('Checkout test', 'Product');
mk('Annual vs monthly', 'Product/Experiments'); mk('Widget tour', 'Product');
mk('Competitor map', 'Research'); mk('Customer interviews', 'Research');
mk('Retro', 'Team'); mk('Weekly check-in', 'Team');
mk('Brainstorm'); mk('Q1 prices', 'Product/Experiments/Pricing/Q1');
for (const n of ['Mimari', 'API', 'Riskler', 'Yol haritası']) dc(['whiteboard', 'create', n], projDir('northwind'));
for (const n of ['Fikirler', 'Akış']) dc(['whiteboard', 'create', n], projDir('orbit'));
const spec = join(dirname(app.proj), 'launch.json');
writeFileSync(spec, JSON.stringify({ elements: [{ type: 'stack', gap: 28, items: [
  { type: 'sectionTitle', text: 'Beta launch: the path of one invite', fontSize: 32 },
  { type: 'flow', steps: [{ text: 'Waitlist', color: 'gray' }, { text: 'Invite email', label: 'Tuesday', color: 'blue' }, { text: 'First receipt', label: 'scan', color: 'purple' }, { text: 'Paid plan', label: 'day 7', color: 'green' }] },
  { type: 'row', gap: 24, items: [
    { type: 'panel', title: 'Risks', color: 'yellow', items: [{ type: 'bullets', width: 300, items: ['Scanner misses faded receipts', 'Invite lands in spam'] }] },
    { type: 'panel', title: 'Wins so far', color: 'green', items: [{ type: 'bullets', width: 300, items: ['200 people on the list', 'Pricing page ready'] }] }] }] }] }));
dc(['whiteboard', 'draw', 'launch-plan', '--spec', spec], P);
const add = (...a) => dc(['whiteboard', 'add', 'widget-tour', ...a], P);
add('todo', '--title', 'Before launch', '--item', 'Write invite email', '--item', 'Test on iPhone');
add('note', '--text', '## Pricing idea\n\nTry **$4.99** with a 7-day trial.');

if (OUT) mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch();
const keep = (file, name) => { app.taken.push(file); if (OUT) copyFileSync(file, join(OUT, name)); };
const check = (name, cond, detail = '') => { console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${!cond && detail ? ` — ${detail}` : ''}`); if (!cond) app.findings.push(`${name}${detail ? `: ${detail}` : ''}`); };
const shot = async (page, name) => { const file = join(app.shots, name); await page.screenshot({ path: file }); keep(file, name); };

async function open(width, height, theme) {
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: theme });
  await setTheme(context, theme);
  await markAnnouncementsSeen(context, app.base);
  const page = await context.newPage();
  const where = `${width}x${height} ${theme}`;
  page.on('console', (m) => {
    if (m.type() !== 'error' || /\/@vite\/|favicon|^Failed to load resource|WebSocket|\/ws\b/.test(m.text())) return;
    app.findings.push(`${where} console: ${m.text().slice(0, 200)}`);
  });
  page.on('pageerror', (e) => app.findings.push(`${where} crash: ${String(e.message).slice(0, 200)}`));
  page.on('response', (r) => {
    if (r.status() < 400) return;
    const u = r.url().replace(app.base, '');
    // W puts an insight card whose insight is gone on purpose: its 404 is the case under test.
    if (r.status() === 404 && u === '/api/lab/ghost-metric') return;
    if (!(r.status() === 403 && /^\/api\/super\/first-read/.test(u))) app.findings.push(`${where} HTTP ${r.status()} ${r.request().method()} ${u}`);
  });
  await page.goto(`${app.base}/?vault=${BIG}#whiteboard=launch-plan`, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('ns-titlebar').waitFor({ timeout: 60_000 });
  await page.getByTestId('ns-tab-whiteboards').click().catch(() => {});
  await page.waitForSelector('.excalidraw', { timeout: 30_000 }).catch(() => app.findings.push(`${where}: the canvas never drew`));
  await page.waitForTimeout(1500);
  // The Launch plan board, from the list when the page opened another.
  const row = page.locator('.wbx-row', { hasText: 'Launch plan' }).first();
  if (await row.count()) { await row.click().catch(() => {}); await page.waitForTimeout(1500); }
  return { context, page };
}

/** Boxes of the parts that must never overlap, in the page's own coordinates. */
const parts = (page) => page.evaluate(() => {
  const box = (sel) => { const el = document.querySelector(sel); if (!el) return null; const r = el.getBoundingClientRect(); return r.width && r.height ? { x: r.x, y: r.y, w: r.width, h: r.height } : null; };
  return {
    name: box('[data-testid="wb-top-name"]'),
    tools: box('.excalidraw .App-toolbar'),
    right: box('[data-testid="wb-top-right"]'),
    composer: box('[data-testid="board-composer"]'),
    zoom: box('[data-testid="wb-zoom-capsule"]'),
    canvas: box('.wbp-canvas'),
  };
});
const overlap = (a, b) => !!a && !!b && a.x < b.x + b.w - 1 && b.x < a.x + a.w - 1 && a.y < b.y + b.h - 1 && b.y < a.y + a.h - 1;

try {
  if (ONLY.has('L')) {
    for (const [w, h] of [[1440, 900], [1180, 820], [820, 1000], [390, 844]]) {
      for (const theme of ['light', 'dark']) {
        const { context, page } = await open(w, h, theme);
        const p = await parts(page);
        const names = Object.keys(p).filter((k) => k !== 'canvas');
        const hits = [];
        for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) if (overlap(p[names[i]], p[names[j]])) hits.push(`${names[i]}×${names[j]}`);
        check(`L ${w} ${theme}: nothing overlaps`, hits.length === 0, `${hits.join(', ')} ${JSON.stringify(p)}`);
        check(`L ${w} ${theme}: the composer is on the canvas`, !!p.composer);
        // The first open fits: every element of the flow inside the canvas, at most 100%.
        const fitted = await page.evaluate(() => {
          const api = window.__dcBoardApi;
          if (!api) return { ok: false, why: 'no board api' };
          const st = api.getAppState();
          const z = st.zoom.value;
          const c = document.querySelector('.wbp-canvas .excalidraw')?.getBoundingClientRect();
          if (!c) return { ok: false, why: 'no canvas' };
          const out = api.getSceneElements().filter((e) => !e.isDeleted).filter((e) => {
            const x = (e.x + st.scrollX) * z + st.offsetLeft;
            const y = (e.y + st.scrollY) * z + st.offsetTop;
            return x < c.left - 1 || y < c.top - 1 || x + e.width * z > c.right + 1 || y + e.height * z > c.bottom + 1;
          }).map((e) => e.type);
          return { ok: out.length === 0 && z <= 1, zoom: z, out: out.length, size: [st.width, st.height], box: [Math.round(c.width), Math.round(c.height)] };
        });
        // Only the first open: later opens come back where the board was left (5 Eki decision).
        if (w === 1440 && theme === 'light') check(`L ${w} ${theme}: the first open fits the board`, fitted.ok, JSON.stringify(fitted));
        await shot(page, `result-L-${w}-${theme === 'light' ? 'acik' : 'koyu'}.png`);
        await context.close();
      }
    }
  }
  if (ONLY.has('C')) {
    for (const theme of ['light', 'dark']) {
      const t = theme === 'light' ? 'acik' : 'koyu';
      const { context, page } = await open(1440, 900, theme);
      const ids = await page.evaluate(() => {
        const api = window.__dcBoardApi;
        if (!api) return null;
        const els = api.getSceneElements();
        // A flow step's words: its bound text, else a text element lying inside the shape.
        const inside = (t, s) => t.x >= s.x && t.y >= s.y && t.x + t.width <= s.x + s.width + 1 && t.y + t.height <= s.y + s.height + 1;
        const of = (txt) => {
          const t = els.find((e) => e.type === 'text' && (e.originalText ?? e.text).trim() === txt);
          if (!t) return null;
          if (t.containerId) return t.containerId;
          return els.find((e) => (e.type === 'rectangle' || e.type === 'ellipse' || e.type === 'diamond') && inside(t, e))?.id ?? null;
        };
        const ids = ['Paid plan', 'First receipt', 'Invite email'].map(of);
        return ids.every(Boolean) ? ids : { ids, texts: els.filter((e) => e.type === 'text').map((e) => [e.text, e.containerId]).slice(0, 12) };
      });
      check(`C ${theme}: the board api is there`, Array.isArray(ids), JSON.stringify(ids));
      if (!Array.isArray(ids)) { await context.close(); continue; }
      // A pick is the owner's own gesture (owner 27 Nov): real clicks at each element's centre, the
      // first plain, the rest with shift; an empty list is Escape (the canvas drops its selection).
      const select = async (list) => {
        if (!list.length) { await page.locator('.wbp-canvas canvas').last().focus().catch(() => {}); await page.keyboard.press('Escape'); return; }
        for (const [k, id] of list.entries()) {
          const at = await page.evaluate((i) => {
            const api = window.__dcBoardApi;
            const e = api.getSceneElements().find((x) => x.id === i);
            const st = api.getAppState();
            return { x: st.offsetLeft + (e.x + e.width / 2 + st.scrollX) * st.zoom.value, y: st.offsetTop + (e.y + e.height / 2 + st.scrollY) * st.zoom.value };
          }, id);
          if (k > 0) await page.keyboard.down('Shift');
          await page.mouse.click(at.x, at.y);
          if (k > 0) await page.keyboard.up('Shift');
          await page.waitForTimeout(150);
        }
      };
      const read = () => page.evaluate(() => ({
        chips: [...document.querySelectorAll('[data-testid="board-composer"] .chat-cmp-hl-ref')].map((c) => c.textContent?.trim()),
        frames: [...document.querySelectorAll('[data-testid="board-chip-frame"]')].map((f) => Number(f.getAttribute('data-slot'))),
        focus: document.activeElement?.tagName ?? '',
      }));
      const draft = () => page.locator('[data-testid="board-composer"] textarea').first().inputValue();
      await select([ids[0]]); await page.waitForTimeout(600);
      let r = await read();
      check(`C ${theme}: one selection drops one chip`, r.chips.length === 1 && /Paid\splan/.test(r.chips[0] ?? ''), JSON.stringify(r));
      check(`C ${theme}: no chip frame on the canvas`, r.frames.length === 0, JSON.stringify(r));
      await shot(page, `result-C-1-${t}.png`);
      // The owner's video (26 Nov): a chip, words about it, then a click on a SECOND element
      // (the canvas selection is replaced, not extended). The first chip and its words stay.
      await page.locator('[data-testid="board-composer"] textarea').first().click();
      await page.keyboard.press('End');
      await page.keyboard.type('my note on the first one');
      await page.waitForTimeout(300);
      await select([ids[1]]); await page.waitForTimeout(600);
      r = await read();
      check(`C ${theme}: a second element clicked keeps the first chip (two chips)`, r.chips.length === 2 && /Paid\splan/.test(r.chips[0] ?? '') && /First\sreceipt/.test(r.chips[1] ?? ''), JSON.stringify(r));
      check(`C ${theme}: still no chip frame`, r.frames.length === 0, JSON.stringify(r));
      check(`C ${theme}: the words about the first stay`, /my note on the first one/.test(await draft()), await draft());
      await shot(page, `result-C-2-${t}.png`);
      await select([ids[1], ids[2]]); await page.waitForTimeout(600);
      r = await read();
      // The second chip has no words after it: the grown pick replaces it (owner 27 Nov).
      check(`C ${theme}: a third element added grows the uncommented chip, two chips`, r.chips.length === 2 && /Paid\splan/.test(r.chips[0] ?? '') && /2/.test(r.chips[1] ?? ''), JSON.stringify(r));
      check(`C ${theme}: no chip frame`, r.frames.length === 0, JSON.stringify(r));
      await shot(page, `result-C-3-${t}.png`);
      await select([]); await page.waitForTimeout(600);
      r = await read();
      check(`C ${theme}: a click on empty canvas takes no chip off`, r.chips.length === 2 && r.frames.length === 0, JSON.stringify(r));
      // Taking the chips off is the owner's: the words cleared, no chip, no frame.
      await page.locator('[data-testid="board-composer"] textarea').first().click();
      await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.press('Backspace');
      await page.waitForTimeout(600);
      r = await read();
      check(`C ${theme}: the words cleared, no chip, no frame`, r.chips.length === 0 && r.frames.length === 0, JSON.stringify(r));
      await context.close();
    }
  }
  if (ONLY.has('E')) {
    const t = 'acik';
    const { context, page } = await open(1440, 900, 'light');
    const ex = page.locator('[data-testid="board-explorer-scroll"]').first();
    const boardRow = (name) => ex.locator('.wbx-row:not(.wbx-row--group)', { has: page.locator('.wbx-name', { hasText: new RegExp(`^${name}$`) }) }).first();
    const folderRow = (name) => ex.locator('.wbx-row--group', { has: page.locator('.wbx-name', { hasText: new RegExp(`^${name}$`) }) }).first();
    /** The folder a row sits in: the label of the nearest `.wbx-group` (its header is first). */
    const folderOf = (name, kind = 'board') => page.evaluate(([n, k]) => {
      const rows = [...document.querySelectorAll('[data-testid="board-explorer-scroll"] .wbx-row')].filter((r) => (k === 'board') !== r.classList.contains('wbx-row--group'));
      const row = rows.find((r) => r.querySelector('.wbx-name')?.textContent?.trim() === n);
      if (!row) return '(missing)';
      const g = (k === 'board' ? row : row.closest('.wbx-group')?.parentElement)?.closest('.wbx-group');
      return g?.querySelector('.wbx-name')?.textContent?.trim() ?? '(top)';
    }, [name, kind]);
    const menuItems = () => page.evaluate(() => [...document.querySelectorAll('[data-testid="board-explorer-menu"] [role="menuitem"] .wbx-menu-text')].map((e) => e.textContent?.trim()));
    const menus = () => page.evaluate(() => document.querySelectorAll('[role="menu"]').length);
    await page.waitForTimeout(800);
    await shot(page, `result-E-tree-${t}.png`);
    const rows = await page.evaluate(() => [...document.querySelectorAll('[data-testid="board-explorer-scroll"] .wbx-row, [data-testid="board-explorer-scroll"] .wbx-label')].map((r) => `${Math.round(r.getBoundingClientRect().y)}:${r.textContent?.trim().slice(0, 24)}`));
    console.log(`E rows: ${rows.join(' | ')}`);
    check('E: the board with no folder shows', rows.some((r) => /Brainstorm/.test(r)), rows.join(' | '));
    const deep = await ex.locator('.wbx-group[data-depth="3"]').count();
    check('E: a fourth-level folder draws', deep > 0, `depth-3 groups ${deep}`);

    // Board right-click: its menu at the pointer.
    await boardRow('Checkout test').click({ button: 'right' });
    await page.waitForTimeout(300);
    let items = await menuItems();
    check('E: board right-click menu', items.some((i) => /Move to/.test(i)) && items.some((i) => /Rename/.test(i)) && items.some((i) => /Delete/.test(i)), JSON.stringify(items));
    check('E: one menu only', (await menus()) === 1, `menus ${await menus()}`);
    await shot(page, `result-E-board-menu-${t}.png`);
    await page.locator('[data-testid="board-explorer-menu"] [role="menuitem"]', { hasText: 'Move to' }).first().click();
    await page.waitForTimeout(300);
    items = await menuItems();
    check('E: Move to shows the whole tree', items.includes('Experiments') && items.includes('Q1') && items.some((i) => /No folder/.test(i)), JSON.stringify(items));
    await shot(page, `result-E-move-to-${t}.png`);
    await page.locator('[data-testid="board-explorer-menu"] [role="menuitem"]', { hasText: /^Research$/ }).first().click();
    await page.waitForTimeout(1200);
    check('E: Move to moves the board', (await folderOf('Checkout test')) === 'Research', await folderOf('Checkout test'));

    // Folder right-click.
    await folderRow('Team').click({ button: 'right' });
    await page.waitForTimeout(300);
    items = await menuItems();
    check('E: folder right-click menu', items.some((i) => /New board here/.test(i)) && items.some((i) => /New folder here/.test(i)) && items.some((i) => /Delete folder/.test(i)), JSON.stringify(items));
    await shot(page, `result-E-folder-menu-${t}.png`);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);

    // Blank-area right-click: New board / New folder, and never the project's own menu.
    await ex.locator('.wbx-label').last().click({ button: 'right' });
    await page.waitForTimeout(300);
    items = await menuItems();
    check('E: blank right-click menu', items.length === 2 && items.some((i) => /New board/.test(i)) && items.some((i) => /New folder/.test(i)), JSON.stringify(items));
    check('E: blank right-click opens one menu', (await menus()) === 1, `menus ${await menus()}`);
    await shot(page, `result-E-blank-menu-${t}.png`);
    await page.locator('[data-testid="board-explorer-menu"] [role="menuitem"]', { hasText: 'New folder' }).first().click();
    await page.waitForTimeout(300);
    const sel = await page.evaluate(() => { const a = document.activeElement; return a instanceof HTMLInputElement ? { v: a.value, s: a.selectionStart, e: a.selectionEnd } : null; });
    check('E: new folder in place, name selected', !!sel && sel.v === 'Untitled folder' && sel.s === 0 && sel.e === sel.v.length, JSON.stringify(sel));
    await shot(page, `result-E-new-folder-${t}.png`);
    await page.keyboard.type('Archive');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(1200);
    check('E: the new empty folder stays', (await folderRow('Archive').count()) === 1);

    // Drag a board onto a collapsed folder: the tip, the held folder opens, the board moves.
    await folderRow('Research').locator('.wbx-row-open').click();
    await page.waitForTimeout(300);
    const from = await boardRow('Brainstorm').boundingBox();
    const to = await folderRow('Research').boundingBox();
    await page.mouse.move(from.x + 40, from.y + from.height / 2);
    await page.mouse.down();
    for (let i = 1; i <= 12; i++) { await page.mouse.move(from.x + 40, from.y + from.height / 2 + ((to.y - from.y) * i) / 12); await page.waitForTimeout(30); }
    await page.mouse.move(to.x + 60, to.y + to.height / 2);
    await page.waitForTimeout(150);
    await page.mouse.move(to.x + 64, to.y + to.height / 2);
    const tip = await page.evaluate(() => document.querySelector('.wbx-drag-tip')?.textContent ?? '');
    check('E: the drag tip names the folder', /Research/.test(tip), tip);
    const tipBox = await page.locator('.wbx-drag-tip').boundingBox();
    check('E: the drag tip sits by the pointer', !!tipBox && Math.abs(tipBox.x - (to.x + 64 + 14)) < 30 && Math.abs(tipBox.y - (to.y + to.height / 2 + 18)) < 30, JSON.stringify(tipBox));
    await shot(page, `result-E-drag-${t}.png`);
    await page.waitForTimeout(900);
    await page.mouse.move(to.x + 66, to.y + to.height / 2);
    const opened = await folderRow('Research').locator('.wbx-row-open').getAttribute('aria-expanded');
    check('E: a held folder opens', opened === 'true', String(opened));
    await page.mouse.up();
    await page.waitForTimeout(1200);
    check('E: drag moves the board', (await folderOf('Brainstorm')) === 'Research', await folderOf('Brainstorm'));

    // Drag a folder into a folder.
    const f1 = await folderRow('Team').boundingBox();
    const f2 = await folderRow('Research').boundingBox();
    await page.mouse.move(f1.x + 40, f1.y + f1.height / 2);
    await page.mouse.down();
    for (let i = 1; i <= 12; i++) { await page.mouse.move(f1.x + 40, f1.y + f1.height / 2 + ((f2.y - f1.y) * i) / 12); await page.waitForTimeout(30); }
    await page.mouse.move(f2.x + 60, f2.y + f2.height / 2);
    await page.waitForTimeout(200);
    await page.mouse.move(f2.x + 62, f2.y + f2.height / 2);
    await shot(page, `result-E-drag-folder-${t}.png`);
    await page.mouse.up();
    await page.waitForTimeout(1500);
    check('E: a folder drops into a folder', (await folderOf('Team', 'folder')) === 'Research', await folderOf('Team', 'folder'));
    await shot(page, `result-E-after-${t}.png`);
    await context.close();

    // Dark tree.
    const d = await open(1440, 900, 'dark');
    await d.page.waitForTimeout(800);
    await d.page.locator('.wbx-row--group').first().click({ button: 'right' });
    await d.page.waitForTimeout(300);
    await shot(d.page, 'result-E-tree-koyu.png');
    await d.context.close();

    // Phone: a long press opens the sheet; no drag.
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    await setTheme(ctx, 'light');
    await markAnnouncementsSeen(ctx, app.base);
    const ph = await ctx.newPage();
    ph.on('pageerror', (e) => app.findings.push(`390 crash: ${String(e.message).slice(0, 200)}`));
    // The phone shell: a page by its URL (its tab bar keeps Whiteboard under More).
    await ph.goto(`${app.base}/?vault=${BIG}#whiteboard=launch-plan`, { waitUntil: 'domcontentloaded' });
    await ph.getByTestId('ns-rail-more').waitFor({ timeout: 60_000 });
    if (await ph.getByTestId('ns-rail-whiteboards').count()) await ph.getByTestId('ns-rail-whiteboards').click();
    else { await ph.getByTestId('ns-rail-more').click(); await ph.getByTestId('ns-more-whiteboards').click(); }
    await ph.waitForSelector('.excalidraw', { timeout: 30_000 }).catch(() => {});
    await ph.waitForTimeout(1200);
    if (await ph.locator('.wbp-explorer-toggle').count()) await ph.locator('.wbp-explorer-toggle').first().click().catch(() => {});
    else await ph.getByTestId('ns-drawer-toggle').click().catch(() => {});
    await ph.waitForTimeout(600);
    const prow = ph.locator('.wbx-row:not(.wbx-row--group)', { hasText: 'Launch plan' }).first();
    await shot(ph, 'result-E-390-list-acik.png');
    const phInfo = await ph.evaluate(() => ({ rows: document.querySelectorAll('.wbx-row').length, toggles: [...document.querySelectorAll('button')].filter((b) => /board|list|sidebar|drawer/i.test(`${b.className} ${b.getAttribute('aria-label') ?? ''} ${b.dataset.testid ?? ''}`)).map((b) => `${b.className}|${b.getAttribute('aria-label')}|${b.dataset.testid ?? ''}`).slice(0, 12) }));
    check('E 390: the list opens', (await prow.count()) === 1, JSON.stringify(phInfo));
    if (await prow.count()) {
      const b = await prow.boundingBox();
      const at = { clientX: b.x + 40, clientY: b.y + b.height / 2, pointerType: 'touch', isPrimary: true, bubbles: true };
      await prow.dispatchEvent('pointerdown', at);
      await ph.waitForTimeout(800);
      await prow.dispatchEvent('pointerup', at);
      await ph.waitForTimeout(300);
      const sheet = await ph.locator('[data-testid="board-explorer-menu"][data-sheet]').count();
      check('E 390: a long press opens the sheet', sheet === 1, `sheets ${sheet}`);
      check('E 390: no drag on the phone', (await prow.getAttribute('draggable')) !== 'true');
      await shot(ph, 'result-E-390-sheet-acik.png');
      const del = await ph.locator('[data-testid="board-explorer-menu"] [role="menuitem"]', { hasText: 'Delete' }).first();
      const box = await del.boundingBox();
      const onTopOf = box ? await ph.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('[role="menuitem"]')?.textContent?.trim() ?? document.elementFromPoint(x, y)?.className ?? '', [box.x + box.width / 2, box.y + box.height / 2]) : '';
      check('E 390: the sheet sits over the tab bar (Delete reachable)', /Delete/.test(onTopOf), String(onTopOf));
    }
    await ctx.close();
  }
  if (ONLY.has('G')) {
    for (const [w, h, theme] of [[1440, 900, 'light'], [1440, 900, 'dark'], [1180, 820, 'light'], [390, 844, 'light']]) {
      const t = theme === 'light' ? 'acik' : 'koyu';
      const where = `G ${w} ${theme}`;
      const { context, page } = await open(w, h, theme);
      let entry = page.getByTestId('wb-all-boards').first();
      if (!(await entry.isVisible().catch(() => false))) {
        // A narrow window: the board list is behind its own button or the window's drawer.
        if (await page.locator('.wbp-explorer-toggle').count()) await page.locator('.wbp-explorer-toggle').first().click().catch(() => {});
        else await page.getByTestId('ns-drawer-toggle').click().catch(() => {});
        await page.waitForTimeout(500);
        entry = page.getByTestId('wb-all-boards').first();
      }
      check(`${where}: the All boards row is there`, await entry.isVisible().catch(() => false));
      await entry.click().catch(() => {});
      await page.getByTestId('wb-gallery').waitFor({ timeout: 10_000 }).catch(() => {});
      await page.waitForTimeout(2500);
      const g = await page.evaluate(() => ({
        cards: document.querySelectorAll('[data-testid="wb-gallery-card"]').length,
        ready: document.querySelectorAll('.wbg-thumb[data-state="ready"]').length,
        bad: document.querySelectorAll('.wbg-thumb[data-state="bad"]').length,
        sections: [...document.querySelectorAll('.wbg-sec-head')].map((e) => e.textContent?.trim()),
        overflow: document.querySelector('.wbg')?.scrollWidth > (document.querySelector('.wbg')?.clientWidth ?? 0) + 1,
      }));
      check(`${where}: the grid draws`, g.cards >= 10, JSON.stringify(g));
      check(`${where}: pictures drawn, none broken`, g.ready >= 2 && g.bad === 0, JSON.stringify(g));
      check(`${where}: sections Recent, folders, No folder`, /Recent/.test(g.sections[0] ?? '') && g.sections.some((s) => /Product/.test(s)) && g.sections.some((s) => /No folder/.test(s)), JSON.stringify(g.sections));
      check(`${where}: nothing runs off sideways`, !g.overflow);
      await shot(page, `result-G-${w}-${t}.png`);
      if (w === 1440 && theme === 'light') {
        await page.locator('[data-testid="wb-gallery-card"]', { hasText: 'Widget tour' }).first().click();
        await page.waitForTimeout(1500);
        check(`${where}: a card opens its board`, (await page.locator('[data-testid="wb-top-name"]').textContent().catch(() => '')).includes('Widget tour'));
      }
      await context.close();
    }
  }
  if (ONLY.has('M')) {
    /** The flow step ids by their words (bound text, or a text lying inside the shape). */
    const idsOf = (page, words) => page.evaluate((ws) => {
      const api = window.__dcBoardApi;
      if (!api) return null;
      const els = api.getSceneElements();
      const inside = (t, s) => t.x >= s.x && t.y >= s.y && t.x + t.width <= s.x + s.width + 1 && t.y + t.height <= s.y + s.height + 1;
      return ws.map((txt) => {
        const t = els.find((e) => e.type === 'text' && (e.originalText ?? e.text).trim() === txt);
        if (!t) return null;
        if (t.containerId) return t.containerId;
        return els.find((e) => (e.type === 'rectangle' || e.type === 'ellipse' || e.type === 'diamond') && inside(t, e))?.id ?? null;
      });
    }, words);
    const state = (page) => page.evaluate(() => ({
      pins: document.querySelectorAll('[data-testid="wb-comment-pin"]').length,
      openPins: document.querySelectorAll('[data-testid="wb-comment-pin"]:not([data-resolved])').length,
      count: document.querySelector('[data-testid="wb-comment-count"]')?.textContent ?? '',
      row: document.querySelector('[data-testid="wbx-comments"]')?.textContent?.trim() ?? '',
      panel: !!document.querySelector('[data-testid="wb-comments-panel"]'),
      rows: document.querySelectorAll('[data-testid="wb-comment-row"]').length,
      thread: document.querySelector('[data-testid="wb-comment-thread"]')?.textContent ?? '',
      draft: !!document.querySelector('[data-testid="wb-comment-draft"]'),
      capture: !!document.querySelector('[data-testid="wb-comment-capture"]'),
    }));
    let seeded = false;
    /** The phone shell (a finger, a small screen): the board by its page under More. */
    const openPhone = async (theme) => {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
      await setTheme(context, theme);
      await markAnnouncementsSeen(context, app.base);
      const page = await context.newPage();
      page.on('pageerror', (e) => app.findings.push(`390 crash: ${String(e.message).slice(0, 200)}`));
      await page.goto(`${app.base}/?vault=${BIG}#whiteboard=launch-plan`, { waitUntil: 'domcontentloaded' });
      await page.getByTestId('ns-rail-more').waitFor({ timeout: 60_000 });
      if (await page.getByTestId('ns-rail-whiteboards').count()) await page.getByTestId('ns-rail-whiteboards').click();
      else { await page.getByTestId('ns-rail-more').click(); await page.getByTestId('ns-more-whiteboards').click(); }
      await page.waitForSelector('.excalidraw', { timeout: 30_000 }).catch(() => {});
      await page.waitForTimeout(1500);
      return { context, page };
    };
    for (const [w, h, theme] of [[1440, 900, 'light'], [1440, 900, 'dark'], [390, 844, 'light'], [390, 844, 'dark']]) {
      const t = theme === 'light' ? 'acik' : 'koyu';
      const where = `M ${w} ${theme}`;
      const { context, page } = w === 390 ? await openPhone(theme) : await open(w, h, theme);
      const ids = await idsOf(page, ['Waitlist', 'Invite email', 'Risks']);
      check(`${where}: the flow's elements are there`, Array.isArray(ids) && ids[0] && ids[1], JSON.stringify(ids));
      if (!seeded && Array.isArray(ids)) {
        seeded = true;
        dc(['whiteboard', 'comments', 'add', 'launch-plan', 'Is Tuesday a hard date? Support cannot cover launch day.', '--element', ids[0], '--as', 'Elif'], P);
        dc(['whiteboard', 'comments', 'reply', 'launch-plan', '1', 'Moving it to Wednesday, I will fix the arrow label.', '--as', 'Mehmet'], P);
        dc(['whiteboard', 'comments', 'add', 'launch-plan', 'Add the invite-email subject line here before we send.', '--element', ids[1], '--as', 'Mehmet'], P);
        dc(['whiteboard', 'comments', 'add', 'launch-plan', 'Risks card repeats the paywall point, merge them?', ...(ids[2] ? ['--element', ids[2]] : ['--x', '0', '--y', '0']), '--as', 'Super'], P);
        dc(['whiteboard', 'comments', 'resolve', 'launch-plan', '3'], P);
        const listed = dc(['whiteboard', 'comments', 'list', 'launch-plan', '--all', '--json'], P);
        check('M CLI: three comments, one resolved, numbered', (() => { try { const r = JSON.parse(listed); return r.length === 3 && r.filter((c) => c.resolvedAt).length === 1 && r[0].n === 1 && r[0].replies.length === 1; } catch { return false; } })(), listed.slice(0, 200));
      }
      // The 2 s poll carries the comments rev: the pins come without a reload.
      await page.waitForTimeout(3500);
      let s = await state(page);
      // The light pass adds one comment: later passes see four, three open.
      const later = !(w === 1440 && theme === 'light');
      const want = later ? { pins: 4, open: 3 } : { pins: 3, open: 2 };
      if (w !== 390) check(`${where}: ${want.pins} pins, ${want.open} open`, s.pins === want.pins && s.openPins === want.open, JSON.stringify(s));
      if (w === 390) {
        // The phone opens where the board was left: the pins on screen may be fewer.
        check(`${where}: pins on the board`, s.pins >= 1, JSON.stringify(s));
        check(`${where}: the badge is there`, await page.getByTestId('wb-comment-badge').isVisible().catch(() => false));
        await page.locator('[data-testid="wb-comment-pin"]:not([data-resolved])').first().click();
        await page.waitForTimeout(500);
        s = await state(page);
        check(`${where}: a pin's thread opens as a sheet`, s.thread.length > 10 && !!(await page.locator('.wbc-sheet [data-testid="wb-comment-thread"]').count()), JSON.stringify(s));
        await shot(page, `result-M-thread-${w}-${t}.png`);
        await page.locator('.wbc-scrim').click({ position: { x: 20, y: 20 } });
        await page.getByTestId('wb-comment-badge').click();
        await page.waitForTimeout(400);
        s = await state(page);
        check(`${where}: the badge opens the list`, s.panel && s.rows >= 2, JSON.stringify(s));
        await shot(page, `result-M-list-${w}-${t}.png`);
        await context.close();
        continue;
      }
      check(`${where}: the tool shows the open count`, s.count === String(want.open), JSON.stringify(s));
      check(`${where}: the explorer row shows the open count`, s.row === String(want.open), JSON.stringify(s));
      await page.getByTestId('wb-comment-tool').click();
      await page.waitForTimeout(400);
      s = await state(page);
      check(`${where}: the tool opens the panel and the capture layer`, s.panel && s.capture && s.rows === want.open, JSON.stringify(s));
      await shot(page, `result-M-panel-${t}.png`);
      if (theme === 'dark') {
        await page.locator('[data-testid="wb-comment-row"]').last().click();
        await page.waitForTimeout(500);
        await shot(page, `result-M-thread-${t}.png`);
        await context.close();
        continue;
      }
      // A click on empty board: a pin and the box; Enter posts.
      const canvas = await page.locator('.wbp-canvas').boundingBox();
      await page.mouse.click(canvas.x + canvas.width * 0.45, canvas.y + canvas.height * 0.72);
      await page.waitForTimeout(300);
      s = await state(page);
      check(`${where}: a click leaves a box`, s.draft, JSON.stringify(s));
      await page.keyboard.type('Can we show the date on the arrow here, not only the label?');
      await shot(page, `result-M-draft-${t}.png`);
      await page.keyboard.press('Enter');
      await page.waitForTimeout(800);
      s = await state(page);
      check(`${where}: Enter posts: four pins, three open`, s.pins === 4 && s.openPins === 3 && !s.draft && s.count === '3', JSON.stringify(s));
      // Esc steps out of the tool and the panel.
      await page.keyboard.press('Escape');
      await page.waitForTimeout(200);
      s = await state(page);
      check(`${where}: Esc leaves the tool and the panel`, !s.capture && !s.panel, JSON.stringify(s));
      // A pin opens its thread; a reply lands.
      await page.locator('[data-testid="wb-comment-pin"]').first().click();
      await page.waitForTimeout(400);
      await page.getByTestId('wb-comment-reply').fill('Done, see the new label.');
      await page.keyboard.press('Enter');
      await page.waitForTimeout(800);
      s = await state(page);
      check(`${where}: the thread shows the reply`, /Wednesday/.test(s.thread) && /new label/.test(s.thread), s.thread.slice(0, 200));
      await shot(page, `result-M-thread-${t}.png`);
      // Resolve: the pin greys, the open count drops.
      await page.getByTestId('wb-comment-resolve').click();
      await page.waitForTimeout(800);
      s = await state(page);
      check(`${where}: resolve greys the pin and drops the count`, s.openPins === 2 && s.count === '2', JSON.stringify(s));
      // The pin rides on its element.
      const before = await page.locator('[data-testid="wb-comment-pin"]').nth(1).boundingBox();
      await page.evaluate((id) => {
        const api = window.__dcBoardApi;
        api.updateScene({ elements: api.getSceneElementsIncludingDeleted().map((e) => (e.id === id ? { ...e, x: e.x + 120, version: e.version + 1, versionNonce: e.versionNonce + 1 } : e)) });
      }, ids[1]);
      await page.waitForTimeout(400);
      const after = await page.locator('[data-testid="wb-comment-pin"]').nth(1).boundingBox();
      const zoom = await page.evaluate(() => window.__dcBoardApi.getAppState().zoom.value);
      check(`${where}: the pin follows its element`, !!before && !!after && Math.abs(after.x - before.x - 120 * zoom) < 2, JSON.stringify({ before, after, zoom }));
      await page.evaluate((id) => {
        const api = window.__dcBoardApi;
        api.updateScene({ elements: api.getSceneElementsIncludingDeleted().map((e) => (e.id === id ? { ...e, x: e.x - 120, version: e.version + 1, versionNonce: e.versionNonce + 1 } : e)) });
      }, ids[1]);
      // Resolved tab, Reopen, the show toggle.
      await page.getByTestId('wb-comment-tool').click();
      await page.getByTestId('wb-comments-tab-resolved').click();
      await page.waitForTimeout(300);
      s = await state(page);
      check(`${where}: Resolved lists two`, s.rows === 2, JSON.stringify(s));
      await shot(page, `result-M-resolved-${t}.png`);
      await page.locator('[data-testid="wb-comment-row"]').first().click();
      await page.waitForTimeout(400);
      await page.getByTestId('wb-comment-reopen').click();
      await page.waitForTimeout(800);
      s = await state(page);
      check(`${where}: Reopen brings the pin back`, s.openPins === 3, JSON.stringify(s));
      await page.getByTestId('wb-comments-show').click();
      await page.waitForTimeout(300);
      s = await state(page);
      check(`${where}: the toggle hides the pins`, s.pins === 0, JSON.stringify(s));
      await page.getByTestId('wb-comments-show').click();
      // The board's own bytes never changed for a comment: the save state stays quiet.
      check(`${where}: no save error`, !(await page.locator('.wbp-banner--action').count()));
      await context.close();
    }
  }
  if (ONLY.has('W')) {
    /** Live widgets on the board: id, kind, ref, title, items, locked. */
    const widgets = (page) => page.evaluate(() => {
      const api = window.__dcBoardApi;
      if (!api) return null;
      return api.getSceneElements().filter((e) => e.customData?.dc).map((e) => ({
        id: e.id, kind: e.customData.dc.kind, ref: e.customData.dc.ref ?? null, title: e.customData.dc.title ?? null,
        items: (e.customData.dc.items ?? []).length, locked: !!e.locked, x: e.x, y: e.y, w: e.width, h: e.height,
      }));
    });
    const select = (page, id) => page.evaluate((i) => {
      const api = window.__dcBoardApi;
      api.updateScene({ appState: { selectedElementIds: { [i]: true } } });
    }, id);
    /** Excalidraw's own "this embeddable takes the pointer" state, set on its App instance. */
    const activate = (page, id) => page.evaluate((i) => {
      const root = document.querySelector('.wbp-canvas .excalidraw');
      const key = Object.keys(root).find((k) => k.startsWith('__reactFiber$'));
      let f = key ? root[key] : null;
      while (f) {
        const s = f.stateNode;
        if (s && s.scene && s.state && s.state.zoom) {
          const el = s.scene.getNonDeletedElements().find((e) => e.id === i);
          s.setState({ activeEmbeddable: { element: el, state: 'active' }, selectedElementIds: { [i]: true } });
          return true;
        }
        f = f.return;
      }
      return false;
    }, id);
    const palOpen = (page) => page.locator('[data-testid="wb-palette"]').isVisible().catch(() => false);
    /** A point on the board, in client pixels, with no element within 60 px (scene boxes read live). */
    const emptySpot = async (page) => {
      const c = await page.locator('.wbp-canvas').boundingBox();
      const boxes = await page.evaluate(() => {
        const api = window.__dcBoardApi;
        const st = api.getAppState();
        return { z: st.zoom.value, sx: st.scrollX, sy: st.scrollY, ox: st.offsetLeft, oy: st.offsetTop,
          els: api.getSceneElements().map((e) => [e.x, e.y, e.x + e.width, e.y + e.height]) };
      });
      const toScene = (x, y) => [(x - boxes.ox) / boxes.z - boxes.sx, (y - boxes.oy) / boxes.z - boxes.sy];
      const pad = 60 / boxes.z;
      for (const fy of [0.3, 0.45, 0.6, 0.25]) {
        for (const fx of [0.15, 0.85, 0.3, 0.7, 0.5]) {
          const x = c.x + c.width * fx;
          const y = c.y + c.height * fy;
          const [px, py] = toScene(x, y);
          if (!boxes.els.some(([x1, y1, x2, y2]) => px > x1 - pad && px < x2 + pad && py > y1 - pad && py < y2 + pad)) return { x, y };
        }
      }
      return { x: c.x + c.width * 0.15, y: c.y + c.height * 0.3 };
    };
    for (const theme of ['light', 'dark']) {
      const t = theme === 'light' ? 'acik' : 'koyu';
      const where = `W 1440 ${theme}`;
      const { context, page } = await open(1440, 900, theme);
      await page.locator('.wbx-row', { hasText: 'Widget tour' }).first().click();
      await page.waitForTimeout(1800);
      let ws = await widgets(page);
      check(`${where}: the tour board has its to-do and note`, Array.isArray(ws) && ws.some((w) => w.kind === 'todo') && ws.some((w) => w.kind === 'note'), JSON.stringify(ws));
      // + Add opens the grid palette: three groups, Board link marked New.
      await page.getByTestId('wb-add').click();
      await page.waitForTimeout(300);
      check(`${where}: + Add opens the palette`, await palOpen(page));
      const tiles = await page.locator('[data-testid^="wb-tile-"]').count();
      check(`${where}: the grid has 12 tiles`, tiles === 12, String(tiles));
      check(`${where}: Board link is New`, (await page.getByTestId('wb-tile-board').textContent()).includes('New'));
      await shot(page, `result-W-palette-${t}.png`);
      if (theme === 'dark') {
        await page.keyboard.press('Escape');
        await page.waitForTimeout(300);
        await shot(page, `result-W-board-${t}.png`);
        await context.close();
        continue;
      }
      // A single letter puts its tile first; a word finds boards; Enter adds the first.
      await page.getByTestId('wb-palette-search').fill('b');
      await page.waitForTimeout(150);
      const firstB = await page.locator('[data-testid^="wb-hit-"]').first().getAttribute('data-testid');
      check(`${where}: 'b' puts Board link first`, firstB === 'wb-hit-tile:board', String(firstB));
      await page.getByTestId('wb-palette-search').fill('laun');
      await page.waitForTimeout(150);
      check(`${where}: 'laun' finds the Launch plan board`, await page.getByTestId('wb-hit-board:launch-plan').isVisible().catch(() => false));
      await shot(page, `result-W-search-${t}.png`);
      const n0 = ws.length;
      await page.keyboard.press('Enter');
      await page.waitForTimeout(900);
      ws = await widgets(page);
      const link = ws.find((w) => w.kind === 'board' && w.ref === 'launch-plan');
      check(`${where}: Enter adds a Board link card`, !!link && ws.length === n0 + 1 && !(await palOpen(page)), JSON.stringify(ws));
      check(`${where}: the Board link card shows the board`, (await page.locator('[data-widget-kind="board"]').first().textContent().catch(() => '')).includes('Launch plan'));
      // '/' and a double-click on empty board open the same palette.
      const spot = await emptySpot(page);
      await page.mouse.move(spot.x, spot.y);
      await page.keyboard.press('/');
      await page.waitForTimeout(300);
      check(`${where}: / opens the palette`, await palOpen(page));
      await page.keyboard.press('Escape');
      await page.waitForTimeout(200);
      await page.mouse.dblclick(spot.x, spot.y);
      await page.waitForTimeout(300);
      check(`${where}: a double-click on empty board opens the palette`, await palOpen(page));
      const textAfterDbl = await page.evaluate(() => !!window.__dcBoardApi.getAppState().editingTextElement);
      check(`${where}: the double-click wrote no text`, !textAfterDbl);
      await page.keyboard.press('Escape');
      await page.waitForTimeout(200);
      // A pasted web address: the chip, then Link card.
      await page.mouse.click(spot.x, spot.y);
      await page.evaluate(() => {
        const dt = new DataTransfer();
        dt.setData('text/plain', 'https://example.com/pricing');
        document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      });
      await page.waitForTimeout(300);
      check(`${where}: a pasted link shows Embed | Link card | Text`, await page.getByTestId('wb-paste').isVisible().catch(() => false)
        && (await page.locator('[data-testid^="wb-paste-"]').count()) >= 3);
      await shot(page, `result-W-paste-${t}.png`);
      const n1 = (await widgets(page)).length;
      await page.getByTestId('wb-paste-card').click();
      await page.waitForTimeout(800);
      ws = await widgets(page);
      const card = ws.find((w) => w.kind === 'note' && w.title === 'example.com');
      check(`${where}: Link card is a note titled by the host`, !!card && ws.length === n1 + 1, JSON.stringify(ws.map((w) => [w.kind, w.title])));
      // It lands where it was pasted, on screen and clear of the top strip, never behind another card.
      const cb = await page.evaluate((id) => {
        const api = window.__dcBoardApi; const st = api.getAppState(); const e = api.getSceneElements().find((x) => x.id === id);
        return { left: (e.x + st.scrollX) * st.zoom.value, top: (e.y + st.scrollY) * st.zoom.value, w: e.width * st.zoom.value, h: e.height * st.zoom.value, cw: st.width, ch: st.height };
      }, card.id);
      check(`${where}: the link card lands on screen`, cb.left >= 0 && cb.top >= 72 && cb.left + cb.w <= cb.cw && cb.top + cb.h <= cb.ch, JSON.stringify(cb));
      // The selected card's bar: duplicate, delete, comment, lock.
      await select(page, card.id);
      await page.waitForTimeout(300);
      check(`${where}: the bar shows on a selected card`, await page.getByTestId('wb-card-copy').isVisible().catch(() => false));
      await shot(page, `result-W-bar-${t}.png`);
      await page.getByTestId('wb-card-copy').click();
      await page.waitForTimeout(600);
      ws = await widgets(page);
      check(`${where}: Duplicate adds one`, ws.length === n1 + 2, String(ws.length));
      const copy = ws.find((w) => w.kind === 'note' && w.title === 'example.com' && w.id !== card.id);
      await select(page, copy.id);
      await page.waitForTimeout(300);
      await page.getByTestId('wb-card-delete').click();
      await page.waitForTimeout(600);
      ws = await widgets(page);
      check(`${where}: Delete removes it`, ws.length === n1 + 1 && !ws.some((w) => w.id === copy.id), String(ws.length));
      await select(page, card.id);
      await page.waitForTimeout(300);
      await page.getByTestId('wb-card-comment').click();
      await page.waitForTimeout(500);
      check(`${where}: Comment opens a box pinned to the card`, await page.getByTestId('wb-comment-draft').isVisible().catch(() => false));
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      await page.waitForTimeout(300);
      await select(page, card.id);
      await page.waitForTimeout(300);
      await page.getByTestId('wb-card-lock').click();
      await page.waitForTimeout(500);
      ws = await widgets(page);
      check(`${where}: Lock locks the card`, !!ws.find((w) => w.id === card.id)?.locked);
      // To-do: Enter adds a line below, Backspace on the empty line removes it.
      const todo = ws.find((w) => w.kind === 'todo');
      await activate(page, todo.id);
      await page.waitForTimeout(500);
      const lines = page.locator('[data-widget-kind="todo"] .wb-todo-line');
      check(`${where}: an active to-do writes its lines in place`, (await lines.count()) >= 2, String(await lines.count()));
      const before = todo.items;
      await lines.first().click();
      await page.keyboard.press('End');
      await page.keyboard.press('Enter');
      await page.waitForTimeout(600);
      ws = await widgets(page);
      check(`${where}: Enter adds a line`, ws.find((w) => w.id === todo.id)?.items === before + 1, JSON.stringify(ws.find((w) => w.id === todo.id)));
      await shot(page, `result-W-todo-${t}.png`);
      await page.keyboard.press('Backspace');
      await page.waitForTimeout(600);
      ws = await widgets(page);
      check(`${where}: Backspace on the empty line removes it`, ws.find((w) => w.id === todo.id)?.items === before, JSON.stringify(ws.find((w) => w.id === todo.id)));
      await page.keyboard.press('Escape');
      // An insight card whose insight is gone: calm, with Pick another.
      await page.evaluate(() => {
        const api = window.__dcBoardApi;
        const els = api.getSceneElementsIncludingDeleted();
        const note = els.find((e) => !e.isDeleted && e.customData?.dc?.kind === 'note' && e.customData.dc.title !== 'example.com');
        const ghost = { ...note, id: 'ghostinsight01', x: note.x, y: note.y + note.height + 40, width: 300, height: 180, link: 'dreamcontext://insight/ghost-metric', customData: { dc: { v: 1, kind: 'insight', ref: 'ghost-metric', size: 'm' } }, version: 1, versionNonce: 7 };
        api.updateScene({ elements: [...els, ghost] });
      });
      await page.waitForTimeout(1500);
      const missing = page.locator('[data-widget-kind="insight"] .wb-missing');
      check(`${where}: a missing insight is a calm card with Pick another`, (await missing.count()) === 1 && (await missing.textContent()).includes('Pick another'), String(await missing.count()));
      check(`${where}: no red box for it`, !(await page.locator('[data-widget-kind="insight"] .wb-widget-notice--missing').count()));
      // A board dragged in from the left list: a Board link card where it lands.
      const n2 = (await widgets(page)).length;
      const row = await page.locator('.wbx-row', { hasText: 'Retro' }).first().boundingBox();
      const drop = await emptySpot(page);
      await page.mouse.move(row.x + 40, row.y + row.height / 2);
      await page.mouse.down();
      await page.mouse.move(row.x + 80, row.y + row.height / 2, { steps: 4 });
      await page.mouse.move(drop.x - 60, drop.y - 140, { steps: 12 });
      await page.mouse.up();
      await page.waitForTimeout(900);
      ws = await widgets(page);
      check(`${where}: a board dropped from the list is a Board link card`, ws.length === n2 + 1 && ws.some((w) => w.kind === 'board' && w.ref === 'retro'), JSON.stringify(ws.map((w) => [w.kind, w.ref])));
      await page.evaluate(() => window.__dcBoardApi.scrollToContent(undefined, { fitToViewport: true, viewportZoomFactor: 0.9 }));
      await page.waitForTimeout(800);
      await shot(page, `result-W-board-${t}.png`);
      check(`${where}: no save error`, !(await page.locator('.wbp-banner--action').count()));
      await context.close();
    }
    // Phone: the Add sheet, big tiles, Review > Comment.
    for (const theme of ['light', 'dark']) {
      const t = theme === 'light' ? 'acik' : 'koyu';
      const where = `W 390 ${theme}`;
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
      await setTheme(context, theme);
      await markAnnouncementsSeen(context, app.base);
      const page = await context.newPage();
      page.on('pageerror', (e) => app.findings.push(`390 crash: ${String(e.message).slice(0, 200)}`));
      await page.goto(`${app.base}/?vault=${BIG}#whiteboard=widget-tour`, { waitUntil: 'domcontentloaded' });
      await page.getByTestId('ns-rail-more').waitFor({ timeout: 60_000 });
      if (await page.getByTestId('ns-rail-whiteboards').count()) await page.getByTestId('ns-rail-whiteboards').click();
      else { await page.getByTestId('ns-rail-more').click(); await page.getByTestId('ns-more-whiteboards').click(); }
      await page.waitForSelector('.excalidraw', { timeout: 30_000 }).catch(() => {});
      await page.waitForTimeout(1500);
      await page.getByTestId('wb-add').click();
      await page.waitForTimeout(400);
      check(`${where}: + Add opens a bottom sheet`, await page.getByTestId('wb-palette-sheet').isVisible().catch(() => false));
      check(`${where}: the sheet has Review > Comment`, await page.getByTestId('wb-tile-comment').isVisible().catch(() => false));
      await shot(page, `result-W-sheet-${t}.png`);
      if (theme === 'light') {
        await page.getByTestId('wb-tile-comment').click();
        await page.waitForTimeout(400);
        check(`${where}: Comment turns the comment tool on`, !(await page.getByTestId('wb-palette-sheet').isVisible().catch(() => false))
          && (await page.locator('[data-testid="wb-comment-capture"]').count()) === 1);
      }
      await context.close();
    }
  }
} catch (err) {
  app.findings.push(`run: ${String(err?.stack ?? err).slice(0, 400)}`);
} finally {
  await browser.close();
}
process.exit(await app.finish());
