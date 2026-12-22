/**
 * Studio, Direction A ("Tek galeri", 9 Dec): the Home (Seni bekleyen, Alanlar, Bugün), the short
 * flat tree, the one grid with real screen thumbnails and its filters, and the viewer's folds and
 * full screen, in the real app at 1440 and 390, light and dark. A scratch vault gets a design system,
 * one area with two screens (one with an open comment), an image with a comment and a video.
 * Console errors, failed requests and sideways overflow are findings.
 *   node scripts/verify/studio-galeri.mjs [--out <dir>]
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openApp } from './lib/app.mjs';
import { goPage } from './lib/shell-nav.mjs';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? d : process.argv[i + 1]; };
const out = resolve(arg('out', join('tmp', 'studio-galeri')));
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const app = await openApp({ suite: 'studio-galeri' });
const REPO = resolve('.');
const dc = (args) => execFileSync('npx', ['--yes', 'tsx', join(REPO, 'src', 'cli', 'index.ts'), ...args], {
  cwd: app.proj, env: { ...process.env, HOME: app.home }, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'],
});
const FFMPEG = process.env.DREAMCONTEXT_FFMPEG_BIN || 'ffmpeg';
const ff = (args) => execFileSync(FFMPEG, ['-nostdin', '-y', '-loglevel', 'error', ...args], { stdio: 'ignore' });
const src = join(app.proj, '..', 'galeri-src');
mkdirSync(src, { recursive: true });
const master = (name, meta, html) => {
  const f = join(src, `${name}.html`);
  writeFileSync(f, `<script type="application/json" data-dc-master>${JSON.stringify(meta)}</script>\n${html}`);
  return f;
};

// ── seed ─────────────────────────────────────────────────────────────────────
dc(['design', 'system', 'init', '--json']);
const sys = JSON.parse(dc(['design', 'status', '--json'])).system?.slug ?? 'design-system';
dc(['design', 'flow', 'create', 'Takvim design']);
const page = (body) => `<main style="min-height:100%;padding:var(--space-5);display:flex;flex-direction:column;gap:var(--space-4);background:var(--bg);color:var(--text);font:var(--text-body)">${body}</main>`;
for (const [name, step, body] of [
  ['hafta', 1, `<h1 style="font:var(--text-h2);margin:0">Bu hafta</h1><dc-use master="${sys}/button" label="Ders ekle"></dc-use><div style="padding:var(--space-4);border-radius:var(--radius-l);background:var(--primary);color:var(--on-primary)">Matematik 14:00</div>`],
  ['gun', 2, `<h1 style="font:var(--text-h2);margin:0">Çarşamba</h1><div style="padding:var(--space-4);border-radius:var(--radius-l);background:var(--surface);border:1px solid var(--line)">Fizik 16:30</div>`],
]) {
  const slug = JSON.parse(dc(['design', 'status', '--json'])).flows[0]?.slug ?? 'takvim-design';
  dc(['design', 'master', slug, name, '--file', master(name, { level: 'screen', size: [390, 844], screens: { '*': { group: 'Hafta', step } } }, page(body)), '--level', 'screen']);
  dc(['whiteboard', 'design', 'use', slug, name, '--theme', 'light,dark']);
}
const png = join(src, 'kapak.png');
ff(['-f', 'lavfi', '-i', 'color=c=0xf8fafc:s=800x600', '-vf', 'drawbox=x=120:y=140:w=360:h=220:color=0x6d28d9:t=fill', '-frames:v', '1', png]);
const mp4 = join(src, 'mavi.mp4');
ff(['-f', 'lavfi', '-i', 'color=c=0x1e3a8a:s=360x640:d=3:r=30', '-vf', 'drawbox=x=40:y=200:w=280:h=160:color=0x0ea5e9@0.9:t=fill', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', mp4]);
dc(['studio', 'add', 'Kapak', '--kind', 'image', '--import', png, '--tags', 'kapak']);
dc(['studio', 'add', 'Mavi terminal', '--kind', 'video', '--import', mp4, '--tags', 'tanitim']);
const state = await (await fetch(`${app.base}/api/design/state`)).json();
const flow = state.flows[0];
const card = flow.groups[0].screens[0].cardIds[0];
const post = (slug, body) => fetch(`${app.base}/api/whiteboards/${slug}/comments`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
let r = await post(flow.slug, { text: 'Kart arası boşluk az', elementId: card, ox: 120, oy: 190, size: 'phone', author: 'Mehmet' });
if (!r.ok) app.findings.push(`seed screen comment ${r.status}`);
r = await post('kapak', { text: 'Kutu mavi olsun', x: 200, y: 200, version: 1, author: 'Mehmet' });
if (!r.ok) app.findings.push(`seed image comment ${r.status}`);

// ── look ─────────────────────────────────────────────────────────────────────
const theme = (dark) => `try { if (window === window.top) localStorage.setItem('dreamcontext-theme', '${dark ? 'dark' : 'light'}'); } catch (e) {}`;
let dark = false;
const shot = async (pg, w, n) => {
  await sleep(900);
  const f = join(out, `${n}${w.name === 'phone' ? '-phone' : ''}${dark ? '-dark' : ''}.png`);
  await pg.screenshot({ path: f });
  app.taken.push(f);
};
const need = async (pg, sel, w, what) => {
  const ok = await pg.locator(sel).first().waitFor({ state: 'visible', timeout: 15_000 }).then(() => true, () => false);
  if (!ok) app.findings.push(`${what}: not shown (${w.name})`);
  return ok;
};
for (dark of [false, true]) {
  await app.look('/?vault=proj', async (pg, w) => {
    await goPage(pg, 'design', /Studio/);
    await need(pg, '[data-testid="std-home"]', w, 'Home');
    await need(pg, '[data-testid="std-home-waiting"] .std-tile', w, 'Seni bekleyen tile');
    await need(pg, '[data-testid="std-home-areas"] .std-album', w, 'Alanlar album');
    await sleep(2500);
    const title = await pg.locator('[data-testid="std-home-areas"] .dsn-tile-title').first().innerText().catch(() => '');
    if (/design/i.test(title)) app.findings.push(`area name still says design: "${title}" (${w.name})`);
    await shot(pg, w, 'home');
    if (w.name === 'desktop') {
      for (const id of ['dsn-overview', 'dsn-waiting', 'dsn-screens', 'dsn-images', 'dsn-videos', 'dsn-parts']) await need(pg, `[data-testid="${id}"]`, w, `tree row ${id}`);
      if (await pg.locator('[data-testid^="dsn-screen-"]').count()) app.findings.push('tree still lists screen rows');
      // Seni bekleyen filters once; the next tree row opens the Library clean (review r1).
      await pg.locator('[data-testid="dsn-waiting"]').click();
      await sleep(1500);
      if (!(await pg.locator('[data-testid="std-filter-waiting"][aria-pressed="true"]').count())) app.findings.push('Seni bekleyen did not open the Library filtered');
      await pg.locator('[data-testid="dsn-library"]').click();
      await sleep(1500);
      const all = await pg.locator('.std-tile').count();
      if (all !== 4) app.findings.push(`after Seni bekleyen, All shows ${all} tiles, expected 4 (the filter stuck)`);
      await pg.locator('[data-testid="dsn-screens"]').click();
    } else {
      await pg.locator('[data-testid="dsn-picker"]').selectOption('library:screen');
    }
    await sleep(2500);
    await need(pg, '.std-tile[data-kind="screen"] .dsn-thumb', w, 'screen tile with a real thumbnail');
    await shot(pg, w, 'screens');
    await pg.locator('[data-testid="std-filter-open"]').click();
    await sleep(800);
    await shot(pg, w, 'screens-open');
    // The image viewer: Claude'a sor in place of Generate, the folds and full screen.
    if (w.name === 'desktop') await pg.locator('[data-testid="dsn-images"]').click();
    else await pg.locator('[data-testid="dsn-picker"]').selectOption('library:image');
    await sleep(1500);
    await pg.locator('[data-testid^="std-tile-kapak"]').first().click();
    await need(pg, '[data-testid="std-asset"]', w, 'image viewer');
    if (await pg.locator('[data-testid="std-generate"]').count()) app.findings.push(`Generate is still shown (${w.name})`);
    await need(pg, '[data-testid="std-ask-claude"]', w, "Claude'a sor");
    await shot(pg, w, 'image');
    if (w.name === 'desktop') {
      await pg.locator('[data-testid="std-fold-side"]').click();
      await pg.locator('[data-testid="std-fold-bar"]').click();
      await sleep(600);
      if (await pg.locator('[data-testid="std-comments"]').isVisible().catch(() => false)) app.findings.push('comments column did not fold');
      await shot(pg, w, 'image-folded');
      await pg.locator('[data-testid="std-fold-side"]').click();
      await pg.locator('[data-testid="std-fold-bar"]').click();
    }
    await pg.keyboard.press('f');
    await sleep(800);
    await need(pg, '.std-asset[data-max]', w, 'full screen');
    await shot(pg, w, 'image-full');
    await pg.keyboard.press('Escape');
    await sleep(600);
    if (await pg.locator('.std-asset[data-max]').count()) app.findings.push(`Esc did not leave full screen (${w.name})`);
  }, { name: `galeri${dark ? '-dark' : ''}`, init: () => theme(dark) });
}

process.exit(await app.finish());
