/**
 * The Studio tab in the real app (task design-ayri-sekme-olur...): a scratch vault first shows the
 * empty state (f), then gets a design system (starter atoms + two molecules in folders) and two
 * flows (Takvim: three phone screens in two groups, links between them; Finans: a 1440 desktop
 * screen and a phone screen) with comments at different sizes. Each view of the owner's approved
 * drawing is opened by clicking, as he would, and photographed in light and dark:
 *   a overview flows, a2 overview screens, a3 a screen page, b a component page, c a flow canvas,
 *   d/d2/d3 the prototype at phone/tablet/desktop, d4 the prototype after a tap on a linked button,
 *   e comment mode with an open draft, e2 the comment posted from that draft, f the empty state.
 * The desktop run (1440) writes result-<n>[-dark].png into --out; the phone run (390) writes
 * result-<n>-phone[-dark].png. Console errors, failed requests and sideways overflow are findings.
 *   node scripts/verify/design-tab.mjs [--out <dir>]
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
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

// f: no system yet.
for (dark of [false, true]) {
  await app.look('/?vault=proj', async (page, w) => {
    await openStudio(page);
    await page.locator('[data-testid="dsn-empty"]').waitFor({ state: 'visible', timeout: 20_000 });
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
    await shot(pg, w, 'a3');
    // The crumbs and tiles reach every view at every width (the tree sits in a closed drawer on a phone).
    await crumb(pg, 'Takvim');
    await pg.locator('.excalidraw canvas.static').first().waitFor({ state: 'visible', timeout: 30_000 }).catch(() => app.findings.push(`flow canvas did not open (${w.name})`));
    await sleep(2500);
    await shot(pg, w, 'c');
    await pg.locator('[data-testid="dsn-flow-present"]').click();
    await sleep(1500);
    await shot(pg, w, 'd');
    if (w.name === 'desktop') {
      await pg.locator('[data-testid="dsn-size-tablet"]').click();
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
    await shot(pg, w, 'e');
    // The draft is posted from the UI and comes back as a thread and a pin.
    const text = `Kaydet daha belirgin olsun (${w.name}${dark ? ' koyu' : ''})`;
    const pinsBefore = await pg.locator('.dsn-pin').count();
    await pg.locator('.dsn-draft input').fill(text).catch(() => {});
    await pg.locator('.dsn-draft button[type="submit"]').click({ timeout: 5_000 }).catch((e) => app.findings.push(`comment draft: Post not clickable (${w.name}): ${e.message.split('\n')[0]}`));
    await pg.locator('.dsn-thread', { hasText: text }).first().waitFor({ state: 'visible', timeout: 15_000 }).catch(() => app.findings.push(`comment draft: the posted comment did not appear in the panel (${w.name})`));
    await sleep(800);
    if ((await pg.locator('.dsn-pin').count()) !== pinsBefore + 1) app.findings.push(`comment draft: pins went ${pinsBefore} -> ${await pg.locator('.dsn-pin').count()}, expected one more (${w.name})`);
    await shot(pg, w, 'e2');
    await pg.keyboard.press('Escape');
    await crumb(pg, 'Takvim');
    await crumb(pg, 'Takvim');
    await pg.locator('[data-testid="dsn-tab-components"]').click();
    await sleep(800);
    await pg.locator('.dsn-tile', { hasText: 'lesson-card' }).first().click();
    await sleep(1500);
    await shot(pg, w, 'b');
  }, { name: `studio${dark ? '-dark' : ''}`, init: () => theme(dark) });
}

process.exit(await app.finish());
