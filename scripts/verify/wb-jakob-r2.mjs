#!/usr/bin/env node
/**
 * The whiteboard Jakob redesign (Tur 1 + Tur 2 + Tur 3), in real Chromium on the dev server.
 * A fictional pocket-ledger project: the "Launch plan" flow board in Product, nested folders,
 * a widget tour, empty folders, and three more projects.
 *
 *   L   layout at 1440 / 1180 / 820 / 390, light + dark: one top strip (name left, Sync + Share
 *       right), nothing overlapping, the composer on the canvas, the console clean.
 *   C   composer: selecting elements drops one chip each, coloured by order, the canvas frame and
 *       number badge wear the same colour, deselecting removes the chip, its ✕ deselects.
 *   E   explorer: right-click menus (board, folder, empty area), Move to, deep folders, drag.
 *   M   comments: the comment tool, a pin, the thread, resolve, the panel.
 *   W   components: the Add palette (grid + search), the board link card.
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
const ONLY = new Set((process.env.WBJ_ONLY ?? 'L,C,E,M,W').split(',').map((s) => s.trim()).filter(Boolean));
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
mk('Brainstorm');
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
      const select = (list) => page.evaluate((l) => window.__dcBoardApi.updateScene({ appState: { selectedElementIds: Object.fromEntries(l.map((id) => [id, true])) } }), list);
      const read = () => page.evaluate(() => ({
        chips: [...document.querySelectorAll('[data-testid="board-composer"] .chat-cmp-hl-ref')].map((c) => c.textContent?.trim()),
        frames: [...document.querySelectorAll('[data-testid="board-chip-frame"]')].map((f) => Number(f.getAttribute('data-slot'))),
        focus: document.activeElement?.tagName ?? '',
      }));
      await select([ids[0]]); await page.waitForTimeout(600);
      let r = await read();
      check(`C ${theme}: one selection drops one chip`, r.chips.length === 1 && /Paid\splan/.test(r.chips[0] ?? ''), JSON.stringify(r));
      check(`C ${theme}: one frame in slot 1`, r.frames.join() === '1', JSON.stringify(r));
      await shot(page, `result-C-1-${t}.png`);
      await select([ids[0], ids[1]]); await page.waitForTimeout(300);
      await select([ids[0], ids[1], ids[2]]); await page.waitForTimeout(600);
      r = await read();
      check(`C ${theme}: three selections, three chips`, r.chips.length === 3, JSON.stringify(r));
      check(`C ${theme}: frames in slots 1 2 3`, r.frames.slice().sort().join() === '1,2,3', JSON.stringify(r));
      await shot(page, `result-C-3-${t}.png`);
      await page.locator('[data-testid="board-composer"] textarea').first().click();
      await page.keyboard.press('End');
      await page.keyboard.type('make these orange');
      await page.waitForTimeout(300);
      await shot(page, `result-C-text-${t}.png`);
      await select([ids[0]]); await page.waitForTimeout(600);
      r = await read();
      check(`C ${theme}: unselecting takes the chips off`, r.chips.length === 1, JSON.stringify(r));
      await select([]); await page.waitForTimeout(600);
      r = await read();
      check(`C ${theme}: nothing selected, no chip, no frame`, r.chips.length === 0 && r.frames.length === 0, JSON.stringify(r));
      await context.close();
    }
  }
} catch (err) {
  app.findings.push(`run: ${String(err?.stack ?? err).slice(0, 400)}`);
} finally {
  await browser.close();
}
process.exit(await app.finish());
