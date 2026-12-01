#!/usr/bin/env node
/**
 * The board's writing box and a box-drag selection (owner 27 Nov: "toplu seçtiğimde tek chip
 * olarak seçse çok daha iyi olacak, composer doluyor"): several shapes picked in ONE gesture
 * (a box drag, shift) are ONE chip ("N shapes") that carries every id and its words; shapes
 * clicked one at a time stay one chip each. The sent ask reads `[N shapes]`, not a list.
 *
 *   dreamcontext builder heavy -- node scripts/verify/wb-group-chip.mjs
 *
 * Dev server (Vite) on a scratch vault, real Chromium at 1280x831 (the owner's screenshot width).
 * Shots land under the suite's shots folder: `01-selected-<label>.png` (the box right after the
 * drag), `02-popover-<label>.png` (the chip clicked), `03-sent-<label>.png` (the card with the ask).
 * `DC_LABEL=before|after` names the run's files.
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

const app = await openApp({ suite: 'wb-group-chip', build: true, claude: FAKE });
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
const WORDS = ['ABD (Teksas)', 'Kaliforniya', 'Satın alma sonrası upsell', 'Landing: ABD ile aynı', 'Landing: ABD İngilizcesi', 'Image', 'Ödeme', 'Yönlendirme', 'Sepet', 'Teşekkürler', 'E-posta', 'Hatırlatma'];
let drew = { status: 0, stderr: '' };
for (let r = 0; r < 3 && drew.status === 0; r++) {
  const items = WORDS.slice(r * 4, r * 4 + 4).map((text, i) => ({ type: 'card', text, color: ['blue', 'green', 'purple', 'orange'][(r + i) % 4], w: 170, h: 90 }));
  writeFileSync(join(app.proj, `g${r}.json`), JSON.stringify({ elements: [{ type: 'row', gap: 30, items }] }));
  drew = spawnSync(process.execPath, [CLI, 'whiteboard', 'draw', slug, '--spec', `g${r}.json`, '--at', `0,${r * 140}`], { cwd: app.proj, env, encoding: 'utf-8' });
}
ok('the scratch board is drawn', drew.status === 0, (drew.stderr || '').slice(0, 200));

const sceneOf = (page) => page.evaluate(() => {
  const root = document.querySelector('.wbp-canvas .excalidraw');
  const key = root && Object.keys(root).find((k) => k.startsWith('__reactFiber$'));
  for (let f = key ? root[key] : null; f; f = f.return) {
    const a = f.stateNode;
    if (a?.scene && a.state?.zoom) {
      const r = root.getBoundingClientRect();
      return {
        left: r.left, top: r.top, width: r.width, height: r.height, zoom: a.state.zoom.value, scrollX: a.state.scrollX, scrollY: a.state.scrollY,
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
  const loaded = async () => ((await sceneOf(page))?.elements.length ?? 0) >= 12;
  if (!(await until(loaded, 3000))) {
    const row = page.locator('.wbx .wbx-row-open', { hasText: 'T004' }).first();
    if (await until(() => row.isVisible(), 4000)) await row.click();
    await until(loaded, 15_000);
  }
  ok('the board is open', await loaded());
  await page.getByTestId('board-mode-trigger').click().catch(() => {});
  await page.getByTestId('board-mode-quick').click().catch(() => {});
  await page.getByTestId('board-composer').waitFor({ timeout: 10_000 });

  const s0 = await sceneOf(page);
  const xs = s0.elements.map((e) => [e.x, e.y, e.x + e.w, e.y + e.h]);
  const x0 = Math.min(...xs.map((b) => b[0])) - 30; const y0 = Math.min(...xs.map((b) => b[1])) - 30;
  const x1 = Math.max(...xs.map((b) => b[2])) + 30; const y1 = Math.max(...xs.map((b) => b[3])) + 30;
  const a = screenOf(s0, x0, y0); const b = screenOf(s0, x1, y1);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 6 });
  await page.mouse.move(b.x, b.y, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(700);
  const sel = await sceneOf(page);
  ok('a box drag selects several shapes', sel.selected.length >= 6, sel.selected.length);
  const chips = page.locator('[data-testid="board-composer"] .chat-cmp-hl-ref, [data-testid="board-composer"] mark[data-ref-id]');
  const n = await chips.count();
  ok('the box holds ONE chip for the whole selection', n === 1, `chips=${n}`);
  await page.screenshot({ path: join(app.shots, `01-selected-${LABEL}.png`) });
  app.taken.push(join(app.shots, `01-selected-${LABEL}.png`));

  if (n >= 1) {
    await chips.first().click({ force: true }).catch(() => {});
    await page.waitForTimeout(400);
    const pop = page.getByTestId('chat-cmp-ref-pop');
    if (await pop.count()) {
      const text = await pop.innerText();
      ok('the chip click lists what it covers', /ABD \(Teksas\)/.test(text) && /Kaliforniya/.test(text), text.slice(0, 120));
      await page.screenshot({ path: join(app.shots, `02-popover-${LABEL}.png`) });
      app.taken.push(join(app.shots, `02-popover-${LABEL}.png`));
      await page.keyboard.press('Escape');
    } else ok('the chip click opens its popover', false);
  }

  const input = page.locator('[data-testid="board-composer"] textarea').first();
  await input.evaluate((el) => { el.focus(); const k = el.value.length; el.setSelectionRange(k, k); });
  await page.keyboard.type('Bunları kırmızı yap');
  await input.press('Enter');
  await until(async () => (await page.locator('[data-testid="board-chat-card"]').count()) > 0, 15_000);
  await page.waitForTimeout(1200);
  const ask = await page.locator('[data-testid="board-chat-card"] .wbc-ask').first().innerText().catch(() => '');
  ok('the sent ask shows one chip, not a bracket list', ask.length > 0 && ask.length < 80 && !/\[[^\]]+\] \[[^\]]+\]/.test(ask), ask.slice(0, 150));
  await page.screenshot({ path: join(app.shots, `03-sent-${LABEL}.png`) });
  app.taken.push(join(app.shots, `03-sent-${LABEL}.png`));

  // One shape clicked is one chip, as ever.
  await page.keyboard.press('Escape');
  await page.mouse.click(700, 225); // an empty spot clears the selection
  await page.waitForTimeout(400);
  const s1 = await sceneOf(page);
  const card = s1.elements.find((e) => e.type === 'text' && e.text === 'Teşekkürler');
  const at = screenOf(s1, card.x + card.w / 2, card.y + card.h / 2);
  await page.mouse.click(at.x, at.y);
  await page.waitForTimeout(700);
  await page.screenshot({ path: join(app.shots, `04-single-${LABEL}.png`) });
  app.taken.push(join(app.shots, `04-single-${LABEL}.png`));
  const single = page.locator('[data-testid="board-composer"] mark[data-ref-id]');
  ok('one clicked shape is one chip of its own', (await single.count()) >= 1 && !/shapes|şekil/.test(await single.first().innerText()), await single.allInnerTexts());
}, { name: 'group-chip' });

const code = await app.finish();
const bad = results.filter((r) => !r.pass).length;
process.exit(code || bad ? 1 : 0);
