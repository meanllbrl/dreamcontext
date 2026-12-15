/**
 * The Studio tab in the real app (task design-ayri-sekme-olur...): a scratch vault first shows the
 * empty state (f), then gets a design system (starter atoms + two molecules in folders) and two
 * flows (Takvim: three phone screens in two groups, links between them; Finans: a 1440 desktop
 * screen and a phone screen) with comments at different sizes. Each view of the owner's approved
 * drawing is opened by clicking, as he would, and photographed in light and dark:
 *   a overview flows, a2 overview screens, a3 a screen page, b a component page, c a flow canvas,
 *   d/d2/d3 the prototype at phone/tablet/desktop, d4 the prototype after a tap on a linked button,
 *   e comment mode with an open draft, e3 a post that failed (its text kept, the reason shown),
 *   e2 the comment posted from that draft on a retry, f the empty state (with an archived board
 *   under Archive), g the Whiteboard list (role boards hidden, one Studio row), h the theme page.
 * At 390 the tree is a picker in the head, the prototype fills the screen and the comments are a
 * sheet; a phone screen without a tablet layout keeps its phone case at Tablet size; the flow canvas opens readable (≥ 25%).
 * The desktop run (1440) writes result-<n>[-dark].png into --out; the phone run (390) writes
 * result-<n>-phone[-dark].png. Console errors, failed requests and sideways overflow are findings.
 *   node scripts/verify/design-tab.mjs [--out <dir>]
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openApp } from './lib/app.mjs';
import { goPage } from './lib/shell-nav.mjs';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? d : process.argv[i + 1]; };
const out = resolve(arg('out', join('tmp', 'design-tab')));
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const app = await openApp({ suite: 'design-tab' });
const REPO = resolve('.');
const dc = (args) => execFileSync('npx', ['--yes', 'tsx', join(REPO, 'src', 'cli', 'index.ts'), ...args], {
  cwd: app.proj, env: { ...process.env, HOME: app.home }, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'],
});
const src = join(app.proj, '..', 'design-src');
mkdirSync(src, { recursive: true });
const master = (name, meta, html) => {
  const f = join(src, `${name}.html`);
  writeFileSync(f, `<script type="application/json" data-dc-master>${JSON.stringify(meta)}</script>\n${html}`);
  return f;
};

const theme = (dark) => `try { if (window === window.top) localStorage.setItem('dreamcontext-theme', '${dark ? 'dark' : 'light'}'); } catch (e) {}`;
let dark = false;
const shot = async (page, w, n) => {
  await sleep(900);
  const f = join(out, `result-${n}${w.name === 'phone' ? '-phone' : ''}${dark ? '-dark' : ''}.png`);
  await page.screenshot({ path: f });
  app.taken.push(f);
};
const openStudio = async (page) => {
  await goPage(page, 'design', /Studio/);
  await page.locator('.dsn-page').first().waitFor({ state: 'visible', timeout: 30_000 });
  await sleep(1200);
};
const crumb = async (page, label) => {
  await page.locator('.dsn-crumbs button', { hasText: label }).first().click({ timeout: 15_000 });
  await sleep(1200);
};
// Where the tab goes: by the picker when the head shows one (a phone width), else by a crumb.
const goView = async (page, id, label) => {
  const picker = page.locator('[data-testid="dsn-picker"]');
  if (await picker.isVisible().catch(() => false)) { await picker.selectOption(id); await sleep(1200); return; }
  await crumb(page, label);
};
const inView = async (page, sel, w, what) => {
  const b = await page.locator(sel).first().boundingBox().catch(() => null);
  if (!b) { app.findings.push(`${what}: not shown (${w.name})`); return; }
  if (b.x < 0 || b.x + b.width > w.width + 1) app.findings.push(`${what}: cut at the edge, x ${Math.round(b.x)}..${Math.round(b.x + b.width)} of ${w.width} (${w.name})`);
};

// An older design board, archived: it shows under Archive even before a system exists.
dc(['whiteboard', 'create', 'Eski tasarim']);
const boardsDir = join(app.proj, '_dream_context', 'whiteboards');
const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
const oldBoard = walk(boardsDir).find((f) => /eski-tasarim\.excalidraw\.md$/.test(f));
if (oldBoard) writeFileSync(oldBoard, readFileSync(oldBoard, 'utf-8').replace(/^---\n/, '---\narchive-of: tilki-ui\n'));
else app.findings.push('seed: the archived board was not created');

// f: no system yet.
for (dark of [false, true]) {
  await app.look('/?vault=proj', async (page, w) => {
    await openStudio(page);
    await page.locator('[data-testid="dsn-empty"]').waitFor({ state: 'visible', timeout: 20_000 });
    // The archived board shows in the empty state (and in the tree's Archive where a sidebar is).
    if (!(await page.locator('[data-testid="dsn-empty-archive"]', { hasText: 'Eski tasarim' }).isVisible().catch(() => false))) app.findings.push(`empty state: the archived board is not under Archive (${w.name})`);
    if (w.name === 'desktop' && !(await page.locator('[data-testid="dsn-archive"]').isVisible().catch(() => false))) app.findings.push('empty state: no Archive row in the tree (desktop)');
    await shot(page, w, 'f');
  }, { name: `f${dark ? '-dark' : ''}`, init: () => theme(dark) });
}

// The project: one system, two flows.
dc(['design', 'system', 'init', '--json']);
dc(['design', 'master', 'lesson-card', '--file', master('lesson-card', { level: 'molecule', folder: 'Takvim', props: { title: 'Matematik', time: '14:00' } },
  '<div style="display:flex;justify-content:space-between;align-items:center;padding:var(--space-3) var(--space-4);border-radius:var(--radius-m);background:var(--surface);border:1px solid var(--line);color:var(--text);font:var(--text-body)"><b>{{title}}</b><span style="color:var(--text-muted)">{{time}}</span></div>')]);
dc(['design', 'master', 'week-strip', '--file', master('week-strip', { level: 'organism', folder: 'Takvim/Hafta' },
  '<div style="display:flex;gap:var(--space-2);padding:var(--space-3);background:var(--surface-2);border-radius:var(--radius-l)">' +
  ['Pt', 'Sa', 'Ça', 'Pe', 'Cu'].map((d, i) => `<span style="flex:1;text-align:center;padding:var(--space-2);border-radius:var(--radius-m);${i === 2 ? 'background:var(--primary);color:var(--on-primary)' : 'color:var(--text)'}">${d}</span>`).join('') + '</div>')]);
const sys = JSON.parse(dc(['design', 'status', '--json'])).system?.slug ?? 'design-system';
// A token only the light theme sets: the dark theme inherits it, and the theme page marks it.
dc(['design', 'token', 'brand-x=#ff6600', '--theme', 'light']);
dc(['design', 'flow', 'create', 'Takvim']);
dc(['design', 'flow', 'create', 'Finans']);
const page = (body) => `<main style="min-height:100%;padding:var(--space-5);display:flex;flex-direction:column;gap:var(--space-4);background:var(--bg);color:var(--text);font:var(--text-body)">${body}</main>`;
const screens = [
  ['takvim', 'hafta', { level: 'screen', size: [390, 844], screens: { '*': { group: 'Hafta', step: 1 } } },
    page(`<h1 style="font:var(--text-h2);margin:0">Bu hafta</h1><dc-use master="${sys}/week-strip"></dc-use><dc-use master="${sys}/lesson-card" title="Matematik" time="14:00" data-go="gun"></dc-use><dc-use master="${sys}/lesson-card" title="Fizik" time="16:30" data-go="gun"></dc-use><div style="height:900px"></div><dc-use master="${sys}/button" label="Ders ekle" data-go="ders-ekle"></dc-use>`)],
  ['takvim', 'gun', { level: 'screen', size: [390, 844], screens: { '*': { group: 'Hafta', step: 2 } } },
    page(`<a data-go="back" style="color:var(--primary)">‹ Hafta</a><h1 style="font:var(--text-h2);margin:0">Çarşamba</h1><dc-use master="${sys}/lesson-card" title="Matematik" time="14:00"></dc-use>`)],
  ['takvim', 'ders-ekle', { level: 'screen', size: [390, 844], screens: { '*': { group: 'Ders ekle', step: 1 } } },
    page(`<h1 style="font:var(--text-h2);margin:0">Ders ekle</h1><dc-use master="${sys}/input" placeholder="Ders adı"></dc-use><dc-use master="${sys}/button" label="Kaydet" data-go="hafta"></dc-use>`)],
  ['finans', 'ozet', { level: 'screen', size: [1440, 900], screens: { '*': { group: 'Özet', step: 1 } } },
    page(`<h1 style="font:var(--text-h1);margin:0">Ödemeler</h1><div style="display:grid;grid-template-columns:repeat(3,1fr);gap:var(--space-4)">${['Bu ay ₺12.400', 'Bekleyen ₺3.150', 'Geciken ₺900'].map((t) => `<div style="padding:var(--space-5);border-radius:var(--radius-l);background:var(--surface);border:1px solid var(--line)">${t}</div>`).join('')}</div><dc-use master="${sys}/button" label="Takvime git" data-go="takvim/hafta"></dc-use>`)],
  ['finans', 'odeme', { level: 'screen', size: [390, 844], screens: { '*': { group: 'Özet', step: 2 } } },
    page(`<h1 style="font:var(--text-h2);margin:0">Ödeme al</h1><dc-use master="${sys}/input" placeholder="Tutar"></dc-use><dc-use master="${sys}/button" label="Gönder" data-go="back"></dc-use>`)],
];
for (const [flow, name, meta, html] of screens) {
  dc(['design', 'master', flow, name, '--file', master(name, meta, html), '--level', 'screen']);
  dc(['whiteboard', 'design', 'use', flow, name, '--theme', 'light,dark']);
}
// Comments at three sizes on Takvim's first screen, one resolved with a reply.
const state = await (await fetch(`${app.base}/api/design/state`)).json();
const card = state.flows.find((f) => f.slug === 'takvim').groups[0].screens[0].cardIds[0];
const post = (body) => fetch(`${app.base}/api/whiteboards/takvim/comments`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
for (const [text, ox, oy, size] of [['Kartlar arası boşluk az', 120, 190, 'phone'], ['Hafta şeridi ortalansın', 200, 110, 'phone'], ['Tablette iki sütun olsun', 300, 220, 'tablet'], ['Masaüstünde yan menü', 260, 120, 'desktop']]) {
  const r = await post({ text, elementId: card, ox, oy, size, author: 'Mehmet' });
  if (!r.ok) app.findings.push(`seed comment ${r.status}: ${await r.text()}`);
}

const SPOTS = [[0.5, 0.6], [0.3, 0.72], [0.7, 0.5], [0.45, 0.85]];
let run = 0;
for (dark of [false, true]) {
  await app.look('/?vault=proj', async (pg, w) => {
    await openStudio(pg);
    await pg.locator('[data-testid="dsn-flowcard-takvim"]').waitFor({ state: 'visible', timeout: 20_000 });
    await sleep(1500);
    await shot(pg, w, 'a');
    await pg.locator('[data-testid="dsn-tab-screens"]').click();
    await sleep(1500);
    await pg.locator('[data-testid="dsn-tile-hafta"]').hover().catch(() => {});
    await shot(pg, w, 'a2');
    await pg.locator('[data-testid="dsn-tile-hafta"]').click();
    await sleep(800);
    if (w.name === 'phone') {
      if (!(await pg.locator('[data-testid="dsn-picker"]').isVisible().catch(() => false))) app.findings.push('390: no picker in the head for the tree');
      await inView(pg, '[data-testid="dsn-present"]', w, 'screen page: Present');
      await inView(pg, '[data-testid="dsn-open-canvas"]', w, 'screen page: Open in canvas');
    }
    await shot(pg, w, 'a3');
    // The picker (phone) or the crumbs reach every view.
    await goView(pg, 'flow:takvim', 'Takvim');
    await pg.locator('.excalidraw canvas.static').first().waitFor({ state: 'visible', timeout: 30_000 }).catch(() => app.findings.push(`flow canvas did not open (${w.name})`));
    await sleep(2500);
    // The zoom label shows on the desktop toolbar only (Excalidraw's phone UI has none).
    const zoom = w.name === 'desktop' ? Number((await pg.locator('.excalidraw').getByText(/^\d+%$/).first().textContent().catch(() => '0')).replace('%', '')) : 100;
    if (!(zoom >= 25)) app.findings.push(`flow canvas opened at ${zoom}%, expected a readable 25% or more (${w.name})`);
    await shot(pg, w, 'c');
    await pg.locator('[data-testid="dsn-flow-present"]').click();
    await sleep(1500);
    if (w.name === 'phone') {
      // The prototype fills the screen at a phone width: the app's overlay, edge to edge under the app bar.
      // The app's overlay fills the page's area (the new shell's card, else the window under the bar).
      const full = await pg.locator('.fullscreen-overlay').filter({ has: pg.locator('[data-testid="dsn-proto-full"]') }).boundingBox().catch(() => null);
      const area = (await pg.locator('.shell-main').first().boundingBox().catch(() => null)) ?? { x: 0, y: 0, width: w.width, height: w.height };
      if (!full || full.width < area.width - 2 || full.y + full.height < area.y + area.height - 2) app.findings.push(`prototype: does not fill the page at 390 (${full ? `${Math.round(full.width)}x${Math.round(full.height)} at y ${Math.round(full.y)}` : 'not shown'}, page ${Math.round(area.width)}x${Math.round(area.height)})`);
      // One header row: the close button and the size picker sit on the same line.
      const close = await pg.locator('.fullscreen-overlay-close').boundingBox().catch(() => null);
      const seg = await pg.locator('.dsn-full-actions .dsn-seg').boundingBox().catch(() => null);
      if (close && seg && Math.abs(close.y + close.height / 2 - (seg.y + seg.height / 2)) > 4) app.findings.push('full-screen prototype: the header wraps to more than one row at 390');
      await inView(pg, '.fullscreen-overlay-close', w, 'full-screen prototype: close button');
    }
    await shot(pg, w, 'd');
    if (w.name === 'desktop') {
      await pg.locator('[data-testid="dsn-size-tablet"]').click();
      await sleep(600);
      const kind = await pg.locator('[data-testid="dsn-device"]').getAttribute('data-frame').catch(() => null);
      // Blocker 11: a phone screen without a tablet layout keeps its phone case (never stretched).
      if (kind !== 'phone') app.findings.push(`prototype: a phone screen without a tablet layout draws a '${kind}' frame at Tablet size, expected its phone case`);
      await shot(pg, w, 'd2');
      await pg.locator('[data-testid="dsn-size-desktop"]').click();
      await shot(pg, w, 'd3');
      await pg.locator('[data-testid="dsn-size-phone"]').click();
    }
    // The prototype runs: a tap on the first screen's linked button (Kaydet, data-go="hafta") plays the next screen.
    const proto = pg.frameLocator('.dsn-device-screen iframe').first();
    const stepNow = async () => (await pg.locator('.dsn-step-pill b').first().textContent().catch(() => '')).trim();
    const before = await stepNow();
    await proto.locator('[data-go="hafta"]').first().click({ timeout: 15_000 }).catch((e) => app.findings.push(`prototype: no linked button to tap (${w.name}): ${e.message.split('\n')[0]}`));
    await sleep(1500);
    const after = await stepNow();
    if (!(before === '1' && after === '2')) app.findings.push(`prototype: a tap on data-go="hafta" went from step ${before} to ${after}, expected 1 to 2 (${w.name})`);
    await shot(pg, w, 'd4');
    await pg.locator('[aria-label="Previous screen"]').click();
    await sleep(1500);
    await pg.locator('[data-testid="dsn-comment"]').click();
    await sleep(800);
    // A click on the screen in comment mode opens the draft (the frame reports the point).
    const frame = pg.locator('.dsn-device-screen iframe').first();
    const box = await frame.boundingBox();
    // Each run clicks its own spot: an earlier run's posted pin sits on the spot it clicked.
    const [fx, fy] = SPOTS[run++ % SPOTS.length];
    if (box) await pg.mouse.click(box.x + box.width * fx, box.y + box.height * fy);
    await sleep(800);
    if (!(await pg.locator('.dsn-draft input').isVisible().catch(() => false))) app.findings.push(`comment mode: a click on the screen opened no draft (${w.name})`);
    // Post shows whole: its box lies inside the visible stage at every width.
    const post = await pg.locator('.dsn-draft button[type="submit"]').boundingBox().catch(() => null);
    const stage = await pg.locator('.dsn-stage-main').first().boundingBox().catch(() => null);
    if (post && stage && (post.x < stage.x || post.x + post.width > stage.x + stage.width || post.y < stage.y || post.y + post.height > stage.y + stage.height)) app.findings.push(`comment draft: Post is cut off by the stage (${w.name})`);
    // In comment mode the screen stays readable: the comments are a sheet, not a squeeze.
    const dev = await pg.locator('.dsn-device-screen').first().boundingBox().catch(() => null);
    if (w.name === 'phone' && (!dev || dev.width < 240)) app.findings.push(`comment mode: the phone screen shrank to ${dev ? Math.round(dev.width) : 0}px wide at 390`);
    await shot(pg, w, 'e');
    // The draft is posted from the UI and comes back as a thread and a pin.
    const text = `Kaydet daha belirgin olsun (${w.name}${dark ? ' koyu' : ''})`;
    const pinsBefore = await pg.locator('.dsn-pin').count();
    await pg.locator('.dsn-draft input').fill(text).catch(() => {});
    // The first post fails (the network drops it): the draft keeps its text and says why.
    const mark = app.findings.length;
    const failOnce = (route) => (route.request().method() === 'POST' ? route.abort('failed') : route.continue());
    await pg.route('**/api/whiteboards/takvim/comments', failOnce);
    await pg.locator('.dsn-draft button[type="submit"]').click({ timeout: 5_000 }).catch(() => {});
    await pg.locator('.dsn-draft-error').waitFor({ state: 'visible', timeout: 10_000 }).catch(() => app.findings.push(`comment draft: a failed post showed no error (${w.name})`));
    if ((await pg.locator('.dsn-draft input').inputValue().catch(() => '')) !== text) app.findings.push(`comment draft: a failed post lost its text (${w.name})`);
    await shot(pg, w, 'e3');
    await pg.unroute('**/api/whiteboards/takvim/comments', failOnce);
    // That drop was this check's own: its failed-request line and its one console line are not findings.
    await sleep(300);
    let req = false, con = false;
    for (let i = app.findings.length - 1; i >= mark; i--) {
      if (!req && /failed request: \/api\/whiteboards\/takvim\/comments$/.test(app.findings[i])) { app.findings.splice(i, 1); req = true; }
      else if (!con && /console: Failed to load resource: net::ERR_FAILED$/.test(app.findings[i])) { app.findings.splice(i, 1); con = true; }
    }
    await pg.locator('.dsn-draft button[type="submit"]').click({ timeout: 5_000 }).catch((e) => app.findings.push(`comment draft: Post not clickable (${w.name}): ${e.message.split('\n')[0]}`));
    await pg.locator('.dsn-thread', { hasText: text }).first().waitFor({ state: 'visible', timeout: 15_000 }).catch(() => app.findings.push(`comment draft: the posted comment did not appear in the panel (${w.name})`));
    await sleep(800);
    if ((await pg.locator('.dsn-pin').count()) !== pinsBefore + 1) app.findings.push(`comment draft: pins went ${pinsBefore} -> ${await pg.locator('.dsn-pin').count()}, expected one more (${w.name})`);
    await shot(pg, w, 'e2');
    await pg.keyboard.press('Escape');
    await pg.keyboard.press('Escape');
    await sleep(1000);
    await goView(pg, 'overview:components', 'Takvim');
    if (w.name !== 'phone') await crumb(pg, 'Takvim');
    await pg.locator('[data-testid="dsn-tab-components"]').click();
    await sleep(800);
    // h: the theme page, tokens by group, light and dark side by side, the inherited value marked.
    await pg.locator('[data-testid="dsn-tile-theme"]').click();
    await pg.locator('[data-testid="dsn-theme-page"]').waitFor({ state: 'visible', timeout: 15_000 }).catch(() => app.findings.push(`theme page did not open (${w.name})`));
    await sleep(800);
    if (!(await pg.locator('.dsn-tokens td[data-inherited]').count())) app.findings.push(`theme page: no inherited value marked (${w.name})`);
    if (!(await pg.locator('.dsn-tokens thead th').count() >= 3)) app.findings.push(`theme page: not two theme columns (${w.name})`);
    await shot(pg, w, 'h');
    await goView(pg, 'overview:components', 'Components');
    await sleep(800);
    await pg.locator('.dsn-tile', { hasText: 'lesson-card' }).first().click();
    await sleep(1500);
    await shot(pg, w, 'b');
    // g: the Whiteboard list hides the boards Studio owns and leads there with one Studio row.
    await goPage(pg, 'whiteboards', /Whiteboard/);
    await sleep(2000);
    if (w.name === 'desktop') {
      if (!(await pg.locator('[data-testid="wbx-studio"]').isVisible().catch(() => false))) app.findings.push('Whiteboard list: no Studio row');
      for (const name of ['Takvim', 'Finans', 'Eski tasarim', 'Design system']) {
        if (await pg.locator('.wbx-row .wbx-name', { hasText: new RegExp(`^${name}$`) }).count()) app.findings.push(`Whiteboard list: the Studio board '${name}' is listed`);
      }
    }
    await shot(pg, w, 'g');
  }, { name: `studio${dark ? '-dark' : ''}`, init: () => theme(dark) });
}

process.exit(await app.finish());
