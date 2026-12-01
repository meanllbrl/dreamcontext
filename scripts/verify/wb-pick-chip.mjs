#!/usr/bin/env node
/**
 * The board's writing box takes only what the owner PICKS (owner 27 Nov, screen recording: "neden
 * bu çizimler otomatik seçili sayılıyor ... sadece seçtiklerim composer'a düşmeli ama bu şekilde
 * seçtiklerim bu şekilde gözükmemeli ... yorum yazmazsam sonraki seçtiğim replace edilmeli"):
 * - a shape he draws or a text he types (Excalidraw selects it by itself) drops no chip;
 * - a chipped shape wears no second "selected" frame on the canvas;
 * - a chip with no words after it is replaced by the next pick; a chip he wrote after stays.
 *
 *   dreamcontext builder heavy -- node scripts/verify/wb-pick-chip.mjs
 *
 * Dev server on a scratch vault, real Chromium at 1280x831. Shots: `01-drawn`, `02-picked`,
 * `03-replaced`, `04-commented`, `05-sent` (with `DC_LABEL` as suffix).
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

const app = await openApp({ suite: 'wb-pick-chip', build: true, claude: FAKE });
const results = [];
const ok = (name, pass, detail = '') => {
  results.push({ name, pass: !!pass });
  process.stdout.write(`${pass ? '✓' : '✗'} ${name}${detail ? ` (${String(detail).slice(0, 300)})` : ''}\n`);
  return !!pass;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 10_000, step = 80) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { if (await fn()) return true; } catch { /* not yet */ } await sleep(step); }
  return false;
};

writeFileSync(join(app.home, '.dreamcontext', 'agent-ui.json'), `${JSON.stringify({
  enabled: true, restoreTabs: true, defaultAgent: 'claude', autoTitle: false, hotkey: 'Ctrl+A', renderer: 'dom',
  chatView: true, screenMigrated: true, chatPermissionMode: 'auto', chatDefaultModel: '', chatDefaultEffort: '', lightMode: 'off', superAgent: true,
}, null, 2)}\n`);

const env = { ...process.env, HOME: app.home, DREAMCONTEXT_DESKTOP: '1' };
const H = { 'content-type': 'application/json', 'x-dreamcontext-vault': 'proj' };
const { slug } = await fetch(`${app.base}/api/whiteboards`, { method: 'POST', headers: H, body: JSON.stringify({ name: 'T004' }) }).then((r) => r.json());
const items = ['Ödeme', 'Sepet', 'Teşekkürler'].map((text, i) => ({ type: 'card', text, color: ['blue', 'green', 'purple'][i], w: 170, h: 90 }));
writeFileSync(join(app.proj, 'g.json'), JSON.stringify({ elements: [{ type: 'row', gap: 40, items }] }));
const drew = spawnSync(process.execPath, [CLI, 'whiteboard', 'draw', slug, '--spec', 'g.json', '--at', '0,0'], { cwd: app.proj, env, encoding: 'utf-8' });
ok('the scratch board is drawn', drew.status === 0, (drew.stderr || '').slice(0, 200));

const sceneOf = (page) => page.evaluate(() => {
  const root = document.querySelector('.wbp-canvas .excalidraw');
  const key = root && Object.keys(root).find((k) => k.startsWith('__reactFiber$'));
  for (let f = key ? root[key] : null; f; f = f.return) {
    const a = f.stateNode;
    if (a?.scene && a.state?.zoom) {
      const r = root.getBoundingClientRect();
      return {
        left: r.left, top: r.top, zoom: a.state.zoom.value, scrollX: a.state.scrollX, scrollY: a.state.scrollY,
        selected: Object.keys(a.state.selectedElementIds || {}).filter((k) => a.state.selectedElementIds[k]),
        elements: a.scene.getNonDeletedElements().map((e) => ({ id: e.id, type: e.type, x: e.x, y: e.y, w: e.width, h: e.height, text: e.text ?? null })),
      };
    }
  }
  return null;
});
const screenOf = (s, x, y) => ({ x: s.left + (x + s.scrollX) * s.zoom, y: s.top + (y + s.scrollY) * s.zoom });

await app.look('/?vault=proj', async (page, w) => {
  if (w.name !== 'desktop') return;
  await page.setViewportSize({ width: 1280, height: 831 });
  await page.waitForTimeout(1500);
  for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(100); }
  const tab = page.getByTestId('ns-tab-whiteboards').first();
  if (await until(() => tab.isVisible(), 8000)) await tab.click();
  await page.waitForTimeout(800);
  const loaded = async () => ((await sceneOf(page))?.elements.length ?? 0) >= 3;
  if (!(await until(loaded, 3000))) {
    const row = page.locator('.wbx .wbx-row-open', { hasText: 'T004' }).first();
    if (await until(() => row.isVisible(), 4000)) await row.click();
    await until(loaded, 15_000);
  }
  ok('the board is open', await loaded());
  await page.getByTestId('board-mode-trigger').click().catch(() => {});
  await page.getByTestId('board-mode-quick').click().catch(() => {});
  await page.getByTestId('board-composer').waitFor({ timeout: 10_000 });

  const chips = page.locator('[data-testid="board-composer"] mark[data-ref-id]');
  const frames = page.locator('.wb-chip-frame, [data-testid="board-chip-frame"]');
  const shot = async (name) => { const p = join(app.shots, `${name}-${LABEL}.png`); await page.screenshot({ path: p }); app.taken.push(p); };
  const cardAt = async (word) => {
    const s = await sceneOf(page);
    const t = s.elements.find((e) => e.type === 'text' && e.text === word);
    return screenOf(s, t.x + t.w / 2, t.y + t.h / 2);
  };

  // 1. He draws a rectangle and types a text: Excalidraw selects each by itself, no chip drops.
  const s0 = await sceneOf(page);
  // The empty space above the cards: clear of the left panel and the writing box.
  const top = Math.min(...s0.elements.map((e) => e.y)) - 190;
  const p1 = screenOf(s0, 200, top);
  const p2 = screenOf(s0, 360, top + 100);
  await page.locator('label:has([data-testid="toolbar-rectangle"])').first().click();
  await page.mouse.move(p1.x, p1.y);
  await page.mouse.down();
  await page.mouse.move(p2.x, p2.y, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(600);
  const afterRect = await sceneOf(page);
  ok('the drawn rectangle is selected by Excalidraw', afterRect.selected.length >= 1 && afterRect.elements.length === s0.elements.length + 1, afterRect.selected.length);
  await page.locator('label:has([data-testid="toolbar-text"])').first().click();
  await page.mouse.click(p2.x + 90, p1.y + 20);
  await page.waitForTimeout(300);
  await page.keyboard.type('Merhaba');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(700);
  ok('a drawn shape and a typed text drop no chip', (await chips.count()) === 0, await chips.allInnerTexts());
  ok('no chip frame on the canvas', (await frames.count()) === 0);
  await shot('01-drawn');

  // 1b. He clicks the rectangle Excalidraw had selected by itself: now it is his pick (review r1).
  const rect = afterRect.elements.find((e) => e.type === 'rectangle' && !s0.elements.some((o) => o.id === e.id));
  const rc = screenOf(afterRect, rect.x + 4, rect.y + rect.h / 2); // its edge: an unfilled shape is hit on its stroke
  await page.mouse.click(rc.x, rc.y);
  await page.waitForTimeout(700);
  ok('clicking the shape he just drew drops its chip', (await chips.count()) === 1 && /Rectangle/.test(await chips.first().innerText()), await chips.allInnerTexts());

  // 2. He clicks a card: one chip, and no second "selected" frame on the canvas.
  const a = await cardAt('Ödeme');
  await page.mouse.click(a.x, a.y);
  await page.waitForTimeout(700);
  ok('a picked card replaces the uncommented chip, one chip', (await chips.count()) === 1 && /Ödeme/.test(await chips.first().innerText()), await chips.allInnerTexts());
  ok('the picked card wears no chip frame', (await frames.count()) === 0);
  await shot('02-picked');

  // 3. No words after it: the next pick replaces it.
  const b = await cardAt('Sepet');
  await page.mouse.click(b.x, b.y);
  await page.waitForTimeout(700);
  const t3 = await chips.allInnerTexts();
  ok('the next pick replaces the uncommented chip', t3.length === 1 && /Sepet/.test(t3[0]), t3);
  await shot('03-replaced');

  // 4. Words after it: the chip stays, the next pick is a chip of its own.
  const input = page.locator('[data-testid="board-composer"] textarea').first();
  await input.evaluate((el) => { el.focus(); const k = el.value.length; el.setSelectionRange(k, k); });
  await page.keyboard.type('kırmızı yap');
  const c = await cardAt('Teşekkürler');
  await page.mouse.click(c.x, c.y);
  await page.waitForTimeout(700);
  const t4 = await chips.allInnerTexts();
  ok('a chip he wrote after stays; the new pick is added', t4.length === 2 && /Sepet/.test(t4[0]) && /Teşekkürler/.test(t4[1]), t4);
  // A shift-click grows the uncommented chip into one for both.
  await page.keyboard.down('Shift');
  const a2 = await cardAt('Ödeme');
  await page.mouse.click(a2.x, a2.y);
  await page.keyboard.up('Shift');
  await page.waitForTimeout(700);
  const t5 = await chips.allInnerTexts();
  ok('a shift-click turns the uncommented chip into one chip for both', t5.length === 2 && /Sepet/.test(t5[0]) && !/Teşekkürler/.test(t5[0]) && /2/.test(t5[1]), t5);
  ok('still no chip frame on the canvas', (await frames.count()) === 0);
  await shot('04-commented');

  await input.evaluate((el) => { el.focus(); const k = el.value.length; el.setSelectionRange(k, k); });
  await page.keyboard.type(' bunlar mavi');
  await input.press('Enter');
  await until(async () => (await page.locator('[data-testid="board-chat-card"]').count()) > 0, 15_000);
  await page.waitForTimeout(1200);
  const ask = await page.locator('[data-testid="board-chat-card"] .wbc-ask').first().innerText().catch(() => '');
  ok('the sent ask names two chips and the words, no drawn shape', /kırmızı yap/.test(ask) && /bunlar mavi/.test(ask) && !/Rectangle|Merhaba/.test(ask), ask.slice(0, 200));
  await shot('05-sent');
}, { name: 'pick-chip' });

const code = await app.finish();
const bad = results.filter((r) => !r.pass).length;
process.exit(code || bad ? 1 : 0);
