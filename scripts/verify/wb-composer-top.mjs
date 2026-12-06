#!/usr/bin/env node
/**
 * The board's composer is the top layer of the board page (owner: "whiteboard composer'un üstünde
 * kalıyor, altında kalmalı"): a selected element's floating toolbar, chips and hover labels sit
 * UNDER it where they meet; the toolbar stays clickable where it is clear of the composer.
 *
 *   dreamcontext builder heavy -- node scripts/verify/wb-composer-top.mjs
 * Shots: `top-<theme>-<LABEL>.png`, `clear-<theme>-<LABEL>.png` in the run's shots folder.
 */
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openApp } from './lib/app.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const FAKE = join(REPO, 'scripts', 'verify', 'fixtures', 'fake-claude-board-chat.mjs');
const CLI = join(REPO, 'dist', 'index.js');
const LABEL = process.env.DC_LABEL || 'run';

const app = await openApp({ suite: 'wb-composer-top', build: true, claude: FAKE });
let bad = 0;
const ok = (name, pass, detail = '') => { if (!pass) bad++; process.stdout.write(`${pass ? '✓' : '✗'} ${name}${detail ? ` (${String(detail).slice(0, 300)})` : ''}\n`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 10_000) => { const end = Date.now() + ms; while (Date.now() < end) { try { if (await fn()) return true; } catch { /* not yet */ } await sleep(80); } return false; };

writeFileSync(join(app.home, '.dreamcontext', 'agent-ui.json'), `${JSON.stringify({
  enabled: true, restoreTabs: true, defaultAgent: 'claude', autoTitle: false, hotkey: 'Ctrl+A', renderer: 'dom',
  chatView: true, screenMigrated: true, chatPermissionMode: 'auto', chatDefaultModel: '', chatDefaultEffort: '', lightMode: 'off', superAgent: true,
}, null, 2)}\n`);
const env = { ...process.env, HOME: app.home, DREAMCONTEXT_DESKTOP: '1' };
const H = { 'content-type': 'application/json', 'x-dreamcontext-vault': 'proj' };
const { slug } = await fetch(`${app.base}/api/whiteboards`, { method: 'POST', headers: H, body: JSON.stringify({ name: 'T004' }) }).then((r) => r.json());
['Ödeme', 'Sepet', 'Bitti'].forEach((t, i) => spawnSync(process.execPath, [CLI, 'whiteboard', 'add', slug, 'note', '--text', t, '--size', 'm', '--at', `${i * 420},0`], { cwd: app.proj, env, encoding: 'utf-8' }));

const apiOf = (page) => page.evaluate(() => {
  const root = document.querySelector('.wbp-canvas .excalidraw');
  const key = root && Object.keys(root).find((k) => k.startsWith('__reactFiber$'));
  for (let f = key ? root[key] : null; f; f = f.return) {
    const a = f.stateNode;
    if (a?.scene && a.state?.zoom) {
      const r = root.getBoundingClientRect();
      return { left: r.left, top: r.top, zoom: a.state.zoom.value, scrollX: a.state.scrollX, scrollY: a.state.scrollY, els: a.scene.getNonDeletedElements().map((e) => ({ id: e.id, type: e.type, x: e.x, y: e.y, w: e.width, h: e.height })) };
    }
  }
  return null;
});

await app.look('/?vault=proj', async (page, w) => {
  if (w.name !== 'desktop') return;
  await page.setViewportSize({ width: 1394, height: 836 });
  await page.waitForTimeout(1500);
  for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(100); }
  const tab = page.getByTestId('ns-tab-whiteboards').first();
  if (await until(() => tab.isVisible(), 8000)) await tab.click();
  const loaded = async () => ((await apiOf(page))?.els.length ?? 0) >= 1;
  if (!(await until(loaded, 3000))) {
    const row = page.locator('.wbx .wbx-row-open', { hasText: 'T004' }).first();
    if (await until(() => row.isVisible(), 4000)) await row.click();
    await until(loaded, 15_000);
  }
  ok('the board is open', await loaded());
  await page.getByTestId('board-mode-trigger').click().catch(() => {});
  await page.getByTestId('board-mode-quick').click().catch(() => {});
  const comp = page.getByTestId('board-composer');
  await comp.waitFor({ timeout: 10_000 });
  const cbox = await page.locator('.bsf-wrap').first().boundingBox();

  for (const theme of ['light', 'dark']) {
    await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
    // Put the first card right at the composer's top edge, so its toolbar lands inside the composer.
    let s = await apiOf(page);
    const card = s.els.find((e) => e.type === 'rectangle' || e.type === 'embeddable' || e.type === 'frame') ?? s.els[0];
    const target = { x: cbox.x + 160, y: cbox.y + 62 };
    // Select it where it is clear of the composer, then pan so the selection sits at the composer.
    let c0 = { x: s.left + (card.x + s.scrollX + card.w / 2) * s.zoom, y: s.top + (card.y + s.scrollY + card.h / 2) * s.zoom };
    if (c0.y > cbox.y - 40) { await page.mouse.move(s.left + 300, s.top + 200); await page.mouse.wheel(0, c0.y - (cbox.y - 200)); await page.waitForTimeout(400); s = await apiOf(page); c0 = { x: s.left + (card.x + s.scrollX + card.w / 2) * s.zoom, y: s.top + (card.y + s.scrollY + card.h / 2) * s.zoom }; }
    await page.mouse.click(c0.x, c0.y);
    await page.waitForTimeout(500);
    const cur = { x: s.left + (card.x + s.scrollX) * s.zoom, y: s.top + (card.y + s.scrollY) * s.zoom };
    await page.mouse.move(s.left + 300, s.top + 200);
    await page.mouse.wheel(cur.x - target.x, cur.y - target.y);
    await page.waitForTimeout(600);
    s = await apiOf(page);
    const c = { x: s.left + (card.x + s.scrollX + card.w / 2) * s.zoom, y: s.top + (card.y + s.scrollY + card.h / 2) * s.zoom };
    await page.screenshot({ path: join(app.shots, `top-${theme}-${LABEL}.png`) });
    // Which layer is on top where the board's own overlays meet the composer?
    const probe = await page.evaluate(() => {
      const wrap = document.querySelector('.bsf-wrap').getBoundingClientRect();
      const over = [...document.querySelectorAll('.wbp-canvas .excalidraw .selected-shape-actions, .wb-size-picker, .wb-bar, .wb-paste, .excalidraw-hyperlinkContainer, .wb-bar-btn')]
        .map((el) => ({ cls: el.className?.toString().slice(0, 40), r: el.getBoundingClientRect() }))
        .filter((o) => o.r.width && o.r.bottom > wrap.top && o.r.top < wrap.bottom && o.r.right > wrap.left && o.r.left < wrap.right);
      return over.map((o) => {
        const x = Math.min(Math.max(o.r.left + o.r.width / 2, wrap.left + 2), wrap.right - 2);
        const y = Math.min(Math.max(o.r.top + o.r.height / 2, wrap.top + 2), wrap.bottom - 2);
        const top = document.elementFromPoint(x, y);
        return { cls: o.cls, topIsComposer: !!top?.closest('.bsf-wrap') };
      });
    });
    ok(`${theme}: ${probe.length} board overlay(s) overlap the composer, all under it`, probe.length > 0 && probe.every((p) => p.topIsComposer), JSON.stringify(probe));

    // Clear of the composer: the toolbar's buttons stay clickable.
    await page.mouse.wheel(0, -(cbox.y - 260 - c.y) * -1);
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(app.shots, `clear-${theme}-${LABEL}.png`) });
    const clear = await page.evaluate(() => {
      const wrap = document.querySelector('.bsf-wrap').getBoundingClientRect();
      const btns = [...document.querySelectorAll('.wbp-canvas .wb-bar-btn, .wbp-canvas .selected-shape-actions button, .wbp-canvas .wb-size-picker button')].filter((b) => { const r = b.getBoundingClientRect(); return r.width && r.bottom < wrap.top - 4; });
      return btns.map((b) => { const r = b.getBoundingClientRect(); const t = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!t && (b === t || b.contains(t)); });
    });
    ok(`${theme}: toolbar buttons clear of the composer are the hit target`, clear.length === 0 || clear.every(Boolean), JSON.stringify(clear));
    await page.keyboard.press('Escape');
  }
  // A drawn rectangle opens Excalidraw's properties panel: it must end above the composer, at both widths.
  for (const width of [1394, 900]) {
    await page.setViewportSize({ width, height: 836 });
    await page.waitForTimeout(800);
    const s = await apiOf(page);
    const p1 = { x: s.left + 120, y: s.top + 200 };
    await page.locator('label:has([data-testid="toolbar-rectangle"])').first().click();
    await page.mouse.move(p1.x, p1.y); await page.mouse.down(); await page.mouse.move(p1.x + 120, p1.y + 80, { steps: 6 }); await page.mouse.up();
    await page.waitForTimeout(600);
    await page.screenshot({ path: join(app.shots, `panel-${width}-${LABEL}.png`) });
    const m = await page.evaluate(() => {
      const panel = document.querySelector('.wbp-canvas .App-menu__left')?.getBoundingClientRect();
      const comp = document.querySelector('.bsf-wrap').getBoundingClientRect();
      return panel ? { bottom: Math.round(panel.bottom), top: Math.round(comp.top) } : null;
    });
    ok(`panel at ${width}px ends above the composer`, !!m && m.bottom <= m.top + 1, JSON.stringify(m));
    await page.keyboard.press('Escape');
  }
}, { name: 'wb-composer-top' });
const code = await app.finish();
console.log('shots:', app.shots);
process.exit(bad ? 1 : code);
